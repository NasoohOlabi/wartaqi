# Wartaq · وارتق

Wartaq is a bilingual website for Qur’an recitation courses. The public homepage introduces the course and its learning path. The private notebook gives staff a place to record attendance, keep tagged notes, and manage course progress. Students can check their own attendance by course and date.

[Visit the course homepage](https://wartaqi.masjid-albouti.net/) · [Open the notebook](https://wartaqi.masjid-albouti.net/?page=app)

The site works on phones and desktops, with English and right-to-left Arabic layouts. You can install the web app on supported devices. [Installation guide](docs/pwa.md)

[Product scenarios and gap review](docs/product-scenarios.md)

## Who uses the notebook

An administrator sends an invitation. The recipient signs in with their verified phone number and a starter password, then sets their own password. [Account and role guide](docs/roles.md)

| Role              | What you can do                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Administrator** | Invite users, manage the student register and teacher assignments, set up courses and enrollments, enter grades, correct records, and export reports. |
| **Teacher**       | Take attendance, add tagged notes, and update contact and profile details for active students assigned to you.                                        |
| **Student**       | Open **My attendance** to see your own recorded dates, course names, and current attendance marks.                                                    |

## From a class session to follow-up

Open **Attendance**, choose an open course and date, then tap **Present** for each student who attended. Tap again to clear. Open a student's name to mark **Excused** or add a tagged note. Once anyone has a saved mark, unchecked active members count as **Absent** on that course date. This includes past dates. Dates with no remaining marks do not count.

```mermaid
flowchart TD
    accTitle: Attendance and follow-up
    accDescr: Choose a course and date, record attendance, then use Dashboard for follow-up or Summary for reports.
    A[Choose a course and date] --> B[Mark attendance]
    B --> C[Dashboard]
    B --> D[Summary]
    C --> E[Follow up on absences]
    D --> F[Export a chart]
```

- **Dashboard** flags students with absences across the last six recorded sessions through the selected date. Open a student’s profile to find contact details and attendance history.
- **Summary** totals marks across the course and ranks dates by recorded absences. Export a PNG chart with numbered labels, highlight one student, or include names for the whole class.
- **Courses and grades** let administrators manage enrollment and keep practical and theory scores alongside attendance. Withdrawing a student preserves their recorded course level, marks, and grades. [Course workflow and Excel reports](docs/courses.md)

## How an attendance mark is saved

The React and TypeScript frontend runs as an installable web app. Rust serves the site, notebook API, OAuth and MCP on the same origin. Railway PostgreSQL stores the roster, enrollments, and attendance events.

```mermaid
flowchart TD
    accTitle: How an attendance mark is saved
    accDescr: The browser saves a mark locally, then sends it to the API. An accepted mark reaches the notebook and student portal. A conflicting mark stays available for review.
    A[Mark attendance] --> B[Save in IndexedDB]
    B -->|Online| C[Server checks access]
    C -->|Accepted| D[PostgreSQL saves the event]
    C -->|Conflict| E[Review in My changes]
    D --> F[Staff notebook]
    D --> G[Student portal]
```

Open the notebook online once to save the authorized roster on your device. Attendance and note edits can then queue offline. **Profile → My changes** shows pending changes and lets you resolve conflicts after reconnecting. An administrator’s correction adds a reversal to the history, preserving the original record. [Offline use](docs/pwa.md#offline-and-updates) · [Event and sync design](docs/architecture.md)

## Telegram and MCP

- **Telegram** provides a private chat for checking attendance and using available notebook tools. [Open @WartaqBot](https://t.me/WartaqBot) · [Telegram guide](docs/telegram.md)
- **MCP** lets a compatible client connect over Streamable HTTP with OAuth. The tools available depend on your Wartaq role and the scopes you grant. [MCP setup and tools](docs/mcp.md)

## Run it locally

Start Docker Desktop, then run this in PowerShell. Use Bun 1.3.0 to install dependencies and Node.js 24 with npm 11 for scripts.

```powershell
.\scripts\start-dev.ps1
```

The default site is [http://127.0.0.1:5173](http://127.0.0.1:5173). If that port is taken, choose another loopback port from 1024 through 65535:

```powershell
.\scripts\start-dev.ps1 -Port 5184
```

The script prints the URL it bound and records that port in `.local/wartaq-dev.env`. A later Compose command using that file keeps the same loopback port. Running the script without `-Port` uses 5173 again. Compose starts Vite with hot reload, the Rust server, and a separate PostgreSQL database. The script applies the ordered Railway and application migrations and creates a local administrator when one does not exist. Running it again keeps that database and administrator. Sign-in credentials are in `.local/wartaq-dev-admin.json`. The site is bound to loopback on the chosen port. Postgres is not published on the host.

Restart the web container after Rust changes. Stop the stack when finished to keep the local database and build caches between sessions.

```powershell
docker compose --env-file .local/wartaq-dev.env restart web
docker compose --env-file .local/wartaq-dev.env down
```

`npm run dev` still opens the public shell without this database. Run `npm run verify` for repository checks and `npm run verify:ui` for synthetic browser coverage. [Contributing guide](CONTRIBUTING.md) · [Browser verification](.agents/skills/verify-halaqa/SKILL.md) · [Local auth and database setup](docs/railway-setup.md)

**Status** · v0.1.0 in development. Verified changes deploy from `main` to Railway. [Releases](docs/releases.md) · [Security](SECURITY.md)
