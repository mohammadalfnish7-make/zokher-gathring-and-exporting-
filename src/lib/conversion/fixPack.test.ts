import { describe, expect, it } from "vitest";
import { crc32, createZip } from "../zip";
import { buildFixPackEntries, describeProblem, type FixPackItem } from "./fixPack";

/** Reads a stored (uncompressed) ZIP back: name → bytes, checking each CRC. */
function readZip(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const dec = new TextDecoder();
  const files: Record<string, Uint8Array> = {};
  let pos = 0;
  while (view.getUint32(pos, true) === 0x04034b50) {
    const crc = view.getUint32(pos + 14, true);
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const name = dec.decode(zip.subarray(pos + 30, pos + 30 + nameLen));
    const data = zip.subarray(pos + 30 + nameLen, pos + 30 + nameLen + size);
    expect(crc32(data)).toBe(crc);
    files[name] = data;
    pos += 30 + nameLen + size;
  }
  // End-of-central-directory record must report every file
  const eocd = zip.length - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  expect(view.getUint16(eocd + 10, true)).toBe(Object.keys(files).length);
  return files;
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);

function item(over: Partial<FixPackItem> = {}): FixPackItem {
  return {
    id: "c1",
    drCode: "DR1253",
    status: "needs_fix",
    sourceFilename: "DR-1253.xlsx",
    updatedAt: new Date("2026-12-01T10:00:00Z"),
    excel: new Uint8Array([1, 2, 3]),
    officePdf: new Uint8Array([4, 5]),
    driverPdf: null,
    comments: "",
    palletNote: "",
    aliases: { "5550": "EM5550" },
    lineNotes: { "1333": { flag: "unpaid" } },
    edits: [],
    lastRun: {
      id: "r1",
      confidence: 50,
      summary: "Shop rows missing",
      errors: [
        { field: "shop N & A", expected: "12 | 300", actual: "missing", severity: "error" },
        { field: "totalCartons", expected: "100", actual: "88", severity: "error" },
      ],
      fixSteps: ["Check shop names with &"],
      model: "test",
      createdAt: new Date("2026-12-01T10:00:00Z"),
      messages: [{ role: "assistant", content: "hi" }],
    },
    ...over,
  };
}

describe("zip writer", () => {
  it("round-trips names (UTF-8) and bytes", () => {
    const files = readZip(createZip([
      { name: "a.txt", data: "hello" },
      { name: "папка/b.bin", data: new Uint8Array([0, 255, 7]) },
    ]));
    expect(text(files["a.txt"])).toBe("hello");
    expect([...files["папка/b.bin"]]).toEqual([0, 255, 7]);
  });

  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});

describe("fix pack", () => {
  it("has a README for the agent and one folder per DR with files and reasons", () => {
    const files = readZip(createZip(buildFixPackEntries([item()], new Date("2026-12-11T09:00:00Z"))));
    expect(Object.keys(files).sort()).toEqual([
      "DR1253/WHY.md",
      "DR1253/conversion.json",
      "DR1253/pdf/DR1253.pdf",
      "DR1253/source/DR-1253.xlsx",
      "DR1253/transcript.json",
      "DR1253/verification.json",
      "README.md",
      "index.json",
    ]);
    const readme = text(files["README.md"]);
    expect(readme).toContain("1 load plan below 100%");
    expect(readme).toContain("Never lower the 100% rule");
    // Table cells escape the pipe so the markdown table stays intact
    expect(readme).toContain("12 \\| 300");
    const why = text(files["DR1253/WHY.md"]);
    expect(why).toContain("50%");
    expect(why).toContain("Check shop names with &");
    expect(why).toContain("(driver PDF missing)");
    expect(JSON.parse(text(files["DR1253/conversion.json"])).lineNotes).toEqual({ "1333": { flag: "unpaid" } });
    expect(JSON.parse(text(files["index.json"]))[0]).toMatchObject({ folder: "DR1253", confidence: 50, errorCount: 2 });
  });

  it("keeps two uploads of the same DR apart and handles a never-verified one", () => {
    const files = readZip(createZip(buildFixPackEntries([
      item(),
      item({ id: "c2", lastRun: null, excel: null }),
    ])));
    expect(files["DR1253_2/WHY.md"]).toBeDefined();
    expect(files["DR1253_2/verification.json"]).toBeUndefined();
    expect(text(files["README.md"])).toContain("Never verified");
  });

  it("describes the main problem in one line", () => {
    expect(describeProblem(item().lastRun!.errors)).toBe("shop N & A: expected 12 | 300, PDF has missing (+1 more)");
    expect(describeProblem([], "All good")).toBe("All good");
  });
});
