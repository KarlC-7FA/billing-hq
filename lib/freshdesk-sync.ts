import { db } from "./supabase";

// READ-ONLY: only GET requests to the Freshdesk API. No ticket is ever changed or replied to.
const DOMAIN = "https://sevenfigureagency.freshdesk.com";
const STATUS: Record<number, string> = { 2: "Open", 3: "Pending", 4: "Resolved", 5: "Closed" };

async function fd(path: string): Promise<any> {
  const key = process.env.FRESHDESK_KEY;
  if (!key) throw new Error("FRESHDESK_KEY is not set");
  const auth = "Basic " + Buffer.from(`${key}:X`).toString("base64");
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${DOMAIN}/api/v2${path}`, { headers: { Authorization: auth, "Content-Type": "application/json" } });
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") || 10) * 1000;
      await new Promise((r) => setTimeout(r, Math.min(wait, 30000)));
      continue;
    }
    if (res.status === 404) return null;
    if (res.status === 400) {
      const body = await res.text();
      if (/no contact/i.test(body)) return []; // email not in Freshdesk: no tickets
      throw new Error(`Freshdesk 400 on ${path.split("?")[0]}: ${body.slice(0, 200)}`);
    }
    if (!res.ok) throw new Error(`Freshdesk ${res.status} on ${path.split("?")[0]}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }
  throw new Error("Freshdesk rate limit: gave up after retries");
}

const trunc = (s: any, n = 500) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
// Drop quoted earlier messages so each event shows only what was newly written
const firstPart = (s: string) => String(s || "").split(/\n\s*On .{5,120}wrote:|\n-{2,}\s*Original Message|\nFrom: .+\nSent: /i)[0];

let agentNames: Map<number, string> | null = null;
async function agents(): Promise<Map<number, string>> {
  if (agentNames) return agentNames;
  agentNames = new Map();
  for (let page = 1; page <= 10; page++) {
    const list = await fd(`/agents?per_page=100&page=${page}`).catch(() => null);
    if (!list?.length) break;
    for (const a of list) agentNames.set(a.id, a.contact?.name || a.contact?.email || `Agent ${a.id}`);
    if (list.length < 100) break;
  }
  return agentNames;
}

type M = { stripe_customer_id: string; member_name: string; email: string | null; freshdesk_synced_at?: string | null; freshdesk_sync_error?: string | null };

async function syncMember(m: M): Promise<number> {
  if (!m.email) return 0;
  const names = await agents();
  const tickets: any[] = [];
  // After the first full load, only tickets changed since the last sync (with a 2-day overlap)
  const since = m.freshdesk_synced_at && !m.freshdesk_sync_error
    ? new Date(new Date(m.freshdesk_synced_at).getTime() - 2 * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z")
    : "2015-01-01T00:00:00Z";
  for (let page = 1; page <= 10; page++) {
    const batch = await fd(`/tickets?email=${encodeURIComponent(m.email)}&updated_since=${since}&include=stats&per_page=100&page=${page}`);
    if (!batch?.length) break;
    tickets.push(...batch);
    if (batch.length < 100) break;
  }

  const rows: any[] = [];
  for (const t of tickets) {
    const link = `${DOMAIN}/a/tickets/${t.id}`;
    const base = { stripe_customer_id: m.stripe_customer_id, member_name: m.member_name, source: "Freshdesk", source_record: link, amount: null, related_ids: `Ticket ${t.id}` };
    const agent = t.responder_id ? names.get(t.responder_id) : null;
    rows.push({
      ...base, event_id: `FRESHDESK-${t.id}-opened`, occurred_at: t.created_at, event_type: "Ticket opened",
      description: trunc(`Ticket #${t.id} opened: ${t.subject || "(no subject)"}${t.type ? ` [${t.type}]` : ""}`),
      requested_by: names.get(t.requester_id) || `Member (${m.email})`, approved_by: null, executed_by: agent ? `Assigned to ${agent}` : null, notes: null,
    });
    const closedAt = t.stats?.closed_at || t.stats?.resolved_at;
    if ((t.status === 4 || t.status === 5) && closedAt) {
      rows.push({
        ...base, event_id: `FRESHDESK-${t.id}-closed`, occurred_at: closedAt, event_type: "Ticket closed",
        description: `Ticket #${t.id} ${STATUS[t.status].toLowerCase()}: ${trunc(t.subject || "", 200)}`,
        requested_by: null, approved_by: null, executed_by: agent || null, notes: agent ? null : "Freshdesk does not record who closed it; no agent assigned",
      });
    }

    for (let page = 1; page <= 5; page++) {
      const convs = await fd(`/tickets/${t.id}/conversations?per_page=100&page=${page}`);
      if (!convs?.length) break;
      for (const c of convs) {
        const author = names.get(c.user_id) || null;
        const text = trunc(firstPart(c.body_text), 400);
        const type = c.private ? "Note" : c.incoming ? "Member reply" : "Email sent";
        rows.push({
          ...base, event_id: `FRESHDESK-conv-${c.id}`, occurred_at: c.created_at, event_type: type,
          description: trunc(c.private ? `Private note on #${t.id}: ${text}` : c.incoming ? `Member replied on #${t.id}: ${text}` : `Email to member on #${t.id}: ${text}`, 500),
          requested_by: c.incoming ? `Member (${c.from_email || m.email})` : null, approved_by: null,
          executed_by: c.incoming ? null : author, notes: null,
        });
      }
      if (convs.length < 100) break;
    }
  }
  if (rows.length) {
    const { error } = await db().from("events").upsert(rows, { onConflict: "event_id" });
    if (error) throw new Error(error.message);
  }
  return rows.length;
}

export async function runFreshdeskSync(opts: { budgetMs: number; onlyCustomer?: string; concurrency?: number }) {
  const started = Date.now();
  agentNames = null;
  const { data: run } = await db().from("sync_runs").insert({ source: "Freshdesk" }).select("id").single();
  let q = db().from("members").select("stripe_customer_id, member_name, email, freshdesk_synced_at, freshdesk_sync_error").is("exclude_reason", null);
  if (opts.onlyCustomer) q = q.eq("stripe_customer_id", opts.onlyCustomer);
  else q = q.or(`freshdesk_synced_at.is.null,freshdesk_synced_at.lt.${new Date(started - 12 * 3600 * 1000).toISOString()}`);
  const { data, error } = await q.order("freshdesk_synced_at", { ascending: true, nullsFirst: true }).limit(1000);
  if (error) throw new Error(error.message);
  const queue = (data || []) as M[];

  let next = 0, processed = 0, events = 0;
  const errors: { customer: string; error: string }[] = [];
  await agents();
  await Promise.all(Array.from({ length: opts.concurrency || 3 }, async () => {
    while (next < queue.length && Date.now() - started < opts.budgetMs) {
      const m = queue[next++];
      try {
        events += await syncMember(m);
        await db().from("members").update({ freshdesk_synced_at: new Date().toISOString(), freshdesk_sync_error: null }).eq("stripe_customer_id", m.stripe_customer_id);
      } catch (e: any) {
        const msg = String(e?.message || e).slice(0, 300);
        errors.push({ customer: m.stripe_customer_id, error: msg });
        await db().from("members").update({ freshdesk_synced_at: new Date().toISOString(), freshdesk_sync_error: msg }).eq("stripe_customer_id", m.stripe_customer_id);
      }
      processed++;
    }
  }));

  if (processed) await db().from("sources").update({ connected: true, last_synced_at: new Date().toISOString() }).eq("source", "Freshdesk");
  if (run) await db().from("sync_runs").update({ finished_at: new Date().toISOString(), status: errors.length && errors.length === processed ? "error" : "success", rows_upserted: events, error: errors.length ? JSON.stringify(errors.slice(0, 20)) : null }).eq("id", run.id);
  return { processed, events, remaining: queue.length - processed, errors: errors.slice(0, 10), errorCount: errors.length };
}
