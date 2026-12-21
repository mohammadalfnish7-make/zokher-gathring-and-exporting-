import { NextResponse } from "next/server";
import { alertAfterResponse } from "@/lib/alerts";
import { prisma } from "@/lib/db";
import { updateConversionFields } from "@/lib/conversion/service";

export const runtime = "nodejs";
export const maxDuration = 120;

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { id } = await params;
  const conversion = await prisma.conversion.findUnique({
    where: { id },
    include: {
      edits: { orderBy: { createdAt: "desc" } },
      agentRuns: {
        orderBy: { createdAt: "desc" },
        include: { messages: { orderBy: { sequence: "asc" } } },
      },
    },
  });
  if (!conversion) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ conversion });
}

export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  try {
    const body = await request.json();
    const updated = await updateConversionFields(id, {
      comments: body.comments,
      palletNote: body.palletNote,
      markAliases: body.markAliases,
      lineNotes: body.lineNotes,
    });
    return NextResponse.json({ conversion: updated });
  } catch (error) {
    alertAfterResponse({ what: "Saving changes failed (notes/flags/aliases)", error, conversionId: id });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Update failed" },
      { status: 500 },
    );
  }
}
