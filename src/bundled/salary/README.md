# My Salary

Fork (k2alpha). Design: `docs/designs/fork-ports-1.0.md`, section 13.

- `records.ts`: the sealed records and which one counts.
- `store.ts`: reading, delivery between founders and employees, backup.
- `payroll.ts`: the salary rules. `pay.ts`: who is due, and their slips.
- `pdf.ts`, `documents.ts`: the PDFs.
- `PeoplePage.tsx` (founders), `MySalaryPage.tsx` (employees and interns).

Founders are set at build time (`BUZZ_BUILD_FOUNDERS`); sealing, opening and
the one native confirmation are in `src-tauri/src/k2_people.rs`.
