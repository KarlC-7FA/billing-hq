import { db } from "./supabase";

// READ-ONLY: only GET requests to the ClickUp API. Nothing in ClickUp is ever changed.
const API = "https://api.clickup.com/api/v2";
const LIST_ID = "92236910"; // Member Success > Billing > Billing Tracker 2.0
const F = {
  email: "35a16204-51fa-41f6-9eb9-4b16894c390b",
  theirEmail: "3a1250f8-b1b9-41ef-a361-7a4d6a525aa1",
  memberName: "297dd7ad-e58b-41fc-bbe5-bbed308e505a",
  billingRequest: "8410fa47-8dfa-4458-a91e-3b627c97ca2f",
  taskType: "64dafe50-3530-4c73-9482-e0990907ced6",
  reason: "275246a8-6017-4a92-a7ac-a1a615eec5b9",
  nextSteps: "fc4229cd-4057-4673-99c1-58a79374ed64",
  newRate: "5281b3ee-93f9-4bc3-bc53-e369f167b90a",
  newSub: "7758fe1e-426d-44cc-bb38-5d90d77e923f",
  billingDate: "af0eae85-972e-4341-9b4e-e290ebba08a3",
};
const APPROVAL = /\b(proceed|approv|good to (offboard|go|cancel)|go ahead|ok(ay)? to (cancel|refund|process))/i;
// A short instruction, not a question and not a pasted email thread
const isApproval = (text: string) => {
  const t = (text || "").trim();
  return t.length > 0 && t.length <= 300 && !t.includes("?") && !/^(hello|hi|dear)\b[^@]*$/im.test(t.split("\n")[0]) && APPROVAL.test(t);
};

async function cu(path: string): Promise<any> {
  const token = process.env.CLICKUP_TOKEN;
  if (!token) throw new Error("CLICKUP_TOKEN is not set");
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${API}${path}`, { headers: { Authorization: token } });
    if (res.status === 429) {
      const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
      await new Promise((r) => setTimeout(r, Math.min(Math.max(reset - Date.now(), 2000), 30000)));
      continue;
    }
    if (!res.ok) throw new Error(`ClickUp ${res.status} on ${path.split("?")[0]}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }
  throw new Error("ClickUp rate limit: gave up after retries");
}

const iso = (ms: any) => (ms ? new Date(Number(ms)).toISOString() : null);
const trunc = (s: any, n = 500) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const field = (t: any, id: string) => t.custom_fields?.find((f: any) => f.id === id);
function fieldText(t: any, id: string): string | null {
  const f = field(t, id);
  if (!f || f.value == null || f.value === "") return null;
  if (f.type === "drop_down") {
    const opts = f.type_config?.options || [];
    const v = f.value;
    const opt = typeof v === "object" ? v : opts.find((o: any) => o.orderindex === v || o.id === v);
    return opt?.name ?? null;
  }
  if (f.type === "date") return iso(f.value)?.slice(0, 10) ?? null;
  return String(f.value).trim() || null;
}
const who = (u: any) => (!u ? null : u.id === -1 || u.username === "ClickBot" ? "ClickBot (automation)" : u.username || u.email || null);

function requestEventType(req: string | null, taskType: string | null): string {
  const r = `${req || ""} ${taskType || ""}`.toLowerCase();
  if (r.includes("cancel")) return "Cancellation request";
  if (r.includes("c2u")) return "C2U";
  if (r.includes("pause")) return "Pause";
  if (r.includes("upgrade") || r.includes("downgrade") || r.includes("->")) return "Plan change";
  return "Note";
}

type Member = { stripe_customer_id: string; member_name: string; email: string | null };
let memberIndex: { byEmail: Map<string, Member>; byName: Map<string, Member> } | null = null;
async function members() {
  if (memberIndex) return memberIndex;
  const { data, error } = await db().from("members").select("stripe_customer_id, member_name, email");
  if (error) throw new Error(error.message);
  const byEmail = new Map<string, Member>(), byName = new Map<string, Member>();
  for (const m of (data || []) as Member[]) {
    if (m.email) byEmail.set(m.email.toLowerCase().trim(), m);
    byName.set(norm(m.member_name), m);
  }
  memberIndex = { byEmail, byName };
  return memberIndex;
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

function taskEmail(t: any): string | null {
  const e = fieldText(t, F.email) || fieldText(t, F.theirEmail);
  if (e && e.includes("@")) return e.toLowerCase().trim();
  const m = String(t.markdown_description || t.description || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m ? m[0].toLowerCase() : null;
}
// "5097 - Nicholas White", "5115 - LPC - Hartford Matthews", "5099 - Austin Benoit - AP", "Jason Carruthers"
// Older format: "Andrew Engel - Ticket 1307"
function parseName(name: string): { ticket: string | null; person: string } {
  let ticket: string | null = null;
  const tk = name.match(/\b(?:ticket|tkt)\s*#?\s*(\d{3,6})\b/i);
  if (tk) { ticket = tk[1]; name = name.replace(tk[0], ""); }
  const parts = name.split(/\s+-\s+|\s+-$|^-\s+/).map((p) => p.trim()).filter(Boolean);
  if (!ticket && /^\d{3,6}$/.test(parts[0] || "")) ticket = parts.shift()!;
  else if (/^\d{3,6}$/.test(parts[0] || "")) parts.shift();
  const person = parts.filter((p) => !/^(lpc|ap|orss|c2u|titan|elite|accelerate)$/i.test(p)).join(" ").replace(/\(.*?\)/g, "").trim();
  return { ticket, person };
}

async function allComments(taskId: string): Promise<any[]> {
  const out: any[] = [];
  let q = "";
  for (let i = 0; i < 20; i++) {
    const r = await cu(`/task/${taskId}/comment${q}`);
    const batch = r.comments || [];
    out.push(...batch);
    if (batch.length < 25) break;
    const last = batch[batch.length - 1];
    q = `?start=${last.date}&start_id=${last.id}`;
  }
  return out;
}

async function syncTask(t: any, status: any) {
  const idx = await members();
  const email = taskEmail(t);
  const { ticket, person } = parseName(t.name || "");
  let member: Member | undefined, matchedBy: string | null = null;
  if (email && idx.byEmail.has(email)) { member = idx.byEmail.get(email); matchedBy = "email"; }
  else {
    const n = norm(fieldText(t, F.memberName) || person);
    if (n && idx.byName.has(n)) { member = idx.byName.get(n); matchedBy = "name"; }
  }
  if (!member && ticket) {
    // Freshdesk ticket number in the task name → the member that ticket belongs to
    const { data } = await db().from("events").select("stripe_customer_id, member_name").eq("event_id", `FRESHDESK-${ticket}-opened`).maybeSingle();
    if (data) { member = { stripe_customer_id: data.stripe_customer_id, member_name: data.member_name, email: null }; matchedBy = "ticket"; }
  }
  const req = fieldText(t, F.billingRequest), taskType = fieldText(t, F.taskType);

  await db().from("clickup_tasks").upsert({
    task_id: t.id, name: t.name, status: t.status?.status, billing_request: req, task_type: taskType, email,
    stripe_customer_id: member?.stripe_customer_id ?? null, matched_by: matchedBy, ticket_number: ticket,
    creator: who(t.creator), date_created: iso(t.date_created), date_updated: iso(t.date_updated), date_closed: iso(t.date_closed),
    url: t.url, synced_at: new Date().toISOString(),
  }, { onConflict: "task_id" });
  if (!member) return 0;

  const comments = await allComments(t.id);
  const base = {
    stripe_customer_id: member.stripe_customer_id, member_name: member.member_name, source: "ClickUp",
    source_record: t.url, amount: null as number | null,
  };
  const related = [ticket ? `Ticket ${ticket}` : null, `ClickUp task ${t.id}`].filter(Boolean).join("; ");
  const reqLabel = req || taskType || "Billing";
  const rows: any[] = [];

  // Requested: task created
  const reason = fieldText(t, F.reason), next = fieldText(t, F.nextSteps), rate = fieldText(t, F.newRate), newSub = fieldText(t, F.newSub);
  rows.push({
    ...base, event_id: `CLICKUP-${t.id}-created`, occurred_at: iso(t.date_created), event_type: requestEventType(req, taskType),
    description: trunc(`${reqLabel} task opened in Billing Tracker${taskType && taskType !== req ? ` (${taskType})` : ""}${newSub ? `; new subscription: ${newSub}` : ""}${rate ? ` at $${Number(rate) > 10000 ? (Number(rate) / 100).toFixed(2) : rate}` : ""}${reason ? `. Reason: ${reason}` : ""}${next ? `. Next steps: ${next}` : ""}`),
    requested_by: who(t.creator), approved_by: null, executed_by: null, related_ids: related,
    notes: rate ? "Amount typed in ClickUp; Stripe is the true amount" : null,
  });

  // Approvals found in comments (who said proceed / approved / good to offboard)
  const approvals = comments
    .filter((c) => c.user && c.user.id !== -1 && isApproval(c.comment_text))
    .sort((a, b) => Number(a.date) - Number(b.date));
  const approvers = [...new Set(approvals.map((c) => who(c.user)))].filter(Boolean).join(", ") || null;

  // Status changes
  for (const raw of (status?.status_history || []) as any[]) {
    // The API nests the start time: { total_time: { by_minute, since } }
    const s = { ...raw, since: raw.since ?? raw.total_time?.since };
    if (!s.since || s.type === "open" && Number(s.since) - Number(t.date_created) < 120000) continue;
    const name = String(s.status);
    const isApprovalStatus = /proceed/i.test(name);
    const isClosed = s.type === "closed";
    const checkDoers = isClosed ? checklistDoers(t) : null;
    rows.push({
      ...base, event_id: `CLICKUP-${t.id}-status-${name.replace(/\W+/g, "_")}-${s.since}`, occurred_at: iso(s.since),
      event_type: isApprovalStatus ? (/cancel/i.test(name) ? "Cancellation approved" : "Status change") : "Status change",
      description: isClosed ? `Billing Tracker task closed (${reqLabel})` : `Billing Tracker status → ${name}`,
      requested_by: null,
      approved_by: isApprovalStatus ? approvers : null,
      executed_by: isClosed ? checkDoers : null,
      related_ids: related,
      notes: isApprovalStatus && !approvers ? "Approver not named in comments" : isClosed && !checkDoers ? "No completed checklist items show who executed" : null,
    });
  }

  // Comments, as notes from whoever wrote them
  for (const c of comments) {
    if (!c.comment_text?.trim()) continue;
    const bot = c.user?.id === -1;
    const approval = !bot && isApproval(c.comment_text);
    rows.push({
      ...base, event_id: `CLICKUP-comment-${c.id}`, occurred_at: iso(c.date), event_type: "Note",
      description: trunc(`${who(c.user)}: ${c.comment_text}`, 600),
      requested_by: null, approved_by: approval ? who(c.user) : null, executed_by: bot ? "ClickBot (automation)" : who(c.user),
      related_ids: related, notes: null,
    });
  }

  const clean = rows.filter((r) => r.occurred_at);
  const { error } = await db().from("events").upsert(clean, { onConflict: "event_id" });
  if (error) throw new Error(error.message);
  return clean.length;
}

function checklistDoers(t: any): string | null {
  const names: string[] = [];
  for (const cl of t.checklists || []) for (const it of cl.items || []) if (it.resolved && it.assignee?.username) names.push(it.assignee.username);
  const uniq = [...new Set(names)];
  if (uniq.length) return uniq.join(", ");
  const a = (t.assignees || []).map((x: any) => x.username).filter(Boolean);
  return a.length ? a.join(", ") : null;
}

// Walks Billing Tracker tasks oldest-updated first from the saved cursor, until the time budget runs out.
export async function runClickUpSync(opts: { budgetMs: number; fromScratch?: boolean }) {
  const started = Date.now();
  memberIndex = null;
  const { data: src } = await db().from("sources").select("cursor").eq("source", "ClickUp").single();
  let cursor = opts.fromScratch ? "0" : (src?.cursor || "0");
  const { data: run } = await db().from("sync_runs").insert({ source: "ClickUp" }).select("id").single();
  let processed = 0, events = 0, matched = 0, done = false;
  const errors: string[] = [];
  const queryFrom = cursor; // fixed for this run so page numbers stay consistent

  outer: for (let page = 0; page < 200; page++) {
    const r = await cu(`/list/${LIST_ID}/task?archived=false&include_closed=true&subtasks=false&include_markdown_description=true&order_by=updated&reverse=true&date_updated_gt=${queryFrom}&page=${page}`);
    const tasks: any[] = r.tasks || [];
    if (!tasks.length) { done = true; break; }
    const ids = tasks.map((t) => t.id);
    let statuses: Record<string, any> = {};
    try { statuses = await cu(`/task/bulk_time_in_status/task_ids?${ids.map((i) => `task_ids=${i}`).join("&")}`); } catch (e: any) { errors.push(`time in status: ${e.message}`); }
    for (const t of tasks) {
      if (Date.now() - started > opts.budgetMs) break outer;
      try {
        const n = await syncTask(t, statuses[t.id]);
        if (n) { matched++; events += n; }
      } catch (e: any) { errors.push(`${t.id}: ${String(e.message).slice(0, 200)}`); }
      processed++;
      cursor = String(Math.max(Number(cursor), Number(t.date_updated) - 1));
    }
    if (r.last_page || tasks.length < 100) { done = true; break; }
  }

  await db().from("sources").update({ cursor, connected: true, last_synced_at: new Date().toISOString() }).eq("source", "ClickUp");
  if (run) await db().from("sync_runs").update({ finished_at: new Date().toISOString(), status: errors.length && !processed ? "error" : "success", rows_upserted: events, error: errors.length ? JSON.stringify(errors.slice(0, 20)) : null }).eq("id", run.id);
  return { processed, matchedTasks: matched, events, caughtUp: done, errors: errors.slice(0, 10), errorCount: errors.length };
}
