import { describe, expect, it } from "vitest";
import {
  REPEAT_MS,
  alertNumbers,
  emptyPivotProblem,
  formatAlert,
  reportProblem,
  shouldSend,
} from "./alerts";

const config = { productId: "p", phoneId: "1", token: "t" };
const env = { ALERT_WHATSAPP: "+971 50 000 0000", APP_URL: "http://app.local/" };
const now = new Date("2026-12-21T10:05:00Z");

function fakeFetch(calls: { url: string; body: Record<string, string> }[], ok = true) {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(ok ? { success: true } : { success: false, message: "bad" }), {
      status: ok ? 200 : 400,
    });
  }) as unknown as typeof fetch;
}

describe("problem alerts", () => {
  it("reads one or more alert numbers in international format", () => {
    expect(alertNumbers({ ALERT_WHATSAPP: "971567000000, +971 55 111 2222, 0501234567" })).toEqual([
      "971567000000",
      "971551112222",
    ]);
    expect(alertNumbers({})).toEqual([]);
  });

  it("writes a short message with DR, error, Dubai time and a link", () => {
    const text = formatAlert(
      { what: "Upload failed", error: new Error("Sheet not found"), dr: "AR091", file: "AR091.xlsx", conversionId: "abc" },
      now,
      env,
    );
    expect(text).toBe(
      [
        "⚠️ Zokher app problem: Upload failed",
        "DR: AR091 (AR091.xlsx)",
        "Error: Sheet not found",
        "Time: 21 Dec, 14:05",
        "Open: http://app.local/workspace?ids=abc",
      ].join("\n"),
    );
  });

  it("sends the same problem once per 10 minutes", () => {
    const seen = new Map<string, number>();
    const t = now.getTime();
    expect(shouldSend("a", t, seen)).toBe(true);
    expect(shouldSend("a", t + 60_000, seen)).toBe(false);
    expect(shouldSend("b", t + 60_000, seen)).toBe(true);
    expect(shouldSend("a", t + REPEAT_MS, seen)).toBe(true);
  });

  it("sends a WhatsApp text through Maytapi, then skips repeats", async () => {
    const calls: { url: string; body: Record<string, string> }[] = [];
    const seen = new Map<string, number>();
    const p = { what: "Regenerate PDFs failed", error: "disk full", dr: "DR1253", file: "DR-1253.xlsx" };
    const opts = { env, now, config, seen, fetchImpl: fakeFetch(calls) };

    expect(await reportProblem(p, opts)).toBe("sent");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.maytapi.com/api/p/1/sendMessage");
    expect(calls[0].body).toMatchObject({ to_number: "971500000000", type: "text" });
    expect(calls[0].body.message).toContain("Regenerate PDFs failed");

    expect(await reportProblem(p, opts)).toBe("repeat");
    expect(calls).toHaveLength(1);
  });

  it("does nothing without keys or a number, and reports a failed send", async () => {
    const calls: { url: string; body: Record<string, string> }[] = [];
    const p = { what: "x", dr: "DR1" };
    expect(await reportProblem(p, { env, config: null, fetchImpl: fakeFetch(calls) })).toBe("not_configured");
    expect(await reportProblem(p, { env: {}, config, fetchImpl: fakeFetch(calls) })).toBe("not_configured");
    expect(calls).toHaveLength(0);
    expect(
      await reportProblem(p, { env, config, now, seen: new Map(), fetchImpl: fakeFetch(calls, false) }),
    ).toBe("failed");
  });

  it("flags an Excel that was read as empty (the AR091 case)", () => {
    expect(emptyPivotProblem({ marks: [], totalCartons: 0 })).toMatch(/No customers/);
    expect(
      emptyPivotProblem({ marks: [{ mark: "TL1", displayMark: "TL1", cartons: 0, weight: 0, shops: [] }], totalCartons: 0 }),
    ).toMatch(/0 cartons/);
    expect(
      emptyPivotProblem({ marks: [{ mark: "TL1", displayMark: "TL1", cartons: 3, weight: 37, shops: [] }], totalCartons: 3 }),
    ).toBeNull();
  });
});
