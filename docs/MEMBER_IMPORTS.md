# Fitnexis member migration

## Operator guide

Start at **All members → Bulk Import Members** or **Overview → Set up your member directory**. Public gym registration creates a pending gym. Import becomes available after approval and staff authentication. The setup panel also offers manual registration or dismissal for the session.

1. Export a UTF-8 CSV with a single header row. Use comma or semicolon separators. Remove example rows. Do not upload credentials, banking information, balances, attendance, biometrics or medical information. Use a non-sensitive filename.
2. Map first name, last name, phone and email. Check the suggested fields and ignore unrelated data. Phone numbers may use South African local or international format. Dates accept YYYY-MM-DD. Select DD/MM/YYYY or MM/DD/YYYY explicitly for slash dates.
3. Map each source plan to an active plan, configure a new plan with an explicit price and interval, leave members without a plan or exclude the group. Membership start is required for assignments. Pick an authorised home branch where branches exist. Branch creation and extra branch access are outside this workflow.
4. Review errors, warnings and the projected active count. Search and edit individual records. Record 2 denotes the first data row after the header, ignoring empty lines. Each edit goes back through server validation. An expired status needs a past end date. Missing status defaults to active. Missing joining date falls back to membership start or the current South African calendar date. Supply original dates for accurate acquisition reports.
5. Resolve exact matches by skipping or updating the phone only. The matched email and tenant must agree. Never assume a shared phone means the same person. Explicitly select separate members for legitimate shared numbers with distinct emails and references. Conflicting identifiers and inaccessible accounts block inclusion. Correct or exclude them.
6. Optionally enable in-app welcomes for active new members. Confirm the counts, dates and plan choices. Confirmation starts a durable job. Closing the tab after acceptance is safe.
7. Return to **Import history** to inspect results, see members, download reports or reverse eligible records. For rollback failures, revalidate in the original tab or download mapped rows before the staging deadline and upload again. Recheck plan assignments, phone prefixes and date format. Spreadsheet protection can prefix formula-like values with an apostrophe. Treat reports as private member data.

## Architecture and developer report

The app uses Express, EJS, Bootstrap, PostgreSQL, Knex, server-managed gym sessions, CSRF tokens, role permissions and in-process scheduled jobs. Users belong to one gym, with unique email per gym. The existing directory and acquisition counters use users.joindate. Account creation time remains distinct. Contact and emergency details use existing tables. The application permits a null password and rejects password login until activation. No invitations, passwords, portal credentials or external messages are generated.

New files

- `migrations/202612140001_member_imports.js` adds nullable home branch and external member reference columns to users, tenant-safe constraints, the job table and its progress table. Server-only tables use row security and revoke public client access.
- `src/services/memberCsv.js` and `memberCsv.worker.js` implement template generation, csv-parse, validation, normalization and protected exports. Larger files parse in worker threads with a per-process concurrency cap.
- `src/services/importReview.js` scopes the database lookups, checks mappings, identities and entitlements, and builds the preview.
- `src/services/memberImports.service.js` owns staging, execution, progress, notices, reversal, cleanup and audit events.
- `src/routes/memberImports.routes.js`, `src/views/admin/member-imports.html`, `src/views/assets/dashboard/js/memberImports.js` and `directorySetup.js` implement the staff workflow.
- `tests/memberCsv.test.js` and `tests/memberImport.database.test.js` cover parsing, validation, permissions and the PostgreSQL lifecycle.

Modified files

- `package.json` and `package-lock.json` add csv-parse. `server.js` starts the polling worker.
- `src/security/roles.js` grants imports.read, imports.create, imports.confirm, imports.resolve and imports.reverse to gym_super_admin and gym_admin. Existing member permissions and CSRF checks apply through `src/routes/admin.routes.js`. A worker checks persisted staff access again. Scope is the authenticated gym and active assigned branches, with owner access across the gym.
- `src/services/billing.service.js` allows createPlan to use the import transaction. `src/services/saasBilling.service.js` accepts a projected count increment in enforceLimit. Existing callers retain the one-record default.
- `src/views/admin/admin-dashboard.html` and `admin-overview.html` expose the directory actions and setup choices.
- `tests/memberManagement.integration.test.js` exercises the rendered wizard, permissions, template, upload and CSRF. The billing fixture uses the current billing date for monthly totals.

## API

All routes use the prefix `/admin/member-imports`. Mutations require the existing x-billing-csrf header. Clients never supply authoritative gym or actor IDs.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /, /template, /options | Wizard, CSV template and permitted destinations |
| POST | /parse | Raw text/csv with x-file-name, parsed in memory |
| POST | /review | Mapped rows and options, application/vnd.fitnexis.import+json for larger bodies |
| POST | /:id/confirm | Original reviewer queues an explicitly confirmed, valid review |
| GET | /history?page=1, /:id | Paged history and processing status |
| GET | /:id/report, /:id/failed, /:id/members | Outcome CSV with optional outcome filter, reviewer's mapped retry file, affected member links |
| GET | /:id/impact | Estimate eligible changes and blocked record numbers |
| POST | /:id/reverse | Confirm with a reason. Recheck versions under locks |

## Execution and safeguards

A ready review stores mapped input and the server's decisions. Each confirmation locks that UUID and only transitions review to queued once. A worker claims queued work with SKIP LOCKED, locks the gym as manual registration does, locks its subscription, checks current entitlements and validates again. It compares the new record decisions against the staged decisions. It checks the central limit before writes and again before commit. Only active users consume capacity. The worker uses batched inserts within a single transaction, including new plans. A separate database connection publishes attempted counts. Counts remain provisional until commit. Use a pool with at least two available connections. A worker crash releases the lock and rolls back its transaction, leaving the queued job recoverable. A caught failure rolls back all member changes and records a failure. There are no partly committed batches.

Normal billable assignment would enable invoicing. Migration writes memberships with auto_invoice false and next_bill_on null. No invoice, payment, attendance, historical revenue, payment mandate or gateway job is created. The separate post-commit pass uses the existing notify service and unique delivery keys. A portal welcome does not activate access. The application retains its existing password setup and account management flows.

Reversal compares PostgreSQL row versions for the user, memberships, profile and contact tables, attendance, invoices, bookings, sessions and plan requests. It locks rows and checks again before making changes. Changed rows are skipped. New users are deactivated, sessions invalidated by auth version, imported memberships cancelled and eligible phone updates restored. Cancelled memberships retain their plan references, so plans remain. Delivered notices remain. The audit records initiator, reason and counts. Keep personal data out of reversal reasons.

## Installation and operations

1. Back up the target database and review all pending migrations, including branch migrations. Install dependencies with `npm ci` in the build environment.
2. Set the existing application database and JWT configuration. Use the application database owner or a suitably authorised server role for the protected tables. Require HTTPS, restricted database access and encrypted storage and backups. Card migration requires the stable SECURITY_ENCRYPTION_KEY described in ACCESS_ATTENDANCE.md.
3. Run `npm run migrate` against staging first. Start the normal `npm start` entry point. Confirm branch access assignments and subscription configuration before inviting staff. Verify that proxy upload limits accommodate mapped JSON, which may be larger than the source CSV.
4. Verify the workflow on synthetic data before production rollout. To stop new work, restrict the import routes and drain queued jobs before stopping workers. Avoid rolling back the schema after use because down removes import history and reference columns.

| Optional environment variable | Default | Meaning |
| --- | ---: | --- |
| MEMBER_IMPORT_BYTES | 5242880 | Raw file limit. Review JSON allows five times this size |
| MEMBER_IMPORT_ROWS | 10000 | Record cap |
| MEMBER_IMPORT_BATCH | 250 | New member batch size |
| MEMBER_IMPORT_HOURS | 2 | Review, queued and failed retry retention in hours |
| MEMBER_IMPORT_REVERSAL_DAYS | 7 | Completed report and reversal window in days |

Only use positive integers. The server polls every three seconds and checks expiry roughly once per minute. Expiry clears mapped input, reports, filenames and reversal data. Audit and summary metadata remain. Raw files are never written to application storage. Review browser downloads and backup retention separately.

## Verification and limits

Tested locally on PostgreSQL 18 and Node 24.21.0. The package declares Node 22.0. A fresh database applied all 15 branch migrations. The full Node test run used separate local databases for the billing, member, payment proof, commercial and import suites. For the importer database test, use a disposable, migrated loopback database with DB_HOST=127.0.0.1, DB_USER=import_test, DB_PORT, DB_NAME, DB_PASSWORD and IMPORT_TEST_DB=isolated. Use only an isolated instance with no other jobs. The test creates synthetic records and leaves them in that database. IMPORT_SAMPLE selects a larger run. Run `node --test tests/memberCsv.test.js tests/memberImport.database.test.js`.

| Synthetic rows | Review through commit |
| ---: | ---: |
| 100 | 256 ms |
| 1,000 | 967 ms |
| 5,000 | 4,655 ms |
| 10,000 | 7,934 ms |

Single development runs before final refinements, including staging and one new plan. Times exclude browser work, CSV parsing, notifications and reversal. They are not production capacity forecasts. Headless Chrome exercised a new plan, branch mapping, preview edits, confirmation, history and reversal using synthetic data and a local test session. No production deployment or customer data was involved.

Remaining limitations and recommendations

- Contact updates are limited to phone. Existing membership replacement and account reactivation require normal member management. External identifiers use one field. Per-member price overrides, payment methods, access credentials and automatic future billing are outside this migration path.
- Preview and validation hold the capped file and tenant identity index in memory. Search in history applies to the current page. Large numbers of distinct source plans or branches can still produce many mapping controls. Profile production-scale concurrency, lock duration, browser memory and expiration behavior before raising the caps.
- Job progress uses attempted rows. Failure is atomic and provides a job-level message. Retry exports omit ignored columns and must be mapped again. Browser-only edits before confirmation are lost on closing the page. Notification delivery is in-app only.
- Reversal is conservative. It cannot recall delivered notices, remove referenced plans or free a deactivated email address. PostgreSQL row versions can change after a rewrite or database restore. Prefer blocking a questionable reversal. Reassess dependent tables when adding product features.
- Verify production role grants, transport, encryption, backup retention, and the gym's communications and privacy practices separately. Test crash recovery, concurrent manual registration, live subscriber changes, mobile accessibility and the pinned Node runtime in staging.
