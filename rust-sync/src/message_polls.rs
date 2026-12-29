use std::collections::BTreeMap;

use super::{
    App, Auth, HeaderMap, IsolationLevel, Problem, Query, QueryRejection, Request, Response, Room,
    State, Transaction, Value, input, json, lock_course, reply, room_access,
};
use sanad_core::messaging::polls as shared;
use serde::Deserialize;

use shared::{MAX_VOTERS_PER_OPTION, VoteRequest};
pub(super) use shared::{PollRequest, tracked_ids};

// Existing clients could include additional fields in a poll. Persist the
// canonical shared representation after reading that input.
#[derive(Deserialize)]
pub(super) struct Poll {
    options: Vec<String>,
    multiple: bool,
}

impl Poll {
    pub(super) fn clean(self) -> Result<shared::Poll, Problem> {
        shared::Poll::from(self).clean().map_err(Problem::from)
    }
}

impl From<Poll> for shared::Poll {
    fn from(poll: Poll) -> Self {
        Self {
            options: poll.options,
            multiple: poll.multiple,
        }
    }
}

fn decode(value: Value) -> Result<shared::Poll, Problem> {
    serde_json::from_value::<Poll>(value)
        .map(Into::into)
        .map_err(|_| Problem::Unavailable)
}

pub(super) async fn views(
    tx: &Transaction<'_>,
    subject: &str,
    room: &Room,
    ids: &[String],
) -> Result<BTreeMap<String, Value>, Problem> {
    if ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    tx.query(
        "SELECT m.id::text, m.body, m.poll, c.open,
           COALESCE((SELECT jsonb_agg(jsonb_build_array(option_index, votes, mine) ORDER BY option_index)
             FROM (SELECT option_index, count(*) AS votes, bool_or(voter_subject = $4) AS mine
               FROM public.course_message_poll_votes WHERE message_id = m.id GROUP BY option_index) AS counts), '[]')
         FROM public.course_messages m JOIN public.courses c ON c.id = m.course_id
         WHERE m.course_id = $1::text::uuid AND m.group_id = $2 AND m.id = ANY($3::text[]::uuid[])
           AND m.poll IS NOT NULL",
        &[&room.course_id, &room.group_id, &ids, &subject],
    )
    .await?
    .into_iter()
    .map(|row| {
        let poll = decode(row.get(2))?;
        let tallies = serde_json::from_value(row.get(4)).map_err(|_| Problem::Unavailable)?;
        Ok((row.get(0), poll.view(row.get::<_, &str>(1), row.get(3), tallies)))
    })
    .collect()
}

pub(super) async fn vote(State(app): State<App>, request: Request) -> Result<Response, Problem> {
    let (parts, body) = request.into_parts();
    let auth = Auth::from_headers(&app, &parts.headers, true)?;
    let request: VoteRequest = input(body).await?;
    let (room, id) = request.poll.normalized()?;
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    auth.check_session(&tx).await?;
    room_access(&tx, &auth.subject, &room).await?;
    lock_course(&tx, &room).await?;
    let row = tx
        .query_opt(
            "SELECT m.poll FROM public.course_messages m JOIN public.courses c ON c.id = m.course_id
             WHERE m.id = $1::text::uuid AND m.course_id = $2::text::uuid AND m.group_id = $3
               AND m.poll IS NOT NULL AND c.open FOR NO KEY UPDATE OF m",
            &[&id, &room.course_id, &room.group_id],
        )
        .await?
        .ok_or(Problem::Forbidden)?;
    auth.check_session(&tx).await?;
    room_access(&tx, &auth.subject, &room).await?;
    decode(row.get(0))?.validate_choices(&request.choices)?;

    let deleted = tx
        .execute(
            "DELETE FROM public.course_message_poll_votes WHERE message_id = $1::text::uuid
             AND voter_subject = $2 AND NOT (option_index = ANY($3::smallint[]))",
            &[&id, &auth.subject, &request.choices],
        )
        .await?;
    let inserted = tx
        .execute(
            "INSERT INTO public.course_message_poll_votes(message_id, voter_subject, option_index)
             SELECT $1::text::uuid, $2, unnest($3::smallint[]) ON CONFLICT DO NOTHING",
            &[&id, &auth.subject, &request.choices],
        )
        .await?;
    if deleted + inserted > 0 {
        tx.query_one(
            "SELECT pg_notify('wartaq_course_message', $1 || ':' || $2)",
            &[&room.course_id, &room.group_id],
        )
        .await?;
    }
    let mut polls = views(&tx, &auth.subject, &room, std::slice::from_ref(&id)).await?;
    let poll = polls.remove(&id).ok_or(Problem::Unavailable)?;
    tx.commit().await?;
    Ok(reply(json!({ "poll": poll })))
}

pub(super) async fn voters(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<PollRequest>, QueryRejection>,
) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(query) = query.map_err(|_| Problem::Invalid)?;
    let (room, id) = query.normalized()?;
    let mut client = app.pool.get().await?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    auth.check_session(&tx).await?;
    room_access(&tx, &auth.subject, &room).await?;
    let row = tx
        .query_opt(
            "SELECT poll FROM public.course_messages WHERE id = $1::text::uuid
             AND course_id = $2::text::uuid AND group_id = $3 AND poll IS NOT NULL",
            &[&id, &room.course_id, &room.group_id],
        )
        .await?
        .ok_or(Problem::Forbidden)?;
    let poll = decode(row.get(0))?;
    let count = poll.options.len() as i32;
    let rows = tx
        .query(
            "SELECT idx, eligible.name
             FROM generate_series(0, $4::integer - 1) AS idx
             CROSS JOIN LATERAL (
               SELECT COALESCE(learner.name, staff.name) AS name
               FROM public.course_message_poll_votes v
               JOIN public.app_accounts a ON a.auth_user_id = v.voter_subject
               LEFT JOIN public.students learner ON a.role = 'student' AND learner.id = a.student_id
               LEFT JOIN public.teachers staff ON a.role <> 'student' AND staff.id = a.teacher_id
               WHERE v.message_id = $1::text::uuid AND v.option_index = idx
                 AND EXISTS (SELECT 1 FROM public.wartaq_message_rooms(v.voter_subject, $2::text::uuid, $3))
               ORDER BY name, v.voter_subject LIMIT $5
             ) eligible ORDER BY idx, eligible.name",
            &[&id, &room.course_id, &room.group_id, &count, &MAX_VOTERS_PER_OPTION],
        )
        .await?;
    tx.commit().await?;
    let mut names = vec![Vec::<String>::new(); poll.options.len()];
    for row in rows {
        names[row.get::<_, i32>(0) as usize].push(row.get(1));
    }
    let options: Vec<_> = poll
        .options
        .into_iter()
        .zip(names)
        .map(|(label, voters)| json!({ "label": label, "voters": voters }))
        .collect();
    Ok(reply(json!({ "options": options })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use shared::MAX_TRACKED_POLLS;

    #[test]
    fn trims_options_and_validates_replacement_ballots() {
        let mut poll = Poll {
            options: vec![" First ".into(), "Second".into()],
            multiple: false,
        }
        .clean()
        .unwrap();
        assert_eq!(poll.options, ["First", "Second"]);
        assert!(poll.validate_choices(&[]).is_ok());
        assert!(poll.validate_choices(&[1]).is_ok());
        assert!(poll.validate_choices(&[0, 1]).is_err());
        poll.multiple = true;
        assert!(poll.validate_choices(&[1, 0]).is_ok());
        assert!(poll.validate_choices(&[1, 1]).is_err());
        assert!(poll.validate_choices(&[-1]).is_err());
        assert!(poll.validate_choices(&[2]).is_err());
        poll.options[1] = "First ".into();
        assert!(poll.clean().is_err());
    }

    #[test]
    fn bounds_tracked_ids_and_normalizes_wire_requests() {
        const ID: &str = "A0000000-0000-4000-8000-000000000001";
        let request: VoteRequest = serde_json::from_value(json!({
            "courseId": ID, "groupId": "announcements", "id": ID, "choices": [0],
        }))
        .unwrap();
        let (room, id) = request.poll.normalized().unwrap();
        assert_eq!(request.choices, [0]);
        assert_eq!(room.course_id, ID.to_ascii_lowercase());
        assert_eq!(id, ID.to_ascii_lowercase());
        assert_eq!(tracked_ids(&format!("{ID},{ID}")).unwrap(), [id]);
        assert!(tracked_ids(&vec![ID; MAX_TRACKED_POLLS + 1].join(",")).is_err());
    }

    #[test]
    fn stored_poll_ignores_extra_fields_and_keeps_option_order() {
        let poll = decode(json!({
            "options": ["Second", "First"],
            "multiple": true,
            "legacyField": "ignored",
        }))
        .unwrap();

        assert!(poll.validate_choices(&[1, 0]).is_ok());
        assert!(poll.validate_choices(&[1, 1]).is_err());
        assert_eq!(
            poll.view("Question", true, vec![(0, 0, false), (1, 2, true)]),
            json!({
                "question": "Question",
                "options": [{"label": "Second", "votes": 0}, {"label": "First", "votes": 2}],
                "multiple": true,
                "selected": [1],
                "canVote": true,
            })
        );
    }
}
