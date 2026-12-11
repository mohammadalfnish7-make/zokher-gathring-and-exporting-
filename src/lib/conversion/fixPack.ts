import fs from "fs/promises";
import { prisma } from "../db";
import type { LineNotes, VerificationError } from "../types";
import type { ZipEntry } from "../zip";
import { parseAliases, parseLineNotes, resolveDriverPdfPath } from "./service";

/**
 * "Fix pack": every conversion that did not verify at 100%, with its source
 * Excel, both PDFs and the reasons, in one ZIP an agent (or developer) can
 * work through. Building the entries is pure so it can be tested without a DB.
 */
export type FixPackItem = {
  id: string;
  drCode: string;
  status: string;
  sourceFilename: string;
  updatedAt: Date;
  excel: Uint8Array | null;
  officePdf: Uint8Array | null;
  driverPdf: Uint8Array | null;
  comments: string;
  palletNote: string;
  aliases: Record<string, string>;
  lineNotes: LineNotes;
  edits: { field: string; oldValue: string; newValue: string; createdAt: Date }[];
  lastRun: {
    id: string;
    confidence: number;
    summary: string;
    errors: VerificationError[];
    fixSteps: string[];
    model: string;
    createdAt: Date;
    messages: { role: string; content: string }[];
  } | null;
};

const cell = (v: unknown) => String(v ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").trim() || "file";
}

/** One line: the first hard error, e.g. "totalCartons: expected 1000, PDF has 990 (+2 more)". */
export function describeProblem(errors: VerificationError[], summary = ""): string {
  const hard = errors.filter((e) => e.severity === "error");
  const first = hard[0] ?? errors[0];
  if (!first) return summary || "No errors recorded";
  const more = hard.length > 1 ? ` (+${hard.length - 1} more)` : "";
  return `${first.field}: expected ${first.expected}, PDF has ${first.actual}${more}`;
}

function mainProblem(item: FixPackItem): string {
  if (!item.lastRun) return "Never verified: run the verifier first";
  return describeProblem(item.lastRun.errors, item.lastRun.summary);
}

function whyMd(item: FixPackItem, folder: string): string {
  const run = item.lastRun;
  const lines = [
    `# ${item.drCode}: why it did not reach 100%`,
    "",
    `- Source file: \`source/${safeName(item.sourceFilename)}\``,
    `- Status: ${item.status}`,
    `- Last verification: ${run ? `${run.confidence}% on ${run.createdAt.toISOString()} (${run.model})` : "never run"}`,
    `- App record id: ${item.id}`,
    "",
  ];
  if (run) {
    lines.push("## Summary", "", run.summary || "—", "");
    lines.push("## Errors", "");
    if (run.errors.length) {
      lines.push(
        "Expected = value from the Excel. Actual = what the verifier read back from the office PDF.",
        "",
        "| Severity | Field | Expected | Actual |",
        "|---|---|---|---|",
        ...run.errors.map((e) => `| ${cell(e.severity)} | ${cell(e.field)} | ${cell(e.expected)} | ${cell(e.actual)} |`),
      );
    } else {
      lines.push("No errors recorded.");
    }
    lines.push("", "## Fix steps suggested by the verifier", "");
    lines.push(...(run.fixSteps.length ? run.fixSteps.map((s, i) => `${i + 1}. ${s}`) : ["—"]));
  }
  lines.push(
    "",
    "## Settings people made in the app",
    "",
    `- Mark aliases: \`${JSON.stringify(item.aliases)}\``,
    `- Pallet note: ${item.palletNote || "—"}`,
    `- Comments: ${item.comments ? item.comments.replace(/\n/g, " / ") : "—"}`,
    `- Line notes / payment flags: see \`${folder}/conversion.json\``,
    "",
    "## Files",
    "",
    `- \`pdf/\`: the PDFs exactly as the app generated them${item.officePdf ? "" : " (office PDF missing)"}${item.driverPdf ? "" : " (driver PDF missing)"}`,
    "- `verification.json`: the last verification result",
    "- `transcript.json`: the verifier agent's messages of that run",
    "- `conversion.json`: aliases, notes, flags and the last edits",
  );
  return lines.join("\n") + "\n";
}

function readme(items: FixPackItem[], folders: string[], now: Date): string {
  return [
    `# Fix pack: ${items.length} load plan${items.length === 1 ? "" : "s"} below 100%`,
    "",
    `Generated ${now.toISOString()} from the app's History page.`,
    "",
    "## What the app does",
    "",
    "A load-plan Excel (DR… = sea, AR… = air) is grouped per customer mark and shop and printed as two PDFs:",
    "an office PDF and a driver PDF. A verifier then reads the office PDF's text back and compares it with the",
    "Excel. Only a 100% match unlocks the PDF downloads. Each folder below is one load plan that failed.",
    "",
    "## Your task",
    "",
    "For each folder:",
    "",
    "1. Read `WHY.md`: each error has the field, the expected value (from the Excel) and the actual value (read from the PDF).",
    "2. Decide the cause, and say which one it is in your report:",
    "   - **Excel data problem** (wrong, missing or oddly formatted value in the source file): tell the office exactly which",
    "     cell to change. Do not change code to accept bad data.",
    "   - **Code bug**: fix it in the repository. Where to look:",
    "     - `src/lib/conversion/parseExcel.ts`: finds the header row and reads mark, shop, cartons, weight",
    "     - `src/lib/conversion/pivot.ts`: groups lines per mark and shop, aliases, totals",
    "     - `src/lib/conversion/renderPdf.ts`: draws the office and driver PDFs",
    "     - `src/lib/conversion/extractPdfFacts.ts`: reads the PDF text back (most past bugs were here, e.g. shop names with `&` or `()`)",
    "     - `src/lib/conversion/compare.ts`: compares Excel facts with PDF facts and scores confidence",
    "3. For every code fix, copy the Excel from `source/` into `data/` and add a regression test next to",
    "   `src/lib/conversion/compare.test.ts` that expects `deterministicCompare(...)` to return `[]`. Run `npx vitest run`.",
    "4. Never lower the 100% rule, skip a check or edit a PDF by hand to make a file pass.",
    "5. After the fix, the office re-uploads or regenerates the DR in the app and verifies again.",
    "",
    "## Load plans",
    "",
    "| Folder | DR | Confidence | Main problem |",
    "|---|---|---|---|",
    ...items.map((it, i) =>
      `| \`${folders[i]}\` | ${cell(it.drCode)} | ${it.lastRun ? `${it.lastRun.confidence}%` : "—"} | ${cell(mainProblem(it))} |`,
    ),
    "",
  ].join("\n");
}

export function buildFixPackEntries(items: FixPackItem[], now = new Date()): ZipEntry[] {
  const used = new Map<string, number>();
  const folders = items.map((it) => {
    const base = safeName(it.drCode);
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });

  const entries: ZipEntry[] = [
    { name: "README.md", data: readme(items, folders, now), date: now },
    {
      name: "index.json",
      data: JSON.stringify(
        items.map((it, i) => ({
          folder: folders[i],
          id: it.id,
          drCode: it.drCode,
          status: it.status,
          confidence: it.lastRun?.confidence ?? null,
          mainProblem: mainProblem(it),
          errorCount: it.lastRun?.errors.length ?? 0,
        })),
        null,
        2,
      ),
      date: now,
    },
  ];

  items.forEach((it, i) => {
    const f = folders[i];
    const add = (name: string, data: Uint8Array | string | null) => {
      if (data !== null) entries.push({ name: `${f}/${name}`, data, date: it.updatedAt });
    };
    add("WHY.md", whyMd(it, f));
    add(`source/${safeName(it.sourceFilename)}`, it.excel);
    add(`pdf/${safeName(it.drCode)}.pdf`, it.officePdf);
    add(`pdf/${safeName(it.drCode)}-driver.pdf`, it.driverPdf);
    if (it.lastRun) {
      const { messages, ...run } = it.lastRun;
      add("verification.json", JSON.stringify(run, null, 2));
      add("transcript.json", JSON.stringify(messages, null, 2));
    }
    add(
      "conversion.json",
      JSON.stringify(
        {
          id: it.id,
          drCode: it.drCode,
          status: it.status,
          sourceFilename: it.sourceFilename,
          updatedAt: it.updatedAt,
          markAliases: it.aliases,
          palletNote: it.palletNote,
          comments: it.comments,
          lineNotes: it.lineNotes,
          recentEdits: it.edits,
        },
        null,
        2,
      ),
    );
  });
  return entries;
}

async function readOrNull(file: string | null | undefined) {
  if (!file) return null;
  try {
    return new Uint8Array(await fs.readFile(file));
  } catch {
    return null;
  }
}

function parseJson<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

/** Conversions that need fixing: verified below 100%. */
export async function loadFixPackItems(): Promise<FixPackItem[]> {
  const rows = await prisma.conversion.findMany({
    where: { status: "needs_fix" },
    orderBy: { updatedAt: "desc" },
    include: {
      edits: { orderBy: { createdAt: "desc" }, take: 20 },
      agentRuns: {
        orderBy: { createdAt: "desc" },
        take: 1,
        include: { messages: { orderBy: { sequence: "asc" } } },
      },
    },
  });

  return Promise.all(
    rows.map(async (c) => {
      const run = c.agentRuns[0];
      return {
        id: c.id,
        drCode: c.drCode,
        status: c.status,
        sourceFilename: c.sourceFilename,
        updatedAt: c.updatedAt,
        excel: await readOrNull(c.sourcePath),
        officePdf: await readOrNull(c.pdfPath),
        driverPdf: await readOrNull(c.pdfPath ? resolveDriverPdfPath(c) : null),
        comments: c.comments,
        palletNote: c.palletNote,
        aliases: parseAliases(c.markAliasesJson),
        lineNotes: parseLineNotes(c.lineNotesJson),
        edits: c.edits.map((e) => ({
          field: e.field,
          oldValue: e.oldValue,
          newValue: e.newValue,
          createdAt: e.createdAt,
        })),
        lastRun: run
          ? {
              id: run.id,
              confidence: run.confidence,
              summary: run.summary,
              errors: parseJson<VerificationError[]>(run.errorsJson, []),
              fixSteps: parseJson<string[]>(run.fixStepsJson, []),
              model: run.model,
              createdAt: run.createdAt,
              messages: run.messages.map((m) => ({ role: m.role, content: m.content })),
            }
          : null,
      };
    }),
  );
}
