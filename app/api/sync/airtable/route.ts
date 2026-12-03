import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/lib/auth";
import { runAirtableSync } from "@/lib/airtable-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (req.nextUrl.searchParams.get("check") === "1") {
    // Read-only diagnostic: which bases and scopes can the token see? (no secrets returned)
    const h = { Authorization: `Bearer ${process.env.AIRTABLE_TOKEN}` };
    const who = await fetch("https://api.airtable.com/v0/meta/whoami", { headers: h }).then((r) => r.json()).catch((e) => ({ error: String(e) }));
    const bases = await fetch("https://api.airtable.com/v0/meta/bases", { headers: h }).then((r) => r.json()).catch((e) => ({ error: String(e) }));
    return NextResponse.json({ tokenSet: !!process.env.AIRTABLE_TOKEN, scopes: who.scopes, whoamiError: who.error, bases: (bases.bases || []).map((b: any) => ({ id: b.id, name: b.name, permissionLevel: b.permissionLevel })), basesError: bases.error });
  }
  try {
    return NextResponse.json(await runAirtableSync());
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
