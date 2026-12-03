import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/lib/auth";
import { runClickUpSync } from "@/lib/clickup-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const result = await runClickUpSync({ budgetMs: 180_000, fromScratch: req.nextUrl.searchParams.get("from") === "start" });
    return NextResponse.json(result);
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
