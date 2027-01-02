# Changelog / implementation checklist

## Tenant sign-in with mobile number and PIN, and alerts (built 2027-01-02, awaiting owner sign-off)
- [x] One short address for every tenant (the app's own address); they sign in with their mobile number and a 6-digit PIN, no email or password
- [x] Only the landlord can let someone in: Tenant page > Give a PIN (first PIN, 7 days, sent by WhatsApp); the tenant then chooses an own PIN; that phone is remembered (180 days)
- [x] Wrong PINs: 15 minutes' pause after each 5, locked after 15; the landlord can give a new PIN or stop access; it ends at move-out; easy PINs are refused
- [x] The same number on several tenancies: each PIN opens its own; if one PIN fits several, the tenant picks the room
- [x] With a PIN: bills, receipts, payment screenshots, requests, contact details, ID upload (ID details and photos are never shown back)
- [x] Rent reminders mention the address for tenants who use a PIN
- [x] Alerts page and bell for landlords and managers: payment screenshot, request, reply, document, receipt download, contact change, sign-in, wrong PINs, lock
- [x] The same alerts on the landlord's phone while the app is closed (web push, Edge Function `phone-alerts`)
- [ ] Hosted project: switch on "Allow anonymous sign-ins"; add the `phone-alerts` function

## Edit and delete deposits (built 2026-12-29, awaiting owner sign-off)
- [x] Tenant page > Security deposit: edit or delete the agreed amount, and edit or delete each deposit received (amount, date, method, reference, note), with a reason
- [x] An edited entry shows its old amount and the reason; a deleted one stays crossed out and no longer counts; the tenant sees both
- [x] After move-out, wrong entries can still be fixed on the Settle deposit page; nothing changes once the settlement is approved
- [x] Managers can do the same for their landlord's tenants

## Managers and deleting tenants (built 2026-12-28, awaiting owner sign-off)
- [x] Landlord can permanently delete a tenant with their history (login, IDs and photos, stays, bills, payments, deposit, requests, change history), separately from move-out and archive; asks for the tenant's name and shows what goes and what stays
- [x] Shared room bills stay for the room-mates with the same balance: the deleted tenant's part becomes a nameless credit; repair costs stay
- [x] Settings > Managers: landlord adds a manager by email (or link); the manager works on that landlord's records with their own login
- [x] Deleting tenants is off for a manager until the landlord switches it on; landlord can switch it off or remove the manager at any time, with immediate effect
- [x] Landlord sees which tenants were deleted, when and by whom
- [x] Every landlord account has the same options for its own tenants and managers (owner decision: other owners use the app with their own account; no property transfer)

## Invite emails (2026-12-23)
- [x] Invite button asks for the tenant's email and the app emails the invite (Supabase Auth sends it via the owner's Gmail SMTP); "Get a link instead" keeps the WhatsApp link
- [x] Tenant opens the email, lands on /welcome, chooses a password; login is "invited" until the email is opened, then "waiting for approval"; landlord approves as before
- [x] Re-invite (same or corrected email) removes the unopened account and sends a fresh email; an address that already has an account falls back to a link

## Unit-based rent (2026-12-23)
- [x] Rent belongs to the unit (`units.unit_rent`, `rent_due_day`): asked once when the first tenant moves in; later tenants inherit it (no rent field)
- [x] One shared rent bill per unit per month (owner's choice), prorated by days anyone lived there; any sharer's payment, proof or deposit reduces it
- [x] Sharers see the shared bill's total, paid and balance, but only their own payments, proofs and receipts; the landlord sees who paid what
- [x] Landlord can edit a bill (amount, description, due date, with a reason kept in the history) or delete it (void) from Bills or the tenant's page
- [x] Existing data: one-tenant units take that tenant's rent; units with several tenants keep separate bills until the landlord confirms the total (Overview card + unit page)
- [x] Move-out: the last sharer to leave settles the room's unpaid shared bills and gets back rent paid for empty days; earlier leavers do not

## Landlord can add tenant ID proofs (2026-12-23)
- [x] Landlord adds a tenant's Aadhaar (last 4 digits + masked photo) and student/employee ID with photos from the tenant's page, also for tenants without a portal login; these count as verified and show "by landlord"
- [x] Either side can upload a newer one, which replaces the old one (kept for the record); tenant uploads still wait for the landlord's check
- [x] Landlords can upload only into their own tenants' photo folders (`landlord_owns_tenant`); shipped automatically with migration `20261223000100`

## One-go updates (2026-12-17)
- [x] Every push to main now runs app + database tests, applies new `supabase/migrations` files to the hosted project (`supabase db push`), then publishes the app; a failure stops the later steps
- [x] The 7 changes applied by hand earlier are recorded as applied (`migration repair`, safe to repeat)
- [x] Owner adds the `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD` repository secrets (until then the database step is skipped with a warning)

## ID documents and tenant privacy (built 2026-12-17)
- [x] Tenants add Aadhaar and Student/Employee ID details with front/back photos from their Profile (private `tenant-documents` bucket); a new upload replaces the old one, which is kept for the record
- [x] Aadhaar: only the last 4 digits are stored (database check); tenants are asked to upload a masked Aadhaar
- [x] Landlord sees the documents on the tenant's page, marks them verified or asks for a new upload with a reason; Overview and Tenants list show what is waiting
- [x] Tenants see only their own room, tenancy, bills and people (re-tested), and can no longer read the landlord's private notes (column privileges + `landlord_notes()`)
- [x] Database update for the hosted project: `supabase/bundles/rentmate-update-id-documents-privacy.sql`

## Owner requests after launch (built 2026-12-14)
- [x] App owner (oldest landlord account) approves, rejects or blocks every new landlord; pending accounts see a waiting screen and the database gives them no access
- [x] Tenant logins from the invite link wait for their landlord's approval; landlord can approve, reject or later block
- [x] Payment proofs: tenant uploads a payment screenshot (private `payment-proofs` bucket) for a bill; landlord verifies (records the payment, receipt, allocation) or rejects with a reason the tenant sees
- [x] Rent billed in arrears: a month's rent is created automatically on the 1st of the next month (pg_cron, 06:00 India time) and is due on the tenancy's due day (default 5th) of that month; extra charges (e.g. extra guests) follow the same due date
- [x] Database update for the hosted project: `supabase/bundles/rentmate-update-approvals-and-auto-rent.sql`

## Launch (2026-12-14)
- [x] Hosted database updated with Phases 2-5 (one-file update), checked with the public key only
- [x] App published on GitHub Pages at https://viki2696.github.io/RentMate/ (auto-publishes on every push to main)

## Phase 5 – Reports and polish (built 2026-12-12, signed off 2026-12-12)
- [x] M11 Reports: any period (this/last month, financial year Apr–Mar, calendar year, custom): collections by month/tenant/method, unpaid and overdue with days overdue, bills by type, utilities, repair expenses, occupancy, deposits, settlements, maintenance; cash summary
- [x] M11 Export: CSV per report table, bills, payments and the tenant's own bills (Excel-friendly, formula-safe); print / save as PDF for reports, receipts and statements
- [x] M11 Reminders: who owes or is due soon, ready-made WhatsApp message or copy, last-reminded log (sent from the landlord's own phone)
- [x] M11 Installable app (PWA): manifest, RentMate icons, service worker caching only the app shell; install help on Settings / Profile
- [x] Review: accessibility scan (axe, WCAG 2 A/AA) of sign-in and landlord screens with no serious issues; automated security checks; bundle split into cacheable chunks
- [x] Tests: 32 new SQL tests (262 total), unit 37, Phase 5 browser walkthrough incl. production build

## Phase 4 – Maintenance (built 2026-12-12, signed off 2026-12-12)
- [x] M10 Tenant requests: category, title, details, up to 6 photos (shrunk in the browser, JPG/PNG/WebP, 5 MB max), replies, cancel while open
- [x] M10 Landlord queue: filters, ticket numbers (T-0001), status, priority, assignee (vendor name/phone), resolution note required to resolve/close, landlord-raised requests (private or shared with the unit's tenant)
- [x] M10 History: every change and reply in a timeline both sides can read
- [x] M10 Repair expenses: per request or per property, void with reason; never visible to tenants
- [x] Photos in a private Storage bucket; access checked by the same rules as tickets (AC-11); no public links, no edits or deletes
- [x] Dashboard: open and high-priority requests, deposit settlements still to finish
- [x] Tests: 53 new SQL tests (230 total), real-Storage isolation check, browser walkthrough of Phase 4 (desktop + phone)
- [ ] Notifications by email/SMS/WhatsApp need a sending service (not set up); in-app indicators only for now

## Phase 3 – Move-out settlement and tenant portal (built 2026-12-12, signed off 2026-12-12)
- [x] M8 Settlement: after move-out, final meter readings and close meters, deductions (category, amount, reason, evidence; removable until approval), live preview, approval locks everything in one transaction
- [x] M8 Maths, each item counted once: deposit held + rent already paid for days after move-out - unpaid bills - deductions; never clamped (tenant can owe); deposit pays bills first; deduction beyond the deposit becomes a bill
- [x] M8 Refund: recorded separately with date, method, reference; printable move-out statement for both sides
- [x] M8 Guards: no deposit entries, deductions, reversals or second approval after settlement; deposit payments cannot be reversed; "collected" excludes deposit applied to bills
- [x] M9 Tenant portal: my bills (with status and meter readings), receipts, deposit ledger, move-out statement (draft and final)
- [x] Tests: 56 new SQL tests (177 total), unit 33, API 23, browser walkthroughs of Phases 1-3 (desktop + phone)

## Phase 2 – Rent and utilities (built 2026-12-12, signed off 2026-12-12)
- [x] M5 Rent: one-click monthly rent per tenancy, idempotent; part months charged by days stayed (owner decision); auto-credit on move-out
- [x] M5 Payments: full/partial, oldest-first or chosen allocation, advances, reversal with reason, printable receipts (RM-000001)
- [x] M5 Corrections: void unpaid bills, credits with reason; no edits or deletes of money rows
- [x] M6 Meters: separate electricity/water meter per tenant, rate + fixed charge + multiplier; readings must go up (documented correction for replacement/reset); bill = units x rate + fixed, inputs saved
- [x] M7 Deposit ledger: received / additional / reversal; held vs agreed
- [x] Dashboard: collected this month, rent and utilities due, overdue
- [x] Tests: 63 new SQL tests (121 total), browser walkthrough of Phase 2 on desktop + phone

## Phase 1 – Foundation (built 2026-12-11, signed off 2026-12-12)
- [x] M1 Scaffold: React 19 + Vite 8 + TS, Tailwind 4, React Router, env template, responsive shell, empty/loading/error states, code-split routes
- [x] M2 Schema + RLS: profiles, properties, units, tenants, occupancies, tenant_invitations, audit_logs; 58 SQL tests
- [x] M3 Accounts: landlord sign-up/sign-in/reset, server-side roles, invite links, tenant activation
- [x] M4 Rentals: properties, units, tenants CRUD + archive, assign (capacity, overlap), move-out, history, search/filter, overview
- [x] Tests: unit (28), SQL (58), API (23 incl. concurrency), browser walkthrough (desktop + mobile)
- [x] Owner sign-off on M1–M4
- [x] Dev Supabase project connected


## Known limits
- A tenant login belongs to one landlord's tenant profile. A person renting from two landlords needs two emails (rare; revisit if needed).
- Invite links are shared by the landlord (copy/WhatsApp); RentMate does not email them yet.
