import { db } from "./supabase";

// READ-ONLY: the token only has data.records:read and schema.bases:read on the MHT base.
const BASE = "appRmtbUWDPQNJt1j";
const TABLE = "tblAkEkqqTHartr8Q"; // Members Consolidated
const F = {
  name: "fldcHBIyrECuEMABZ", email: "fldIhwgOLOEh0u68G", partnerEmail: "fld9kTqbcEskfXLmA", secondaryEmails: "fld3jUHvWcZV8y7UP",
  membershipType: "fldufTCKj9klv17jL", billingAmount: "fldJhqyNMNQn9SsTV", trafficLight: "flduV8M1HM8YxjF4B", coach: "fldiqutaUIi4FHl7S",
  startDate: "fld0ikbjkwKsJ6z6W", status: "fldefEbdhajRlzRjx", cancelDate: "fldpxumsAXDrCRXIC", healthUpdate: "fldALhjCrjdqy3mQs",
  trafficAtCancel: "fldWYlAqCJrfDAJC9", whoCanceled: "fldxwzIQcx9zYax6S", finalBilledMonth: "fldjX99BKqsLCN8vz", notes: "fldMOEiRWO5SC5Sci",
};

const val = (v: any): string | null => {
  if (v == null || v === "") return null;
  if (typeof v === "object" && !Array.isArray(v)) return v.name ?? v.email ?? null;
  if (Array.isArray(v)) return v.map(val).filter(Boolean).join(", ") || null;
  return String(v).trim() || null;
};
const norm = (s: any) => String(s ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const trunc = (s: string, n = 500) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
// Airtable dates are YYYY-MM-DD with no time: store at noon US Eastern
const day = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? new Date(`${d.slice(0, 10)}T17:00:00Z`).toISOString() : null);

async function fetchAll(): Promise<any[]> {
  const token = process.env.AIRTABLE_TOKEN;
  if (!token) throw new Error("AIRTABLE_TOKEN is not set");
  const fields = Object.values(F).map((f) => `fields[]=${f}`).join("&");
  const out: any[] = [];
  let offset = "";
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`https://api.airtable.com/v0/${BASE}/${TABLE}?${fields}&returnFieldsByFieldId=true&pageSize=100${offset ? `&offset=${offset}` : ""}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 30000)); i--; continue; }
    if (!res.ok) throw new Error(`Airtable ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    out.push(...(j.records || []));
    if (!j.offset) break;
    offset = j.offset;
  }
  return out;
}

export async function runAirtableSync(preloaded?: any[]) {
  const { data: run } = await db().from("sync_runs").insert({ source: "Airtable" }).select("id").single();
  try {
    const { data: members, error } = await db().from("members").select("stripe_customer_id, member_name, email");
    if (error) throw new Error(error.message);
    const byEmail = new Map<string, any>(), byName = new Map<string, any>();
    for (const m of members || []) { if (m.email) byEmail.set(m.email.toLowerCase().trim(), m); byName.set(norm(m.member_name), m); }

    const all = preloaded ?? (await fetchAll());
    // A member can have more than one Airtable record: prefer the Active one, then the latest start date
    const rank = (r: any) => (val(r.fields?.[F.status]) === "Active" ? "1" : "0") + (val(r.fields?.[F.startDate]) || "");
    const records = [...all].sort((a, b) => rank(b).localeCompare(rank(a)));
    const events: any[] = [];
    let matched = 0;
    const seen = new Set<string>();
    for (const r of records) {
      const f = r.fields || {};
      const emails = [val(f[F.email]), val(f[F.partnerEmail]), ...(val(f[F.secondaryEmails]) || "").split(/[,;\s]+/)]
        .filter(Boolean).map((e) => e!.toLowerCase().trim());
      let m = emails.map((e) => byEmail.get(e)).find(Boolean);
      if (!m) m = byName.get(norm(val(f[F.name])));
      if (!m || seen.has(m.stripe_customer_id)) continue; // first matching Airtable record wins
      seen.add(m.stripe_customer_id);
      matched++;

      const snap = {
        record_id: r.id, membership_type: val(f[F.membershipType]), billing_amount: f[F.billingAmount] ?? null,
        status: val(f[F.status]), traffic_light: val(f[F.trafficLight]), coach: val(f[F.coach]),
        start_date: val(f[F.startDate]), cancel_date: val(f[F.cancelDate]), who_canceled: val(f[F.whoCanceled]),
        traffic_light_at_cancel: val(f[F.trafficAtCancel]), final_billed_month: val(f[F.finalBilledMonth]),
        health_update: val(f[F.healthUpdate]) ? trunc(val(f[F.healthUpdate])!, 800) : null,
      };
      await db().from("members").update({ airtable: snap, airtable_synced_at: new Date().toISOString() }).eq("stripe_customer_id", m.stripe_customer_id);

      const link = `https://airtable.com/${BASE}/${TABLE}/${r.id}`;
      const base = { stripe_customer_id: m.stripe_customer_id, member_name: m.member_name, source: "Airtable", source_record: link, amount: null, approved_by: null, executed_by: null, related_ids: `Airtable ${r.id}` };
      const started = day(snap.start_date);
      if (started) events.push({
        ...base, event_id: `AIRTABLE-${r.id}-start`, occurred_at: started, event_type: "Signup",
        description: `Start date in the Member Health Tracker${snap.membership_type ? `; membership: ${snap.membership_type}` : ""}${snap.coach ? `; coach: ${snap.coach}` : ""}`,
        requested_by: null, notes: "Airtable has the date only, no time.",
      });
      const canceled = day(snap.cancel_date);
      if (canceled) events.push({
        ...base, event_id: `AIRTABLE-${r.id}-cancel`, occurred_at: canceled, event_type: "Cancellation processed",
        description: trunc(`Cancel date in the Member Health Tracker${snap.status ? `; status: ${snap.status}` : ""}${snap.traffic_light_at_cancel ? `; traffic light at cancelation: ${snap.traffic_light_at_cancel}` : ""}${snap.final_billed_month ? `; final billed month: ${snap.final_billed_month.slice(0, 7)}` : ""}${snap.who_canceled ? `; who canceled: ${snap.who_canceled}` : ""}`),
        requested_by: snap.who_canceled, notes: "Airtable has the date only, no time.",
      });
    }
    for (let i = 0; i < events.length; i += 500) {
      const { error: e } = await db().from("events").upsert(events.slice(i, i + 500), { onConflict: "event_id" });
      if (e) throw new Error(e.message);
    }
    await db().from("sources").update({ connected: true, last_synced_at: new Date().toISOString() }).eq("source", "Airtable");
    if (run) await db().from("sync_runs").update({ finished_at: new Date().toISOString(), status: "success", rows_upserted: events.length }).eq("id", run.id);
    return { airtableRecords: all.length, matchedMembers: matched, events: events.length };
  } catch (e: any) {
    const msg = String(e?.message || e).slice(0, 500);
    if (run) await db().from("sync_runs").update({ finished_at: new Date().toISOString(), status: "error", error: msg }).eq("id", run.id);
    throw e;
  }
}
