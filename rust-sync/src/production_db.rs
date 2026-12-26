use std::time::Duration;

use axum::{
    Json,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use deadpool_postgres::Pool;
use serde_json::json;

pub(crate) async fn health(pool: &Pool) -> Response {
    async fn check(pool: &Pool) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let db = pool.get().await?;
        db.query("SELECT course_enrollments.teacher_id, course_enrollments.active, course_enrollments.handbook_received, course_enrollments.notes, course_enrollments.grade_decisions, app_accounts.invitation_request_id, app_accounts.invitation_username, app_accounts.verified_phone, app_accounts.invitation_phone, app_accounts.invitation_birth_date, app_accounts.invitation_requires_setup, app_accounts.password_is_temporary, students.whatsapp, students.location, students.birth_year, courses.open, courses.attendance_minimum, courses.practical_minimum, courses.theory_minimum, telegram_conversation_turns.turn FROM app_accounts, teachers, students, courses, course_enrollments, events, telegram_conversation_turns, neon_auth.\"user\", neon_auth.account, neon_auth.session, neon_auth.verification LIMIT 0", &[]).await?;
        db.query("SELECT 1 FROM neon_auth.\"oauthClient\", neon_auth.\"oauthClientResource\", neon_auth.\"oauthResource\", neon_auth.\"oauthAccessToken\", neon_auth.\"oauthRefreshToken\", neon_auth.\"oauthConsent\", neon_auth.\"oauthClientAssertion\" LIMIT 0", &[]).await?;
        let assignment = db.query_opt("SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'teacher_id'", &[]).await?;
        if assignment.is_none_or(|row| row.get::<_, String>(0) != "YES") {
            return Ok(false);
        }
        if db.query_opt("SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0] WHERE i.indexrelid = to_regclass('public.app_accounts_verified_phone_idx') AND i.indrelid = 'public.app_accounts'::regclass AND a.attname = 'verified_phone' AND i.indisunique AND i.indisvalid AND i.indisready AND i.indnkeyatts = 1 AND i.indpred IS NULL", &[]).await?.is_none() { return Ok(false); }
        let sync: i32 = db.query_one("SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND t.tgname = 'notify_workspace_changed' AND t.tgenabled IN ('O','A') AND c.relname IN ('app_accounts','teachers','students','courses','course_enrollments','events') AND to_regclass('public.grade_sync_receipts') IS NOT NULL", &[]).await?.get(0);
        let versions: i32 = db.query_one("SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND t.tgname = 'wartaq_edit_version' AND t.tgenabled IN ('O','A') AND c.relname IN ('students','courses','course_enrollments')", &[]).await?.get(0);
        db.query(
            "SELECT edit_time, wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) FROM public.events LIMIT 0",
            &[],
        )
            .await?;
        db.query("SELECT roster_phone, roster_managed, wartaq_roster_phone(roster_phone) FROM teachers LIMIT 0", &[]).await?;
        db.query("SELECT father_name, public.wartaq_student_identity_conflict(name, first_name, last_name, father_name, birth_year) FROM public.students LIMIT 0", &[]).await?;
        db.query("SELECT personal_phone, father_phone, mother_phone, other_phone, other_phone_label FROM public.students LIMIT 0", &[]).await?;
        db.query(
            "SELECT course_messages.poll, course_message_poll_votes.option_index, course_message_media.byte_length
             FROM public.course_message_rooms, public.course_messages, public.course_message_poll_votes,
             public.course_message_media, public.message_push_subscriptions, public.message_push_deliveries LIMIT 0",
            &[],
        )
        .await?;
        let messaging: bool = db
            .query_one(
                "SELECT to_regprocedure('public.wartaq_message_rooms(text,uuid,text)') IS NOT NULL
             AND to_regprocedure('public.wartaq_direct_message_peers(text,uuid,uuid)') IS NOT NULL
             AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.course_messages'::regclass
                         AND tgname = 'notify_course_message_changed' AND tgenabled IN ('O','A'))
             AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.direct_messages'::regclass
                         AND tgname = 'notify_direct_message_changed' AND tgenabled IN ('O','A'))",
                &[],
            )
            .await?
            .get(0);
        Ok(sync == 6 && versions == 3 && messaging)
    }
    let ok = matches!(check(pool).await, Ok(true));
    (
        if ok {
            StatusCode::OK
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        },
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"ok": ok})),
    )
        .into_response()
}

pub(crate) const CLEANUP_INTERVAL: Duration = Duration::from_secs(3600);

fn retire_idle(pool: &Pool, max_idle: Duration) {
    // Checked-out transactions and the separate LISTEN connection are outside this queue.
    pool.retain(|_, metrics| metrics.last_used() < max_idle);
}

pub(crate) async fn maintain_pool(pool: Pool, max_idle: Duration, trim: bool) {
    loop {
        tokio::time::sleep(Duration::from_secs(15)).await;
        if pool.status().size == 0 {
            continue;
        }
        retire_idle(&pool, max_idle);

        #[cfg(all(target_os = "linux", target_env = "gnu"))]
        if trim {
            let _ = tokio::task::spawn_blocking(|| {
                // SAFETY: malloc_trim is thread-safe and takes only a padding size.
                unsafe { libc::malloc_trim(0) };
            })
            .await;
        }
        #[cfg(not(all(target_os = "linux", target_env = "gnu")))]
        let _ = trim;
    }
}

pub(crate) async fn cleanup(pool: &Pool) {
    let result = async {
        let db = pool.get().await?;
        db.execute(
            "DELETE FROM telegram_conversation_turns WHERE received_at < now() - interval '3 days'",
            &[],
        )
        .await?;
        // Leave time for the last second of a proof's accepted clock window.
        db.execute(
            r#"DELETE FROM neon_auth.verification WHERE starts_with(identifier, 'dpop-proof:')
                   AND "expiresAt" < now() - interval '1 minute'"#,
            &[],
        )
        .await?;
        Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
    }
    .await;
    if result.is_err() {
        eprintln!("Database cleanup failed");
    }
}

pub(crate) async fn maintain(pool: Pool) {
    let mut timer = tokio::time::interval(CLEANUP_INTERVAL);
    loop {
        timer.tick().await;
        cleanup(&pool).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use deadpool_postgres::Object;

    #[tokio::test]
    async fn idle_connections_expire_during_a_transaction_and_reopen() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let api = crate::api::create(
            &url,
            "http://localhost",
            "synthetic idle pool test signing secret".into(),
            None,
        )
        .unwrap();
        let pool = api.pool();
        let mut active = pool.get().await.unwrap();
        let transaction = active.transaction().await.unwrap();
        let first = pool.get().await.unwrap();
        let last = pool.get().await.unwrap();
        let last_id = Object::id(&last);
        drop(first);
        drop(last);
        retire_idle(pool, Duration::from_secs(120));
        assert_eq!(pool.status().available, 2);
        assert_eq!(Object::id(&pool.get().await.unwrap()), last_id);

        retire_idle(pool, Duration::ZERO);
        assert_eq!(pool.status().size, 1);
        transaction.query_one("SELECT 1", &[]).await.unwrap();
        transaction.commit().await.unwrap();
        drop(active);
        retire_idle(pool, Duration::ZERO);
        assert_eq!(pool.status().size, 0);
        pool.get()
            .await
            .unwrap()
            .query_one("SELECT 1", &[])
            .await
            .unwrap();
    }
}
