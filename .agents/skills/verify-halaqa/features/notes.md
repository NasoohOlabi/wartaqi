# Tagged notes

## Sub-features

Student-scoped notes on the student's profile, with Arabic text and optional normalized comma-separated tags.

## How to get to it (user POV)

Open the student's profile from **Students** or **Attendance**. In **Student notes**, choose **Add note**, enter the text and choose **Save note**. A profile opened from a dated attendance session uses that session date. Blank tags use the default attendance tag. The same section shows the student's dated notes. Administrators can review original note events in **Profile → Settings → History & corrections**.

## Driving it with Playwright

The synthetic authenticated notebook scenario opens the profile for ليلى, tests Cancel and focus return on Back, and saves Arabic text and tags independently of attendance. Verify note text stays off Attendance and the Students list. Open student profiles to check isolation, dates, tags and the effect of a correction after reload. The scenario writes `.artifacts/verification/notebook.png`. A separate scenario verifies a legacy Notes bookmark opens Attendance, then checks the date and student on the event saved through the profile, and reads the note after reload. The phone scenario saves and opens a note in Arabic at 320px and checks notebook layouts at 390px and in landscape.

## Gotchas

Notes remain student-scoped across courses. React renders the note as text and the API validates the payload. Tags normalize to lowercase, blank notes are rejected, and corrections hide the effective note while preserving its original History record. Legacy Notes bookmarks open Attendance.
