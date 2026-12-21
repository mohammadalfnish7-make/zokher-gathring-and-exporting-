import { NextResponse } from "next/server";
import { alertAfterResponse, emptyPivotProblem } from "@/lib/alerts";
import { prisma } from "@/lib/db";
import { createConversionFromUpload } from "@/lib/conversion/service";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET() {
  const conversions = await prisma.conversion.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      agentRuns: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });
  return NextResponse.json({ conversions });
}

export async function POST(request: Request) {
  let filename: string | null = null;
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (file instanceof File) filename = file.name;
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "file is required" }, { status: 400 });
    }
    if (!/\.xlsx?$/i.test(file.name)) {
      return NextResponse.json(
        { error: "Only .xlsx / .xls Excel files are supported" },
        { status: 400 },
      );
    }
    // PDFs are ready right away; the agent check is manual (Check PDFs button)
    const { id, pivot } = await createConversionFromUpload(file);
    const empty = emptyPivotProblem(pivot);
    if (empty) {
      alertAfterResponse({ what: "Excel read as empty", details: empty, dr: pivot.drCode, file: file.name, conversionId: id });
    }
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    alertAfterResponse({ what: "Upload failed", error, file: filename });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Upload failed" },
      { status: 500 },
    );
  }
}
