use tokio_postgres::NoTls;

#[tokio::test]
async fn roster_numbers_preserve_identity_across_cross_role_conflicts() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut client, connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    let connection = tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    tx.batch_execute(
        r#"DO $$
        DECLARE
          learner uuid := gen_random_uuid();
          teacher uuid := gen_random_uuid();
          legacy_student uuid := gen_random_uuid();
          course uuid := gen_random_uuid();
          enrollment uuid := gen_random_uuid();
          teacher_identity uuid := gen_random_uuid();
          learner_identity text;
          learner_phone text := '+155521' || lpad(floor(random() * 100000)::text, 5, '0');
          teacher_phone text := '+155522' || lpad(floor(random() * 100000)::text, 5, '0');
          original_code text := 'wartaq:invitation-link:' || teacher_identity::text;
        BEGIN
          PERFORM pg_advisory_xact_lock(hashtextextended('auth-mutations', 0));
          INSERT INTO students (id, name, whatsapp, active) VALUES
            (learner, 'Synthetic student', learner_phone, false),
            (legacy_student, 'Legacy synthetic student', '+155523' || lpad(floor(random() * 100000)::text, 5, '0'), false);
          PERFORM wartaq_reconcile_roster_accounts('student', ARRAY[legacy_student]);
          IF EXISTS (SELECT FROM app_accounts WHERE student_id = legacy_student)
            THEN RAISE EXCEPTION 'A roster edit without a phone edit provisioned a student'; END IF;
          INSERT INTO teachers (id, name, auth_user_id, access_mode, roster_managed)
            VALUES (teacher, 'Synthetic teacher', teacher_identity::text, 'read_write', true);
          PERFORM wartaq_reconcile_roster_accounts('student', ARRAY[learner], ARRAY[]::text[], ARRAY[learner]);
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher]);

          SELECT auth_user_id INTO STRICT learner_identity FROM app_accounts
            WHERE student_id = learner AND verified_phone = learner_phone;
          IF EXISTS (SELECT FROM neon_auth."user" WHERE id = teacher_identity)
            THEN RAISE EXCEPTION 'Missing teacher phone provisioned an identity'; END IF;

          UPDATE teachers SET roster_phone = learner_phone WHERE id = teacher;
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher]);
          IF EXISTS (SELECT FROM app_accounts WHERE verified_phone = learner_phone)
            OR EXISTS (SELECT FROM neon_auth."user" WHERE id = teacher_identity)
            THEN RAISE EXCEPTION 'Cross-role shared phone allowed sign-in'; END IF;

          UPDATE teachers SET roster_phone = teacher_phone WHERE id = teacher;
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher], ARRAY[learner_phone], ARRAY[teacher]);
          IF NOT EXISTS (SELECT FROM app_accounts WHERE student_id = learner
              AND auth_user_id = learner_identity AND verified_phone = learner_phone)
            OR NOT EXISTS (SELECT FROM app_accounts WHERE teacher_id = teacher
              AND auth_user_id = teacher_identity::text AND verified_phone = teacher_phone)
            THEN RAISE EXCEPTION 'Resolving a shared phone lost or failed to provision an identity'; END IF;

          INSERT INTO courses (id, name) VALUES (course, 'Synthetic course');
          INSERT INTO course_enrollments (id, course_id, student_id, teacher_id)
            VALUES (enrollment, course, learner, teacher);
          UPDATE students SET teacher_id = teacher WHERE id = learner;
          IF NOT EXISTS (SELECT FROM wartaq_message_rooms(learner_identity, course, teacher::text))
            OR NOT EXISTS (SELECT FROM wartaq_message_rooms(teacher_identity::text, course, teacher::text))
            OR NOT EXISTS (SELECT FROM wartaq_direct_message_peers(learner_identity, teacher_identity, NULL))
            THEN RAISE EXCEPTION 'The legacy roster flag blocked messaging'; END IF;

          UPDATE course_enrollments SET active = false WHERE id = enrollment;
          IF EXISTS (SELECT FROM wartaq_message_rooms(learner_identity, course, teacher::text))
            OR EXISTS (SELECT FROM wartaq_message_rooms(teacher_identity::text, course, teacher::text))
            OR NOT EXISTS (SELECT FROM wartaq_direct_message_peers(learner_identity, teacher_identity, NULL))
            THEN RAISE EXCEPTION 'Course withdrawal affected messaging outside the course'; END IF;

          UPDATE app_accounts SET active = false WHERE auth_user_id = learner_identity;
          IF EXISTS (SELECT FROM wartaq_direct_message_peers(learner_identity, teacher_identity, NULL))
            THEN RAISE EXCEPTION 'A withdrawn grant retained direct messaging access'; END IF;

          UPDATE neon_auth.account SET password = 'synthetic-hash-placeholder' WHERE "userId" = teacher_identity;
          INSERT INTO neon_auth.session ("userId", "expiresAt", token)
            VALUES (teacher_identity, now() + interval '1 day', teacher_identity::text);
          INSERT INTO neon_auth.verification (identifier, value, "expiresAt")
            VALUES (original_code, teacher_identity::text || ':binding', now() + interval '1 day');
          UPDATE teachers SET roster_phone = learner_phone WHERE id = teacher;
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher], ARRAY[teacher_phone], ARRAY[teacher]);
          IF EXISTS (SELECT FROM neon_auth.session WHERE "userId" = teacher_identity)
            OR EXISTS (SELECT FROM neon_auth.verification WHERE identifier = original_code)
            THEN RAISE EXCEPTION 'A session or unspent sign-in link survived a username change'; END IF;
          IF NOT EXISTS (SELECT FROM neon_auth.account WHERE "userId" = teacher_identity
              AND password = 'synthetic-hash-placeholder')
            THEN RAISE EXCEPTION 'Changing the username lost the device password'; END IF;
        END
        $$;"#,
    )
    .await
    .unwrap();
    tx.rollback().await.unwrap();
    drop(client);
    connection.await.unwrap().unwrap();
}
