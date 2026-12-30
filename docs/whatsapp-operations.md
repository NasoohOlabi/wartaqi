# WhatsApp in Wartaqi

Apply [042](../neon/042-student-contact-phones.sql), [043](../neon/043-whatsapp.sql), [044](../neon/044-whatsapp-outreach.sql) and [045](../neon/045-whatsapp-managed.sql) together after 041. See [Railway setup](railway-setup.md). The web service runs manual follow-ups without a linked phone or provider account.

## Staff follow-ups

Open **Messages → WhatsApp** with an active staff session. Search by name or number, select an open course and review the contact before preparing a message. The dashboard shortcut opens saved absences for the selected date. Only effective saved Absent marks qualify. Corrections can remove a student from this list. The student profile shortcut opens a general follow-up.

On the student profile, select **Follow-up message** or its arrow to open the editor. Choose the recipient if prompted and edit the check-in above the permission controls. Drafting does not send anything. An administrator can record how consent was verified, switch on the approved purposes and confirm the recipient. Copying for WhatsApp requires permission for the current purpose. Back returns to the student profile.

Teachers can see their assigned students with active enrollment. Course teachers identify the groups for comparisons and announcements. Assigning a teacher to a course group alone grants no roster access. Students have no WhatsApp workspace.

An administrator confirms each relationship, source, language and permitted purpose. A family number shared by two students requires separate verification for each. Editing a student's phone fields clears that student's permissions. **Stop WhatsApp contact** and **Wrong number** suppress the destination across students. An administrator must verify fresh consent before resuming.

Claim a task, review the draft, copy the text and open WhatsApp. Confirm the recipient on the device before pasting and sending. Record the outcome or set a reminder for tomorrow in Damascus. A handoff interrupted before reporting the result stays uncertain. Check the original conversation before taking further action. Manual history shows the latest task state and 90 days of actions. It excludes personal chat transcripts and draft text. Activity, consent and suppression records persist separately.

Administrators can prepare a generic group announcement or review an individual list with repeated destinations excluded. Drafts and list progress live in the current page. Going offline, signing out or switching accounts closes the private workspace.

## Private Community worker

Use one private Railway service in the **wartaqi** production project. Build from the repository root with `rust-whatsapp/Dockerfile`. Use a persistent volume mounted at `/data` writable by UID 10001, a reference to Wartaqi's private `DATABASE_URL`, and the exact Community title in `COMMUNITY_NAME`. Do not expose a public port. Protect the volume like a linked phone. The worker uses an unofficial linked-device client, which carries a risk of account restrictions. It skips chat history synchronization and automatic presence. It has no chat send command.

1. As an administrator, choose the correct course and open **Settings → WhatsApp → Phone connection**. Use the short-lived phone code or scan the QR from a second screen. Confirm the link on the phone. Keep recording, screenshots and tracing off. Only the operator can read pairing values or issue commands.
2. Refresh membership and match each WhatsApp group to the whole course or a course teacher. In **Messages → WhatsApp → Community**, switch courses to locate the linked course. Compare the roster with group membership. Review shared, missing and hidden numbers before inviting anyone. The reviewed invitation flow blocks groups with hidden members. Settings still allows manual copying of an invitation. Verify consent and membership before sharing it.
3. Use **Assign to student** to find enrolled and unenrolled students and fill an empty phone field. The primary WhatsApp field participates in roster sign-in. Family and personal numbers do not. If enrollment, teacher assignment or Google creation fails after the number saves, check each result separately before retrying.
4. On an uncertain connection, retry the status check. Avoid repeating a pairing or invitation request. To change devices, disconnect and unlink the old device on the phone. Disconnect before switching the link to another course.

The worker serializes jobs with a PostgreSQL advisory lock. Explicit Community reads are at least 60 seconds apart. A membership snapshot stays fresh for 12 hours. Failed jobs wait at least three minutes. The limit excludes library handshakes, session sync and acknowledgements. Never record pairing data, snapshots, invitations or provider payloads in logs.

## Optional Google Contacts

Enable the People API for the intended Google OAuth project. Store the desktop OAuth client JSON as `GOOGLE_CONTACTS_CLIENT_JSON` on Wartaqi's web service only. The local validator is `node scripts/google-contacts-client.mjs`. With a trusted Railway login, run `node scripts/connect-google-contacts.mjs` on the computer where the account owner will consent. On Windows set `RAILWAY_CLI` to the Railway executable if the npm shim cannot be launched. Choose the shared account deliberately. Keep consent URLs and tokens private.

The helper sets `GOOGLE_CONTACTS_EMAIL` and `GOOGLE_CONTACTS_REFRESH_TOKEN`. An administrator must select Google creation for each contact. The server verifies the Google identity and uses the saved student name and phone. Check the target address book if creation is uncertain. To disconnect, remove the refresh token and revoke the Google grant.

## Optional organization channel

Leave private web settings unset until sender eligibility, destination support, guardian verification, retention and costs have been reviewed. The implementation excludes +963 destinations from managed delivery. Manual follow-ups are separate.

- Set `WA_BUSINESS_ID` to the WhatsApp Business Account ID and `WA_SENDER_ID` to the phone number ID. Protect `WA_VERIFY_TOKEN`, `WA_APP_SECRET` and `WA_ACCESS_TOKEN` as secrets. Subscribe to messages at `/api/messages/whatsapp/webhook`. Exclude the verification query and payloads from logs and traces.
- Supply `WA_ELIGIBLE_CONTACTS` as a private JSON array of approved international numbers. Supply `WA_APPROVED_TEMPLATES` as an array of static, parameter-free templates with `name`, `language`, `body` and positive integer `cost_micros`. Keep copy, language and estimated costs synchronized with approved templates. Remove paused templates. Set `WA_DAILY_USD_MICROS` to the rolling 24-hour estimated spend cap in millionths of a US dollar.
- Keep `WA_DISPATCH` unset to pause delivery. Review stale work before enabling one web replica with `WA_DISPATCH=approved`. The dispatcher checks one due recipient every five seconds. Cancel queued batches from the inbox. An unknown submission is never automatically retried. Reconcile with the provider before another attempt.
- Replies require a unique eligible contact and course, an assigned conversation, current general permission and a recent incoming message within 24 hours. Templates also require announcement permission. Administrators review ambiguous contacts. Recognized stop commands suppress delivery. Record other stop requests promptly.
- The inbox shows up to 300 recent messages. The configured web service removes messages and receipts older than 30 days hourly. Arrange equivalent cleanup if the integration is removed. Review backup retention separately.

## Verification and rollback

On a migrated disposable database, run the locked Rust web and worker suites with `TEST_RAILWAY_DATABASE_URL`. Run the [messaging browser checks](../.agents/skills/verify-halaqa/features/messaging.md). The organization tests use a loopback provider and signed synthetic webhooks. Check actual device linking, incoming replies, opt-out and receipts separately with authorized synthetic contacts and recording disabled.

For rollback, pause dispatch, stop the worker, unlink the device on the phone and restore the prior verified web image. Preserve the additive schema and private records. Keep volumes and backups protected. Restoring a selective roster transfer alone cannot restore opt-outs, pairing state or organization history.
