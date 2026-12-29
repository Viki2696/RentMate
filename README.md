# RentMate

Lightweight rental property and tenant management for small landlords, with a
separate tenant portal. React + Vite + TypeScript on the front end, Supabase
(Auth, PostgreSQL with row-level security) as the back end. No custom server.

Status: **Phases 1-4 signed off; Phase 5 (reports, CSV/PDF export, reminders, installable app) built, awaiting sign-off.** See `CHANGELOG.md`.

## What works today (Phase 1)

| Module | Landlord | Tenant |
| --- | --- | --- |
| M1 App shell | Sidebar (desktop), bottom nav + drawer (mobile) | Same, tenant menu |
| M2 Database + RLS | Sees only own rows | Sees only rows linked to own tenant profile |
| M3 Accounts | Sign up, sign in, reset password; invite tenants by one-time link | Activate via invite link only |
| M4 Rentals | Properties, units (capacity), tenants, assign/move out, history, overview | My rental, landlord contact, past stays, edit own contact |

## Run it locally

Requirements: Node 20+, Docker (for the local Supabase stack).

```bash
npm install
npx supabase start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,realtime,storage-api,postgres-meta
npx supabase status            # copy API_URL and ANON_KEY
cp .env.example .env.local     # paste them in
npm run dev                    # http://localhost:5173
```

`supabase start` applies every file in `supabase/migrations` automatically.
Local email confirmation is off; sign-up logs you straight in.

## Connect a real Supabase project (dev, then prod)

1. Create a project at supabase.com (region close to India, e.g. Mumbai).
2. Apply the migrations: `npx supabase link --project-ref <ref>` then `npx supabase db push`
   (or paste each file from `supabase/migrations` into the SQL editor, in order).
3. Authentication → URL configuration: set Site URL to your app URL and add
   `<app-url>/**` to Redirect URLs (needed for confirmation, reset and invite links).
4. Put the project URL and **anon/publishable** key in `.env.local` (dev) or your host's
   environment variables (prod). **Never** use the service-role key in this app.
5. Test with two landlords and two tenants before entering real tenant data.

## Tests

| Command | What it proves |
| --- | --- |
| `npm run typecheck` | TypeScript compiles |
| `npm run lint` | oxlint rules |
| `npm test` | Unit tests: money/date formatting, validation, error messages, role route guards |
| `npm run test:db` | 121 SQL tests on a throwaway local PostgreSQL: RLS isolation, capacity, overlap, history, invites, audit (needs `PGHOST`/`PGPORT` of a local Postgres) |
| `node e2e/api-smoke.mjs` | 23 checks through the real Supabase API with the anon key, incl. a concurrent double-booking race (needs `SUPABASE_ANON_KEY`) |
| `node e2e/ui-phase2.mjs` | Browser walkthrough of bills, partial payment + receipt, meter reading → bill, deposit, dashboard |
| `node e2e/ui-phase3.mjs` | Browser walkthrough of move-out → final reading → deductions → approve → refund, and the tenant's bills, receipts, deposit and statement on a phone |
| `node e2e/ui-edit-deposits.mjs` | Browser walkthrough of editing and deleting the agreed deposit and deposit entries, the tenant's view, and fixing an entry during settlement |
| `node e2e/ui-phase4.mjs` | Browser walkthrough of a tenant raising a request with photos on a phone, landlord triage, expense and resolution |
| `node e2e/ui-phase5.mjs` | Reports + CSV, reminders, accessibility scan (axe) and installable-app checks (needs `npm run build && npx vite preview` on :4173) |
| `node e2e/ui-managers-delete.mjs` | Manager invited by email, allowed to delete, deletes a tenant who shared a room (photos removed, room-mate's balance unchanged), access removed (needs email confirmations on) |
| `node e2e/ui-walkthrough.mjs` | Browser walkthrough on desktop and phone sizes: sign-up → property → units → tenants → shared room → invite → tenant portal → move-out (needs the dev server and Chrome) |

## Deploy

Build with `npm run build` and host `dist/` on Vercel or Cloudflare Pages.
Add a SPA fallback (all routes → `index.html`). Set `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` in the host's environment settings.

## Project layout

```
src/
  auth/          AuthProvider (session + profile), route guards
  components/    ui.tsx primitives, forms/, layout/AppShell
  lib/           supabase client, formatting (INR, Asia/Kolkata), validation, types
  pages/         auth/, landlord/, tenant/
  services/      one module per table: all Supabase queries live here
supabase/
  migrations/    schema, constraints, triggers, RLS policies, grants
  tests/         local SQL test harness
e2e/             API smoke test and browser walkthrough
docs/SECURITY.md RLS design and reasoning
```

## Live app (GitHub Pages)

Every push to `main` builds and publishes the app to https://viki2696.github.io/RentMate/
(`.github/workflows/deploy.yml`). One-time setup: repository Settings > Pages > Source: **GitHub Actions**.
In Supabase > Authentication > URL Configuration, the Site URL must be that address and
`https://viki2696.github.io/RentMate/**` must be listed under Redirect URLs, so sign-up and
password-reset emails open the live app. Local development still runs at `/` (`npm run dev`).

### Database changes ship with the app

The same workflow first runs the tests, then applies any new file in `supabase/migrations/`
to the hosted project with `supabase db push`, and only then publishes the app. It needs two
repository secrets (Settings > Secrets and variables > Actions): `SUPABASE_ACCESS_TOKEN`
(a scoped Supabase personal access token) and `SUPABASE_DB_PASSWORD`. Without them the database
step is skipped with a warning. New database changes must always be added as a new migration
file (never by editing an old one), named with a later timestamp.
