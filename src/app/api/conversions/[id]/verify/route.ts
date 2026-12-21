import { NextResponse } from "next/server";
import { verifyConversion } from "@/lib/agent/persist";
import { alertAfterResponse } from "@/lib/alerts";

export const runtime = "nodejs";
export const maxDuration = 120;

type Params = { params: Promise<{ id: string }> };

export async function POST(_request: Request, { params }: Params) {
  const { id } = await params;
  try {
    const { run, result } = await verifyConversion(id);
    if (result.confidence < 100) {
      const first = result.errors
        .slice(0, 3)
        .map((e) => `• ${e.field}: Excel ${e.expected} / PDF ${e.actual}`)
        .join("\n");
      const more = result.errors.length > 3 ? `\n… +${result.errors.length - 3} more` : "";
      alertAfterResponse({
        what: `Check PDFs found ${result.errors.length} mismatch(es), ${result.confidence}%`,
        details: first + more,
        conversionId: id,
      });
    }
    return NextResponse.json({ run, result });
  } catch (error) {
    alertAfterResponse({ what: "Check PDFs failed", error, conversionId: id });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Verify failed" },
      { status: 500 },
    );
  }
}
