# Course messaging

- Open Messages as a student, teacher and administrator. Check group membership, Unassigned, course announcements, direct room links and closed-course history. Verify English and Arabic on desktop and a narrow phone layout.
- In separate signed-in contexts, send a chat message and confirm it appears without a reload. Exercise missed responses and reconnect catch-up, load earlier messages, and verify ordering and duplicate suppression. Move or withdraw an enrollment while a room is open and verify the old chat clears.
- Enable notifications from the inbox, confirm the permission request is triggered by the user, and check opt-out. Exercise the service worker notification and click target. Provider delivery and a Home Screen app on physical iOS require a separate check. Use synthetic accounts and no traces.
- Run `e2e/messaging.spec.ts` on both projects and `tests/course-messaging-integration.test.ts` with `TEST_RUST_WEB_BINARY` and disposable `TEST_RAILWAY_DATABASE_URL`. The latter runs two native web instances and exercises PostgreSQL ordering, cross-instance delivery, authorization, retries and push registration.
