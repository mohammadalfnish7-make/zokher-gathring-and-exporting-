/**
 * WhatsApp sending through Maytapi (https://maytapi.com).
 * Keys come only from environment variables:
 *   MAYTAPI_PRODUCT_ID, MAYTAPI_PHONE_ID, MAYTAPI_TOKEN
 *   WHATSAPP_RECIPIENTS (optional): default numbers, comma separated, e.g. "971501234567, 971551234567"
 * Files are sent as base64 data URLs, so the PDFs never need a public link.
 */
// MAYTAPI_API_URL is only for testing against a local fake server
const API = process.env.MAYTAPI_API_URL?.replace(/\/+$/, "") || "https://api.maytapi.com/api";
const TIMEOUT_MS = 30_000;

export type MaytapiConfig = { productId: string; phoneId: string; token: string };

export function maytapiConfig(env: Record<string, string | undefined> = process.env): MaytapiConfig | null {
  const productId = env.MAYTAPI_PRODUCT_ID?.trim();
  const phoneId = env.MAYTAPI_PHONE_ID?.trim();
  const token = env.MAYTAPI_TOKEN?.trim();
  return productId && phoneId && token ? { productId, phoneId, token } : null;
}

export function missingConfigMessage() {
  return "WhatsApp is not set up: add MAYTAPI_PRODUCT_ID, MAYTAPI_PHONE_ID and MAYTAPI_TOKEN to the environment and restart the app.";
}

/**
 * "+971 50 123 4567", "00971501234567", "971-50-1234567" → "971501234567".
 * International format only (country code first): local numbers like "0501234567" are rejected,
 * because WhatsApp would deliver them to the wrong country.
 */
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let digits = trimmed.replace(/[\s\-().]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) return null;
  return /^\d{8,15}$/.test(digits) ? digits : null;
}

/** Split a typed list ("a, b; c" or one per line) into valid and invalid numbers, without duplicates. */
export function parsePhoneList(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const part of text.split(/[,;\n]+/)) {
    if (!part.trim()) continue;
    const n = normalizePhone(part);
    if (!n) invalid.push(part.trim());
    else if (!valid.includes(n)) valid.push(n);
  }
  return { valid, invalid };
}

export type SendResult = { ok: true; messageId: string | null } | { ok: false; error: string };

type Fetch = typeof fetch;

export async function sendWhatsAppDocument(
  config: MaytapiConfig,
  doc: { to: string; bytes: Uint8Array; filename: string; caption?: string; mime?: string },
  fetchImpl: Fetch = fetch,
): Promise<SendResult> {
  return postMessage(
    config,
    {
      to_number: doc.to,
      type: "media",
      message: `data:${doc.mime ?? "application/pdf"};base64,${Buffer.from(doc.bytes).toString("base64")}`,
      filename: doc.filename,
      ...(doc.caption ? { text: doc.caption } : {}),
    },
    fetchImpl,
  );
}

/** Plain text message (used for problem alerts). */
export async function sendWhatsAppText(
  config: MaytapiConfig,
  msg: { to: string; text: string },
  fetchImpl: Fetch = fetch,
): Promise<SendResult> {
  return postMessage(config, { to_number: msg.to, type: "text", message: msg.text }, fetchImpl);
}

async function postMessage(
  config: MaytapiConfig,
  body: Record<string, string>,
  fetchImpl: Fetch,
): Promise<SendResult> {
  const url = `${API}/${encodeURIComponent(config.productId)}/${encodeURIComponent(config.phoneId)}/sendMessage`;

  // One retry for network errors and 5xx only; a 4xx (bad number, bad key) will not fix itself.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-maytapi-key": config.token },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        data?: { msgId?: string };
      };
      if (res.ok && json.success !== false) {
        return { ok: true, messageId: json.data?.msgId ?? null };
      }
      const error = json.message || `Maytapi answered HTTP ${res.status}`;
      if (res.status < 500 || attempt === 2) return { ok: false, error };
    } catch (err) {
      if (attempt === 2) {
        return { ok: false, error: err instanceof Error ? err.message : "Network error" };
      }
    }
  }
  return { ok: false, error: "Unknown error" };
}
