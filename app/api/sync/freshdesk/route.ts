import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/lib/auth";
import { runFreshdeskSync } from "@/lib/freshdesk-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const result = await runFreshdeskSync({ budgetMs: 240_000, onlyCustomer: req.nextUrl.searchParams.get("customer") || undefined, concurrency: 3 });
    return NextResponse.json(result);
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
