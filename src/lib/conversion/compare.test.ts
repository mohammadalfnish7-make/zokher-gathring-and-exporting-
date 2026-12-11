import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { parseExcelBuffer } from "./parseExcel";
import { buildPivot, toDriverPivot } from "./pivot";
import { renderPivotPdf } from "./renderPdf";
import { extractPdfFacts } from "./extractPdfFacts";
import { deterministicCompare } from "./compare";

describe("verification with punctuation in shop names", () => {
  it("verifies shops like 'N & A' and 'ANAS (ENGINE)' at 100% (DR1253)", async () => {
    const line = (no: number, mark: string, shop: string, cartons: number, weight: number) =>
      ({ no, mark, shop, systemCode: "", cartons, weight });
    const pivot = buildPivot("DR1253", [
      line(1, "TL3421", "ANAS (ENGINE)", 2, 995.5),
      line(2, "TL3481", "MUSTAFA (ENGINE)", 6, 5279.5),
      line(3, "TL3639", "N & A", 3, 128.5),
      line(4, "MO001", "N & A", 9, 187.5),
    ], "");
    const pdf = await renderPivotPdf(pivot, "");
    const facts = await extractPdfFacts(pdf, pivot.marks.map((m) => m.mark));
    expect(deterministicCompare(pivot, facts)).toEqual([]);
  });
});

describe("grand total as the last row of a page", () => {
  it("reads the total correctly when a page break follows it (DR1265)", async () => {
    const buf = fs.readFileSync(path.join(process.cwd(), "data", "DR-1265.xlsx"));
    const parsed = parseExcelBuffer(buf, "DR-1265.xlsx");
    const pivot = buildPivot(parsed.drCode, parsed.lines, parsed.palletNote, {});
    for (const variant of ["office", "driver"] as const) {
      const p = variant === "driver" ? toDriverPivot(pivot) : pivot;
      const facts = await extractPdfFacts(
        await renderPivotPdf(p, "", variant),
        pivot.marks.map((m) => m.mark),
      );
      expect(facts.totalCartons).toBe(1844);
      expect(facts.totalWeight).toBe(20560);
      expect(deterministicCompare(p, facts)).toEqual([]);
    }
  }, 30000);
});
