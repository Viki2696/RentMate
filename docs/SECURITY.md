# RentMate security design (Phase 1)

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
- No `DELETE` grants or policies on any table: archive or close instead.
- Audit triggers record actor, action, entity, before/after for profiles (role),
  properties, units, tenants, occupancies and invitations.

## Security-definer functions
All set `search_path = ''`, check the caller inside, and are executable only by the
roles listed in the migration's grants (`execute` is revoked from `public`/`anon` first).
`get_invitation_preview` is the only anon function; it needs the secret token and
returns just the invited email and first name.

## Not stored
No government ID numbers or scans in Phase 1. Tenant notes warn against it.
