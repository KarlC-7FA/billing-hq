import { db, Member } from "@/lib/supabase";
import { fmtET, fmtMoney } from "@/lib/format";

export const dynamic = "force-dynamic";

function statusTag(s: string | null) {
  const v = (s || "").toLowerCase();
  const cls = v === "active" ? "good" : v === "past_due" ? "bad" : v === "canceled" ? "red" : "warn";
  return <span className={`tag ${cls}`}>{s || "unknown"}</span>;
}

export default async function Home({ searchParams }: { searchParams: Promise<{ q?: string; show?: string }> }) {
  const { q = "", show = "counted" } = await searchParams;
  const term = q.trim().replace(/[,()%*]/g, " ").trim();

  let query = db().from("members").select("*").order("member_name", { ascending: true }).limit(500);
  if (show === "counted") query = query.is("exclude_reason", null);
  if (show === "excluded") query = query.not("exclude_reason", "is", null);
  if (term) {
    query = term.startsWith("cus_")
      ? query.eq("stripe_customer_id", term)
      : query.or(`member_name.ilike.%${term}%,email.ilike.%${term}%`);
  }
  const [{ data, error }, src, counts] = await Promise.all([
    query,
    db().from("sources").select("*").order("phase"),
    db().from("events").select("stripe_customer_id", { count: "exact", head: true }),
  ]);
  if (error) return <p className="bad">Database error: {error.message}</p>;
  const members = (data || []) as Member[];
  const stripe = (src.data || []).find((s: any) => s.source === "Stripe");

  return (
    <>
      <div className="eyebrow">Open the Books · Phase 1</div>
      <h1>Find a member</h1>
      <p className="muted">Search by name, email, or Stripe customer ID (cus_…). Members active as of Oct 1, 2026.</p>

      <form className="search" action="/" method="get">
        <input name="q" defaultValue={q} placeholder="e.g. Nicholas White, owner@…, cus_…" autoFocus />
        {show !== "counted" && <input type="hidden" name="show" value={show} />}
        <button type="submit">Search</button>
      </form>

      <div className="stats">
        <div className="panel stat"><span className="k">Members shown</span><b>{members.length}</b></div>
        <div className="panel stat"><span className="k">Events loaded</span><b>{(counts.count ?? 0).toLocaleString()}</b></div>
        <div className="panel stat"><span className="k">Stripe last synced</span><b className="small">{stripe?.last_synced_at ? fmtET(stripe.last_synced_at) : "Not yet"}</b></div>
        <div className="panel stat"><span className="k">Sources connected</span><b>{(src.data || []).filter((s: any) => s.connected).length} of {(src.data || []).length}</b></div>
      </div>

      <div className="filters">
        {[["counted", "Counted (344)"], ["excluded", "Excluded"], ["all", "All"]].map(([k, label]) => (
          <a key={k} className={show === k ? "on" : ""} href={`/?show=${k}${q ? `&q=${encodeURIComponent(q)}` : ""}`}>{label}</a>
        ))}
      </div>

      <div className="panel" style={{ overflow: "hidden" }}>
        <table>
          <thead>
            <tr><th>Member</th><th>Email</th><th>Product</th><th>Status now</th><th className="num">List price</th><th>Flags</th><th></th></tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.stripe_customer_id}>
                <td><a className="name" href={`/member/${m.stripe_customer_id}`}>{m.member_name}</a><div className="sub">{m.stripe_customer_id}</div></td>
                <td>{m.email}</td>
                <td>{m.product}</td>
                <td>{statusTag(m.current_status)}</td>
                <td className="num">{fmtMoney(m.monthly_list_price)}</td>
                <td>
                  {m.paused_now && <span className="tag warn">Paused</span>}{" "}
                  {m.ghl_managed_sub && <span className="tag info">GHL</span>}{" "}
                  {m.exclude_reason && <span className="tag">Excluded</span>}{" "}
                  {m.stripe_sync_error && <span className="tag bad">Sync error</span>}
                </td>
                <td style={{ textAlign: "right" }}><a className="btn-sm" href={`/member/${m.stripe_customer_id}`}>View history →</a></td>
              </tr>
            ))}
            {!members.length && <tr><td colSpan={7} className="empty">No members match “{q}”.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
