import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { parseExcelBuffer } from "./parseExcel";
import { buildPivot, toDriverPivot } from "./pivot";
import { renderPivotPdf } from "./renderPdf";
import { extractPdfFacts } from "./extractPdfFacts";
import { deterministicCompare } from "./compare";
import { cleanLineNotes } from "./service";
import type { LineNotes } from "../types";

function loadPivot() {
  const buf = fs.readFileSync(path.join(process.cwd(), "data", "DR-1249.xlsx"));
  const parsed = parseExcelBuffer(buf, "DR-1249.xlsx");
  return buildPivot(parsed.drCode, parsed.lines, parsed.palletNote, {
    "5550": "EM5550",
  });
}

describe("payment flags", () => {
  it("keeps valid flags and drops unknown ones when saving", () => {
    const cleaned = cleanLineNotes({
      A: { flag: "paid" },
      B: { flag: "maybe", note: " keep me " },
      C: { flag: "" },
      D: { flag: "exception", shops: { X: "  " } },
    });
    expect(cleaned).toEqual({
      A: { flag: "paid" },
      B: { note: "keep me" },
      D: { flag: "exception" },
    });
  });

  it("prints flags on both PDFs and still verifies at 100%", async () => {
    const pivot = loadPivot();
    expect(pivot.marks.length).toBeGreaterThanOrEqual(4);
    const [a, b, c] = pivot.marks;
    // One of each flag, one customer left unset, plus a note on a flagged line
    const notes: LineNotes = {
      [a.mark]: { flag: "paid", note: "Deliver first 10 20" },
      [b.mark]: { flag: "unpaid" },
      [c.mark]: { flag: "exception" },
    };
    const knownMarks = pivot.marks.map((m) => m.mark);

    for (const variant of ["office", "driver"] as const) {
      const p = variant === "driver" ? toDriverPivot(pivot) : pivot;
      const flagged = await renderPivotPdf(p, "", variant, notes);
      const plain = await renderPivotPdf(p, "", variant, {});
      const facts = await extractPdfFacts(flagged, knownMarks);
      expect(deterministicCompare(p, facts)).toEqual([]);
      expect(facts.text).toContain("Payment:");
      // Same data rows as the unflagged PDF: flags never change what is verified
      const plainFacts = await extractPdfFacts(plain, knownMarks);
      expect(facts.markLines).toEqual(plainFacts.markLines);
      expect(plainFacts.text).not.toContain("Payment:");
    }
  }, 30000);
});
