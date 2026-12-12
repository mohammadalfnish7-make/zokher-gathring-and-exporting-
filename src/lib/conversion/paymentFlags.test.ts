import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { parseExcelBuffer } from "./parseExcel";
import { buildPivot, toDriverPivot } from "./pivot";
import { renderPivotPdf } from "./renderPdf";
import { extractPdfFacts } from "./extractPdfFacts";
import { deterministicCompare } from "./compare";
import { cleanLineNotes, flagMap, stripFlags } from "./service";
import { shipmentStage } from "./stage";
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

  it("prints the 'as of' date and still verifies at 100%", async () => {
    const pivot = loadPivot();
    const notes: LineNotes = { [pivot.marks[0].mark]: { flag: "unpaid" } };
    const knownMarks = pivot.marks.map((m) => m.mark);
    for (const variant of ["office", "driver"] as const) {
      const p = variant === "driver" ? toDriverPivot(pivot) : pivot;
      const bytes = await renderPivotPdf(p, "", variant, notes, {
        flagsAsOf: new Date("2026-12-12T10:00:00Z"),
      });
      const facts = await extractPdfFacts(bytes, knownMarks);
      expect(facts.text).toContain("Payment status as of 12 Dec 2026");
      expect(deterministicCompare(p, facts)).toEqual([]);
    }
  }, 30000);
});

describe("arrival stage", () => {
  const marks = ["A", "B"];
  const shippedAt = new Date("2026-11-10T08:00:00Z");

  it("counts days in transit before arrival", () => {
    const stage = shipmentStage({
      shippedAt,
      arrivedAt: null,
      marks,
      lineNotes: {},
      now: new Date("2026-12-12T09:00:00Z"),
    });
    expect(stage).toEqual({ kind: "in_transit", days: 32, label: "In transit · day 32" });
  });

  it("asks for flags after arrival until every customer has one", () => {
    const arrivedAt = new Date("2026-12-12T09:00:00Z");
    expect(
      shipmentStage({ shippedAt, arrivedAt, marks, lineNotes: { A: { flag: "paid" } } }),
    ).toMatchObject({ kind: "flags_needed", missing: 1, label: "Arrived · 1 flag missing" });
    expect(
      shipmentStage({
        shippedAt,
        arrivedAt,
        marks,
        lineNotes: { A: { flag: "paid" }, B: { flag: "exception" } },
      }).kind,
    ).toBe("flags_set");
  });

  it("drops flags but keeps notes before arrival", () => {
    const notes: LineNotes = {
      A: { flag: "paid", note: "call first" },
      B: { flag: "unpaid" },
      C: { shops: { S1: "back door" } },
    };
    const stripped = stripFlags(notes);
    expect(stripped).toEqual({ A: { note: "call first" }, C: { shops: { S1: "back door" } } });
    expect(flagMap(stripped)).toEqual({});
    expect(flagMap(notes)).toEqual({ A: "paid", B: "unpaid" });
  });
});
