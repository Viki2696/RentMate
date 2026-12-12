# Changelog / implementation checklist

## Phase 2 – Rent and utilities (built 2026-12-12, awaiting owner sign-off)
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

## Phase 3 – Tenant portal and settlement (not started)
## Phase 4 – Maintenance (not started)
## Phase 5 – Reports and polish (not started)

## Known limits
- A tenant login belongs to one landlord's tenant profile. A person renting from two landlords needs two emails (rare; revisit if needed).
- Invite links are shared by the landlord (copy/WhatsApp); RentMate does not email them yet.
