# Telepastors Ministry Platform

Production web application for the First Love Church Telepastors Ministry — campaign contact management, hierarchical assignment, mobile calling, reporting, SMS broadcasts, and WhatsApp message templates.

## Stack

- **Next.js** (App Router) + TypeScript
- **Tailwind CSS** + shadcn/ui
- **Supabase** (Auth, Postgres, RLS, Storage)
- **Framer Motion** (subtle mobile animations)

## Ministry roles

| Role | Capabilities |
|------|-------------|
| **SUPER_ADMIN** | Full access; campaigns; Excel import; broadcasts; role changes |
| **GOVERNOR** | Manage campaigns; assign to Leaders; org reports; templates |
| **LEADER** | Assign to Telepastors; team reports; templates |
| **TELEPASTOR** | My Calls queue; manual WhatsApp; own stats |

## Local setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env.local
```

See [Required environment variables](#required-environment-variables) below.

### 3. Apply database migrations

Run all SQL files in `supabase/migrations/` **in order** against your Supabase project:

1. `20240827000001_initial_schema.sql`
2. `20240827000002_profile_pictures_storage.sql`
3. `20240827000003_campaigns_contacts.sql`
4. `20240827000004_contact_assignments.sql`
5. `20240827000005_call_attempts.sql`
6. `20240827000006_sms_broadcasts.sql`
7. `20240827000007_audit_logs.sql`
8. `20240827000008_fix_assignment_reassignment_rls.sql`
9. `20240827000009_governor_leader_calling.sql`
10. `20240827000010_contact_latest_notes.sql`
11. `20240827000011_contact_held_for_own_calls.sql`
12. `20240827000012_audit_logs_select_own.sql`

### 4. Bootstrap a Super Admin (+ organization)

Creates an organization (empty workspace) and its first Super Admin.
Existing ministries are not affected — each organization name is its own tenant.

Required env:

```bash
BOOTSTRAP_ADMIN_ORGANIZATION_NAME="First Love"
BOOTSTRAP_ADMIN_EMAIL=...
BOOTSTRAP_ADMIN_PASSWORD=...
# optional: BOOTSTRAP_ADMIN_NAME, BOOTSTRAP_ADMIN_PHONE, BOOTSTRAP_ADMIN_ADDRESS
```

```bash
npm run bootstrap:super-admin
```

Apply migration `20240827000036_organizations_multitenancy.sql` in the hosted
Supabase SQL editor before bootstrapping additional Super Admins. That migration
moves all current data into organization **First Love**.

### 5. Seed test users (optional, local dev)

Creates one account per role with password `password`:

```bash
npm run seed:test-users
```

| Role | Email |
|------|-------|
| Super Admin | `superadmin@test.telepastors.local` |
| Governor | `governor@test.telepastors.local` |
| Leader | `leader@test.telepastors.local` |
| Telepastor | `telepastor@test.telepastors.local` |

Override the email domain with `SEED_EMAIL_DOMAIN` in `.env.local`. The script is idempotent — re-running updates passwords and profile links.

### 6. Start the dev server

```bash
npm run dev
```

## Required environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Supabase anon/public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Bootstrap only | Server-only; bootstrap script only |
| `BOOTSTRAP_ADMIN_*` | Bootstrap only | Super Admin credentials |
| `BOOTSTRAP_ADMIN_ORGANIZATION_NAME` | Bootstrap only | Organization / ministry name for that Super Admin’s workspace |
| `SMS_SECRETS_KEY` | For SMS | Server-only, 32 random bytes (base64) that encrypt each organization's Sailup API key. Changing it makes saved keys unreadable |
| `CRON_SECRET` | For birthday SMS | Server-only secret that Vercel Cron sends to `/api/cron/birthday-sms` (daily, 07:00 UTC) |
| `SAILUP_API_KEY` | Optional | Server-only shared Sailup key, used by any organization that hasn't saved its own key in SMS settings. Organizations without saved settings send live with it |
| `SAILUP_SENDER_ID` | Optional | Sender ID for organizations that haven't set one (e.g. `Telepastors`) |
| `APP_URL` | Optional | Public address for links in SMS (`{link}` → `APP_URL/my-calls/list`). If unset: the Vercel production domain, else the address the app is opened on |
| `NEXT_PUBLIC_WHATSAPP_MESSAGE_TEMPLATE` | Optional | Fallback WhatsApp template |

## Deployment checklist

- [ ] All 9 migrations applied to production Supabase
- [ ] Super Admin bootstrapped
- [ ] Environment variables set in hosting platform
- [ ] `SUPABASE_SERVICE_ROLE_KEY` not exposed to client bundle
- [ ] Supabase Auth Site URL and redirect URLs configured
- [ ] Storage bucket `profile-pictures` exists
- [ ] `SMS_SECRETS_KEY` set, then Sailup API key and approved sender ID saved in Broadcasts → SMS settings (or leave test mode on)
- [ ] `npm run typecheck && npm run lint && npm run build` pass
- [ ] Phase test suites pass
- [ ] Verify login, role-based nav, My Calls on mobile

## External services

| Service | Required | Notes |
|---------|----------|-------|
| **Supabase** | Yes | Auth, database, storage |
| **Sailup** | Optional | SMS broadcasts and alerts (Ghana); set up per organization in SMS settings |
| **WhatsApp** | N/A | Manual links only |

## Security model

- **Authentication**: Supabase Auth; inactive users blocked at session load
- **Authorization**: App checks + server guards + Postgres RLS
- **Audit logging**: Important actions in `audit_logs` (Super Admin read via RLS)
- **Service role**: Bootstrap script only, never in request handlers

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint |
| `npm run test:phase3` … `test:phase8` | Unit test suites |
| `npm run bootstrap:super-admin` | Create first Super Admin |
