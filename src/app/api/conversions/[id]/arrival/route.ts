import { NextResponse } from "next/server";
import { alertAfterResponse } from "@/lib/alerts";
import { ArrivalError, setArrival } from "@/lib/conversion/service";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

/** POST { arrived: boolean } — mark the container as arrived (unlocks payment flags) or undo. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const body = await request.json().catch(() => null);
  if (!body || typeof body.arrived !== "boolean") {
    return NextResponse.json({ error: "Send { arrived: true | false }" }, { status: 400 });
  }
  try {
    const conversion = await setArrival(id, body.arrived);
    return NextResponse.json({
      arrivedAt: conversion.arrivedAt?.toISOString() ?? null,
    });
  } catch (error) {
    if (error instanceof ArrivalError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if ((error as { code?: string }).code === "P2025") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    alertAfterResponse({ what: "Mark as arrived failed", error, conversionId: id });
    return NextResponse.json({ error: "Updating arrival failed" }, { status: 500 });
  }
}
