# Messages

Teachers and administrators can open [WhatsApp](whatsapp-operations.md) from Messages to review consent, prepare follow-ups and record outcomes. The Community tools use a separate private worker. Organization conversations require a configured sender. These tools are online only.

Open **Messages** from the app navigation. Each available course has an **Announcements** room and one or more teacher-group chats. Students can read announcements for their active enrollments and post to the group assigned on each enrollment. Students without an assigned teacher use **Unassigned**. Teachers can post announcements for courses with an active group of their own. Administrators can post course-wide announcements and use all groups. Closing a course keeps authorized history available and closes the composer.

In **Messages**, select **Site assistant** to resume your latest private chat. The history icon opens [your saved chats](assistant.md) and the compose icon beside it starts a new assistant chat. These questions stay separate from announcements, course groups and direct messages.

Use **Search conversations** to find course groups, announcements and direct contacts already in your inbox. The search also checks closed courses. Go back from a result to return to the same search. With no filter, active course groups appear above **Direct messages**. Expand **Closed course archive** at the bottom to read past course conversations.

On wide screens, **Conversations** stays beside the open chat so you can switch rooms directly. A private conversation opened from a student profile or the contact picker appears in the sidebar before its first message. On phones, use the chat's return button to leave the room.

Teachers and administrators with write access can select **+** in the **Messages** header and use **Search by name** to find teachers and students. Each result shows the contact's role. Teachers see eligible students on their current roster, and writable administrators see eligible students across the roster. Students can reply in existing conversations from **Direct messages**. Send a message to add the private conversation to both participants' **Direct messages** lists. Access follows both participants' current account permissions.

Active teachers can receive private staff messages while their account setup is pending. An administrator can send the message first, then share a one-time sign-in link from the teacher's account details. Opening the link signs the teacher in so they can open **Direct messages** and reply before setting a password.

Open **Student information** and use the message icon to start a private conversation. It appears for writable administrators and the student's current roster teacher when the student has an eligible account. Once a message is sent, both accounts can reopen the conversation from **Direct messages** and reply. Direct conversations carry text. Each read and send checks both participants' access and the current roster assignment.

Open a room to see the conversation above the composer. Load earlier messages at the top. Course and direct messages show the sender's current profile name when loaded, including messages sent before a name change. If the profile name is unavailable, the message shows the name saved when it was sent. Group membership and account access are checked on each read and send. Changing a course assignment changes the student's available room. If delivery cannot be confirmed, retry with the same draft to recover the original message.

Select the group name or icon in a course chat header to open **Group info**. It shows the group, course, course status, and names and count of students enrolled in that group. The names are loaded when you open the dialog and follow the same access rules as the chat. Close it to return to the same conversation and draft.

Use the attachment menu to share a photo, video, or poll. Polls have 2–12 choices and can accept one or several answers. Eligible readers can vote in open courses, including on announcements, and can change or remove their vote. Counts update in the room. Open the vote details to see participant names available to your account.

Use the microphone to record a voice note. The timer shows how long you have been recording. Stop to preview the note, play it, or move to a point in the recording before sending. The browser asks for microphone access. Photos accept JPEG, PNG, GIF or WebP up to 8 MiB. Videos accept MP4, WebM or MOV up to 24 MiB. Voice notes accept WebM, Ogg or MP4 audio up to 4 MiB. Attachments share a 96 MiB upload allowance per account over 24 hours. Playback depends on the device's support for the recording's codec.

Choose **Enable notifications** in Messages to receive Web Push on that browser. Course notifications show the sender's name and a short preview, which can appear on the lock screen according to device settings. Tap a notification to open the conversation after sign-in. Each browser needs permission. The server binds each subscription to the session that enabled it. Enable notifications again if the session changed. Safari on iPhone and iPad requires a Home Screen web app and iOS or iPadOS 16.4 or later. [Apple Web Push support](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

## Server and recovery

The native web server stores room history in PostgreSQL. Writes to a room serialize before allocating a sequence so incremental readers cannot miss a slower concurrent commit. The PostgreSQL listener wakes waiting reads on each web instance. Waiters hold no database connection while idle, recheck access on wakeup, and recover missed notifications by reading from their last sequence. The service worker caches the app shell and static assets and keeps conversation data out of its cache.

Web Push sends from a PostgreSQL queue. The worker checks the subscription's live session and room access before delivery. Provider retries are bounded, older alerts may coalesce into one room notification, and expired endpoints are removed. A push alert is a hint to open the server's saved history.

With `WARTAQI_SERVERLESS=true`, requests resume due cleanup and check for unfinished push deliveries. A committed course send wakes the push worker immediately. The worker waits for the next eligible retry and stops querying when it runs out of work. Pending retries can keep the service awake until the attempt or expiry limit. After a process interruption, the next request resumes deliveries that are still eligible.

The PostgreSQL listener opens on demand and disconnects after the request grace period when no authenticated workspace socket is connected. Reconnection sends a refresh hint so active views can catch up. Idle pooled connections also close. Open clients, scheduled requests and pending pushes can keep a Railway service awake. The application flag and Railway's Serverless setting are configured separately. [Railway Serverless documentation](https://docs.railway.com/deployments/serverless)

Use the [Railway runbook](railway-setup.md) for migrations and provider configuration. Use private full PostgreSQL backups for message history. The selective notebook transfer covers notebook data and does not include message history, device subscriptions or pending push delivery.

Polls, votes and attachment bytes are part of PostgreSQL message history. The server checks current room access for every attachment request, including video seeking. Plan backup storage for attachments as the room archive grows.

Direct conversations use the same PostgreSQL sequence-based delivery and exact send retries. Full private PostgreSQL backups preserve their history. Web Push subscriptions cover course rooms.
