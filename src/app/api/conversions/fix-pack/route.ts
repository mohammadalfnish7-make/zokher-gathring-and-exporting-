import { NextResponse } from "next/server";
import { buildFixPackEntries, loadFixPackItems } from "@/lib/conversion/fixPack";
import { createZip } from "@/lib/zip";

export const runtime = "nodejs";

/** ZIP of every conversion below 100%: source Excel, both PDFs and why it failed. */
export async function GET() {
  const items = await loadFixPackItems();
  if (items.length === 0) {
    return NextResponse.json(
      { error: "Nothing to fix: every verified conversion is at 100%." },
      { status: 404 },
    );
  }
  const now = new Date();
  const zip = createZip(buildFixPackEntries(items, now));
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return new NextResponse(Buffer.from(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="fix-pack-${stamp}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
