use std::collections::{BTreeMap, BTreeSet};

use super::{
    App, Auth, HeaderMap, IsolationLevel, Problem, Query, QueryRejection, Request, Response, Room,
    State, Transaction, Value, input, json, ledger, lock_course, reply, room_access,
};
use serde::{Deserialize, Serialize};

const MAX_OPTIONS: usize = 12;
const MAX_TRACKED_POLLS: usize = 50;
const MAX_VOTERS_PER_OPTION: i64 = 100;

#[derive(Deserialize, Serialize)]
pub(super) struct Poll {
    options: Vec<String>,
    multiple: bool,
}

impl Poll {
    pub(super) fn clean(mut self) -> Result<Self, Problem> {
        if !(2..=MAX_OPTIONS).contains(&self.options.len()) {
            return Err(Problem::Invalid);
        }
        let mut distinct = BTreeSet::new();
        for option in &mut self.options {
            *option = ledger::js_trim(option).to_owned();
            if !(1..=100).contains(&option.chars().count())
                || option.contains('\0')
                || !distinct.insert(option.as_str())
            {
                return Err(Problem::Invalid);
            }
        }
        Ok(self)
    }

    fn validate_choices(&self, choices: &[i16]) -> Result<(), Problem> {
        let limit = if self.multiple { self.options.len() } else { 1 };
        if choices.len() > limit
            || choices.iter().copied().collect::<BTreeSet<_>>().len() != choices.len()
            || choices
                .iter()
                .any(|&choice| choice < 0 || choice as usize >= self.options.len())
        {
            return Err(Problem::Invalid);
        }
        Ok(())
    }

    fn view(&self, question: &str, can_vote: bool, tallies: Vec<(usize, i64, bool)>) -> Value {
        let mut counts = vec![0; self.options.len()];
        let mut selected = Vec::new();
        for (index, votes, mine) in tallies {
            if let Some(count) = counts.get_mut(index) {
                *count = votes;
                if mine {
                    selected.push(index);
                }
            }
        }
        let options: Vec<_> = self
            .options
            .iter()
            .zip(counts)
            .map(|(label, votes)| json!({ "label": label, "votes": votes }))
            .collect();
        json!({
            "question": question, "options": options, "multiple": self.multiple,
            "selected": selected, "canVote": can_vote,
        })
    }
}

fn decode(value: Value) -> Result<Poll, Problem> {
    serde_json::from_value(value).map_err(|_| Problem::Unavailable)
}

pub(super) fn tracked_ids(input: &str) -> Result<Vec<String>, Problem> {
    let ids: Vec<_> = input.split(',').take(MAX_TRACKED_POLLS + 1).collect();
    if ids.len() > MAX_TRACKED_POLLS || ids.iter().any(|id| !ledger::valid_uuid(id)) {
        return Err(Problem::Invalid);
    }
    let mut ids: Vec<_> = ids.into_iter().map(str::to_ascii_lowercase).collect();
    ids.sort_unstable();
    ids.dedup();
    Ok(ids)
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

#[derive(Deserialize)]
pub(super) struct PollRequest {
    #[serde(flatten)]
    room: Room,
    id: String,
}

#[derive(Deserialize)]
struct VoteRequest {
    #[serde(flatten)]
    poll: PollRequest,
    choices: Vec<i16>,
}

impl PollRequest {
    fn normalized(self) -> Result<(Room, String), Problem> {
        if !ledger::valid_uuid(&self.id) {
            return Err(Problem::Invalid);
        }
        Ok((self.room.normalized()?, self.id.to_ascii_lowercase()))
    }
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
}
