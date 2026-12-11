import { describe, expect, it, vi } from "vitest";
import {
  maytapiConfig,
  normalizePhone,
  parsePhoneList,
  sendWhatsAppDocument,
} from "./whatsapp";

const config = { productId: "prod-1", phoneId: "12345", token: "secret-token" };
const pdf = new TextEncoder().encode("%PDF-1.7 test");

function fakeFetch(...answers: ({ status: number; body: unknown } | Error)[]) {
  return vi.fn(async () => {
    const a = answers.shift();
    if (!a) throw new Error("no more answers");
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}

describe("phone numbers", () => {
  it("accepts international formats and rejects local ones", () => {
    expect(normalizePhone("+971 50 123 4567")).toBe("971501234567");
    expect(normalizePhone("00971-50-1234567")).toBe("971501234567");
    expect(normalizePhone("971501234567")).toBe("971501234567");
    expect(normalizePhone("0501234567")).toBeNull(); // no country code
    expect(normalizePhone("+97150")).toBeNull(); // too short
    expect(normalizePhone("abc")).toBeNull();
  });

  it("splits a typed list, drops duplicates, reports bad entries", () => {
    expect(parsePhoneList("+971501234567, 00971501234567; 0501234567\n+966512345678")).toEqual({
      valid: ["971501234567", "966512345678"],
      invalid: ["0501234567"],
    });
  });
});

describe("config", () => {
  it("needs all three keys", () => {
    expect(maytapiConfig({ MAYTAPI_PRODUCT_ID: "a", MAYTAPI_PHONE_ID: "b" })).toBeNull();
    expect(maytapiConfig({ MAYTAPI_PRODUCT_ID: " a ", MAYTAPI_PHONE_ID: "b", MAYTAPI_TOKEN: "c" })).toEqual({
      productId: "a",
      phoneId: "b",
      token: "c",
    });
  });
});

describe("sendWhatsAppDocument", () => {
  it("posts the PDF as base64 media with filename, caption and the key header", async () => {
    const f = fakeFetch({ status: 200, body: { success: true, data: { msgId: "m1" } } });
    const r = await sendWhatsAppDocument(config, { to: "971501234567", bytes: pdf, filename: "DR1265.pdf", caption: "DR1265 (office)" }, f as never);
    expect(r).toEqual({ ok: true, messageId: "m1" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.maytapi.com/api/prod-1/12345/sendMessage");
    expect((init.headers as Record<string, string>)["x-maytapi-key"]).toBe("secret-token");
    expect(JSON.parse(init.body as string)).toEqual({
      to_number: "971501234567",
      type: "media",
      message: `data:application/pdf;base64,${Buffer.from(pdf).toString("base64")}`,
      filename: "DR1265.pdf",
      text: "DR1265 (office)",
    });
  });

  it("reports Maytapi's own error without retrying a 4xx", async () => {
    const f = fakeFetch({ status: 400, body: { success: false, message: "Phone is not connected" } });
    expect(await sendWhatsAppDocument(config, { to: "1", bytes: pdf, filename: "a.pdf" }, f as never)).toEqual({
      ok: false,
      error: "Phone is not connected",
    });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("treats success:false with HTTP 200 as a failure", async () => {
    const f = fakeFetch({ status: 200, body: { success: false, message: "Invalid number" } });
    expect(await sendWhatsAppDocument(config, { to: "1", bytes: pdf, filename: "a.pdf" }, f as never)).toEqual({
      ok: false,
      error: "Invalid number",
    });
  });

  it("retries once after a network error or 5xx", async () => {
    const f = fakeFetch(new Error("socket hang up"), { status: 200, body: { success: true, data: {} } });
    expect(await sendWhatsAppDocument(config, { to: "1", bytes: pdf, filename: "a.pdf" }, f as never)).toEqual({
      ok: true,
      messageId: null,
    });
    const g = fakeFetch({ status: 502, body: {} }, { status: 503, body: {} });
    expect(await sendWhatsAppDocument(config, { to: "1", bytes: pdf, filename: "a.pdf" }, g as never)).toEqual({
      ok: false,
      error: "Maytapi answered HTTP 503",
    });
    expect(g).toHaveBeenCalledTimes(2);
  });
});
