# Billing HQ

One place to see every 7FA member's full billing history and audit trail (Open the Books rock, Phase 1).

- **Stack:** Next.js on Vercel (`billinghq`, Sydney region) + Supabase (`Billing HQ`, ap-southeast-2).
- **Rule:** every source is read-only. Billing HQ only reads from Stripe, ClickUp, Freshdesk, Billing Recon, Cancellation Tracking and Airtable, and writes only to its own database.
- **Sources connected:** Stripe (restricted read-only key). Others to follow.

## Environment variables (set in Vercel, never committed)
- `SUPABASE_URL`, `SUPABASE_SECRET_KEY`
- `STRIPE_READ_KEY` (restricted, read-only)
- `CRON_SECRET` (protects `/api/sync/stripe`)

## Sync
`/api/sync/stripe` runs daily via Vercel Cron and syncs the members with the oldest Stripe data until its time budget runs out. Events follow the Audit Trail Format: one row per movement, keyed `STRIPE-<stripe id>` so reruns never duplicate.
