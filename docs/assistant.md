# Wartaq assistant

Sign in to an active Wartaq account to use the assistant. Open **Site assistant** in the signed-in workspace or sign in separately in a private Telegram chat. Use English or Arabic. Each channel uses its own sign-in, short-lived context and approvals. Closing the web dialog starts a fresh conversation next time. The assistant requires a connection. Keep passwords, sign-in links, phone numbers and private codes out of questions.

Try a question using an exact course or student name. With the synthetic course **Sync Course**, try **Attendance for Sync Course on 2026-11-18**. Students can ask **Show my attendance** or **أرني سجل حضوري**.

On the site, select a suggested question to edit it before sending. Press Enter to send on desktop or Shift+Enter to start a new line. On a phone, use the arrow to send. **Jump to latest** returns to the end of a long reply. **Copy answer** copies the original text, including collapsed rows. **New chat** clears the current conversation and draft.

Session attendance replies show up to eight rows at first. The counts cover all records in the reply. Expand the list to see the rest of the returned rows. If the reply says more records are available, open **Attendance** for the full session. An unmarked student has no recorded status.

To propose a change, try **Mark Sync Student excused in Sync Course on 2026-11-18**. Check the name, course, date and mark. Confirm once or cancel. If the result is uncertain, check the actual record before requesting another change. A follow-up question or a message saying “yes” cannot approve an operation.

## What the model can do

Both Rust services use the same `wartaq-agent` library. The library handles language selection, tool selection and validation, bounded follow-ups, attendance planning, proposal review and outcome checks. Each service supplies a trusted Wartaq dispatcher and stores its own approval records.

- The assistant can request named Wartaq functions only. The server intersects an explicit list with the current account's MCP catalog and validates the arguments. There is no shell, code interpreter, command runner, file browser, URL fetcher, general SQL interface or model-selected MCP server. The model cannot add tools, delegate or supply credentials. Server-side HTTP clients communicate with configured services. Each service enforces this capability boundary inside its own process.
- On the website, `POST /api/assistant` accepts a question or a decision. A signed HttpOnly session identifies the caller. The origin and expected account must match. The adapter dispatches through the same Rust operations as [Wartaq MCP](mcp.md). Browser cookies do not authorize the public MCP endpoint. Conversation IDs provide separation within a session and grant no access by themselves.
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

The web process retains bounded conversation state in memory. Idle conversations expire after 15 minutes and approvals after two minutes. Restarting the process discards both. Use one web replica for conversational continuity. If a proposal expires or its server is replaced, review the record and ask again. To disable external inference, select `none` on both services. Keep the Telegram storage volume and existing authentication settings when rolling back. There is no database migration.

See the [verification map](../.agents/skills/verify-halaqa/features/assistant.md) for synthetic and deployment checks.
