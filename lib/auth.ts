import { NextRequest } from "next/server";
// Sync routes accept Vercel Cron (Authorization: Bearer CRON_SECRET) or ?secret= for a manual run.
export function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization");
  const given = auth?.startsWith("Bearer ") ? auth.slice(7) : req.nextUrl.searchParams.get("secret");
  return !!secret && given === secret;
}
