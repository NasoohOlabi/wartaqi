# Application roles

Open your one-time sign-in link on the device you want to use. It opens your workspace immediately. To sign in on another device or after signing out, create a password in **Profile settings**, then use your phone number and password. Syrian mobile numbers can start with `09` or `+9639`. Better Auth establishes identity, and `app_accounts` grants a server-owned role. Each request checks the account's active state and expiry.

### Profile photos

In **Profile settings**, choose a photo, take one with the camera or edit the current picture. Move the frame with a pointer, touch or the arrow keys and adjust the zoom. **Cancel** discards the crop. **Apply** previews it on the profile. **Save changes** publishes the new photo.

### Roster accounts

Saving a Student or active Teacher with a usable, unshared phone number provisions an account linked to that roster record. A missing, unusable or shared number leaves the record in the roster without a working sign-in. Existing eligible students are provisioned during migration. The existing sign-in number stays in place if it differs from the roster contact until an administrator edits the phone.

For an existing person, open **Settings → Students** or **Settings → Teachers**, edit the person and expand **Account access**. If there is no linked account, confirm the phone number with the account holder before creating one here. Creating the account also saves this number as the student's primary WhatsApp number or the teacher's roster phone. Use **Settings → Create accounts** for new people.

Administrators can still find pending approvals, administrators, unlinked accounts and disabled or expired access under **Accounts**. Opening a linked account takes you to the person's editor with **Account access** expanded.

Under **Account access**, choose **Create sign-in link** and copy it to send privately. It signs in once and expires after seven days if unused. Generating a new link replaces the previous link. A password is optional on the signed-in device.

For a teacher, you can [choose a default course](teacher-course-invitations.md) before copying the link. It opens an available course in the recipient's browser without changing their permissions or assignments.

Only administrators can change a roster phone. The new eligible number takes effect immediately on the same account. Changing or withdrawing the sign-in number ends existing sessions and invalidates outstanding links. Attendance and assignments keep the same roster record.

### Switch between signed-in accounts

Open **Profile → Sign in to another account** and enter that account's phone number and password. Cancel returns to the current workspace. An invitation or reset link opens the same phone sign-in form when another account is already signed in.

Open **Profile** again and select a saved name to switch back. Each name includes the sign-in phone number. **Current account** marks the identity in use. This browser can keep up to five signed-in accounts. Switching opens the selected account's default workspace and updates other open app tabs. **Sign out** removes the current account. Other valid accounts remain available on the sign-in screen.

### Send a legacy invitation

For an Administrator invitation, open **Settings → Accounts → Create accounts** and choose Administrator. Enter the recipient's name and phone number. Ask the recipient directly whether the number is theirs, then confirm it before creating the account. The form accepts Syrian mobile numbers beginning with `09` and international numbers with `+` or `00`.

Use **Copy message** and send the message privately to the recipient. The legacy invitation message contains the phone sign-in page, their number and their temporary password. If the browser blocks clipboard access, copy the selected message manually. Leaving the screen clears the message. If the creation response is lost, **Retry safely** uses the same request. Look up the phone number under Accounts if the account was created.

The recipient enters the phone number and temporary password once and lands in their workspace. A small warning links to **Change password** in **Profile settings**. They can keep working and change the password later. Saving a new password clears the warning and keeps their current session. A student invitation creates a fresh, unassigned roster record. To link the account to an existing student, select the correct roster record under **Accounts → Manage**.

| Role          | Access                                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administrator | Full notebook; approve, disable and assign roles; manage students and assignments; reset another credential user's password.                          |
| Teacher       | Read and edit attendance, notebook notes and student information for assigned students. Grades and roster assignments require the Administrator role. |
| Student       | Own effective attendance dates and statuses only; no notes, raw events, peers or staff details.                                                       |

Settings is an explicit destination. The Administrator starts on the notebook dashboard. Choosing Teacher grants the role's standard access, including for accounts with a legacy access mode. A Student account links to one roster student. The server denies administrative endpoints to Teachers and Students and notebook/event endpoints to Students. The acting Administrator cannot change, disable or reset their own account through the browser. Use the private CLI for bootstrap and recovery.

Open **Settings → Accounts → Manage** to update an account. **Save teacher** saves the teacher's name, role and optional access expiry. Other roles use **Save account**. To change a sign-in phone, check the new number directly with the account holder and select **Confirm phone**. A phone change signs the account out of existing sessions. Use the private CLI to change the acting administrator's phone.

To reset another account, verify its sign-in phone and select **Reset password** under **Manage**. The server generates a replacement and signs the recipient out of existing sessions. **Copy message** includes the sign-in link, verified phone number and replacement password. Send the message privately. Closing the box clears the displayed password. The replacement opens the workspace immediately and shows the same optional password-change warning.

Access changes trigger revalidation on connected clients. Disconnected devices enforce the last known expiry and reconcile access when they reconnect. See [Railway setup](railway-setup.md) for provisioning and [architecture](architecture.md) for event semantics.

Administrators open **Settings** from the main navigation or the profile menu. In **Course management**, choose a course to open **Manage groups**, **Manage students**, **Grades** or **Edit course** directly. Changing the selection here leaves the saved notebook default alone. **Quick access** opens the forms to add a student, create accounts or create a course.

Use **Search settings** to find actions or browse the directory for **Students**, **Accounts**, **Courses**, **History & corrections** and **Telegram**. The search covers labels, descriptions and related terms such as enrollment. It searches available actions only. The Settings address (`view=settings&settingsSection=hub`) keeps the search and selected course so Back can restore them. The filter clears when opening a destination.

Saved `view=settings` and `view=administration` links still open Accounts. Existing student register and account detail links also work. Accounts lists other identities as compact rows. Open **Manage** to edit a role, access or password. The directory omits the acting Administrator and shows **No other accounts.** when there are no other identities. Server-side self-protection still applies.

Administrators open **History & corrections** from **Profile → Settings**. The course picker includes closed courses and **Previous / no course** for unscoped records. Search can find former members' historical records. Opening a course name and choosing **History** opens the same screen scoped to that course. Saved `tab=history` URLs open the new screen for Administrators. Teachers keep the attendance history on their assigned student profiles, and Students keep their own attendance portal.

Decision-author links open Settings with the selected `account` query value. Other accounts open their existing management controls. The acting administrator's own account shows their current profile name and email in a read-only view. Direct reload retains the selected destination, and an unknown account shows an unavailable message. The ordinary Accounts directory continues to omit the acting administrator.

Dashboard **Add student** opens a separate student destination that never renders account management, including after saving or canceling. Entry and reload without an explicit Settings link open the notebook dashboard.

The Administrator student table is hidden while the new-student form is open. Saving or canceling a standalone registration shows the table again. The table has separate **First name**, **Last name**, **Level** and **Actions** columns. First and last names are saved independently; a last name may be blank. The combined name remains available to the notebook and existing history through the same student ID. Legacy full names are shown intact in First name with Last name blank until explicitly edited; no automatic name splitting occurs. Level displays the existing roster group value. On phones and compact screens, each record uses separate labelled fields in a vertical layout with Edit directly available and no horizontal scrolling.

My attendance opens with the latest recorded dates first. When today has no mark, the portal says so. The student portal keeps the student's name and explicitly labelled roster level in separate fields. That roster level does not describe every course. Account-link selectors contain names only. Student snapshot history likewise separates name and level while preserving the underlying event and its raw record details.
