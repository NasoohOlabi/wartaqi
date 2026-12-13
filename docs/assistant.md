# Wartaq assistant

Sign in to an active Wartaq account to use the assistant. Open **Messages → Site assistant** on the website or sign in separately in a private Telegram chat. Use English or Arabic. The assistant requires a connection. Keep passwords, sign-in links, phone numbers and private codes out of questions.

Try a question using an exact course or student name. With the synthetic course **Sync Course**, try **Attendance for Sync Course on 2026-11-18**. Students can ask **Show my attendance** or **أرني سجل حضوري**.

On the site, select a suggested question to edit it before sending. Press Enter to send on desktop or Shift+Enter to start a new line. On a phone, use the arrow to send. **Jump to latest** returns to the end of a long reply. **Copy answer** copies the original text, including collapsed rows.

## Saved chats on the website

The site saves conversations to your Wartaq account. Reopen the assistant to continue the most recent active chat. **New chat** opens an empty conversation and leaves earlier chats in history. Unsent drafts are temporary. Earlier versions discarded web conversations when closed, so those chats cannot be recovered. Telegram has its own separate, short-lived context.

- Use **Chat history** to switch conversations. On phones, use the history button to open the list. Search by title or preview.
- In **Messages**, select **Site assistant** to continue the most recent active chat. Use the history or compose icon on that row to choose an earlier chat or start a new one. The **+** button in the Messages header opens the contact picker for eligible staff.
- In **Chat actions**, rename a chat or pin it to the top. **Archive chat** moves it to the archive. Restore it to continue.
- **Delete chat** asks for confirmation. Deleting the conversation removes its messages and saved context. Attendance, grades and other changes already confirmed in Wartaq remain in effect.
- If another device changed the chat, reload before continuing. Only the original review can confirm a pending change. Saved previews and workbook notices are read-only. Request a fresh report to download it again.

## Rate a reply

Select **Helpful answer** or **Unhelpful answer** beside a website answer. The selected thumbs-up is teal and the selected thumbs-down is red. Select the same thumb again to remove your rating, or the other thumb to change it. One answer has at most one rating. Ratings are optional. Answers from before this feature, expired ratings and confirmation receipts have no rating controls.

Administrators can open **Messages → Site assistant → Quality**. The seven-day website summary shows daily volume, flagged turns, helpful and unhelpful ratings, and common problems. A flag is a reason to investigate. For example, a teacher might repeat a successful question to get updated results. The dashboard counts turns and treats unrated answers separately from negative ratings.

The [quality review](assistant-quality.md) checks fixed diagnostic categories and tool names. It receives no chat text, names, tool arguments, student records or approval secrets. Website feedback and diagnostics expire after seven days. Deleting a chat also removes its ratings and diagnostics. This is separate from saving your own conversation history. The shared Telegram agent emits diagnostic categories to service logs. Its messages and follow-up context stay separate from website history.

## Attendance questions

Ask **Who attended yesterday?** or **مين غاب مبارح؟**. Relative dates use Damascus time. If the assistant asks which course, answer with the name or a unique course number, such as **in course 6**. The assistant uses the date and attendance filter from that conversation and reads the current records. Ask **What about 2026-11-19?** to change the date.

You can correct a date conversationally, for example **Sorry, I meant Friday** or **عفواً، قصدي الجمعة**. A weekday alone means its most recent occurrence including today. **قبل مبارح** means two days ago. You can mix languages, for example **ورجيني حضور يوم Nov 18**. Month and day without a year use the current Damascus year. Conflicting dates need clarification. These shortcuts apply to lookups. Changes still need an unambiguous date and your separate confirmation.

Ask for a small inline HTML attendance report to see a formatted session on the site. Wartaq builds the table from attendance records. The assistant cannot run scripts or execute arbitrary HTML.

Single-session attendance and simple requests like **List courses** use live Wartaq reads without an external model. If the provider reaches a usage limit, the assistant can still answer these requests. A service-limit notice means the provider declined the request. Rephrasing it will not restore capacity.

Session attendance replies show up to eight rows at first. A full table counts the records returned in the reply. Asking for a specific status such as **Who was present?** counts every matching student in the session, even when the list is shortened. Expand the list to see the rest of the returned rows. An unmarked student has no recorded status.

On the website, select **Open full attendance table** in a session reply for an open course. Attendance opens in a new tab with that course and date selected. **Copy answer** includes the link. You can also ask **Give me the link** or **ممكن تعطيني الرابط هلا؟** after a session lookup. If you corrected the date, the follow-up uses the corrected date. Each saved link keeps its original course and date and opens the current records you have permission to see.

To open Attendance without requesting a report, ask **Where is the attendance page?** or **وين صفحة الحضور؟**. You can then give a course number, such as **٦**, to open that course. A page link leaves the date for you to choose. If an older chat no longer has the session details, ask for the course and date again to get a session link.

To propose a change, try **Mark Sync Student excused in Sync Course on 2026-11-18**. Check the name, course, date and mark. Confirm once or cancel. If the result is uncertain, check the actual record before requesting another change. A follow-up question or a message saying “yes” cannot approve an operation.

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
| LM Studio    | Leave `WARTAQ_AGENT_PROVIDER` unset and supply `LM_STUDIO_BASE_URL`, `LM_STUDIO_MODEL` and `LM_STUDIO_API_KEY` as described in [Telegram setup](telegram.md#assistant-setup-and-diagnostics).                                               |
| OpenAI       | Set `WARTAQ_AGENT_PROVIDER=openai` and `OPENAI_API_KEY` privately. The default `WARTAQ_OPENAI_MODEL` is `gpt-6-luna`. The client calls the fixed OpenAI Responses endpoint with storage disabled and only application function definitions. |
| No inference | Set `WARTAQ_AGENT_PROVIDER=none` for built-in help and supported exact attendance and lookup requests.                                                                                                                                      |

Selecting OpenAI sends questions and selected results to a paid external service. Review [API data controls](https://developers.openai.com/api/docs/guides/your-data) and [guidance for minors](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance) first. Disabling response storage does not provide Zero Data Retention. Keep the local provider or disable inference unless the project has the required controls for the records it will process. Never put provider keys in Vite variables, prompts, URLs or browser storage.

### Choose the model and review usage

Administrators can open **Assistant settings** in Settings or inside **Assistant quality**. Select the current model to open the picker. Search for **Sol**, choose **GPT-6.2 Sol**, set reasoning to **Low** and mode to **Standard**, then choose **Save settings**. The picker stays in English and reads left to right in either site language. The usage chart follows the site language.

Only a saved change applies to new OpenAI turns on the website and the shared Telegram assistant. An in-progress turn keeps its original model. Resetting removes the override so each service uses its environment configuration. A stale save requires a reload. Only the server can enable an inference provider or supply a key.

The picker lists supported configurations of Luna, Terra, Sol and Astra. Access, available credits and limits depend on the configured project. [Reasoning effort and mode](https://developers.openai.com/api/docs/guides/reasoning) are separate choices. Higher effort and Pro can increase cost and latency, and difficult requests may reach the assistant's time or output limits. Saving a setting does not test the key or change billing. A change of model cannot replenish an exhausted balance.

Usage covers the last seven Damascus calendar dates, starting with deployment of [migration 037](../neon/037-assistant-model.sql) and the corresponding services. Each OpenAI call counts separately, so a tool-assisted turn can involve several requests. A request without provider usage figures contributes to attempts only. Reasoning tokens are already part of output tokens. Built-in answers make no OpenAI requests. The totals are best effort and can miss interrupted calls or unavailable reporting. These daily counts are independent of saved chats and contain no user or conversation identifiers. They exclude other apps using the same key. For organization-wide usage, use the [OpenAI usage dashboard](https://platform.openai.com/usage). The [organization usage API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/completions/) requires separate administrative access. Keep administrative credentials out of the app.

### Operation and rollback

Apply [migration 035](../neon/035-assistant-chats.sql) as described in [Railway setup](railway-setup.md). The web service stores messages and limited follow-up context in PostgreSQL. History is scoped to the current account, role and permissions. A teacher must still have access to the roster covered by the chat. Each account can have up to 128 accessible chats including archived chats. Each transcript has a 1 MiB limit with space reserved for the next turn. Start a new chat when a transcript fills up. Delete a chat to free a slot when the account reaches its limit.

Web approvals remain in server memory for up to two minutes and expire on restart. Keep one web replica for approval continuity. If a proposal expires or its server is replaced, review the record and ask again. To disable external inference, select `none` on both services. Keep the Telegram storage volume, saved chat table and existing authentication settings when rolling back.

See the [verification map](../.agents/skills/verify-halaqa/features/assistant.md) for synthetic and deployment checks.
