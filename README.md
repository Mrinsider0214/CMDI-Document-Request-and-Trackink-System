# CMDI Document & Request Tracking System

**Subtitle:** Automated Academic Credential Processing, Multi-Level Clearance Portal, and Real-Time Status Tracking

## Browser-only demo

The Student and Admin/Staff pages run as a local browser demo without Node.js or MySQL. Start VS Code Live Server from the project root and open `http://127.0.0.1:5500/public/student.html` or `http://127.0.0.1:5500/public/admin.html`. The first page load seeds the catalog, accounts, clearances, requests, settings, and audit entries into this browser's `localStorage`.

All demo accounts use `correct horse battery staple`; the account emails are listed in the demo credentials table below. Sign in as `it@cmdi.edu.ph` and use **Reset Demo Data** to restore the seed records. Browser demo data is local to the current browser origin and can be edited through browser developer tools, so this mode is for demonstrations only and is not a security boundary or suitable for real records.

The Node/MySQL setup below is for the included backend development environment. The browser-only portal adapters use local storage and do not send requests to that backend.

## Project structure

```text
.
├── database/
│   ├── schema.sql
│   └── seed.sql
├── public/
│   ├── css/ (base.css, student.css, admin.css)
│   ├── js/
│   │   ├── student/ (api.js, auth.js, dashboard.js, clearance.js, wizard.js, pickup.js, main.js)
│   │   └── admin/ (api.js, auth.js, main.js, workspace-ui.js, workspaces/)
│   ├── student.html
│   └── admin.html
├── src/
│   ├── config/ (constants.js, db.js)
│   ├── middleware/ (JWT, portal/role guards, validation, upload, errors)
│   ├── routes/ (student/admin auth, documents, student, staff, admin)
│   └── services/ (audit, clearance, cutoff, fee, tracking)
├── .env.example
├── package.json
├── server.js
└── README.md
```

## Local setup in VS Code

1. Install Node.js 20 or later and MySQL 8.0.16 or later. MySQL 8.0.16+ enforces the schema's `CHECK` constraints. Open this project folder in VS Code.
2. Start MySQL. In VS Code, open the integrated terminal and select PowerShell or use MySQL Workbench.
3. Create the database and load the catalog and demo accounts. With MySQL Workbench, open and run `database/schema.sql` first, then open and run `database/seed.sql`. The scripts create the `cmdi_tracking` database and seed the demo records.
4. Create a dedicated local database user after the database exists. In a MySQL session with account administration privileges, run:

   ```sql
   CREATE USER 'cmdi_app'@'localhost' IDENTIFIED BY 'choose-a-long-unique-password';
   GRANT SELECT, INSERT, UPDATE, DELETE ON cmdi_tracking.* TO 'cmdi_app'@'localhost';
   ```

   If MySQL reports that the user already exists, update its password or grant the database permissions to that existing user.
5. In the VS Code Explorer, copy `.env.example` to `.env`. Set `DB_USER=cmdi_app`, `DB_PASSWORD` to the password you chose, and confirm `DB_HOST`, `DB_PORT`, and `DB_NAME=cmdi_tracking`. Replace `JWT_SECRET` with a random secret of at least 32 characters. Keep `.env` private.
6. Open the integrated terminal in the project folder and install dependencies with `npm install`. If PowerShell blocks the `npm.ps1` script, use `npm.cmd install`.
7. Start the application with `npm run dev` (or `npm.cmd run dev`). The configured development server defaults to port 3000.
8. Open `http://localhost:3000/student.html` or `http://localhost:3000/admin.html` in a browser.

To load SQL files from a PowerShell terminal instead of Workbench, run `Get-Content -Raw .\database\schema.sql | mysql -u root -p` and then `Get-Content -Raw .\database\seed.sql | mysql -u root -p`.

## Demo credentials — DEMO ONLY

Every seeded account uses the demo-only password `correct horse battery staple`. The database stores its bcrypt hash with cost 12. These credentials and records are for local demonstration only; replace or remove them before using real institutional data.

| Account type | Role / program | Email |
| --- | --- | --- |
| Staff | Guidance Counselor | guidance@cmdi.edu.ph |
| Staff | Librarian | librarian@cmdi.edu.ph |
| Staff | OSAS | osas@cmdi.edu.ph |
| Staff | Research | research@cmdi.edu.ph |
| Staff | Cashier / Finance | cashier@cmdi.edu.ph |
| Staff | Program Head | programhead@cmdi.edu.ph |
| Staff | Registrar | registrar@cmdi.edu.ph |
| Staff | I.T. | it@cmdi.edu.ph |
| Student | SHS · STEM | iris.delacruz@cmdi.edu.ph |
| Student | SHS · ABM | joshua.villanueva@cmdi.edu.ph |
| Student | College · BSIS | katrina.bautista@cmdi.edu.ph |
| Student | College · BSIS | luis.aquino@cmdi.edu.ph |
| Student | College · BSIS | maria.torres@cmdi.edu.ph |

## Implemented assumptions

1. Requests submitted before 8:30 AM on a working day count toward that day's queue.
2. The documentary stamp is charged once per request, not per page.
3. Documents listed with “No fee specified” are treated as ₱0.00 and shown as “No fee specified.”
4. Uploaded files are stored on local disk under `/uploads` with randomized filenames. Only PDF, JPG, and PNG files are accepted, with a 5 MB limit each. Upload references are accessed through authenticated routes.
5. The QR Pass encodes the tracking code and a server-signed verification token.
6. Peak-Season mode changes the displayed TOR turnaround label and Registrar filters. It does not change fees.

## Troubleshooting

- **The app does not start and reports missing database configuration:** Copy `.env.example` to `.env`, then set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`.
- **MySQL reports access denied:** Confirm the username/password, host (`localhost` versus `127.0.0.1`), and grants on `cmdi_tracking.*`. Confirm MySQL is running.
- **A database or table is missing:** Run `database/schema.sql` before `database/seed.sql`. In a disposable development environment, load the scripts into a newly created database if old seed rows conflict.
- **Sign-in or authenticated requests return 401:** Sign in again. Confirm `JWT_SECRET` is unchanged between server restarts and is at least 32 characters.
- **The browser reports a CORS error:** Set `CORS_ORIGIN` to the exact origin serving the pages, including scheme and port, such as `http://localhost:3000`.
- **Uploads fail:** Use a PDF, JPG, or PNG whose content matches its file type; each file must be no larger than 5 MB. Confirm the server can write to the directory configured by `UPLOAD_DIR`.
- **Port 3000 is already in use:** Change `PORT` and update `CORS_ORIGIN` to use the same new port, then restart the server.
- **PowerShell blocks `npm.ps1`:** Use the Windows command shim, for example `npm.cmd install` and `npm.cmd run dev`.

## Manual Test Checklist

- [ ] Wrong-domain email is rejected in the portal UI, by the API with `400 Bad Request`, and by the database `CHECK` constraint.
- [ ] A student account is blocked from staff sign-in and a staff account is blocked from student sign-in; each cross-portal login returns `403 Forbidden`.
- [ ] Client-supplied `role` and `portal_type` fields are ignored during registration; student registration creates `STUDENT_ALUMNI`/`student`, and staff registration always creates `staff`.
- [ ] An invalid staff registration role is rejected with `400 Bad Request`; verify the role list contains exactly the eight permitted roles in the specified order.
- [ ] Cut-off evaluation is correct at 11:59 AM, 12:01 PM, and on a weekend, using Asia/Manila time; requests before 8:30 AM on a working day count toward that day's queue.
- [ ] Fee calculation works for `PER_PAGE`, `PER_SEMESTER`, `PER_COPY`, `FLAT`, and `NONE`; the ₱30 documentary stamp is charged once per qualifying request, and client totals are ignored.
- [ ] TOR and Diploma requests remain blocked until all seven signatories are `CLEARED`, and the Registrar cannot sign off before the other six signatories.
- [ ] A representative claim is rejected unless the signed authorization letter, representative ID, and student ID are all uploaded.
- [ ] Staff can act only on clearance records matching their own signatory role; bulk approval is all-or-nothing for eligible records and reports skipped IDs.
- [ ] Only the I.T. role can update cut-off and Peak-Season TOR settings; the change is written to the audit log.

