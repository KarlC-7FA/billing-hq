import { NextRequest, NextResponse } from "next/server";
import { runStripeSync } from "@/lib/stripe-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Triggered daily by Vercel Cron (Authorization: Bearer CRON_SECRET) or manually with ?secret=.
// Read-only toward Stripe; writes only to the Billing HQ database.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization");
  const given = auth?.startsWith("Bearer ") ? auth.slice(7) : req.nextUrl.searchParams.get("secret");
  if (!secret || given !== secret) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const only = req.nextUrl.searchParams.get("customer") || undefined;
  try {
    const result = await runStripeSync({ budgetMs: 240_000, onlyCustomer: only, concurrency: 4 });
    return NextResponse.json(result);
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
