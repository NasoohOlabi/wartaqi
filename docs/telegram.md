# Wartaq on Telegram

Open [@WartaqBot](https://t.me/WartaqBot) in a private chat and tap **Start**.

New bot replies and report attachments are sent with Telegram content protection off, so you can take screenshots. Older replies may still be protected. Send `/menu` to open a fresh bot message.

The private chat asks for your phone number. Enter it, then tap **Share my phone** to confirm it with Telegram. Syrian mobile numbers can use `09` or `+9639`. Send `/sharephone` to open the sharing button directly. Open the bot keyboard beside the message field if the button is hidden. When your Telegram number matches one active student record, **My attendance** opens without a Wartaq account or an additional verification step. If the number is missing or shared across active student records, ask your teacher to check it in the roster. Approved Teachers and Students can also use their verified Wartaq sign-in number. Teachers open the Teacher menu.

If you have trouble confirming your number or use an Administrator account, send `/linkaccount`. Tap **Link account** to open Wartaq in your browser, sign in and approve the connection. On the confirmation page, choose **Copy code**, then **Open Telegram**. Paste the eight digits into the same private chat and send them within five minutes. Returning to the bot or changing its language keeps the pending link. To discard it, use `/cancel`.

Choose a task from the buttons under the message. Type a reply when a screen asks for a name, date, grade or note. The bot follows Telegram's language on first use. The language button switches between Arabic and English. Use the Telegram menu to reopen the notebook, cancel an action or disconnect.

| From the menu      | What you can do                                                                                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Students           | Search the roster, view or edit a profile, add a tagged note, review history and correct an entry. Administrators can add students.                                                                                                |
| Take attendance    | Choose a course, send a student name and tap a match to save Present. Use Absent, Excused or Clear to change the mark.                                                                                                             |
| Attendance summary | View course totals, six-session follow-up and anonymous attendance charts. Student accounts open their own attendance directly.                                                                                                    |
| Courses            | Browse courses and memberships. Administrators can create, rename, close or reopen courses, set thresholds, enroll students, assign course teachers, record grades and decisions, track handbooks and download five Excel reports. |
| Accounts           | Administrators can search accounts, review access and invite someone after confirming their number. The invitation button opens the private one-time message on Wartaq.                                                            |
| My account         | View or change your display name. The profile button opens the website for photos, phone and password changes. Account access changes and password resets also open Wartaq.                                                        |

Teacher phone sign-in uses the same classroom tools and assignment permissions as [browser linking](mcp.md). Password changes open Wartaq in the browser. Student phone sign-in opens the student's own attendance in Telegram. Offline attendance, chart-image exports and device settings are available in the browser. A message already delivered to Telegram may remain visible after unlinking or withdrawal of access.

## Take attendance by name

1. Tap **Take attendance** and choose the course, even if only one is listed. Today is selected by default. Change the date if you are recording another session.
2. Send a student name and tap the right match. A partial name or a small typo can still match. If you send the name while the course picker is open, the bot searches for it after you choose a course.
3. The bot saves **Present** and confirms the student, course and date. Tap **Absent** or **Excused** to change the mark, **Clear** to remove it, or **Cancel** to leave attendance. Send the next name from the confirmation to keep the same course and date.

Course summaries count unchecked active members as absent on any course date with a saved mark, including past dates. Clearing the final mark removes the date from the totals.

## Ask about Wartaq

Sign in to an active Wartaq account with `/linkaccount` or your verified account phone number. A roster match alone gives access to **My attendance** through the menu only. While signed out, use `/start` for sign-in instructions. Once signed in, type a question in the private chat, such as **How do I take attendance?** or **كيف أسجّل الحضور؟**. For example, ask who was absent from a course on one date and then ask **What about the next day?**

When the bot can make a change, it shows what it will save with **Confirm** and **Cancel**. Review the target, date and values before tapping. If the outcome is uncertain, check the record in `/menu` before trying again. Account security changes and private invitation messages use the existing menus and browser steps. Use `/cancel` to clear the current request or `/menu` to open the notebook.

The [shared Rust assistant](assistant.md) sends questions and selected record details to the configured provider, OpenAI or LM Studio. Telegram keeps short-lived context encrypted and checks the current account's permissions each time it reads or writes a record. Leave passwords, link codes and phone numbers out of questions. Existing sign-in, menus and written help remain available during an inference outage. See the [production agent specification](telegram-agent.md) for tool access and testing details.

## Headless assistant lab

The offline lab exercises the original deterministic routes and fallbacks against made-up Wartaq records. It needs no Telegram account, bot token or database. Run the bilingual examples, ask a new question, or test tool selection against LM Studio on this computer.

```powershell
npm run agent:lab
npm run agent:lab -- --role student 'Show my attendance'
npm run agent:lab -- --role staff --ar 'اعرض الدورات'
npm run agent:lab -- --live
```

The suite checks the answer, the tools called and the intended fallback. `--json` shows the synthetic question, reply and calls for each example. `--live` uses the model at `127.0.0.1:8081` for the marked cases and reports those results separately. It defaults to `prism-ml/bonsai-27b`. Pass `--model MODEL_ID` to try another model loaded in the local server. Use synthetic names and records when testing.

| Ask                                                 | What happens                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------- |
| “How do I sign in?” / «كيف بسجل دخول؟»              | The bot sends the written steps even when inference is offline.  |
| “Show my attendance”                                | A signed-in student sees totals and their latest recorded marks. |
| “Find student Demo Lina”                            | Staff see name matches from the register they can access.        |
| “Show attendance for Demo Recitation on 2026-11-23” | Staff see the session for the exact course and date.             |
| “Mark Demo Lina absent”                             | The bot explains how to save the mark from the attendance menu.  |

The native worker tests cover multi-step reads, fresh follow-ups, exact confirmation, conflicts and replay protection. They supply synthetic Telegram, MCP and inference responses.

```powershell
cargo test --locked --manifest-path rust-telegram/Cargo.toml
```

To compare inference and database writes against the previous TypeScript implementation, start Docker and local LM Studio, then run:

```powershell
powershell -NoProfile -File scripts/verify-telegram-agent-headless.ps1
powershell -NoProfile -File scripts/verify-telegram-agent-headless.ps1 -Question 'Who was absent from Demo Recitation on 2026-11-21?'
```

The comparison uses disposable synthetic data and captures replies to Telegram-shaped updates. It needs no Telegram account, bot token or production database access.

Set `TELEGRAM_LANGGRAPH_ENABLED=1` to use the shared Rust agent. Browser-linked users with an expired token can open `/menu` to refresh it. Set the flag to `0` to return to the original help-only assistant. In that mode, Wartaq Administrators can review retained help exchanges for three days.

## Editing a conversation

Each workflow returns a `Screen` with text, button rows and an optional next action for a typed reply. A button identifies the next route and its arguments. A workflow may return a new screen after a successful write. Telegram receives opaque button handles. The worker stores the route and arguments in its encrypted volume.

```mermaid
stateDiagram-v2
    [*] --> Link: Start in private chat
    Link --> Consent: /linkaccount
    Link --> Share: Type phone or use /sharephone
    Share --> Mine: Match student roster or sign-in phone
    Share --> Home: Confirm verified teacher phone
    Consent --> Code: Sign in and approve on Wartaq
    Code --> Home: Redeem in original chat
    Home --> CoursePicker: Take attendance
    CoursePicker --> NameSearch: Choose course
    NameSearch --> SavedMark: Tap name to save Present
    SavedMark --> SavedMark: Mark Absent or Excused, or clear
    SavedMark --> NameSearch: Send next name
    SavedMark --> Home: Cancel
    Home --> Roster: Students
    Roster --> Profile: Select a name
    Profile --> Tags: Add note
    Tags --> Draft: Enter tags
    Draft --> Profile: Save note and return
    Home --> Courses: Courses
    Courses --> Grade: Select course and member
    Grade --> Confirm: Enter score
    Confirm --> Grade: Save and return
    Home --> Mine: Student selects My attendance
    Home --> Link: Unlink and start again
```

| To change                                           | Edit                                   |
| --------------------------------------------------- | -------------------------------------- |
| Menus, attendance, notes or corrections             | `rust-telegram/src/screens.rs`         |
| Courses, memberships, grades or Excel files         | `rust-telegram/src/screens/courses.rs` |
| Invitations, roster edits or account management     | `rust-telegram/src/screens/admin.rs`   |
| Button delivery, commands or callback page          | `rust-telegram/src/worker.rs`          |
| Browser linking, credential refresh or phone grants | `rust-telegram/src/auth.rs`            |
| Assistant tools and decisions                       | `rust-agent/src/`                      |
| Telegram grants, context and approval receipts      | `rust-telegram/src/agent.rs`           |

Register new destinations in the native screen dispatcher. Check the caller's available MCP tools before an action, and verify the real button or prompt through its side effect. Stored buttons from an older release can survive for fifteen minutes. Removed destinations expire.

## Railway worker

`telegram/Dockerfile` builds the Rust worker, which opens the existing encrypted SQLite state. Use the repository root as the build context, `main` as the source branch, Wait for CI and one replica. Attach a writable volume at `/data`. The public domain accepts the OAuth redirect at `/callback`. With `TELEGRAM_WEBHOOK_SECRET` unset, keep the service always on for long polling. In that mode, `/health` returns 200 after successful polling and 503 after a provider or local polling-state failure or when shutdown starts. The worker waits for Telegram's `retry_after` when supplied and otherwise waits three seconds after a poll returns an error. Both modes wait up to two seconds for a Telegram callback acknowledgement before continuing with the button action.

The worker journals the active update before handling it and records completion afterward. See [update recovery](telegram-polling.md) for retry behavior and uncertain actions.

On SIGTERM or interrupt, the worker stops claiming updates and allows up to 20 seconds for the current dispatch and active OAuth requests to finish. Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=25` on the Telegram service to give the worker that window before Railway forces it to stop. A hard kill or an expired window can still interrupt a claimed update. Detached assistant tasks can stop when the worker exits. [Railway deployment teardown](https://docs.railway.com/deployments/deployment-teardown)

| Worker variable           | Value                                                  |
| ------------------------- | ------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`      | BotFather token, supplied privately                    |
| `TELEGRAM_STORAGE_KEY`    | Base64-encoded 32 random bytes, supplied privately     |
| `TELEGRAM_WORKER_SECRET`  | A separate random secret shared with the Wartaq server |
| `TELEGRAM_WEBHOOK_SECRET` | Optional, a separate base64url-encoded random secret   |
| `TELEGRAM_DB_PATH`        | `/data/bot.sqlite`                                     |
| `WARTAQI_ORIGIN`          | `https://wartaqi.masjid-albouti.net`                   |
| `TELEGRAM_PUBLIC_ORIGIN`  | `https://wartaq-telegram-production.up.railway.app`    |
| `PORT`                    | `3000`                                                 |

Use canonical HTTPS origins without a trailing slash. The worker needs no application database URL or website signing secret. It registers an OAuth client, uses PKCE, and binds each login to the initiating chat and a browser-issued code. SQLite encrypts stored values with AES-256-GCM. Back up the volume and storage key privately as a pair. Losing either requires users to reconnect.

Set `TELEGRAM_WORKER_SECRET` on the `wartaqi` service and reference it from `wartaq-telegram` to enable phone sign-in. Use at least 32 random bytes encoded as base64url. Telegram phone sessions expire after 30 days.

The worker claims each Telegram update before handling it. After an interruption or uncertain write, reopen the record to check its state. Buttons expire after fifteen minutes and are tied to their user, private chat and message. The bot edits the open message as you navigate. `/unlink` clears local access and requests provider revocation.

To restore the Telegram command menu and both public descriptions, run `node --import tsx scripts/configure-telegram.ts` with the bot token in the private environment. Use a separate bot identity for local long polling. Run `npm run verify:release` and build the worker with `docker build -f telegram/Dockerfile .`. A migrated disposable `TEST_RAILWAY_DATABASE_URL` enables the actual OAuth, role-switching and roster-write test.

### Enable webhook delivery and Railway Serverless

1. Deploy a webhook-capable worker in polling mode first so it records completion receipts before the switch. Keep one replica, the existing volume and its storage key. Set `TELEGRAM_WEBHOOK_SECRET` on the worker to 32 random bytes encoded as unpadded base64url. Deploy and check `/health`. An empty or invalid secret fails startup. In webhook mode, readiness is local and does not depend on Telegram registration or polling.
2. From a private operator environment, call Telegram's `setWebhook` using the bot token. Use the worker's public HTTPS origin plus `/telegram/webhook` as `url`, the same secret as `secret_token`, `max_connections: 1`, `allowed_updates: ["message", "callback_query"]` and `drop_pending_updates: false`. Use a private client that keeps the token and request fields out of shell history and request logs. Check `getWebhookInfo` for the expected URL and monitor pending updates and delivery errors. The worker only serves the endpoint. [Telegram Bot API](https://core.telegram.org/bots/api#setwebhook)
3. Verify a private test bot message, button press and browser link. Enable Serverless on the Railway worker and redeploy to apply it. After an idle interval, send another test message and verify delivery after wakeup. A cold start can delay delivery or produce a 502, which Telegram can retry. Health requests can also wake the worker. [Railway Serverless](https://docs.railway.com/deployments/serverless)

To return to polling, disable Serverless and call Telegram's `deleteWebhook` with `drop_pending_updates: false`. Remove `TELEGRAM_WEBHOOK_SECRET` and redeploy with the same volume and key. Confirm `getWebhookInfo` has an empty URL, then check `/health` and a private test message. Allow a brief delivery pause during either switch.

### Assistant setup and diagnostics

See [shared provider settings](assistant.md#configuration-and-recovery) for OpenAI and the no-inference mode. For LM Studio, configure `LM_STUDIO_BASE_URL` with the inference tunnel's HTTPS URL ending in `/v1`, `LM_STUDIO_MODEL` with `prism-ml/bonsai-27b`, and `LM_STUDIO_API_KEY` with the proxy bearer token. Set them on `wartaq-telegram` in `production`. Pass the token through Railway's private variable input. The Windows host must be online with LM Studio and the tunnel running for this provider. The original help-only mode also requires a signed-in account. Its smoke probe uses the LM Studio settings independently of the shared agent.

Administrators open **Settings → Telegram** on the website to browse recent conversations. Select a conversation to read its questions, replies and delivery status. The worker groups exchanges under an opaque identifier that it derives from the private chat. It stores the assistant exchange with backend trace metadata and masks recognizable contact details, URLs and credential values. Commands, forwarded messages, contact sharing, sign-in replies and notebook prompt replies are excluded. Exchange capture is best effort and the Telegram reply is sent first. The web service hides exchanges after three days and removes expired rows hourly. Selective notebook transfers omit them. Full infrastructure backups follow the provider's retention lifecycle.

The worker records inference and delivery metadata in [Railway deployment logs](https://docs.railway.com/observability/logs). Use a trace value from the logs or an authorized backend diagnostic response to correlate events.

```powershell
railway logs --service wartaq-telegram --environment production --since 24h --filter '@trace:REFERENCE'
```

Read the inference outcome and delivery outcome together. The events record the prompt version, configured model, timing, provider status and token usage when available. A transcript write failure is logged under the same trace. Railway logs contain metadata only. To reproduce an issue, use a synthetic question that describes the same workflow.

In polling mode, the worker probes configured help inference at startup when the agent is disabled. Webhook mode skips this probe to avoid inference charges on cold starts. Worker health is available independently at `/health`. To run the same probe on a local candidate, start `wartaq-telegram --assistant-smoke` with the local inference configuration. The probe makes no Telegram calls and exits with a failure status if it cannot get a usable answer.

To roll back a bot release, redeploy the previous successful worker image or take only the bot service offline. Keep its volume. Changes users already saved through Wartaq follow the website's normal correction and management workflows.
