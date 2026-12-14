# Enroll from attendance

On an open course’s Attendance page, a connected administrator can search for an active roster student. **Not enrolled** lists matching students who do not currently belong to the selected course. **Enroll and mark Present** saves their membership and the selected date’s mark together. For a date other than today, first confirm the date.

The action creates a membership with the student's current roster level or reactivates the existing membership. A reactivation retains the membership ID, course level, teacher assignment, grades, notes, and earlier marks. A stale change, ineligible student, or closed course returns a conflict and rolls back both effects. The app refreshes the list so the administrator can review the latest state.

If delivery is uncertain, use the same action again in the open workspace. The retry keeps its attendance event ID and edit time. An acknowledged retry returns success without adding another mark or reapplying membership. The action requires a live administrator session and never enters the offline queue.
