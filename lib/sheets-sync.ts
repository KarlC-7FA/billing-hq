import { createHash } from "crypto";
import { db } from "./supabase";
import { readRange } from "./google";

// READ-ONLY: values are only read from these sheets, never written.
const RECON_ID = "1OvyKeJqgvR_bY31FBxefYmtak2lrmN6b53wH3gNncKA";
const CANCEL_ID = "1q0tbsw8dQZkXTnR0pdFOhyaMRnpDUkwduUb1NKdHVIo";
const RECON_URL = `https://docs.google.com/spreadsheets/d/${RECON_ID}`;
const CANCEL_URL = `https://docs.google.com/spreadsheets/d/${CANCEL_ID}`;

const norm = (s: any) => String(s ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const clean = (s: any) => String(s ?? "").replace(/\s+/g, " ").trim();
const trunc = (s: string, n = 500) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const hash = (...parts: any[]) => createHash("sha1").update(parts.map(clean).join("|")).digest("hex").slice(0, 16);
const truthy = (v: any) => /^(true|yes|y|x|✓|✔)$/i.test(clean(v));

// The sheets hold dates only (M/D/YYYY). Store them as noon US Eastern so they sort on the right day.
function sheetDate(v: any): string | null {
  const m = clean(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return null;
  let [, mo, d, y] = m;
  if (y.length === 2) y = `20${y}`;
  const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), 17, 0, 0)); // 12:00 ET (EST)
  if (isNaN(dt.getTime()) || Number(y) < 2015 || Number(y) > 2035) return null;
  return dt.toISOString();
}

type M = { stripe_customer_id: string; member_name: string; email: string | null };
async function memberIndex() {
  const { data, error } = await db().from("members").select("stripe_customer_id, member_name, email");
  if (error) throw new Error(error.message);
  const byEmail = new Map<string, M>(), byName = new Map<string, M>();
  for (const m of (data || []) as M[]) {
    if (m.email) byEmail.set(m.email.toLowerCase().trim(), m);
    byName.set(norm(m.member_name), m);
  }
  return (email: any, name: any): M | undefined => {
    const e = clean(email).toLowerCase();
    if (e && byEmail.has(e)) return byEmail.get(e);
    const n = norm(String(name ?? "").replace(/^(lpc|ap)\s*-\s*/i, ""));
    return n ? byName.get(n) : undefined;
  };
}

function headerIndex(header: string[]) {
  const h = header.map((x) => norm(x));
  return (...names: string[]) => {
    for (const n of names) { const i = h.indexOf(norm(n)); if (i >= 0) return i; }
    return -1;
  };
}

function reconType(type: string): string {
  const t = type.toLowerCase();
  if (t.includes("cancel")) return "Cancellation request";
  if (t.includes("c2u")) return "C2U";
  if (t.includes("pause")) return "Pause";
  if (t.includes("upgrade") || t.includes("downgrade")) return "Plan change";
  return "Note";
}

async function billingRecon(find: Awaited<ReturnType<typeof memberIndex>>) {
  const rows = await readRange(RECON_ID, "'People to Contact '!A1:V5000");
  const [header, ...data] = rows;
  const col = headerIndex(header || []);
  const iDate = col("Date"), iTicket = col("Ticket #"), iName = col("Name"), iEmail = col("Email add"), iNotes = col("notes"),
    iType = col("Billing Issue Type"), iInitial = col("Billing Issue Initial"), iIdeal = col("Ideal Member?"),
    iResolved = col("Resolution Date"), iAmount = col("Amount"), iPeriods = col("No of Period");
  const iExtra = iType >= 0 ? iType + 1 : -1; // unlabeled note column next to the issue type
  const out: any[] = [];
  let matched = 0;
  for (const r of data) {
    const m = find(r[iEmail], r[iName]);
    const opened = sheetDate(r[iDate]);
    if (!m || !opened) continue;
    matched++;
    const type = clean(r[iType]) || "Billing issue";
    const ticket = clean(r[iTicket]);
    // The unlabeled column next to the issue type usually holds the amount (e.g. 850); otherwise a short note
    const extra = clean(r[iExtra]);
    const extraIsAmount = /^\$?\d[\d,]*(\.\d+)?$/.test(extra);
    const notes = [clean(r[iNotes]), extraIsAmount ? "" : extra, clean(r[iInitial]) ? `initial: ${clean(r[iInitial])}` : ""].filter(Boolean).join("; ");
    const amount = clean(r[iAmount]) || (extraIsAmount ? (extra.startsWith("$") ? extra : `$${extra}`) : "");
    const key = hash(r[iDate], r[iEmail] || r[iName], ticket, type);
    const base = { stripe_customer_id: m.stripe_customer_id, member_name: m.member_name, source: "Billing Recon", source_record: RECON_URL, amount: null, related_ids: ticket ? `Ticket ${ticket}` : null, requested_by: null, approved_by: null, executed_by: null };
    out.push({
      ...base, event_id: `RECON-${key}-opened`, occurred_at: opened, event_type: reconType(type),
      description: trunc(`${type} logged in Billing Recon (People to Contact)${ticket ? `, ticket #${ticket}` : ""}${notes ? `. Notes: ${notes}` : ""}${amount ? `. Amount in sheet: ${amount}` : ""}${clean(r[iPeriods]) ? `, ${clean(r[iPeriods])} period(s)` : ""}${clean(r[iIdeal]) ? `. Ideal member: ${clean(r[iIdeal])}` : ""}`),
      notes: amount ? "Amount typed in the sheet; Stripe is the true amount. Sheet has the date only." : "Sheet has the date only, no time.",
    });
    const resolved = sheetDate(r[iResolved]);
    if (resolved) {
      out.push({
        ...base, event_id: `RECON-${key}-resolved`, occurred_at: resolved, event_type: "Status change",
        description: `${type} marked resolved in Billing Recon${ticket ? ` (ticket #${ticket})` : ""}`,
        notes: "Sheet has the date only, no time. It does not record who resolved it.",
      });
    }
  }
  return { rows: data.length, matched, events: out };
}

async function cancellations(find: Awaited<ReturnType<typeof memberIndex>>) {
  const out: any[] = [];
  let rowsRead = 0, matched = 0;
  for (const [tab, label] of [["(do not edit) 7FA Member Cancellations", "Member Cancellations"], ["(do not edit) 7FA LaunchpadCancelations", "Launchpad Cancelations"]] as const) {
    const rows = await readRange(CANCEL_ID, `'${tab}'!A1:Z5000`);
    const [header, ...data] = rows;
    rowsRead += data.length;
    const col = headerIndex(header || []);
    const iTicket = col("Ticket No"), iCoach = col("Coach / Mentor"), iName = col("Name"), iEmail = col("E-mail"), iDate = col("Date Cancelled"),
      iFee = col("Monthly Fee"), iTotal = col("Total Billed"), iMonths = col("# of months active"), iType = col("Membership Type"),
      iFb = col("Removed from Facebook"), iMail = col("Sent Confirmation eMail"), iMet = col("Met with Justin/Esteban"), iSurvey = col("Completed Survey"),
      iReason = col("REASON"), iNotes = col("Notes"), iStatus = col("Cancellation Status"), iReturn = col("Planning to return on");
    for (const r of data) {
      const m = find(r[iEmail], r[iName]);
      const when = sheetDate(r[iDate]);
      if (!m || !when) continue;
      matched++;
      const ticket = clean(r[iTicket]);
      const steps = [
        iFb >= 0 && `removed from Facebook: ${truthy(r[iFb]) ? "yes" : "no"}`,
        iMail >= 0 && `confirmation email: ${truthy(r[iMail]) ? "yes" : "no"}`,
        iMet >= 0 && `met with Justin/Esteban: ${truthy(r[iMet]) ? "yes" : "no"}`,
        iSurvey >= 0 && `survey: ${truthy(r[iSurvey]) ? "yes" : "no"}`,
      ].filter(Boolean).join(", ");
      const parts = [
        `Churn logged in Cancellation Tracking (${label})`,
        clean(r[iType]) && `membership: ${clean(r[iType])}`,
        clean(r[iReason]) && `reason: ${clean(r[iReason])}`,
        clean(r[iStatus]) && `status: ${clean(r[iStatus])}`,
        clean(r[iMonths]) && `${clean(r[iMonths])} month(s) active`,
        clean(r[iFee]) && `monthly fee in sheet ${clean(r[iFee])}`,
        clean(r[iTotal]) && `total billed in sheet ${clean(r[iTotal])}`,
        clean(r[iCoach]) && `coach: ${clean(r[iCoach])}`,
        clean(r[iReturn]) && `planning to return: ${clean(r[iReturn])}`,
      ].filter(Boolean).join("; ");
      out.push({
        event_id: `CANCELTRK-${hash(tab, r[iDate], r[iEmail] || r[iName], ticket)}`,
        stripe_customer_id: m.stripe_customer_id, member_name: m.member_name, occurred_at: when, event_type: "Cancellation processed",
        description: trunc(`${parts}.${clean(r[iNotes]) ? ` Notes: ${clean(r[iNotes])}` : ""}${steps ? ` Offboarding: ${steps}.` : ""}`, 700),
        amount: null, requested_by: null, approved_by: null, executed_by: null,
        source: "Cancellation Tracking", source_record: CANCEL_URL, related_ids: ticket ? `Ticket ${ticket}` : null,
        notes: "Amounts here are typed in the sheet; Stripe is the true amount. Sheet has the date only.",
      });
    }
  }
  return { rows: rowsRead, matched, events: out };
}

async function upsert(rows: any[]) {
  // De-duplicate within the batch (identical rows in the sheet would share an id)
  const uniq = [...new Map(rows.map((r) => [r.event_id, r])).values()];
  for (let i = 0; i < uniq.length; i += 500) {
    const { error } = await db().from("events").upsert(uniq.slice(i, i + 500), { onConflict: "event_id" });
    if (error) throw new Error(error.message);
  }
  return uniq.length;
}

export async function runSheetsSync() {
  const find = await memberIndex();
  const result: Record<string, any> = {};
  for (const [source, fn] of [["Billing Recon", billingRecon], ["Cancellation Tracking", cancellations]] as const) {
    const { data: run } = await db().from("sync_runs").insert({ source }).select("id").single();
    try {
      const r = await fn(find);
      const n = await upsert(r.events);
      await db().from("sources").update({ connected: true, last_synced_at: new Date().toISOString() }).eq("source", source);
      if (run) await db().from("sync_runs").update({ finished_at: new Date().toISOString(), status: "success", rows_upserted: n }).eq("id", run.id);
      result[source] = { sheetRows: r.rows, matchedRows: r.matched, events: n };
    } catch (e: any) {
      const msg = String(e?.message || e).slice(0, 500);
      if (run) await db().from("sync_runs").update({ finished_at: new Date().toISOString(), status: "error", error: msg }).eq("id", run.id);
      result[source] = { error: msg };
    }
  }
  return result;
}
