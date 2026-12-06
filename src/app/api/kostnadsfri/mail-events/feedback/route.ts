import { NextResponse } from "next/server";
import { mailboxReport, registerMailboxReport } from "@/lib/db/services/kostnadsfri-mail-feedback";

export async function POST(request: Request) {
  const expected = process.env.KOSTNADSFRI_API_KEY;
  if (!expected || request.headers.get("x-api-key") !== expected)
    return NextResponse.json({ success: false }, { status: 401 });
  const report = mailboxReport.safeParse(await request.json().catch(() => null));
  if (!report.success) return NextResponse.json({ success: false }, { status: 400 });
  try {
    const matched = await registerMailboxReport(report.data);
    return NextResponse.json({ success: true, matched });
  } catch {
    return NextResponse.json({ success: false }, { status: 503 });
  }
}
