# Telegram attendance

Run the production Rust worker tests with `cargo test --locked --manifest-path rust-telegram/Cargo.toml`. Use the synthetic Telegram updates and notebook responses to check the private chat path.

1. Tap **Take attendance**. Check that the bot asks for a course even when only one is available. Send a partial name before choosing. Choose the course and verify that the matches come from that course and the notebook has received zero writes.
2. Use a short Arabic name and an English name with a typo. Select a match and verify the saved **Present** record and confirmation for the selected student, course and date.
3. Verify that **Absent**, **Excused** and **Clear** change that same record and confirm the result. Add another name and verify it uses the selected course and date. **Cancel** exits attendance. Check that a result opened before a newer record was saved cannot overwrite it.

On production, confirm both service health checks and the exact deployed commit. Exercise live Telegram controls with a synthetic account when available. Keep real attendance records out of verification artifacts.
