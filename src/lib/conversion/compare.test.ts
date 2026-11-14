import { describe, expect, it } from "vitest";
import { buildPivot } from "./pivot";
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
