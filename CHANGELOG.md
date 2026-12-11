# Changelog / implementation checklist

## Phase 1 – Foundation (built 2026-12-11, awaiting owner sign-off)
- [x] M1 Scaffold: React 19 + Vite 8 + TS, Tailwind 4, React Router, env template, responsive shell, empty/loading/error states, code-split routes
- [x] M2 Schema + RLS: profiles, properties, units, tenants, occupancies, tenant_invitations, audit_logs; 58 SQL tests
- [x] M3 Accounts: landlord sign-up/sign-in/reset, server-side roles, invite links, tenant activation
- [x] M4 Rentals: properties, units, tenants CRUD + archive, assign (capacity, overlap), move-out, history, search/filter, overview
- [x] Tests: unit (28), SQL (58), API (23 incl. concurrency), browser walkthrough (desktop + mobile)
- [ ] Owner sign-off on M1–M4
- [ ] Dev Supabase project connected (needs owner)

## Phase 2 – Rent and utilities (not started)
## Phase 3 – Tenant portal and settlement (not started)
## Phase 4 – Maintenance (not started)
## Phase 5 – Reports and polish (not started)

## Known limits
- A tenant login belongs to one landlord's tenant profile. A person renting from two landlords needs two emails (rare; revisit if needed).
- Invite links are shared by the landlord (copy/WhatsApp); RentMate does not email them yet.
