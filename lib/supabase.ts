import { createClient, SupabaseClient } from "@supabase/supabase-js";

// Server-only client. Uses the secret key, so it must never be imported into a client component.
let client: SupabaseClient | null = null;

export function db(): SupabaseClient {
  if (!client) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!url || !key) throw new Error("SUPABASE_URL or SUPABASE_SECRET_KEY is not set");
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return client;
}

export type Member = {
  stripe_customer_id: string;
  member_name: string;
  email: string | null;
  product: string | null;
  subscription_id: string | null;
  current_status: string | null;
  monthly_list_price: number | null;
  discount: string | null;
  start_date: string | null;
  canceled_on: string | null;
  paused_now: boolean | null;
  ghl_managed_sub: boolean | null;
  exclude_reason: string | null;
  list_source: string | null;
  launchpad_enrollment_date: string | null;
  enrollment_amount: number | null;
  notes: string | null;
  stripe_synced_at: string | null;
  stripe_sync_error: string | null;
  airtable: Record<string, any> | null;
};

export type BillingEvent = {
  event_id: string;
  stripe_customer_id: string;
  member_name: string | null;
  occurred_at: string;
  logged_at: string | null;
  event_type: string;
  description: string | null;
  amount: number | null;
  requested_by: string | null;
  approved_by: string | null;
  executed_by: string | null;
  source: string;
  source_record: string | null;
  related_ids: string | null;
  notes: string | null;
};
