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
  Pause: "warn",
  Resume: "info",
  C2U: "info",
};

export default async function MemberPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ order?: string; type?: string; src?: string }>;
}) {
  const { id } = await params;
  const { order = "asc", type = "", src = "" } = await searchParams;

  const { data: m } = await db().from("members").select("*").eq("stripe_customer_id", id).maybeSingle();
  if (!m) notFound();
  const member = m as Member;

  let q = db().from("events").select("*").eq("stripe_customer_id", id)
    .order("occurred_at", { ascending: order !== "desc" }).order("source").limit(5000);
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
      {member.stripe_sync_error && <p className="flag">Last Stripe sync failed: {member.stripe_sync_error}</p>}

      <h2>Billing timeline ({events.length} events)</h2>
      <div className="filters">
        <a className={!src ? "on" : ""} href={link(order, type, "")}>All sources</a>
        {[...srcCounts.entries()].sort().map(([sname, n]) => (
          <a key={sname} className={src === sname ? "on" : ""} href={link(order, type, sname)}>{sname} ({n})</a>
        ))}
      </div>
      <div className="filters">
        <a className={!type ? "on" : ""} href={link(order, "")}>All events</a>
        {[...typeCounts.entries()].sort().map(([t, n]) => (
          <a key={t} className={type === t ? "on" : ""} href={link(order, t)}>{t} ({n})</a>
        ))}
        <span style={{ flex: 1 }} />
        <a href={link(order === "desc" ? "asc" : "desc", type)}>{order === "desc" ? "Newest first ↓" : "Oldest first ↑"}</a>
      </div>

      <div className="panel" style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Occurred (ET)</th><th>Event</th><th>Description</th><th className="num">Amount</th>
              <th>Requested</th><th>Approved</th><th>Executed</th><th>Source</th><th>Related IDs</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.event_id}>
                <td className="when">{fmtET(e.occurred_at)}</td>
                <td><span className={`tag ${TYPE_CLASS[e.event_type] || ""}`}>{e.event_type}</span></td>
                <td className="desc">{e.description}{e.notes && <div className="flag">⚑ {e.notes}</div>}</td>
                <td className="num">{e.event_type === "Refund" && e.amount != null ? `−${fmtMoney(e.amount)}` : fmtMoney(e.amount)}</td>
                <td>{e.requested_by || <span className="muted">—</span>}</td>
                <td>{e.approved_by || <span className="muted">—</span>}</td>
                <td>{e.executed_by || <span className="muted">—</span>}</td>
                <td className="src">{e.source_record ? <a href={e.source_record} target="_blank" rel="noreferrer">{e.source} ↗</a> : e.source}</td>
                <td className="ids">{e.related_ids}</td>
              </tr>
            ))}
            {!events.length && <tr><td colSpan={9} className="empty">No events loaded yet for this member.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="sub" style={{ marginTop: 12 }}>
        Amounts come from Stripe only. Who requested, approved and executed each change will come from ClickUp and Freshdesk once those sources are connected.
      </p>
    </>
  );
}
