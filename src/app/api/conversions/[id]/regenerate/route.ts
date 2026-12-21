import { NextResponse } from "next/server";
import { alertAfterResponse, emptyPivotProblem } from "@/lib/alerts";
import { parsePivot, regeneratePdf } from "@/lib/conversion/service";

export const runtime = "nodejs";
export const maxDuration = 120;

type Params = { params: Promise<{ id: string }> };

export async function POST(_request: Request, { params }: Params) {
  const { id } = await params;
  try {
    const conversion = await regeneratePdf(id);
    const empty = emptyPivotProblem(parsePivot(conversion.pivotJson));
    if (empty) {
      alertAfterResponse({ what: "Excel read as empty", details: empty, dr: conversion.drCode, file: conversion.sourceFilename, conversionId: id });
    }
    return NextResponse.json({ conversion });
  } catch (error) {
    alertAfterResponse({ what: "Regenerate PDFs failed", error, conversionId: id });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Regenerate failed" },
      { status: 500 },
    );
  }
}
