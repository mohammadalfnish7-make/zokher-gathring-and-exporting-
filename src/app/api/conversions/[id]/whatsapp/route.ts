import fs from "fs/promises";
import { NextResponse } from "next/server";
import { alertAfterResponse } from "@/lib/alerts";
import { pdfsReady } from "@/lib/conversion/access";
import { formatAsOfDate } from "@/lib/conversion/renderPdf";
import { prisma } from "@/lib/db";
import { resolveDriverPdfPath } from "@/lib/conversion/service";
import {
  maytapiConfig,
  missingConfigMessage,
  parsePhoneList,
  sendWhatsAppDocument,
} from "@/lib/whatsapp";

export const runtime = "nodejs";
export const maxDuration = 120;

type Params = { params: Promise<{ id: string }> };

/** Is WhatsApp set up, and which numbers are prefilled (WHATSAPP_RECIPIENTS). No keys are returned. */
export async function GET() {
  return NextResponse.json({
    configured: maytapiConfig() !== null,
    defaultNumbers: parsePhoneList(process.env.WHATSAPP_RECIPIENTS ?? "").valid,
  });
}

/** Sends the office PDF and the driver PDF to every number. Body: { numbers: "971…, 971…" } */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const config = maytapiConfig();
  if (!config) {
    return NextResponse.json({ error: missingConfigMessage() }, { status: 503 });
  }

  const body = (await request.json().catch(() => ({}))) as { numbers?: unknown };
  const { valid, invalid } = parsePhoneList(typeof body.numbers === "string" ? body.numbers : "");
  if (invalid.length) {
    return NextResponse.json(
      { error: `Not a full international number: ${invalid.join(", ")} (start with the country code, e.g. 971…)` },
      { status: 400 },
    );
  }
  if (!valid.length) {
    return NextResponse.json({ error: "Enter at least one WhatsApp number" }, { status: 400 });
  }
  if (valid.length > 20) {
    return NextResponse.json({ error: "At most 20 numbers per send" }, { status: 400 });
  }

  const conversion = await prisma.conversion.findUnique({ where: { id } });
  if (!conversion) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Same rule as downloads: send once both PDFs are made
  if (!pdfsReady(conversion.status)) {
    return NextResponse.json(
      { error: "PDFs are being made: try again in a moment, or click Regenerate PDFs." },
      { status: 409 },
    );
  }

  let office: Uint8Array;
  let driver: Uint8Array;
  try {
    if (!conversion.pdfPath) throw new Error("missing");
    office = new Uint8Array(await fs.readFile(conversion.pdfPath));
    driver = new Uint8Array(await fs.readFile(resolveDriverPdfPath(conversion)));
  } catch (error) {
    alertAfterResponse({ what: "PDF files missing on the server (WhatsApp send)", error, dr: conversion.drCode, conversionId: id });
    return NextResponse.json({ error: "PDFs not ready: regenerate PDFs first" }, { status: 404 });
  }

  // After arrival the driver copy carries payment flags: say how fresh they are
  const asOf = conversion.flagsAsOf
    ? ` · payment status as of ${formatAsOfDate(conversion.flagsAsOf)}`
    : "";
  const files = [
    { bytes: office, filename: `${conversion.drCode}.pdf`, caption: `${conversion.drCode} (office)${asOf}` },
    { bytes: driver, filename: `${conversion.drCode}-driver.pdf`, caption: `${conversion.drCode} (driver)${asOf}` },
  ];

  // One number at a time, office then driver, so each chat gets them in order
  const results: { number: string; ok: boolean; error?: string }[] = [];
  for (const to of valid) {
    let error: string | undefined;
    for (const file of files) {
      const r = await sendWhatsAppDocument(config, { to, ...file });
      if (!r.ok) {
        error = `${file.filename}: ${r.error}`;
        break;
      }
    }
    results.push({ number: to, ok: !error, ...(error ? { error } : {}) });
  }

  // Keep a record in the DR's edit history: who got the PDFs and what failed
  await prisma.conversionEdit.create({
    data: {
      conversionId: id,
      field: "whatsappSend",
      oldValue: "",
      newValue: JSON.stringify({ at: new Date().toISOString(), results }),
    },
  });

  const failed = results.filter((r) => !r.ok).length;
  if (failed) {
    alertAfterResponse({
      what: `Sending PDFs to WhatsApp failed for ${failed} of ${results.length} number(s)`,
      details: results
        .filter((r) => !r.ok)
        .map((r) => `• +${r.number}: ${r.error}`)
        .join("\n"),
      dr: conversion.drCode,
      file: conversion.sourceFilename,
      conversionId: id,
    });
  }
  return NextResponse.json({ results, sent: results.length - failed, failed }, { status: failed ? 207 : 200 });
}
