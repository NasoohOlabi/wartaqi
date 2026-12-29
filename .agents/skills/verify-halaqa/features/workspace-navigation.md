# Workspace navigation and updates

Open a direct link to Settings → Students with a non-default course. Reload and verify the icon-only Back control returns to Settings with the course intact. Switch to Students using the main navigation. Browser Back should reach Dashboard, then the page visited before the workspace. Repeat in English and Arabic on desktop and a phone.

Open Attendance with a course other than the saved default. Visit Messages and return by using the Attendance tab. The URL and notebook still reflect the explicitly selected course. Count notebook requests to verify the existing replica stayed mounted.

Reopen Messages and select Students. Check that the student search appears without replacing the navigation with the full workspace loader, even for one frame. A teacher with the notebook already loaded should make no additional notebook request.

The worker can prepare a new build while someone is working. Adopting it requires a different, reloadable section reached by the main navigation. The destination keeps its course and follows the same Back path as ordinary navigation. Preserve the running document for active conversations, open forms and dialogs, offline work, and unresolved saves. Filters, course selection and edits within a page stay in the current document. Exercise ready and downloading builds with the two-revision deployment fixture.

For changes to stored edits, sync or worker updates, exercise the lost-receipt case in `e2e/deployment-sync.spec.ts`. Check the grant, original operation and single saved mark after the update. The [sync verification matrix](../../../../docs/sync-verification.md) describes how to run it with two distinct builds.

For changes to authenticated browser requests, repeat the offline teacher-to-student handoff with `playwright.sync.config.ts` and a disposable database. Check WebKit as well as Chromium and Firefox. The first queued write must carry the app origin without exposing the page URL and must produce one saved mark.

For a transient notebook request failure, leave the toast focused and verify it closes after four seconds. Keep retry and review controls available for pending changes and invalid or unavailable notebook data. Test course and grade save confirmations in light and dark themes. Check that long course names wrap within desktop roster rows and remain accessible via the expandable list on a phone.
