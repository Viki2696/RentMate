# RentMate security design (Phases 1-5)

The browser holds only the public anon key, so **every rule that matters is
enforced in PostgreSQL**. Hiding a button is a convenience, never protection.

## Identity and roles
- `profiles.role` is set once, by the `handle_new_user` trigger on `auth.users`.
  Client-supplied metadata such as `role` is ignored.
- Sign-up without an invite → `landlord` (decision D6).
- Sign-up with `invite_token` → must match an unexpired, unrevoked invitation **for the
  same email**; then `tenant`, and the login is linked to exactly that tenant profile.
  A bad token aborts sign-up rather than silently creating a landlord.
- Nobody can update `role`, `owner_id` or `tenants.auth_user_id`: those columns are not
  granted to the `authenticated` role (column-level privileges).
- Invite tokens are 244-bit random values; only their SHA-256 hash is stored. Links
  expire after 7 days, are single-use, and re-inviting revokes earlier links.

## Row-level security (default deny)
RLS is enabled on every table. Policies:

| Table | Landlord | Tenant |
| --- | --- | --- |
| profiles | own row | own row |
| properties | `owner_id = auth.uid()` | properties of units they (have) occupied |
| units | `owner_id = auth.uid()` | units they (have) occupied |
| tenants | `owner_id = auth.uid()` | own record (`auth_user_id = auth.uid()`) |
| occupancies | `owner_id = auth.uid()` | own (`tenant_id = my_tenant_id()`) |
| tenant_invitations | own, read-only (writes via functions) | none |
| audit_logs | own, read-only | none |

Landlord policies also require `is_landlord()`, so a tenant can never insert a
property "as owner". `owner_id` on units and occupancies is copied from the parent
row by a trigger, never trusted from the client; the parent lookup runs under the
caller's RLS, so another landlord's property or unit is simply "not found".

## Business rules in the database
- Capacity: checked in a trigger while holding `SELECT … FOR UPDATE` on the unit, so
  two simultaneous assignments cannot both take the last place (tested).
- No overlapping stays per tenant: `EXCLUDE USING gist` on `daterange(move_in, move_out)`.
- Move-out ≥ move-in; vacated ⇔ move-out date set; vacated tenancies are locked and
  cannot be reopened; agreed rent/deposit/due day are snapshotted on the tenancy.
- No `DELETE` grants or policies on any table: archive or close instead. The one way to erase records is `delete_tenant_permanently` (see the 2026-12-28 section).
- Audit triggers record actor, action, entity, before/after for profiles (role),
  properties, units, tenants, occupancies and invitations.

## Security-definer functions
All set `search_path = ''`, check the caller inside, and are executable only by the
roles listed in the migration's grants (`execute` is revoked from `public`/`anon` first).
`get_invitation_preview` is the only anon function; it needs the secret token and
returns just the invited email and first name.

## Not stored
No government ID numbers or scans in Phase 1. Tenant notes warn against it.

## Money, settlement and maintenance (Phases 2-4)
- Ledger rows (charges, credits, payments, allocations, deposit entries, settlements, expenses) have no UPDATE/DELETE grants for app users. Corrections are reversals, credits, voids or edits through checked functions (`edit_charge`, `edit_deposit_transaction`) with a reason, all audited; an edited row keeps its old values.
- Settlement approval runs in one transaction and locks the tenancy's deposit; afterwards no deposit entry, deduction or reversal can be added or edited.
- Maintenance photos live in the private `ticket-photos` bucket (5 MB, JPG/PNG/WebP). Storage policies reuse `can_view_ticket` / `can_add_to_ticket`, so photo access equals ticket access (AC-11). There are no update/delete policies; links are short-lived signed URLs. Repair expenses are landlord-only.

## Reports, exports and reminders (Phase 5)
- `landlord_report` and `reminder_candidates` run as the caller (security invoker), so RLS still applies, and refuse non-landlords.
- CSV export happens in the browser from data the user can already see. Cells that look like spreadsheet formulas (`= + - @`) are prefixed with `'` to prevent formula injection.
- Reminders are not sent by RentMate. It prepares the text; the landlord sends it from their own WhatsApp/SMS. Only the time and channel are logged.
- The service worker caches only the app's own static files (same origin). API responses from Supabase are never cached, so no tenant data is stored on the device by RentMate.

## Automated security review (supabase/tests/05_phase5_reports.sql)
Checked on every test run: RLS enabled on every public table; anon has no table privileges; nobody has DELETE/TRUNCATE; every SECURITY DEFINER function pins `search_path`; anon can execute only `get_invitation_preview`. Cross-landlord and cross-tenant isolation is tested for every module (262 SQL tests in total).

## Approvals (2026-12-14)
- `is_landlord()` is true only for landlords whose `profiles.access_status` is `approved`; `my_tenant_id()` returns a tenant only when `tenants.login_status` is `approved`. Every policy and RPC goes through these two helpers, so a pending, rejected or blocked account can sign in but read or change nothing.
- Only the app owner (`profiles.is_app_owner`, one row at most) can list landlord accounts (including their sign-in email) or change their access, and never their own.
- Neither status column is writable by users (no column grants); changes go through `owner_set_landlord_access` and `set_tenant_login_access`, and both are in the audit log.
- Payment screenshots live in the private `payment-proofs` bucket at `<tenant id>/<random>`; only that tenant can upload there, and only that tenant and their landlord can read. `submit_payment_proof` checks the file's owner, type (JPG/PNG/WebP) and size (5 MB). No update or delete policies.
- `generate_rent_charges_internal` and `generate_monthly_rent_for_all` cannot be called by users; only the scheduler (pg_cron, running as the database owner) runs the monthly job.

## ID documents and private notes (2026-12-17)
- `tenant_documents` rows and the private `tenant-documents` bucket (`<tenant id>/<random>`) are visible only to that tenant and their landlord; uploads only into the tenant's own folder; images only, 5 MB; no update or delete policies.
- Aadhaar: the database accepts only 4 digits for `id_number` (constraint), and the app sends only the last 4 digits. Tenants are asked to upload a masked Aadhaar (UIDAI guidance).
- The `notes` columns of properties, units, tenants and occupancies are not readable by any user (column-level SELECT grants). Landlords read their own notes through `landlord_notes(kind, ids)`, which returns nothing to tenants. Queries must name their columns (see `src/services/columns.ts`); `select *` on these tables is refused.
- Shared unit rent bills (`charges.unit_id`, no tenant): visible to the owning landlord and to tenants who lived in that unit during the bill's month (`unit_member_in_period`). `charge_balances` is a definer view with the same filter, so sharers see the bill's total paid, while `payments`, `payment_allocations` and `payment_proofs` stay per tenant (a sharer never sees another sharer's payments). Bill edits go through `edit_charge` (landlord only, never below what is paid or credited, old values kept).

## Invite emails (2026-12-23)
- The landlord's browser calls Auth `signUp` for the tenant's email on a separate, non-persisting client (no landlord session is touched), with a random throwaway password and the invite token in metadata. Supabase emails the confirmation link; nothing secret is in the frontend.
- `handle_new_user` links the account to the tenant via the invite token with `login_status = 'invited'` while the email is unconfirmed; `set_tenant_login_access` refuses to approve an unopened invite, so a mistyped address can never gain access.
- A trigger on `auth.users.email_confirmed_at` moves 'invited' to 'pending'. Re-inviting an 'invited' tenant deletes only that tenant's unconfirmed auth user.
- SMTP credentials (Gmail app password) live only in the Supabase dashboard, never in the repo or chat.

## Managers and permanent delete (2026-12-28)
- `acting_owner_id()` answers "whose records may this person work on": an approved landlord's own id, an active manager's landlord, otherwise null. All landlord-side policies and functions compare `owner_id` with it (earlier sections that say `owner_id = auth.uid()` now mean this). It also checks that the landlord is approved, so blocking a landlord blocks their managers.
- `is_landlord()` means the landlord personally. It guards adding/removing managers, their permission, the audit log and the deleted-tenants list. Managers cannot reach app-owner functions.
- A manager is created only through a landlord's invitation (hashed one-time token, bound to the email, 7 days). Sign-up metadata such as `role` is still ignored. One login has one role and a manager works for one landlord.
- Records a manager creates belong to the landlord (`owner_id`, and `created_by`/`received_by`); `audit_logs.actor_id` holds the person who really did it.
- `delete_tenant_permanently` needs the landlord, or a manager with `can_delete_tenants`, plus the tenant's typed name. It runs in one transaction and also removes the login and the audit entries that copy the deleted data. The landlord keeps one line in `deleted_tenants` (name, when, by whom).
- Shared room bills are kept when anyone else lived in the room that month or paid towards them. The deleted tenant's payments on those bills become a credit without a name, so balances do not move.
- Photos: SQL cannot delete Storage files, so the function lists exactly the deleted tenant's files in `file_deletions`. The only Storage delete policy allows just those files, for someone who may delete tenants. Interrupted removals are retried when the Tenants page opens.

## Tenant PIN sign-in and alerts (2027-01-02)
- The address is public and the same for everyone; a mobile number is not a secret. What lets a tenant in is a PIN that only their landlord (or manager) can issue. Nobody can choose a PIN without first entering the landlord's.
- First PINs are random, 6 digits, valid 7 days and only good for choosing an own PIN. PINs are stored as bcrypt hashes in `tenant_pins`, which no app user can read.
- Signing in uses a Supabase anonymous session, which alone has no profile and sees nothing. `tenant_sign_in` checks number and PIN under row locks and ties that session to one tenant in `tenant_phones` (180 days). Everything else goes through `my_tenant_id()`, so the session gets the tenant's own access and nothing more.
- Wrong PINs are counted per tenancy: a 15-minute pause after each 5, locked at 15 until the landlord issues a new PIN. One anonymous session stops after 10 wrong tries on any numbers, and Supabase limits anonymous sign-ins per IP address. Numbers that belong to nobody are counted in `tenant_pin_unknown` and get the same answers. Phones already signed in are not affected by a lock.
- Known limit: someone who knows a tenant's number can lock new sign-ins for it by typing wrong PINs. They see nothing, and the landlord is alerted and can issue a new PIN.
- The same number may exist under several landlords. A PIN opens only the tenancies it matches; a success never clears another tenancy's wrong tries, and a landlord can issue at most 10 PINs a day per number, so PINs cannot be tried out against another landlord's tenant.
- A new PIN or stopping access revokes remembered phones at once. Move-out and archiving stop access immediately (`tenant_pin_allowed`).
- ID documents: PIN sessions can upload, but the row and photo policies exclude them from reading; `my_document_status()` returns only type, status and the landlord's note.
- Alerts are written by triggers and readable only by the landlord and active managers. Receipt-download alerts are reported by the tenant's browser.
- Phone alerts: the Edge Function takes no input, uses the service role only for `push_setup`, `claim_push_batch` and `drop_push_subscription`, and sends messages encrypted for the one phone. Endpoints are limited to the browsers' push services. Signing out removes the phone.
- Anonymous users that never got past the PIN are deleted nightly.
