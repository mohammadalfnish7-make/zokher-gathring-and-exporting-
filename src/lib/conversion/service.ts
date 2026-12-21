import fs from "fs/promises";
import path from "path";
import { prisma } from "../db";
import { pdfsDir, uploadsDir } from "../paths";
import { parseExcelBuffer } from "./parseExcel";
import { buildPivot, toDriverPivot, type MarkAliases } from "./pivot";
import { renderPivotPdf } from "./renderPdf";
import { isPaymentFlag, type LineNotes, type PivotResult } from "../types";
import type { ConversionStatus } from "@prisma/client";

async function ensureDirs() {
  await fs.mkdir(uploadsDir(), { recursive: true });
  await fs.mkdir(pdfsDir(), { recursive: true });
}

function officePdfPath(conversionId: string) {
  return path.join(pdfsDir(), `${conversionId}.pdf`);
}

function driverPdfPath(conversionId: string) {
  return path.join(pdfsDir(), `${conversionId}-driver.pdf`);
}

async function writeBothPdfs(
  conversionId: string,
  pivot: PivotResult,
  comments: string,
  lineNotes: LineNotes = {},
  flagsAsOf: Date | null = null,
) {
  const officeBytes = await renderPivotPdf(
    pivot,
    comments,
    "office",
    lineNotes,
    { flagsAsOf },
  );
  const driverBytes = await renderPivotPdf(
    toDriverPivot(pivot),
    comments,
    "driver",
    lineNotes,
    { flagsAsOf },
  );
  const pdfPath = officePdfPath(conversionId);
  const driverPath = driverPdfPath(conversionId);
  await fs.writeFile(pdfPath, officeBytes);
  await fs.writeFile(driverPath, driverBytes);
  return { pdfPath, driverPath };
}

export function parseAliases(json: string): MarkAliases {
  try {
    return JSON.parse(json || "{}") as MarkAliases;
  } catch {
    return {};
  }
}

export function parseLineNotes(json: string): LineNotes {
  try {
    const parsed = JSON.parse(json || "{}");
    return parsed && typeof parsed === "object" ? (parsed as LineNotes) : {};
  } catch {
    return {};
  }
}

/**
 * Drop blank notes and unknown flags so the stored JSON only holds lines that
 * have text or a payment flag.
 */
export function cleanLineNotes(input: unknown): LineNotes {
  const out: LineNotes = {};
  if (!input || typeof input !== "object") return out;
  for (const [mark, entry] of Object.entries(input as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { note, shops, flag } = entry as {
      note?: unknown;
      shops?: unknown;
      flag?: unknown;
    };
    const cleanFlag = isPaymentFlag(flag) ? flag : null;
    const cleanNote = typeof note === "string" ? note.trim() : "";
    const cleanShops: Record<string, string> = {};
    if (shops && typeof shops === "object") {
      for (const [shop, text] of Object.entries(shops as Record<string, unknown>)) {
        if (typeof text === "string" && text.trim()) {
          cleanShops[shop] = text.trim();
        }
      }
    }
    if (!cleanNote && Object.keys(cleanShops).length === 0 && !cleanFlag) {
      continue;
    }
    out[mark] = {
      ...(cleanNote ? { note: cleanNote } : {}),
      ...(Object.keys(cleanShops).length ? { shops: cleanShops } : {}),
      ...(cleanFlag ? { flag: cleanFlag } : {}),
    };
  }
  return out;
}

/** Remove every payment flag, keeping notes. Used before the container arrives. */
export function stripFlags(notes: LineNotes): LineNotes {
  const out: LineNotes = {};
  for (const [mark, entry] of Object.entries(notes)) {
    const { flag: _flag, ...rest } = entry;
    void _flag;
    if (rest.note || (rest.shops && Object.keys(rest.shops).length)) out[mark] = rest;
  }
  return out;
}

/** mark → flag, for telling whether a save changed any payment flag. */
export function flagMap(notes: LineNotes): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [mark, entry] of Object.entries(notes)) {
    if (entry.flag) out[mark] = entry.flag;
  }
  return out;
}

export function hasAnyFlag(notes: LineNotes): boolean {
  return Object.keys(flagMap(notes)).length > 0;
}

export function parsePivot(json: string): PivotResult {
  return JSON.parse(json) as PivotResult;
}

export async function createConversionFromUpload(
  file: File,
): Promise<{ id: string; pivot: PivotResult }> {
  await ensureDirs();
  const buffer = Buffer.from(await file.arrayBuffer());
  const filename = file.name || "upload.xlsx";
  const parsed = parseExcelBuffer(buffer, filename);
  const aliases: MarkAliases = {};
  // Default alias seen in sample PDF for mark 5550
  if (parsed.lines.some((l) => l.mark === "5550")) {
    aliases["5550"] = "EM5550";
  }
  const pivot = buildPivot(
    parsed.drCode,
    parsed.lines,
    parsed.palletNote,
    aliases,
  );
  // Prefill human comment field with any extra Excel Примечание values
  const initialComments = parsed.extractedComments.join("\n");

  const conversion = await prisma.conversion.create({
    data: {
      drCode: pivot.drCode,
      status: "draft",
      sourceFilename: filename,
      sourcePath: "",
      pivotJson: JSON.stringify(pivot),
      comments: initialComments,
      palletNote: pivot.palletNote,
      markAliasesJson: JSON.stringify(aliases),
    },
  });

  const sourcePath = path.join(uploadsDir(), `${conversion.id}.xlsx`);
  await fs.writeFile(sourcePath, buffer);
  const { pdfPath } = await writeBothPdfs(
    conversion.id,
    pivot,
    initialComments,
  );

  await prisma.conversion.update({
    where: { id: conversion.id },
    data: {
      sourcePath,
      pdfPath,
      status: "generated",
    },
  });

  return { id: conversion.id, pivot };
}

export async function regeneratePdf(conversionId: string) {
  const conversion = await prisma.conversion.findUniqueOrThrow({
    where: { id: conversionId },
  });
  const buffer = await fs.readFile(conversion.sourcePath);
  const aliases = parseAliases(conversion.markAliasesJson);
  const parsed = parseExcelBuffer(buffer, conversion.sourceFilename);
  const pivot = buildPivot(
    parsed.drCode,
    parsed.lines,
    conversion.palletNote || parsed.palletNote,
    aliases,
  );
  const { pdfPath } = await writeBothPdfs(
    conversionId,
    pivot,
    conversion.comments,
    parseLineNotes(conversion.lineNotesJson),
    conversion.flagsAsOf,
  );

  return prisma.conversion.update({
    where: { id: conversionId },
    data: {
      drCode: pivot.drCode,
      pivotJson: JSON.stringify(pivot),
      pdfPath,
      status: "generated" as ConversionStatus,
    },
  });
}

export function resolveDriverPdfPath(conversion: {
  id: string;
  pdfPath: string | null;
}) {
  if (conversion.pdfPath?.endsWith(".pdf")) {
    return conversion.pdfPath.replace(/\.pdf$/, "-driver.pdf");
  }
  return driverPdfPath(conversion.id);
}

export async function updateConversionFields(
  conversionId: string,
  input: {
    comments?: string;
    palletNote?: string;
    markAliases?: MarkAliases;
    lineNotes?: LineNotes;
  },
) {
  const conversion = await prisma.conversion.findUniqueOrThrow({
    where: { id: conversionId },
  });

  const edits: { field: string; oldValue: string; newValue: string }[] = [];

  if (input.comments !== undefined && input.comments !== conversion.comments) {
    edits.push({
      field: "comments",
      oldValue: conversion.comments,
      newValue: input.comments,
    });
  }
  if (
    input.palletNote !== undefined &&
    input.palletNote !== conversion.palletNote
  ) {
    edits.push({
      field: "palletNote",
      oldValue: conversion.palletNote,
      newValue: input.palletNote,
    });
  }
  if (input.markAliases !== undefined) {
    const next = JSON.stringify(input.markAliases);
    if (next !== conversion.markAliasesJson) {
      edits.push({
        field: "markAliasesJson",
        oldValue: conversion.markAliasesJson,
        newValue: next,
      });
    }
  }

  let nextLineNotesJson = conversion.lineNotesJson;
  let nextFlagsAsOf = conversion.flagsAsOf;
  if (input.lineNotes !== undefined) {
    let cleaned = cleanLineNotes(input.lineNotes);
    // Payment status is only known when the goods arrive (25–35 days after
    // shipping), so flags sent before arrival are ignored.
    if (!conversion.arrivedAt) cleaned = stripFlags(cleaned);
    const before = JSON.stringify(flagMap(parseLineNotes(conversion.lineNotesJson)));
    if (JSON.stringify(flagMap(cleaned)) !== before) nextFlagsAsOf = new Date();
    nextLineNotesJson = JSON.stringify(cleaned);
    if (nextLineNotesJson !== conversion.lineNotesJson) {
      edits.push({
        field: "lineNotesJson",
        oldValue: conversion.lineNotesJson,
        newValue: nextLineNotesJson,
      });
    }
  }

  await prisma.$transaction([
    ...edits.map((e) =>
      prisma.conversionEdit.create({
        data: { conversionId, ...e },
      }),
    ),
    prisma.conversion.update({
      where: { id: conversionId },
      data: {
        comments: input.comments ?? conversion.comments,
        palletNote: input.palletNote ?? conversion.palletNote,
        markAliasesJson:
          input.markAliases !== undefined
            ? JSON.stringify(input.markAliases)
            : conversion.markAliasesJson,
        lineNotesJson: nextLineNotesJson,
        flagsAsOf: nextFlagsAsOf,
        status: "draft",
      },
    }),
  ]);

  return regeneratePdf(conversionId);
}

/**
 * Mark the container as arrived (unlocks payment flags) or undo that.
 * Undo is refused while flags are set, so a printed status is never orphaned.
 */
export async function setArrival(conversionId: string, arrived: boolean) {
  const conversion = await prisma.conversion.findUniqueOrThrow({
    where: { id: conversionId },
  });
  if (arrived === !!conversion.arrivedAt) return conversion;
  if (!arrived && hasAnyFlag(parseLineNotes(conversion.lineNotesJson))) {
    throw new ArrivalError("Clear the payment flags before undoing arrival.");
  }
  const arrivedAt = arrived ? new Date() : null;
  const [, updated] = await prisma.$transaction([
    prisma.conversionEdit.create({
      data: {
        conversionId,
        field: "arrivedAt",
        oldValue: conversion.arrivedAt?.toISOString() ?? "",
        newValue: arrivedAt?.toISOString() ?? "",
      },
    }),
    prisma.conversion.update({
      where: { id: conversionId },
      data: { arrivedAt, ...(arrived ? {} : { flagsAsOf: null }) },
    }),
  ]);
  return updated;
}

export class ArrivalError extends Error {}
