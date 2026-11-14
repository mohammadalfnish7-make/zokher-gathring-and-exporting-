import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { parseExcelBuffer } from "./parseExcel";
import { buildPivot, toDriverPivot } from "./pivot";
import { renderPivotPdf } from "./renderPdf";
import { extractPdfFacts } from "./extractPdfFacts";
import { deterministicCompare } from "./compare";
import type { LineNotes } from "../types";

function loadPivot() {
  const buf = fs.readFileSync(path.join(process.cwd(), "data", "DR-1249.xlsx"));
  const parsed = parseExcelBuffer(buf, "DR-1249.xlsx");
  return buildPivot(parsed.drCode, parsed.lines, parsed.palletNote, {
    "5550": "EM5550",
  });
}

describe("per-line notes in PDFs", () => {
  it("prints notes under their lines and still verifies at 100%", async () => {
    const pivot = loadPivot();
    const mark = pivot.marks[0];
    const shop = mark.shops[0].shop;
    // Notes ending in two numbers look like data rows unless skipped
    const longNote =
      "Two cartons damaged on arrival, customer signed anyway, recount at warehouse gate number 3 then 12 7";
    const notes: LineNotes = {
      [mark.mark]: { note: "Deliver first 10 20", shops: { [shop]: longNote } },
    };

    for (const variant of ["office", "driver"] as const) {
      const p = variant === "driver" ? toDriverPivot(pivot) : pivot;
      const bytes = await renderPivotPdf(p, "", variant, notes);
      const facts = await extractPdfFacts(bytes, pivot.marks.map((m) => m.mark));
      expect(facts.text).toContain("Примечание:");
      expect(facts.text).toContain("Deliver first 10 20");
      expect(facts.text).toContain("Two cartons damaged");
      // Driver PDF must not leak the shop name through the note
      if (variant === "driver") expect(facts.text).not.toContain(shop);
      expect(deterministicCompare(p, facts)).toEqual([]);
    }
  }, 30000);
});
