# Wartaq assistant

Sign in to an active Wartaq account to use the assistant. Open **Messages → Site assistant** on the website or sign in separately in a private Telegram chat. Use English or Arabic. The assistant requires a connection. Keep passwords, sign-in links, phone numbers and private codes out of questions.

Ask in your own words. For the sample course **Sync Course**, try **Attendance for Sync Course on 2026-11-18**. Students can ask **Show my attendance** or **أرني سجل حضوري**.

On the site, select a suggested question to edit it before sending. Press Enter to send on desktop or Shift+Enter to start a new line. On a phone, use the arrow to send. **Jump to latest** returns to the end of a long reply. **Copy answer** copies the original text, including collapsed rows.

## Shared assistant

The site and Telegram call the same Rust `Agent::turn` for questions. It chooses the language, checks private input, resolves follow-ups, selects tools and returns the reply and quality observation together. It receives no channel flag. Navigation help carries both sets of instructions so the site can show page names and Telegram can show commands. Account linking questions explain the Telegram steps on either surface.

The adapters authenticate the caller, load and save conversation state, and render replies. Both use the same tool policy and confirmation checks. A disabled Telegram assistant sends an unavailable notice and excludes private questions from fallback transcripts.

## Send to T3

Only a paired administrator sees **Send to T3** in the website assistant. Open it or type `/fix Keep the attendance date visible when scrolling on a phone` in the composer. This opens an editable draft. Write the problem and expected result in English or Arabic. Leave out names, contact information, private records, links, credentials and logs.

1. Select **Review request**. Check the exact text that the coding agent will receive. You can edit it before queuing. The preview expires after five minutes.
2. Select **Queue request** and keep your site session signed in. Use Refresh to check progress or Cancel while queued. Up to three requests can wait for 24 hours.
3. Keep the paired Windows desktop unlocked with T3 Code open. When the desktop asks, check the text again and approve only a request you recognize. Closing the prompt or letting it time out declines the request.
4. Look for **Wartaqi fix** in T3 Code. **Started** means the thread was created. Review its work and PR there. If a status is uncertain, check T3 before sending another request.

The site sends the brief separately from the chat. The model, saved messages, ratings and Telegram cannot launch work. Fix requests expire from the website after seven days. The desktop thread has its own history. See [desktop pairing and access](t3-fixes.md).

## Saved chats on the website

The site saves conversations to your Wartaq account. Reopen the assistant to continue the most recent active chat. **New chat** opens an empty conversation and leaves earlier chats in history. Unsent drafts are temporary. Earlier versions discarded web conversations when closed, so those chats cannot be recovered. Telegram has its own separate, short-lived context.

- Use **Chat history** to switch conversations. On phones, use the history button to open the list. Search by title or preview.
- In **Messages**, select **Site assistant** to continue the most recent active chat. Use the history or compose icon on that row to choose an earlier chat or start a new one. The **+** button in the Messages header opens the contact picker for eligible staff.
- In **Chat actions**, rename a chat or pin it to the top. **Archive chat** moves it to the archive. Restore it to continue.
- **Delete chat** asks for confirmation. Deleting the conversation removes its messages and saved context. Attendance, grades and other changes already confirmed in Wartaq remain in effect.
- If another device changed the chat, reload before continuing. Only the original review can confirm a pending change. Saved previews and workbook notices are read-only. Request a fresh report to download it again.

## Rate a reply

Select **Helpful answer** or **Unhelpful answer** beside a website answer. Select the same thumb again to remove your rating, or the other thumb to change it. One answer has at most one rating. Ratings are optional. Answers from before this feature, expired ratings and confirmation receipts have no rating controls.

In Telegram, tap **👍** or **👎** below a new assistant answer. Tap the selected button again to clear it. Buttons work for seven days while the original account connection is active. The review counts button presses that change a rating. Telegram’s separate emoji reactions are outside this review.

Administrators can open **Messages → Site assistant → Quality**. The seven-day website summary shows daily volume, flagged turns, helpful and unhelpful ratings, and common problems. A flag is a reason to investigate. For example, a teacher might repeat a successful question to get updated results. The dashboard counts turns and treats unrated answers separately from negative ratings.

The [quality review](assistant-quality.md) checks fixed diagnostic categories and tool names. It receives no chat text, names, tool arguments, student records or approval secrets. Website feedback and diagnostics expire after seven days. Deleting a chat also removes its ratings and diagnostics. This is separate from saving your own conversation history. The shared Telegram agent emits diagnostic categories to service logs. Its messages and follow-up context stay separate from website history.

## Attendance questions

With inference enabled, staff can ask **Show me Layla's attendance** or **بدي حضور ليان**. The assistant looks up the student and their courses first. A single enrollment is enough to show history without specifying a course or date. You can also ask for the whole history, a particular course or a date range. If several students match, answer the clarification with a name or course. A short reply refines the earlier question. The assistant reads the records again before answering.

The student report shows Present, Absent and Excused counts and the percentage present across all recorded sessions. An inferred absence means attendance was taken for that course and the enrolled student had no saved mark. A day without a recorded session does not count as an absence. Dates are newest first. The site shows six recent records and can expand to show up to 40. When a list is shortened, the totals still cover the whole requested period.

Ask **Who has never attended?** or **مين يلي ولا مرة إجوا لسا ع الدورة؟** for the names and count of enrolled students with no recorded presence in the course through today. A student with only excused marks has no recorded presence. If there are no recorded sessions, the assistant says so and leaves the roster out. If the roster is incomplete, it reports that it cannot verify the result.

Ask **Who missed the last session?** or **مين غاب آخر جلسة؟** to use the latest recorded day through today in Damascus. For these two kinds of request, naming a course overrides the course selected earlier in the chat. Without a selection the assistant prefers the only open course, or asks you to choose when several match. It checks access and rereads records each time.

Ask **Who attended yesterday?** or **مين غاب مبارح؟**. Relative dates use Damascus time. If you have several courses and don’t name one, the assistant checks which had attendance on that date. It answers directly for one match, lists the matches if several qualify, and tells you if none had attendance. Closed courses count on dates with attendance. You can still name any accessible course or ask about unmarked students on a day without records.

If the assistant asks which course, answer with the name or a unique course number, such as **in course 6**. The assistant uses the date and attendance filter from that conversation and reads the current records. Ask **What about 2026-11-19?** to change the date for the selected course.

You can correct a date conversationally, for example **Sorry, I meant Friday** or **عفواً، قصدي الجمعة**. A weekday alone means its most recent occurrence including today. **قبل مبارح** means two days ago. You can mix languages, for example **ورجيني حضور يوم Nov 18**. Month and day without a year use the current Damascus year. Conflicting dates need clarification. These shortcuts apply to lookups. Changes still need an unambiguous date and your separate confirmation.

Ask for an **inline HTML report** to see a formatted answer on the site. Use **Open full report** for a larger view. The site saves the report with the answer. Reopening it shows that snapshot. Ask again for current data. **Copy answer** and Telegram use the plain-text version. Reports can include tables, progress bars and expandable sections. They cannot run scripts, apply custom styles or load external resources.

With inference enabled, the model can choose how to investigate a question, including a request for a single session. Built-in lookups such as **List courses** and supported session questions remain available when inference is disabled or the provider is unavailable. A service-limit notice means the provider declined the request. Rephrasing it will not restore capacity.

Session attendance replies show up to eight rows at first. A full table counts the records returned in the reply. Asking for a specific status such as **Who was present?** counts every matching student in the session, even when the list is shortened. Expand the list to see the rest of the returned rows. If the reply says more records are available, open **Attendance** for the full session. An unmarked student has no recorded status.

To propose a change, try **Mark Sync Student excused in Sync Course on 2026-11-18**. Check the name, course, date and mark. Confirm once or cancel. If the result is uncertain, check the actual record before requesting another change. A follow-up question or a message saying “yes” cannot approve an operation.

## Google Sheets attendance

### Automatic updates

Enable `WARTAQ_SHEETS_AUTO_SYNC=true` on the Railway web service after checking the [configured course and worksheet](#enable-google-sheets). Leave it unset for manual updates only. The web server checks saved attendance in the background without a chat session, model call or button. Offline marks become eligible once they reach the server.

The server checks missing Present boxes across recorded dates for active enrollments. Keep names and date headers unique and add new rows and date columns in the worksheet as needed. The same matching rules and exceptions described below apply. Clearing a box in Sheets while the app still says Present can cause it to be checked again. To undo a mistaken Present mark, correct it in the app first and then clear the box in Sheets. Sheet edits never change app records.

### Manual comparison and updates

Administrators can ask **Compare all attendance for Sync Course with Google Sheets** or **قارن حضور الدورة مع الشيت**. To review a proposed update, ask **Sync Sync Course attendance with Google Sheets** or **زامن حضور الدورة مع الشيت**. Include a date, an inclusive ISO date range, or ask for all recorded dates through today in Damascus. Check the workbook, tab, dates and counts before confirming. The same skill runs on the site and in Telegram when the service has inference and a configured worksheet.

The comparison matches unique full names and live dates. It proposes checking plain unchecked boxes for saved Present marks. It counts Absent and Excused separately, preserves existing checks, and skips unmarked rows, ambiguous matches, formulas, protected cells and configured exceptions. The server checks for changes to the reviewed inputs before sending a sparse batch. It then reads the affected boxes and reports the verified count. If the result is uncertain or the plan is stale, check the sheet and request a new comparison.

The Sheets API supports values-only updates and readback. It does not expose a conditional write for this batch, so avoid simultaneous edits to the managed tab during confirmation. The assistant does not retry an uncertain batch automatically. [Google Sheets API update cells](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request#UpdateCellsRequest)

## What the model can do

Both Rust services use the same `wartaq-agent` library. The library handles language selection, tool selection and validation, bounded follow-ups, attendance planning, proposal review and outcome checks. Each service supplies a trusted Wartaq dispatcher and stores its own approval records.

- The assistant can request named Wartaq functions only. The server intersects an explicit list with the current account's MCP catalog and validates the arguments. There is no shell, code interpreter, command runner, file browser, URL fetcher, general SQL interface or model-selected MCP server. The model cannot add tools, delegate or supply credentials. Server-side HTTP clients communicate with configured services. Each service enforces this capability boundary inside its own process.
- On the website, `POST /api/assistant` accepts a question or a decision. The separate `POST /api/assistant/chats` endpoint manages saved chats. A signed HttpOnly session identifies the caller. The origin and expected account must match. The adapter dispatches through the same Rust operations as [Wartaq MCP](mcp.md). Browser cookies do not authorize the public MCP endpoint. A chat ID grants no access by itself.
- Telegram keeps the existing [sign-in and grant checks](telegram-agent.md). A verified phone login must be tied to a current Wartaq account. A roster-only match still opens **My attendance** from the menu and cannot start a conversation with the assistant. Before sign-in the bot can explain how to connect an account. It sends no questions to the model. Both channels keep authentication, invitations, access changes and password handling outside the model's tools.
- Reads use current authorized data. Results passed to inference are length-limited and field-filtered. The model may see questions, target names and identifiers, course and attendance information, and selected academic details. Treat record text and model replies as untrusted. Workbook bytes go directly to the user. Students receive only their own attendance projection.
- A proposed write is held by the service. Only a separate confirmation bound to that conversation and identity may dispatch it. The model never receives an approval tool. The service rechecks permissions, consumes the approval once and never automatically retries an uncertain write. Attendance uses the current event identity to detect changes.

## Configuration and recovery

Configure the web and Telegram services independently using private Railway variables. Keep `TELEGRAM_LANGGRAPH_ENABLED=1` for the Telegram agent. The historical flag selects the Rust implementation.

| Provider     | Configuration                                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI       | Set `WARTAQ_AGENT_PROVIDER=openai` and `OPENAI_API_KEY` privately. The default `WARTAQ_OPENAI_MODEL` is `gpt-6-luna`. The client calls the fixed OpenAI Responses endpoint with storage disabled and only application function definitions. |
| No inference | Leave `WARTAQ_AGENT_PROVIDER` unset or set it to `none` for built-in help and supported exact attendance and lookup requests.                                                                                                               |

Selecting OpenAI sends questions and selected results to a paid external service. Review [API data controls](https://developers.openai.com/api/docs/guides/your-data) and [guidance for minors](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance) first. Disabling response storage does not provide Zero Data Retention. Disable inference unless the project has the required controls for the records it will process. Never put provider keys in Vite variables, prompts, URLs or browser storage.

### Enable Google Sheets

Set the following private variables on each Rust service that should support Sheets. Enable the Google Sheets API for the service account's project and share the workbook with the service account as an editor. Keep the account key out of source, deployment logs and chat. [Google service account authorization](https://developers.google.com/identity/protocols/oauth2/service-account)

- `WARTAQ_SHEETS_SERVICE_ACCOUNT_JSON` holds the Google service account key JSON. The service exchanges a short-lived signed assertion for a Sheets-scoped access token.
- `WARTAQ_SHEETS_TARGET` is a private JSON object. Set `spreadsheetId` to the workbook ID, `sheetId` to its numeric tab ID and `courseId` to the Wartaq course UUID. Set `headerRow` and `nameColumns` to one-based positions. For separate first and family names in columns A and B, use `"nameColumns":[1,2]`. For a single full name in column A, use `"nameColumns":[1]`.
- Provide `exceptions` as an array of objects with a full `name` and ISO `date` for approved exceptions, or an empty array after checking for exceptions. A review tab can also be allowlisted by adding `reviewSheetId`. In that tab, use columns A and B with literal headers `name` and `date` and one protected name/date pair per row. The assistant rereads that tab and never edits it. Include any approved exceptions from other review layouts in the private configuration.

The destination accepts ISO text dates or literal Sheets dates and plain Boolean checkboxes. The configured grids must fit within 2,000 rows and 200 columns. Source results are complete within limits of 1,000 enrolled students, 200 dates and 40,000 matrix entries. For a preview with more than 1,000 changes, request a shorter date range. Inference receives the course and workbook labels, dates and coverage counts. Row-level names, marks, worksheet content and credentials stay outside the model conversation. The bundled [skill](../rust-agent/src/skills/wartaq-attendance-sheets.md) coordinates the general read, compare and approval operations.

### Choose the model and review usage

Administrators can open **Assistant settings** in Settings or inside **Assistant quality**. Select the current model to open the picker. Search for **Sol**, choose **GPT-6.2 Sol**, set reasoning to **Low** and mode to **Standard**, then choose **Save settings**. The picker stays in English and reads left to right in either site language. The usage chart follows the site language.

To request faster replies on the site and Telegram, turn on **Fast mode** and choose **Save settings**. [OpenAI Fast mode](https://developers.openai.com/api/docs/guides/fast-mode) may cost more. The switch leaves the model, reasoning effort and Pro setting unchanged. It starts off. Switching it off or resetting to the environment default lets the provider use the project's default service tier.

Only a saved change applies to new OpenAI turns on the website and the shared Telegram assistant. An in-progress turn keeps its original model. Resetting removes the override so each service uses its environment configuration. A stale save requires a reload. Only the server can enable an inference provider or supply a key.

The picker lists supported configurations of Luna, Terra, Sol and Astra. Access, available credits and limits depend on the configured project. [Reasoning effort and mode](https://developers.openai.com/api/docs/guides/reasoning) are separate choices. Higher effort and Pro can increase cost and latency, and difficult requests may reach the assistant's time or output limits. Saving a setting does not test the key or change billing. A change of model cannot replenish an exhausted balance.

Usage covers the last seven Damascus calendar dates, starting with deployment of [migration 037](../neon/037-assistant-model.sql) and the corresponding services. Each OpenAI call counts separately, so a tool-assisted turn can involve several requests. A request without provider usage figures contributes to attempts only. Reasoning tokens are already part of output tokens. Built-in answers make no OpenAI requests. The totals are best effort and can miss interrupted calls or unavailable reporting. These daily counts are independent of saved chats and contain no user or conversation identifiers. They exclude other apps using the same key. For organization-wide usage, use the [OpenAI usage dashboard](https://platform.openai.com/usage). The [organization usage API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/completions/) requires separate administrative access. Keep administrative credentials out of the app.

### Operation and rollback

Apply [migration 035](../neon/035-assistant-chats.sql) as described in [Railway setup](railway-setup.md). The web service stores messages and limited follow-up context in PostgreSQL. History is scoped to the current account, role and permissions. A teacher must still have access to the roster covered by the chat. Each account can have up to 128 accessible chats including archived chats. Each transcript has a 1 MiB limit with space reserved for the next turn. Start a new chat when a transcript fills up. Delete a chat to free a slot when the account reaches its limit.

Web approvals remain in server memory for up to two minutes and expire on restart. Keep one web replica for approval continuity. If a proposal expires or its server is replaced, review the record and ask again. To disable external inference, select `none` on both services. Keep the Telegram storage volume, saved chat table and existing authentication settings when rolling back.

See the [verification map](../.agents/skills/verify-halaqa/features/assistant.md) for synthetic and deployment checks.
