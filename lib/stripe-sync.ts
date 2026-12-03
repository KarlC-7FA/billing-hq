import Stripe from "stripe";
import { db, Member } from "./supabase";

// READ-ONLY: this module only calls list/retrieve endpoints. The key is a restricted read-only key.
// API version pinned so Charge.invoice and Invoice.subscription keep their shape.
const STRIPE_API_VERSION = "2024-06-20";
const DASH = "https://dashboard.stripe.com/acct_1GSR57Bldd44JQFE";

let stripeClient: Stripe | null = null;
function stripe(): Stripe {
  if (!stripeClient) {
    const key = process.env.STRIPE_READ_KEY;
    if (!key) throw new Error("STRIPE_READ_KEY is not set");
    stripeClient = new Stripe(key, { apiVersion: STRIPE_API_VERSION as any, maxNetworkRetries: 3 });
  }
  return stripeClient;
}

// Product names are shared across members, so cache them for the life of the function.
const productCache = new Map<string, Promise<string | null>>();
function productName(id: string): Promise<string | null> {
  if (!productCache.has(id)) {
    productCache.set(id, stripe().products.retrieve(id).then((p: any) => p?.name || null).catch(() => null));
  }
  return productCache.get(id)!;
}

type EventRow = {
  event_id: string;
  stripe_customer_id: string;
  member_name: string;
  occurred_at: string;
  event_type: string;
  description: string;
  amount: number | null;
  requested_by: string | null;
  approved_by: string | null;
  executed_by: string | null;
  source: "Stripe";
  source_record: string;
  related_ids: string | null;
  notes: string | null;
  raw: any;
};

const iso = (unix: number) => new Date(unix * 1000).toISOString();
const money = (cents: number) => Math.round(cents) / 100;
const usd = (cents: number, currency?: string) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: (currency || "usd").toUpperCase() });
const join = (...ids: (string | null | undefined)[]) => ids.filter(Boolean).join("; ") || null;
const idOf = (x: any): string | null => (x ? (typeof x === "string" ? x : x.id) : null);

function chargeLabel(ch: any): string {
  const inv = typeof ch.invoice === "object" ? ch.invoice : null;
  const line = inv?.lines?.data?.[0];
  return (
    line?.description ||
    line?.price?.nickname ||
    ch.description ||
    (inv ? `Invoice ${inv.number || inv.id}` : "Payment")
  );
}

function slimCharge(ch: any) {
  const inv = typeof ch.invoice === "object" ? ch.invoice : null;
  return {
    id: ch.id,
    amount: ch.amount,
    amount_refunded: ch.amount_refunded,
    currency: ch.currency,
    status: ch.status,
    created: ch.created,
    description: ch.description,
    failure_code: ch.failure_code,
    failure_message: ch.failure_message,
    payment_intent: idOf(ch.payment_intent),
    invoice: inv ? { id: inv.id, number: inv.number, billing_reason: inv.billing_reason, subscription: idOf(inv.subscription) } : idOf(ch.invoice),
  };
}

export type MemberRefresh = { current_status?: string; canceled_on?: string | null; ended_on?: string | null; paused_now?: boolean };

export async function buildStripeEvents(m: Member, refresh: MemberRefresh = {}): Promise<EventRow[]> {
  const s = stripe();
  const cus = m.stripe_customer_id;
  const rows: EventRow[] = [];

  // Payments (succeeded and failed), with refunds
  const charges = await s.charges
    .list({ customer: cus, limit: 100, expand: ["data.invoice", "data.refunds"] } as any)
    .autoPagingToArray({ limit: 10000 });

  for (const ch of charges as any[]) {
    if (ch.status !== "succeeded" && ch.status !== "failed") continue;
    const inv = typeof ch.invoice === "object" ? ch.invoice : null;
    const label = chargeLabel(ch);
    const pi = idOf(ch.payment_intent);
    const failed = ch.status === "failed";
    const automatic = inv?.billing_reason === "subscription_cycle";
    rows.push({
      event_id: `STRIPE-${ch.id}`,
      stripe_customer_id: cus,
      member_name: m.member_name,
      occurred_at: iso(ch.created),
      event_type: failed ? "Payment failed" : "Payment succeeded",
      description: failed
        ? `${label}, ${usd(ch.amount, ch.currency)}, failed${ch.failure_message ? ` (${ch.failure_message})` : ""}`
        : `${label}, ${usd(ch.amount, ch.currency)}, paid`,
      amount: money(ch.amount),
      requested_by: null,
      approved_by: null,
      executed_by: automatic ? "Stripe automatic" : null,
      source: "Stripe",
      source_record: `${DASH}/payments/${pi || ch.id}`,
      related_ids: join(inv?.number ? `Invoice ${inv.number}` : null, inv?.id, idOf(inv?.subscription), pi),
      notes: ch.currency && ch.currency !== "usd" ? `Charged in ${ch.currency.toUpperCase()}` : null,
      raw: slimCharge(ch),
    });

    for (const r of (ch.refunds?.data || []) as any[]) {
      if (r.status === "failed" || r.status === "canceled") continue;
      rows.push({
        event_id: `STRIPE-${r.id}`,
        stripe_customer_id: cus,
        member_name: m.member_name,
        occurred_at: iso(r.created),
        event_type: "Refund",
        description: `Refund of ${usd(r.amount, r.currency)} on ${label}${r.reason ? ` (reason: ${r.reason.replace(/_/g, " ")})` : ""}${r.status !== "succeeded" ? ` [${r.status}]` : ""}`,
        amount: money(r.amount),
        requested_by: null,
        approved_by: null,
        executed_by: null,
        source: "Stripe",
        source_record: `${DASH}/payments/${pi || ch.id}`,
        related_ids: join(ch.id, inv?.number ? `Invoice ${inv.number}` : null, idOf(inv?.subscription)),
        notes: "Stripe does not record who issued the refund; check ClickUp/Freshdesk",
        raw: { id: r.id, amount: r.amount, currency: r.currency, status: r.status, reason: r.reason, created: r.created, charge: ch.id },
      });
    }
  }

  // Subscriptions: start, plan changes, cancellations
  const subs = (await s.subscriptions
    .list({ customer: cus, status: "all", limit: 100 } as any)
    .autoPagingToArray({ limit: 1000 })) as any[];
  subs.sort((a, b) => a.created - b.created);

  const productNames = new Map<string, string | null>();
  for (const sub of subs) {
    const pid = idOf(sub.items?.data?.[0]?.price?.product);
    if (pid && !productNames.has(pid)) productNames.set(pid, await productName(pid));
  }

  // Refresh the member's current status from their tracked subscription (or latest one if none tracked)
  const tracked = subs.find((x) => x.id === m.subscription_id) || subs[subs.length - 1];
  if (tracked) {
    refresh.current_status = tracked.status;
    refresh.canceled_on = tracked.canceled_at ? iso(tracked.canceled_at).slice(0, 10) : null;
    refresh.ended_on = tracked.ended_at ? iso(tracked.ended_at).slice(0, 10) : null;
    refresh.paused_now = !!tracked.pause_collection;
  }

  subs.forEach((sub, i) => {
    const item = sub.items?.data?.[0];
    const price = item?.price;
    const pid = idOf(price?.product);
    const product = pid ? productNames.get(pid) : null;
    const name = product || price?.nickname || "Subscription";
    const interval = price?.recurring?.interval ? `/${price.recurring.interval === "month" ? "mo" : price.recurring.interval}` : "";
    const priceText = price?.unit_amount != null ? `${usd(price.unit_amount * (item?.quantity || 1), price.currency)}${interval}` : "";
    const coupon = sub.discount?.coupon?.name || sub.discount?.coupon?.id;

    rows.push({
      event_id: `STRIPE-${sub.id}-created`,
      stripe_customer_id: cus,
      member_name: m.member_name,
      occurred_at: iso(sub.created),
      event_type: i === 0 ? "Signup" : "Plan change",
      description: `${name} subscription created${priceText ? `, ${priceText}` : ""}${coupon ? `, coupon ${coupon}` : ""}${sub.trial_end && sub.trial_end > sub.created ? `, trial until ${iso(sub.trial_end).slice(0, 10)}` : ""}`,
      amount: null,
      requested_by: null,
      approved_by: null,
      executed_by: null,
      source: "Stripe",
      source_record: `${DASH}/subscriptions/${sub.id}`,
      related_ids: join(sub.id, idOf(price?.product)),
      notes: i > 0 ? "New subscription on an existing customer: confirm in ClickUp whether this was an upgrade, downgrade, C2U or reactivation" : null,
      raw: { id: sub.id, status: sub.status, created: sub.created, product: name, price: price?.id, unit_amount: price?.unit_amount, coupon: coupon || null, pause_collection: sub.pause_collection || null, cancel_at: sub.cancel_at, canceled_at: sub.canceled_at, ended_at: sub.ended_at, cancellation_details: sub.cancellation_details || null },
    });

    if (sub.canceled_at) {
      const cd = sub.cancellation_details || {};
      const byStripe = cd.reason === "payment_failed" || cd.reason === "payment_disputed";
      const endText = sub.ended_at && sub.ended_at !== sub.canceled_at ? `, access ended ${iso(sub.ended_at).slice(0, 10)}` : "";
      rows.push({
        event_id: `STRIPE-${sub.id}-canceled`,
        stripe_customer_id: cus,
        member_name: m.member_name,
        occurred_at: iso(sub.canceled_at),
        event_type: "Cancellation processed",
        description: `${name} subscription canceled${cd.reason ? ` (${String(cd.reason).replace(/_/g, " ")})` : ""}${endText}${cd.comment ? `. Comment: ${cd.comment}` : ""}`,
        amount: null,
        requested_by: null,
        approved_by: null,
        executed_by: byStripe ? "Stripe automatic (failed payments)" : null,
        source: "Stripe",
        source_record: `${DASH}/subscriptions/${sub.id}`,
        related_ids: join(sub.id),
        notes: byStripe ? null : "Stripe does not record who canceled; check ClickUp/Freshdesk",
        raw: { id: sub.id, canceled_at: sub.canceled_at, ended_at: sub.ended_at, cancellation_details: cd },
      });
    } else if (sub.cancel_at && sub.status !== "canceled") {
      // Scheduled cancellation: Stripe doesn't say when it was scheduled, so it is logged as a note on the cancel date.
      rows.push({
        event_id: `STRIPE-${sub.id}-cancel-scheduled`,
        stripe_customer_id: cus,
        member_name: m.member_name,
        occurred_at: iso(sub.cancel_at),
        event_type: "Note",
        description: `${name} subscription is set to cancel on ${iso(sub.cancel_at).slice(0, 10)}`,
        amount: null,
        requested_by: null,
        approved_by: null,
        executed_by: null,
        source: "Stripe",
        source_record: `${DASH}/subscriptions/${sub.id}`,
        related_ids: join(sub.id),
        notes: "Scheduled, not yet happened. Date it was scheduled is not in Stripe.",
        raw: { id: sub.id, cancel_at: sub.cancel_at },
      });
    }
  });

  return rows;
}

async function syncOne(m: Member): Promise<{ ok: boolean; events: number; error?: string }> {
  try {
    const refresh: MemberRefresh = {};
    const rows = await buildStripeEvents(m, refresh);
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db().from("events").upsert(rows.slice(i, i + 500), { onConflict: "event_id" });
      if (error) throw new Error(error.message);
    }
    await db().from("members").update({ ...refresh, stripe_synced_at: new Date().toISOString(), stripe_sync_error: null, updated_at: new Date().toISOString() }).eq("stripe_customer_id", m.stripe_customer_id);
    return { ok: true, events: rows.length };
  } catch (e: any) {
    const msg = String(e?.message || e).slice(0, 500);
    await db().from("members").update({ stripe_synced_at: new Date().toISOString(), stripe_sync_error: msg }).eq("stripe_customer_id", m.stripe_customer_id);
    return { ok: false, events: 0, error: msg };
  }
}

// Syncs the members whose Stripe data is oldest, until the time budget runs out.
export async function runStripeSync(opts: { budgetMs: number; onlyCustomer?: string; concurrency?: number }) {
  const started = Date.now();
  const startedIso = new Date(started).toISOString();
  const { data: run } = await db().from("sync_runs").insert({ source: "Stripe" }).select("id").single();

  let q = db().from("members").select("*").is("exclude_reason", null);
  if (opts.onlyCustomer) q = q.eq("stripe_customer_id", opts.onlyCustomer);
  else q = q.or(`stripe_synced_at.is.null,stripe_synced_at.lt.${new Date(started - 12 * 3600 * 1000).toISOString()}`);
  const { data: queue, error } = await q.order("stripe_synced_at", { ascending: true, nullsFirst: true }).limit(1000);
  if (error) throw new Error(error.message);

  const members = (queue || []) as Member[];
  let next = 0, processed = 0, events = 0;
  const errors: { customer: string; error: string }[] = [];
  const workers = Array.from({ length: opts.concurrency || 4 }, async () => {
    while (next < members.length && Date.now() - started < opts.budgetMs) {
      const m = members[next++];
      const r = await syncOne(m);
      processed++;
      events += r.events;
      if (!r.ok) errors.push({ customer: m.stripe_customer_id, error: r.error! });
    }
  });
  await Promise.all(workers);

  const remaining = members.length - processed;
  const status = errors.length && !processed ? "error" : "success";
  if (run) {
    await db().from("sync_runs").update({ finished_at: new Date().toISOString(), status, rows_upserted: events, error: errors.length ? JSON.stringify(errors).slice(0, 4000) : null }).eq("id", run.id);
  }
  if (processed) await db().from("sources").update({ connected: true, last_synced_at: new Date().toISOString() }).eq("source", "Stripe");

  return { startedAt: startedIso, processed, events, remaining, errors };
}
