import { notFound } from "next/navigation";
import { db, Member, BillingEvent } from "@/lib/supabase";
import { fmtDate, fmtET, fmtMoney } from "@/lib/format";

export const dynamic = "force-dynamic";

const TYPE_CLASS: Record<string, string> = {
  "Payment succeeded": "good",
  "Payment failed": "bad",
  Refund: "warn",
  Signup: "info",
  "Plan change": "info",
  "Cancellation processed": "red",
  "Cancellation request": "warn",
  "Cancellation approved": "warn",
  "Ticket opened": "info",
  "Ticket closed": "",
  "Email sent": "",
  "Member reply": "info",
  Pause: "warn",
  Resume: "info",
  C2U: "info",
};

// Where each event came from: the tool's own site icon, its name and a colour for the ladder node
const SOURCES: Record<string, { domain: string; color: string; open: string }> = {
  Stripe: { domain: "stripe.com", color: "#635bff", open: "Open in Stripe" },
  ClickUp: { domain: "clickup.com", color: "#7b68ee", open: "Open in ClickUp" },
  Freshdesk: { domain: "freshdesk.com", color: "#25c16f", open: "Open in Freshdesk" },
  Slack: { domain: "slack.com", color: "#e01e5a", open: "Open in Slack" },
  "Billing Recon": { domain: "sheets.google.com", color: "#0f9d58", open: "Open Billing Recon" },
  "Cancellation Tracking": { domain: "sheets.google.com", color: "#0f9d58", open: "Open Cancellation Tracking" },
  Airtable: { domain: "airtable.com", color: "#fcb400", open: "Open in Airtable" },
};
const icon = (source: string) => `https://www.google.com/s2/favicons?domain=${SOURCES[source]?.domain || "example.com"}&sz=64`;

const monthKey = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "long", year: "numeric" });

export default async function MemberPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ order?: string; type?: string; src?: string }>;
}) {
  const { id } = await params;
  const { order = "desc", type = "", src = "" } = await searchParams;

  const { data: m } = await db().from("members").select("*").eq("stripe_customer_id", id).maybeSingle();
  if (!m) notFound();
  const member = m as Member;

  let q = db().from("events").select("*").eq("stripe_customer_id", id)
    .order("occurred_at", { ascending: order === "asc" }).order("source").limit(5000);
  if (type) q = q.eq("event_type", type);
  if (src) q = q.eq("source", src);
  const { data: evData } = await q;
  const events = (evData || []) as BillingEvent[];

  const { data: allTypes } = await db().from("events").select("event_type, amount, source").eq("stripe_customer_id", id).limit(5000);
  const typeCounts = new Map<string, number>();
  const srcCounts = new Map<string, number>();
  let paid = 0, refunded = 0, failed = 0;
  for (const e of (allTypes || []) as { event_type: string; amount: number | null; source: string }[]) {
    srcCounts.set(e.source, (srcCounts.get(e.source) || 0) + 1);
    typeCounts.set(e.event_type, (typeCounts.get(e.event_type) || 0) + 1);
    if (e.event_type === "Payment succeeded") paid += Number(e.amount || 0);
    if (e.event_type === "Refund") refunded += Number(e.amount || 0);
    if (e.event_type === "Payment failed") failed++;
  }
  const base = `/member/${id}`;
  const link = (o: string, t: string, sr: string = src) => `${base}?order=${o}${t ? `&type=${encodeURIComponent(t)}` : ""}${sr ? `&src=${encodeURIComponent(sr)}` : ""}`;

  let lastMonth = "";

  return (
    <>
      <a className="back" href="/">← All members</a>
      <div className="eyebrow">{member.product}{member.current_status ? ` · ${member.current_status}` : ""}</div>
      <h1>{member.member_name}</h1>
      <p className="muted">
        {member.email} · {member.stripe_customer_id} ·{" "}
        <a href={`https://dashboard.stripe.com/acct_1GSR57Bldd44JQFE/customers/${member.stripe_customer_id}`} target="_blank" rel="noreferrer">Open in Stripe ↗</a>
      </p>

      <div className="panel grid">
        <div><span>Product</span>{member.product}</div>
        <div><span>Status now</span>{member.current_status}{member.paused_now ? " · paused" : ""}</div>
        <div><span>List price</span>{fmtMoney(member.monthly_list_price)}/mo{member.discount ? ` · ${member.discount}` : ""}</div>
        <div><span>Start date</span>{fmtDate(member.start_date) || "—"}</div>
        <div><span>Canceled on</span>{fmtDate(member.canceled_on) || "—"}</div>
        {member.launchpad_enrollment_date && <div><span>Launchpad enrollment</span>{fmtDate(member.launchpad_enrollment_date)} · {fmtMoney(member.enrollment_amount)}</div>}
        <div><span>Paid in Stripe (all time)</span>{fmtMoney(paid)}</div>
        <div><span>Refunded</span>{fmtMoney(refunded)}</div>
        <div><span>Failed payments</span>{failed}</div>
        <div><span>Stripe synced</span>{member.stripe_synced_at ? fmtET(member.stripe_synced_at) : "Not yet"}</div>
        {member.ghl_managed_sub && <div><span>Subscription</span>Managed through GHL</div>}
        {member.exclude_reason && <div><span>Excluded from Phase 1</span>{member.exclude_reason}</div>}
      </div>
      {member.notes && <p className="muted" style={{ marginTop: 12 }}>Note: {member.notes}</p>}
      {member.airtable && (
        <>
          <h2>Member Health Tracker (Airtable, current)</h2>
          <div className="panel grid">
            <div><span>Membership type</span>{member.airtable.membership_type || "—"}</div>
            <div><span>Status</span>{member.airtable.status || "—"}</div>
            <div><span>Traffic light</span>{member.airtable.traffic_light || "—"}</div>
            <div><span>Billing amount (Airtable)</span>{member.airtable.billing_amount != null ? fmtMoney(member.airtable.billing_amount) : "—"}</div>
            <div><span>Coach</span>{member.airtable.coach || "—"}</div>
            {member.airtable.who_canceled && <div><span>Who canceled</span>{member.airtable.who_canceled}</div>}
            {member.airtable.health_update && <div style={{ gridColumn: "1 / -1" }}><span>Most recent health update</span>{member.airtable.health_update}</div>}
          </div>
          <p className="sub" style={{ marginTop: 6 }}>Airtable keeps only the current value, so these are a snapshot, not history. Stripe is the true amount.</p>
        </>
      )}

      <h2>Billing history ({events.length})</h2>
      <div className="filters">
        <a className={!src ? "on" : ""} href={link(order, type, "")}>All sources</a>
        {[...srcCounts.entries()].sort().map(([sname, n]) => (
          <a key={sname} className={src === sname ? "on" : ""} href={link(order, type, sname)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="chip-icon" src={icon(sname)} alt="" /> {sname} ({n})
          </a>
        ))}
        <span style={{ flex: 1 }} />
        <a href={link(order === "asc" ? "desc" : "asc", type)}>{order === "asc" ? "Oldest first ↑" : "Newest first ↓"}</a>
      </div>
      <div className="filters">
        <a className={!type ? "on" : ""} href={link(order, "")}>All events</a>
        {[...typeCounts.entries()].sort().map(([t, n]) => (
          <a key={t} className={type === t ? "on" : ""} href={link(order, t)}>{t} ({n})</a>
        ))}
      </div>

      <ol className="ladder">
        {events.map((e) => {
          const month = monthKey(e.occurred_at);
          const showMonth = month !== lastMonth;
          lastMonth = month;
          const s = SOURCES[e.source];
          const people = [
            e.requested_by && ["Requested by", e.requested_by],
            e.approved_by && ["Approved by", e.approved_by],
            e.executed_by && ["Done by", e.executed_by],
          ].filter(Boolean) as [string, string][];
          return (
            <li key={e.event_id}>
              {showMonth && <div className="month">{month}</div>}
              <div className="rung">
                <div className="node" style={{ borderColor: s?.color || "var(--line-strong)" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={icon(e.source)} alt={e.source} title={e.source} />
                </div>
                <div className="step panel">
                  <div className="step-head">
                    <span className={`tag ${TYPE_CLASS[e.event_type] || ""}`}>{e.event_type}</span>
                    <span className="src" style={{ color: s?.color }}>{e.source}</span>
                    <span className="when">{e.source === "Billing Recon" || e.source === "Cancellation Tracking" || e.source === "Airtable" ? fmtDate(new Date(e.occurred_at).toLocaleDateString("en-CA", { timeZone: "America/New_York" })) + " (date only)" : fmtET(e.occurred_at)}</span>
                    {e.amount != null && (
                      <span className={`amt ${e.event_type === "Refund" ? "neg" : e.event_type === "Payment failed" ? "fail" : ""}`}>
                        {e.event_type === "Refund" ? "−" : ""}{fmtMoney(e.amount)}
                      </span>
                    )}
                  </div>
                  <div className="step-body">{e.description}</div>
                  {people.length > 0 && (
                    <div className="people">
                      {people.map(([k, v]) => <span key={k}><em>{k}</em> {v}</span>)}
                    </div>
                  )}
                  {e.notes && <div className="flag">⚑ {e.notes}</div>}
                  <div className="step-foot">
                    {e.related_ids && <span className="ids">{e.related_ids}</span>}
                    {e.source_record && <a href={e.source_record} target="_blank" rel="noreferrer">{s?.open || "Open source"} ↗</a>}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
        {!events.length && <li className="empty">No events loaded yet for this member.</li>}
      </ol>
      <p className="sub" style={{ marginTop: 16 }}>
        Amounts come from Stripe only. Times are US Eastern. Sources are read-only: Billing HQ never changes anything in them.
      </p>
    </>
  );
}
