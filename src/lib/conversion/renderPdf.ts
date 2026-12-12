import fs from "fs";
import path from "path";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { fontsDir } from "../paths";
import { isPaymentFlag, PAYMENT_FLAGS, type LineNotes, type PaymentFlag, type PivotResult } from "../types";
import { formatNumber } from "./normalize";

const PAGE_WIDTH = 595.28; // A4
const PAGE_HEIGHT = 841.89;
const MARGIN = 36;
const TABLE_LEFT = MARGIN;
const TABLE_WIDTH = PAGE_WIDTH - MARGIN * 2;
const COL_NAME_X = TABLE_LEFT + 8;
const COL_NAME_MAX = 300;
const COL_CARTONS_RIGHT = TABLE_LEFT + 400;
const COL_WEIGHT_RIGHT = TABLE_LEFT + TABLE_WIDTH - 12;
const ROW_H = 18;
const HEADER_H = 22;

const COLORS = {
  ink: rgb(0.08, 0.12, 0.16),
  headerBg: rgb(0.06, 0.35, 0.36),
  headerText: rgb(1, 1, 1),
  // Strict adjacent contrast: every data row flips between these two
  zebraA: rgb(0.86, 0.94, 0.92),
  zebraB: rgb(0.93, 0.95, 0.98),
  totalBg: rgb(0.98, 0.90, 0.55),
  amountMark: rgb(0.05, 0.28, 0.3),
  amountShop: rgb(0.15, 0.22, 0.35),
  amountTotal: rgb(0.45, 0.22, 0.02),
  grid: rgb(0.72, 0.78, 0.82),
  note: rgb(0.55, 0.05, 0.05),
  commentBox: rgb(1, 0.97, 0.92),
  commentBorder: rgb(0.85, 0.7, 0.45),
  lineNoteBg: rgb(1, 0.985, 0.94),
  markBg: rgb(0.99, 0.89, 0.89),
  markText: rgb(0.72, 0.07, 0.07),
  flagPaid: rgb(0.08, 0.5, 0.24),
  flagUnpaid: rgb(0.78, 0.12, 0.12),
  flagException: rgb(0.85, 0.47, 0.02),
  flagOutline: rgb(1, 1, 1),
};

/**
 * When a DR uses payment flags, the whole customer line takes the flag's colour.
 * Customers without a flag turn grey ("not decided") so the usual pink customer
 * line is never mistaken for "unpaid".
 */
const FLAG_LINE: Record<PaymentFlag | "none", { bg: RGB; text: RGB }> = {
  // Paid is a clear green so it can't be confused with the pale mint shop rows
  paid: { bg: rgb(0.68, 0.88, 0.71), text: rgb(0.03, 0.3, 0.12) },
  unpaid: { bg: rgb(0.98, 0.78, 0.78), text: rgb(0.6, 0.06, 0.06) },
  exception: { bg: rgb(1, 0.87, 0.62), text: rgb(0.48, 0.25, 0.01) },
  none: { bg: rgb(0.86, 0.87, 0.9), text: rgb(0.25, 0.29, 0.35) },
};

/**
 * Payment flags are DRAWN shapes, never text, so the PDF verifier reads exactly
 * the same customer names and numbers with or without flags. Each flag has its
 * own shape so it still reads on a black-and-white printer.
 */
const FLAG_SIZE = 8;
const FLAG_SPACE = FLAG_SIZE + 6;
const FLAG_LABELS: Record<PaymentFlag, string> = {
  paid: "Paid",
  unpaid: "Unpaid",
  exception: "Exception",
};

function drawFlagMarker(page: PDFPage, flag: PaymentFlag, x: number, bottom: number) {
  const s = FLAG_SIZE;
  const common = { borderColor: COLORS.flagOutline, borderWidth: 0.6 };
  if (flag === "paid") {
    page.drawCircle({ x: x + s / 2, y: bottom + s / 2, size: s / 2, color: COLORS.flagPaid, ...common });
  } else if (flag === "unpaid") {
    page.drawRectangle({ x, y: bottom, width: s, height: s, color: COLORS.flagUnpaid, ...common });
  } else {
    // SVG paths are drawn downwards from (x, y): y is the triangle's top edge
    page.drawSvgPath(`M ${s / 2} 0 L ${s} ${s} L 0 ${s} Z`, {
      x,
      y: bottom + s,
      color: COLORS.flagException,
      ...common,
    });
  }
}

/**
 * Every visual line of a line note starts with one of these non-ASCII markers,
 * so the PDF verifier never mistakes note text (e.g. "box 3 of 5") for a
 * cartons/weight data row. Keep in sync with extractPdfFacts.
 */
export const LINE_NOTE_PREFIX = "Примечание:";
export const LINE_NOTE_CONTINUATION = "…";
const NOTE_SIZE = 8.5;
const NOTE_LINE_H = 11;

async function loadFonts(doc: PDFDocument) {
  doc.registerFontkit(fontkit as never);
  const regularBytes = fs.readFileSync(
    path.join(fontsDir(), "NotoSans-Regular.ttf"),
  );
  const boldBytes = fs.readFileSync(path.join(fontsDir(), "NotoSans-Bold.ttf"));
  const regular = await doc.embedFont(regularBytes, { subset: true });
  const bold = await doc.embedFont(boldBytes, { subset: true });
  return { regular, bold };
}

function fitText(text: string, font: PDFFont, size: number, maxWidth: number) {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let truncated = text;
  while (
    truncated.length > 1 &&
    font.widthOfTextAtSize(`${truncated}…`, size) > maxWidth
  ) {
    truncated = truncated.slice(0, -1);
  }
  return `${truncated}…`;
}

function drawRightText(
  page: PDFPage,
  text: string,
  rightX: number,
  baselineY: number,
  size: number,
  font: PDFFont,
  color: RGB,
) {
  const width = font.widthOfTextAtSize(text, size);
  page.drawText(text, {
    x: rightX - width,
    y: baselineY,
    size,
    font,
    color,
  });
}

export type PdfVariant = "office" | "driver";

/** "12 Dec 2026" — day and year never sit as two trailing numbers, so the verifier can't read it as a row. */
export function formatAsOfDate(date: Date): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export async function renderPivotPdf(
  pivot: PivotResult,
  comments: string,
  variant: PdfVariant = "office",
  lineNotes: LineNotes = {},
  options: { flagsAsOf?: Date | null } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { regular, bold } = await loadFonts(doc);

  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;
  let stripe = 0;
  // Sea driver sample is "DR1249-". Air driver sample is "AR090 -".
  const title =
    variant === "driver"
      ? /^AR/i.test(pivot.drCode)
        ? `${pivot.drCode} -`
        : `${pivot.drCode}-`
      : pivot.drCode;
  const flagOf = (mark: string): PaymentFlag | null => {
    const flag = lineNotes[mark]?.flag;
    return isPaymentFlag(flag) ? flag : null;
  };
  // Reserve the marker column for every customer once any customer is flagged,
  // so all customer names stay aligned.
  const hasFlags = pivot.marks.some((m) => flagOf(m.mark) !== null);

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN) {
      page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      y = PAGE_HEIGHT - MARGIN;
      drawColumnGuides();
    }
  };

  const drawColumnGuides = () => {
    // Light vertical separators so names never visually collide with amounts
    const cartonDivider = COL_CARTONS_RIGHT - 70;
    const weightDivider = COL_WEIGHT_RIGHT - 80;
    for (const x of [cartonDivider, weightDivider]) {
      page.drawLine({
        start: { x, y: MARGIN },
        end: { x, y: PAGE_HEIGHT - MARGIN },
        thickness: 0.4,
        color: COLORS.grid,
        opacity: 0.35,
      });
    }
  };

  const drawRow = (opts: {
    label: string;
    cartons: string;
    weight: string;
    kind: "mark" | "shop" | "total" | "header";
    indent?: number;
    flag?: PaymentFlag | null;
  }) => {
    const height = opts.kind === "header" ? HEADER_H : ROW_H;
    ensureSpace(height + 2);

    let bg: RGB = COLORS.zebraA;
    let labelFont = regular;
    let amountFont = regular;
    let labelColor = COLORS.ink;
    let amountColor = COLORS.amountShop;
    let size = 10;

    if (opts.kind === "header") {
      bg = COLORS.headerBg;
      labelFont = bold;
      amountFont = bold;
      labelColor = COLORS.headerText;
      amountColor = COLORS.headerText;
      size = 9;
    } else if (opts.kind === "total") {
      bg = COLORS.totalBg;
      labelFont = bold;
      amountFont = bold;
      amountColor = COLORS.amountTotal;
      size = 11;
    } else {
      // Mark and shop rows share one zebra sequence so each line differs from the next
      bg = stripe % 2 === 0 ? COLORS.zebraA : COLORS.zebraB;
      if (opts.kind === "mark") {
        const line = hasFlags ? FLAG_LINE[opts.flag ?? "none"] : null;
        bg = line ? line.bg : COLORS.markBg;
        labelFont = bold;
        amountFont = bold;
        labelColor = line ? line.text : COLORS.markText;
        amountColor = labelColor;
        size = 11;
      } else {
        amountColor = COLORS.amountShop;
        size = 10;
      }
      stripe += 1;
    }

    const rowBottom = y - height;
    page.drawRectangle({
      x: TABLE_LEFT,
      y: rowBottom,
      width: TABLE_WIDTH,
      height,
      color: bg,
    });

    page.drawLine({
      start: { x: TABLE_LEFT, y: rowBottom },
      end: { x: TABLE_LEFT + TABLE_WIDTH, y: rowBottom },
      thickness: 0.35,
      color: COLORS.grid,
    });

    const baseline = rowBottom + (height - size) / 2;
    let indent = opts.indent ?? 0;
    if (opts.kind === "mark" && hasFlags) {
      if (opts.flag) {
        // Sit on the text baseline so the marker lines up with the digits
        drawFlagMarker(page, opts.flag, COL_NAME_X + indent, baseline + 0.5);
      }
      indent += FLAG_SPACE;
    }
    const label = fitText(
      opts.label,
      labelFont,
      size,
      COL_NAME_MAX - indent,
    );
    page.drawText(label, {
      x: COL_NAME_X + indent,
      y: baseline,
      size,
      font: labelFont,
      color: labelColor,
    });

    drawRightText(
      page,
      opts.cartons,
      COL_CARTONS_RIGHT,
      baseline,
      size,
      amountFont,
      amountColor,
    );
    drawRightText(
      page,
      opts.weight,
      COL_WEIGHT_RIGHT,
      baseline,
      size,
      amountFont,
      amountColor,
    );

    y = rowBottom;
  };

  const drawLineNote = (text: string, indent: number) => {
    const x = COL_NAME_X + indent;
    const prefixWidth =
      bold.widthOfTextAtSize(`${LINE_NOTE_PREFIX} `, NOTE_SIZE);
    const contWidth = regular.widthOfTextAtSize(
      `${LINE_NOTE_CONTINUATION} `,
      NOTE_SIZE,
    );
    const maxRight = TABLE_LEFT + TABLE_WIDTH - 10;
    const lines = wrapByWidth(
      text,
      regular,
      NOTE_SIZE,
      maxRight - x - prefixWidth,
      maxRight - x - contWidth,
    );
    const height = lines.length * NOTE_LINE_H + 5;
    ensureSpace(height + 2);
    const bottom = y - height;
    page.drawRectangle({
      x: TABLE_LEFT,
      y: bottom,
      width: TABLE_WIDTH,
      height,
      color: COLORS.lineNoteBg,
    });
    page.drawLine({
      start: { x: TABLE_LEFT, y: bottom },
      end: { x: TABLE_LEFT + TABLE_WIDTH, y: bottom },
      thickness: 0.35,
      color: COLORS.grid,
    });
    let baseline = y - NOTE_LINE_H + 1;
    lines.forEach((line, i) => {
      if (i === 0) {
        page.drawText(LINE_NOTE_PREFIX, {
          x,
          y: baseline,
          size: NOTE_SIZE,
          font: bold,
          color: COLORS.note,
        });
        page.drawText(line, {
          x: x + prefixWidth,
          y: baseline,
          size: NOTE_SIZE,
          font: regular,
          color: COLORS.note,
        });
      } else {
        page.drawText(`${LINE_NOTE_CONTINUATION} ${line}`, {
          x,
          y: baseline,
          size: NOTE_SIZE,
          font: regular,
          color: COLORS.note,
        });
      }
      baseline -= NOTE_LINE_H;
    });
    y = bottom;
  };

  // Title + Russian column labels (kept as full phrases for sample/agent match)
  page.drawText(title, {
    x: COL_NAME_X,
    y: y - 16,
    size: 18,
    font: bold,
    color: COLORS.ink,
  });
  y -= 28;
  page.drawText(
    "Названия строк          Сумма по полю Cartons          Сумма по полю Weight",
    {
      x: COL_NAME_X,
      y: y - 10,
      size: 8,
      font: regular,
      color: COLORS.ink,
    },
  );
  y -= 18;
  drawColumnGuides();

  drawRow({
    kind: "header",
    label: "Названия строк",
    cartons: "Cartons",
    weight: "Weight",
  });

  for (const mark of pivot.marks) {
    drawRow({
      kind: "mark",
      label: mark.displayMark,
      cartons: formatNumber(mark.cartons),
      weight: formatNumber(mark.weight),
      flag: flagOf(mark.mark),
    });
    const notes = lineNotes[mark.mark];
    // Keep shops and notes indented under customer names that moved right for the marker
    const shift = hasFlags ? FLAG_SPACE : 0;
    if (notes?.note?.trim()) drawLineNote(notes.note.trim(), 12 + shift);
    for (const shop of mark.shops) {
      drawRow({
        kind: "shop",
        label: shop.shop,
        cartons: formatNumber(shop.cartons),
        weight: formatNumber(shop.weight),
        indent: 14 + shift,
      });
      // Driver PDF merges shops into one N/A line and hides shop names, so all
      // shop notes of the mark go under that line, without the shop name.
      const shopNotes =
        variant === "driver"
          ? Object.entries(notes?.shops ?? {})
              .sort(([a], [b]) =>
                a.localeCompare(b, undefined, { sensitivity: "base" }),
              )
              .map(([, text]) => text)
          : [notes?.shops?.[shop.shop] ?? ""];
      for (const text of shopNotes) {
        if (text.trim()) drawLineNote(text.trim(), 26 + shift);
      }
    }
  }

  drawRow({
    kind: "total",
    label: "Общий итог",
    cartons: formatNumber(pivot.totalCartons),
    weight: formatNumber(pivot.totalWeight),
  });

  if (hasFlags) {
    // Legend: words only, no numbers, so the verifier never reads it as a row
    const legendSize = 8.5;
    ensureSpace(20);
    y -= 14;
    let x = COL_NAME_X;
    // The date matters: flags are set when the goods arrive, weeks after shipping,
    // so an old printout must show how fresh its payment status is.
    const heading = options.flagsAsOf
      ? `Payment status as of ${formatAsOfDate(options.flagsAsOf)}:`
      : "Payment:";
    page.drawText(heading, { x, y, size: legendSize, font: bold, color: COLORS.ink });
    x += bold.widthOfTextAtSize(heading, legendSize) + 10;
    for (const flag of PAYMENT_FLAGS) {
      drawFlagMarker(page, flag, x, y - 0.5);
      x += FLAG_SPACE;
      page.drawText(FLAG_LABELS[flag], { x, y, size: legendSize, font: regular, color: COLORS.ink });
      x += regular.widthOfTextAtSize(FLAG_LABELS[flag], legendSize) + 14;
    }
  }

  // Comment block under the table: extracted notes + human-written comments
  y -= 14;
  const extractedLines = pivot.palletNote
    ? wrapText(`Примечание (from Excel): ${pivot.palletNote}`, 86)
    : ["Примечание (from Excel): —"];
  const humanLines = comments.trim()
    ? wrapText(`КОММЕНТАРИИ: ${comments.trim()}`, 86)
    : [
        "КОММЕНТАРИИ:",
        "________________________________________________________________",
        "________________________________________________________________",
      ];
  const commentLines = [...extractedLines, "", ...humanLines];
  const boxHeight = Math.max(72, commentLines.length * 13 + 28);
  ensureSpace(boxHeight + 8);
  const boxBottom = y - boxHeight;
  page.drawRectangle({
    x: TABLE_LEFT,
    y: boxBottom,
    width: TABLE_WIDTH,
    height: boxHeight,
    color: COLORS.commentBox,
    borderColor: COLORS.commentBorder,
    borderWidth: 1,
  });
  page.drawText("Comments / КОММЕНТАРИИ (write below)", {
    x: COL_NAME_X,
    y: y - 14,
    size: 10,
    font: bold,
    color: COLORS.note,
  });
  let textY = y - 28;
  for (const line of commentLines) {
    if (textY < boxBottom + 10) break;
    page.drawText(line || " ", {
      x: COL_NAME_X,
      y: textY,
      size: 9,
      font: regular,
      color: COLORS.note,
    });
    textY -= 13;
  }
  y = boxBottom;

  return doc.save();
}

/** Word-wrap by rendered width; first line may have a different width. */
function wrapByWidth(
  text: string,
  font: PDFFont,
  size: number,
  firstWidth: number,
  restWidth: number,
): string[] {
  const lines: string[] = [];
  const widthFor = () => (lines.length === 0 ? firstWidth : restWidth);
  for (const paragraph of text.split(/\n+/)) {
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word;
      if (current && font.widthOfTextAtSize(next, size) > widthFor()) {
        lines.push(fitText(current, font, size, widthFor()));
        current = word;
      } else {
        current = next;
      }
    }
    if (current) lines.push(fitText(current, font, size, widthFor()));
  }
  return lines.length ? lines : [""];
}

function wrapText(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\n+/)) {
    let current = "";
    for (const word of paragraph.split(/\s+/)) {
      const next = current ? `${current} ${word}` : word;
      if (next.length > maxChars && current) {
        lines.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}
