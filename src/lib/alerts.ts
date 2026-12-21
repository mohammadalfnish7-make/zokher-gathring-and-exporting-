/**
 * Problem alerts: when something goes wrong in the app, send a WhatsApp text to
 * the owner so they see it before a user reports it.
 *
 * Environment:
 *   ALERT_WHATSAPP   number(s) to alert, international format, comma separated
 *   ALERT_TIMEZONE   optional, for the time in the message (default Asia/Dubai)
 *   APP_URL          optional, e.g. http://192.168.0.25:3000, adds a link to the DR
 * Sending uses the same Maytapi keys as "Send to WhatsApp".
 *
 * The same problem is sent at most once every 10 minutes, so a broken file or
 * a crash loop cannot flood the phone. Alerts never break the user's request.
 */
import { after } from "next/server";
import type { PivotResult } from "./types";
import {
  maytapiConfig,
  normalizePhone,
  sendWhatsAppText,
  type MaytapiConfig,
} from "./whatsapp";

export type Problem = {
  /** Short title, e.g. "Upload failed" */
  what: string;
  error?: unknown;
  dr?: string | null;
  file?: string | null;
  conversionId?: string | null;
  /** Extra lines, e.g. the first mismatches */
  details?: string;
};

export type AlertOutcome = "sent" | "repeat" | "not_configured" | "failed";

type Env = Record<string, string | undefined>;

export const REPEAT_MS = 10 * 60 * 1000;
const MAX_ERROR_CHARS = 500;

export function alertNumbers(env: Env = process.env): string[] {
  return (env.ALERT_WHATSAPP ?? "")
    .split(/[,;\n]+/)
    .map((n) => normalizePhone(n))
    .filter((n): n is string => !!n);
}

export function errorText(error: unknown): string {
  if (error == null) return "";
  const text = error instanceof Error ? error.message : String(error);
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}

export function formatAlert(p: Problem, now: Date, env: Env = process.env): string {
  const time = now.toLocaleString("en-GB", {
    timeZone: env.ALERT_TIMEZONE || "Asia/Dubai",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const lines = [`⚠️ Zokher app problem: ${p.what}`];
  const which = [p.dr, p.file && p.file !== p.dr ? `(${p.file})` : null]
    .filter(Boolean)
    .join(" ");
  if (which) lines.push(`DR: ${which}`);
  const err = errorText(p.error);
  if (err) lines.push(`Error: ${err}`);
  if (p.details) lines.push(p.details);
  lines.push(`Time: ${time}`);
  const base = env.APP_URL?.replace(/\/+$/, "");
  if (base && p.conversionId) lines.push(`Open: ${base}/workspace?ids=${p.conversionId}`);
  return lines.join("\n");
}

/** Same title + DR/file + error = same problem. */
export function problemKey(p: Problem): string {
  return [p.what, p.dr ?? p.conversionId ?? p.file ?? "", errorText(p.error)].join("|");
}

// Survives hot reloads in dev; one map per server process.
const globalForAlerts = globalThis as unknown as { __alertSentAt?: Map<string, number> };
const sentAt = (globalForAlerts.__alertSentAt ??= new Map<string, number>());

export function shouldSend(key: string, now: number, seen: Map<string, number> = sentAt): boolean {
  const last = seen.get(key);
  if (last !== undefined && now - last < REPEAT_MS) return false;
  // Forget old entries so the map stays small
  for (const [k, t] of seen) if (now - t >= REPEAT_MS) seen.delete(k);
  seen.set(key, now);
  return true;
}

/** Fill in DR code and file name from the database when only the id is known. */
async function withConversionInfo(p: Problem): Promise<Problem> {
  if (!p.conversionId || (p.dr && p.file)) return p;
  try {
    const { prisma } = await import("./db");
    const c = await prisma.conversion.findUnique({
      where: { id: p.conversionId },
      select: { drCode: true, sourceFilename: true },
    });
    return c ? { ...p, dr: p.dr ?? c.drCode, file: p.file ?? c.sourceFilename } : p;
  } catch {
    return p;
  }
}

export async function reportProblem(
  p: Problem,
  opts: {
    env?: Env;
    now?: Date;
    fetchImpl?: typeof fetch;
    seen?: Map<string, number>;
    config?: MaytapiConfig | null;
  } = {},
): Promise<AlertOutcome> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const config = opts.config !== undefined ? opts.config : maytapiConfig(env);
  const numbers = alertNumbers(env);
  if (!config || numbers.length === 0) return "not_configured";

  const full = await withConversionInfo(p);
  if (!shouldSend(problemKey(full), now.getTime(), opts.seen)) return "repeat";

  const text = formatAlert(full, now, env);
  let outcome: AlertOutcome = "sent";
  for (const to of numbers) {
    const r = await sendWhatsAppText(config, { to, text }, opts.fetchImpl);
    if (!r.ok) {
      outcome = "failed";
      console.error(`[alert] could not send WhatsApp alert to ${to}: ${r.error}`);
    }
  }
  return outcome;
}

/**
 * Log the problem now and send the WhatsApp alert after the response, so the
 * user's request is never slowed down or broken by the alert.
 */
export function alertAfterResponse(p: Problem): void {
  console.error(`[problem] ${p.what}${p.dr ? ` (${p.dr})` : ""}`, p.error ?? p.details ?? "");
  const send = () =>
    reportProblem(p).catch((err) => console.error("[alert] failed", err));
  try {
    after(send);
  } catch {
    // Outside a request (scripts, tests): send directly
    void send();
  }
}

/** The AR091 case: the Excel was read but produced nothing usable. */
export function emptyPivotProblem(pivot: Pick<PivotResult, "marks" | "totalCartons">): string | null {
  if (pivot.marks.length === 0) {
    return "No customers were read from the Excel: the PDFs are empty. The file layout may be new or broken.";
  }
  if (!(pivot.totalCartons > 0)) {
    return "The Excel was read with a total of 0 cartons: the PDFs are probably wrong.";
  }
  return null;
}
