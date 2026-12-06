# Course messages

Open **Messages** from the app navigation. Each available course has an **Announcements** room and one or more teacher-group chats. Students can read announcements for their active enrollments and post to the group assigned on each enrollment. Students without an assigned teacher use **Unassigned**. Teachers can post announcements for courses with an active group of their own. Administrators can post course-wide announcements and use all groups. Closing a course keeps authorized history available and closes the composer.

Open a room to see its latest messages and load earlier messages as needed. Group membership and account access are checked again on every read and send. Changing a course assignment changes the student's available room. Messages stay on the server and require a connection. If a send cannot be confirmed, retry it with the original text to confirm the same message.

Choose **Enable notifications** in Messages to receive Web Push on that browser. Notifications use generic text and open the conversation after sign-in. Each browser needs permission. The server binds each subscription to the session that enabled it. Enable notifications again if the session changed. Safari on iPhone and iPad requires a Home Screen web app and iOS or iPadOS 16.4 or later. [Apple Web Push support](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

## Server and recovery

The native web server stores room history in PostgreSQL. Writes to a room serialize before allocating a sequence so incremental readers cannot miss a slower concurrent commit. The PostgreSQL listener wakes waiting reads on each web instance. Waiters hold no database connection while idle, recheck access on wakeup, and recover missed notifications by reading from their last sequence. The service worker caches the app shell and static assets and keeps conversation data out of its cache.

Web Push sends from a PostgreSQL queue. The worker checks the subscription's live session and room access before delivery. Provider retries are bounded, older alerts may coalesce into one room notification, and expired endpoints are removed. A push alert is a hint to open the server's saved history.

Use the [Railway runbook](railway-setup.md) for migrations and provider configuration. Use private full PostgreSQL backups for message history. The selective notebook transfer covers notebook data and does not include message history, device subscriptions or pending push delivery.
