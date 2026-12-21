"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusBadge } from "./StatusBadge";
import { formatNumber } from "@/lib/conversion/normalize";
import { checkIsCurrent, pdfsReady } from "@/lib/conversion/access";
import { shipmentStage } from "@/lib/conversion/stage";
import type { SerializedConversion } from "@/lib/conversion/serialize";
import {
  PAYMENT_FLAGS,
  type LineNotes,
  type PaymentFlag,
  type PivotResult,
  type VerificationError,
} from "@/lib/types";

const NOTE_AUTOSAVE_MS = 1200;
const FLAG_AUTOSAVE_MS = 400;
const FLAG_LABELS: Record<PaymentFlag, string> = {
  paid: "Paid",
  unpaid: "Unpaid",
  exception: "Exception",
};

export function ConversionEditor({
  conversion,
  embedded = false,
}: {
  conversion: SerializedConversion;
  embedded?: boolean;
  workspaceIds?: string[];
}) {
  const router = useRouter();
  const pivot = useMemo(
    () => JSON.parse(conversion.pivotJson) as PivotResult,
    [conversion.pivotJson],
  );
  const [comments, setComments] = useState(conversion.comments);
  const [palletNote, setPalletNote] = useState(conversion.palletNote);
  const [aliasesText, setAliasesText] = useState(() => {
    try {
      return JSON.stringify(JSON.parse(conversion.markAliasesJson), null, 2);
    } catch {
      return conversion.markAliasesJson || "{}";
    }
  });
  const [lineNotes, setLineNotes] = useState<LineNotes>(() => {
    try {
      return JSON.parse(conversion.lineNotesJson || "{}") as LineNotes;
    } catch {
      return {};
    }
  });
  const [noteStatus, setNoteStatus] = useState<
    "idle" | "pending" | "saving" | "saved" | "error"
  >("idle");
  const lineNotesRef = useRef(lineNotes);
  const noteTimer = useRef<number | null>(null);
  const noteDirty = useRef(false);
  const noteSaving = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<{
    confidence: number;
    summary: string;
    errors: VerificationError[];
    fixSteps: string[];
    runId?: string;
  } | null>(() => {
    const last = conversion.agentRuns[0];
    if (!last) return null;
    return {
      confidence: last.confidence,
      summary: last.summary,
      errors: JSON.parse(last.errorsJson) as VerificationError[],
      fixSteps: JSON.parse(last.fixStepsJson) as string[],
      runId: last.id,
    };
  });

  useEffect(() => {
    const last = conversion.agentRuns[0];
    if (!last) {
      setVerifyResult(null);
      return;
    }
    setVerifyResult({
      confidence: last.confidence,
      summary: last.summary,
      errors: JSON.parse(last.errorsJson) as VerificationError[],
      fixSteps: JSON.parse(last.fixStepsJson) as string[],
      runId: last.id,
    });
  }, [conversion.id, conversion.agentRuns, conversion.status]);

  // PDFs unlock as soon as they are made; the agent check is optional
  const canDownload = pdfsReady(conversion.status);
  const checkCurrent = checkIsCurrent(conversion.status);
  // Payment flags are set when the container arrives, not when it ships
  const arrived = !!conversion.arrivedAt;

  // Autosave line notes: debounce while typing, never overlap requests, and
  // re-save if the user typed again while a save was in flight.
  const flushLineNotes = useCallback(async () => {
    if (noteTimer.current) {
      window.clearTimeout(noteTimer.current);
      noteTimer.current = null;
    }
    if (!noteDirty.current || noteSaving.current) return;
    noteDirty.current = false;
    noteSaving.current = true;
    setNoteStatus("saving");
    try {
      const res = await fetch(`/api/conversions/${conversion.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lineNotes: lineNotesRef.current }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Saving notes failed");
      }
      setNoteStatus(noteDirty.current ? "pending" : "saved");
      router.refresh();
    } catch (err) {
      noteDirty.current = true;
      setNoteStatus("error");
      setError(err instanceof Error ? err.message : "Saving notes failed");
    } finally {
      noteSaving.current = false;
      if (noteDirty.current && !noteTimer.current) {
        noteTimer.current = window.setTimeout(
          () => void flushLineNotes(),
          NOTE_AUTOSAVE_MS,
        );
      }
    }
  }, [conversion.id, router]);

  function setLineNote(mark: string, shop: string | null, text: string) {
    setLineNotes((prev) => {
      const entry = { ...(prev[mark] ?? {}) };
      if (shop === null) entry.note = text;
      else entry.shops = { ...(entry.shops ?? {}), [shop]: text };
      const next = { ...prev, [mark]: entry };
      lineNotesRef.current = next;
      return next;
    });
    noteDirty.current = true;
    setNoteStatus("pending");
    if (noteTimer.current) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(
      () => void flushLineNotes(),
      NOTE_AUTOSAVE_MS,
    );
  }

  // Payment flag per customer: click to set, click the same flag again to clear.
  // Saved through the same autosave as notes (short delay so quick clicks batch).
  function toggleFlag(mark: string, flag: PaymentFlag) {
    if (!arrived) return;
    const prev = lineNotesRef.current;
    const entry = { ...(prev[mark] ?? {}) };
    if (entry.flag === flag) delete entry.flag;
    else entry.flag = flag;
    const next = { ...prev, [mark]: entry };
    lineNotesRef.current = next;
    setLineNotes(next);
    noteDirty.current = true;
    setNoteStatus("pending");
    if (noteTimer.current) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(
      () => void flushLineNotes(),
      FLAG_AUTOSAVE_MS,
    );
  }

  const flagCounts = useMemo(() => {
    const counts = { paid: 0, unpaid: 0, exception: 0, none: 0 };
    for (const mark of pivot.marks) {
      const flag = lineNotes[mark.mark]?.flag;
      counts[flag && PAYMENT_FLAGS.includes(flag) ? flag : "none"] += 1;
    }
    return counts;
  }, [pivot.marks, lineNotes]);
  // Same rule as the PDF: once any customer is flagged, each customer line takes its flag colour
  const anyFlag = flagCounts.paid + flagCounts.unpaid + flagCounts.exception > 0;
  const stage = shipmentStage({
    shippedAt: conversion.createdAt,
    arrivedAt: conversion.arrivedAt,
    marks: pivot.marks.map((m) => m.mark),
    lineNotes,
  });

  async function setArrived(next: boolean) {
    if (next && !window.confirm(`Mark ${conversion.drCode} as arrived? Payment flags open after this.`)) {
      return;
    }
    setBusy("arrival");
    setError(null);
    try {
      const res = await fetch(`/api/conversions/${conversion.id}/arrival`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ arrived: next }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Updating arrival failed");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Updating arrival failed");
    } finally {
      setBusy(null);
    }
  }

  // Switching tabs/leaving the page: send unsaved notes before unmount.
  useEffect(() => {
    const id = conversion.id;
    return () => {
      if (noteTimer.current) window.clearTimeout(noteTimer.current);
      if (noteDirty.current) {
        void fetch(`/api/conversions/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lineNotes: lineNotesRef.current }),
          keepalive: true,
        });
      }
    };
  }, [conversion.id]);

  async function saveEdits() {
    setBusy("save");
    setError(null);
    try {
      let markAliases: Record<string, string> = {};
      try {
        markAliases = JSON.parse(aliasesText);
      } catch {
        throw new Error("Mark aliases must be valid JSON object");
      }
      const res = await fetch(`/api/conversions/${conversion.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comments, palletNote, markAliases }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Save failed");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(null);
    }
  }

  async function regenerate() {
    setBusy("regen");
    setError(null);
    try {
      const res = await fetch(`/api/conversions/${conversion.id}/regenerate`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Regenerate failed");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Regenerate failed");
    } finally {
      setBusy(null);
    }
  }

  async function verify() {
    setBusy("verify");
    setError(null);
    try {
      const res = await fetch(`/api/conversions/${conversion.id}/verify`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Verify failed");
      setVerifyResult({
        confidence: json.result.confidence,
        summary: json.result.summary,
        errors: json.result.errors,
        fixSteps: json.result.fixSteps,
        runId: json.run.id,
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verify failed");
    } finally {
      setBusy(null);
    }
  }

  // WhatsApp: numbers are prefilled from WHATSAPP_RECIPIENTS the first time the panel opens
  const [waOpen, setWaOpen] = useState(false);
  const [waNumbers, setWaNumbers] = useState("");
  const [waConfigured, setWaConfigured] = useState<boolean | null>(null);
  const [waResults, setWaResults] = useState<
    { number: string; ok: boolean; error?: string }[] | null
  >(null);

  async function openWhatsApp() {
    setWaOpen((open) => !open);
    setWaResults(null);
    if (waConfigured !== null) return;
    try {
      const res = await fetch(`/api/conversions/${conversion.id}/whatsapp`);
      const json = (await res.json()) as { configured: boolean; defaultNumbers: string[] };
      setWaConfigured(json.configured);
      setWaNumbers((typed) => typed || json.defaultNumbers.map((n) => `+${n}`).join(", "));
    } catch {
      setWaConfigured(false);
    }
  }

  async function sendWhatsApp() {
    setBusy("whatsapp");
    setError(null);
    setWaResults(null);
    try {
      const res = await fetch(`/api/conversions/${conversion.id}/whatsapp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ numbers: waNumbers }),
      });
      const json = await res.json();
      if (!res.ok && res.status !== 207) throw new Error(json.error || "Sending failed");
      setWaResults(json.results);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sending failed");
    } finally {
      setBusy(null);
    }
  }

  function downloadBothPdfs() {
    if (!canDownload) return;
    const base = `/api/conversions/${conversion.id}/download`;
    const trigger = (kind: string) => {
      const a = document.createElement("a");
      a.href = `${base}?kind=${kind}`;
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
    };
    trigger("pdf");
    // Short gap so the browser allows the second separate file download
    window.setTimeout(() => trigger("pdf-driver"), 400);
  }

  const latest = conversion.agentRuns[0];

  return (
    <div
      className={`flex h-full min-h-0 flex-1 flex-col gap-2 overflow-hidden ${
        embedded ? "" : "conversion-page"
      }`}
    >
      <div className="conversion-hero shrink-0 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {!embedded ? (
            <Link
              href="/history"
              className="text-xs text-[var(--muted)] hover:text-[var(--ink)]"
            >
              ← History
            </Link>
          ) : null}
          <h1 className="text-xl font-semibold leading-none sm:text-2xl">
            {conversion.drCode}
          </h1>
          <StatusBadge status={conversion.status} />
          <span
            className={`status-pill stage-${stage.kind}`}
            title={
              arrived
                ? `Arrived ${new Date(conversion.arrivedAt!).toLocaleDateString()}`
                : `PDFs made ${new Date(conversion.createdAt).toLocaleDateString()} at shipping`
            }
          >
            {stage.label}
          </span>
          {!arrived ? (
            <button
              className="btn btn-primary !px-2.5 !py-1 text-xs"
              onClick={() => void setArrived(true)}
              disabled={!!busy}
            >
              {busy === "arrival" ? "Saving…" : "Mark as arrived"}
            </button>
          ) : !anyFlag ? (
            <button
              className="btn btn-secondary !px-2.5 !py-1 text-xs"
              onClick={() => void setArrived(false)}
              disabled={!!busy}
              title="Back to in transit (only while no flag is set)"
            >
              Undo arrival
            </button>
          ) : null}
          {latest && checkCurrent ? (
            <span className="status-pill status-generated">
              checked {latest.confidence}%
            </span>
          ) : null}
          <p className="w-full truncate text-xs text-[var(--muted)] sm:ml-auto sm:w-auto">
            {conversion.sourceFilename} · updated{" "}
            {new Date(conversion.updatedAt).toLocaleString()}
          </p>
        </div>
      </div>

      {error ? (
        <p className="shrink-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      <div className="grid shrink-0 gap-2 lg:grid-cols-2">
        <section className="panel space-y-1.5 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Mark aliases</h2>
            <button
              className="btn btn-primary !px-2.5 !py-1 text-xs"
              onClick={saveEdits}
              disabled={!!busy}
            >
              {busy === "save" ? "Saving…" : "Save"}
            </button>
          </div>
          <textarea
            className="h-11 w-full resize-none rounded-lg border border-[var(--line)] bg-white px-2 py-1 font-mono text-xs"
            value={aliasesText}
            onChange={(e) => setAliasesText(e.target.value)}
          />
        </section>

        <section className="panel space-y-1 overflow-hidden p-2.5">
          <h2 className="text-sm font-semibold">PDF check (optional)</h2>
          {verifyResult && checkCurrent ? (
            <div className="space-y-1 text-xs">
              <p
                className={
                  verifyResult.confidence === 100
                    ? "font-semibold text-[var(--ok)]"
                    : "font-semibold text-[var(--warn)]"
                }
              >
                Confidence: {verifyResult.confidence}%
                {verifyResult.confidence === 100
                  ? " · verified"
                  : " · needs fix"}
              </p>
              <p className="line-clamp-1 text-[var(--muted)]">
                {verifyResult.summary}
              </p>
              {verifyResult.runId ? (
                <Link
                  href={`/conversions/${conversion.id}/agent/${verifyResult.runId}`}
                  className="inline-flex text-[var(--accent)] hover:underline"
                >
                  Transcript →
                </Link>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-[var(--muted)]">
              {verifyResult
                ? "The PDFs changed since the last check. Click Check PDFs to compare them with the Excel again."
                : "Not checked. Click Check PDFs to compare the PDF with the Excel."}
            </p>
          )}
        </section>
      </div>

      <section className="panel flex min-h-0 flex-1 flex-col overflow-hidden p-2.5">
        <div className="mb-1.5 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Pivot preview</h2>
          {arrived ? (
          <div className="flag-counts" aria-label="Payment flags">
            {PAYMENT_FLAGS.map((flag) => (
              <span key={flag} className="flag-count">
                <FlagShape flag={flag} />
                {FLAG_LABELS[flag]} <b>{flagCounts[flag]}</b>
              </span>
            ))}
            <span
              className={`flag-count ${flagCounts.none ? "flag-count-open" : ""}`}
            >
              Not set <b>{flagCounts.none}</b>
            </span>
            {conversion.flagsAsOf && anyFlag ? (
              <span className="flags-locked">
                as of {new Date(conversion.flagsAsOf).toLocaleDateString()}
              </span>
            ) : null}
          </div>
          ) : (
            <span className="flags-locked">
              Payment flags open when the container arrives
            </span>
          )}
          <span
            className={`text-[11px] ${
              noteStatus === "error"
                ? "text-[var(--danger)]"
                : "text-[var(--muted)]"
            }`}
          >
            {noteStatus === "pending"
              ? "Notes & flags: unsaved…"
              : noteStatus === "saving"
                ? "Notes & flags: saving & regenerating PDFs…"
                : noteStatus === "saved"
                  ? "Notes & flags saved to PDFs"
                  : noteStatus === "error"
                    ? "Notes & flags: save failed, retrying…"
                    : arrived
                      ? "Set a payment flag or write a note — saves automatically"
                      : "Write a note — saves automatically"}
          </span>
        </div>
        <div className="pivot-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Названия строк</th>
                <th>Сумма по полю Cartons</th>
                <th>Сумма по полю Weight</th>
              </tr>
            </thead>
            <tbody>
              {(() => {
                // Explicit zebra index: note rows sit between data rows, so
                // CSS nth-child would no longer alternate correctly.
                let stripe = 0;
                const zebra = () => (stripe++ % 2 === 0 ? "zebra-a" : "zebra-b");
                return pivot.marks.map((mark) => (
                  <Fragment key={mark.mark}>
                    <tr
                      className={`mark-row data-row ${zebra()} ${
                        anyFlag ? `flag-line-${lineNotes[mark.mark]?.flag ?? "none"}` : ""
                      }`}
                    >
                      <td>
                        <div className="mark-cell">
                          <span>{mark.displayMark}</span>
                          {arrived ? (
                            <FlagButtons
                              label={mark.displayMark}
                              value={lineNotes[mark.mark]?.flag}
                              onToggle={(flag) => toggleFlag(mark.mark, flag)}
                            />
                          ) : null}
                        </div>
                      </td>
                      <td className="num">{formatNumber(mark.cartons)}</td>
                      <td className="num">{formatNumber(mark.weight)}</td>
                    </tr>
                    <NoteRow
                      value={lineNotes[mark.mark]?.note ?? ""}
                      onChange={(text) => setLineNote(mark.mark, null, text)}
                      onBlur={() => void flushLineNotes()}
                      indent="mark"
                      label={mark.displayMark}
                    />
                    {mark.shops.map((shop) => (
                      <Fragment key={`${mark.mark}-${shop.shop}`}>
                        <tr className={`shop-row data-row ${zebra()}`}>
                          <td>{shop.shop}</td>
                          <td className="num">{formatNumber(shop.cartons)}</td>
                          <td className="num">{formatNumber(shop.weight)}</td>
                        </tr>
                        <NoteRow
                          value={lineNotes[mark.mark]?.shops?.[shop.shop] ?? ""}
                          onChange={(text) =>
                            setLineNote(mark.mark, shop.shop, text)
                          }
                          onBlur={() => void flushLineNotes()}
                          indent="shop"
                          label={`${mark.displayMark} / ${shop.shop}`}
                        />
                      </Fragment>
                    ))}
                  </Fragment>
                ));
              })()}
              <tr className="total-row">
                <td>Общий итог</td>
                <td className="num">{formatNumber(pivot.totalCartons)}</td>
                <td className="num">{formatNumber(pivot.totalWeight)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secondary !px-3 !py-1.5 text-sm"
            onClick={downloadBothPdfs}
            disabled={!canDownload || !!busy}
            title={
              canDownload
                ? "Download office and driver PDFs"
                : "PDFs are being made, or the last save failed: click Regenerate PDFs"
            }
          >
            Download PDFs
          </button>
          <button
            type="button"
            className="btn btn-secondary !px-3 !py-1.5 text-sm"
            onClick={openWhatsApp}
            disabled={!canDownload || !!busy}
            aria-expanded={waOpen}
            title={
              canDownload
                ? "Send the office and driver PDFs to WhatsApp numbers"
                : "PDFs are being made, or the last save failed: click Regenerate PDFs"
            }
          >
            Send to WhatsApp
          </button>
          <a
            className="btn btn-secondary !px-3 !py-1.5 text-sm"
            href={`/api/conversions/${conversion.id}/download?kind=excel`}
          >
            Download Excel
          </a>
          <button
            className="btn btn-secondary !px-3 !py-1.5 text-sm"
            onClick={regenerate}
            disabled={!!busy}
          >
            {busy === "regen" ? "Regenerating…" : "Regenerate PDFs"}
          </button>
          <button
            className="btn btn-secondary !px-3 !py-1.5 text-sm"
            onClick={verify}
            disabled={!!busy}
            title="Optional: read the PDF back and compare it with the Excel"
          >
            {busy === "verify" ? "Checking…" : "Check PDFs"}
          </button>
          {waOpen && canDownload ? (
            <div className="wa-panel w-full">
              {waConfigured === false ? (
                <p className="text-xs text-[var(--danger)]">
                  WhatsApp is not set up yet: add MAYTAPI_PRODUCT_ID, MAYTAPI_PHONE_ID and
                  MAYTAPI_TOKEN to the environment and restart the app.
                </p>
              ) : (
                <>
                  <label className="block text-xs font-medium text-[var(--muted)]" htmlFor={`wa-${conversion.id}`}>
                    WhatsApp numbers with country code, separated by commas. Each gets {conversion.drCode}.pdf
                    and {conversion.drCode}-driver.pdf.
                  </label>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <input
                      id={`wa-${conversion.id}`}
                      type="text"
                      inputMode="tel"
                      className="min-w-[14rem] flex-1 rounded-lg border border-[var(--line)] bg-white px-2 py-1.5 text-sm"
                      placeholder="+971 50 123 4567, +971 55 765 4321"
                      value={waNumbers}
                      onChange={(e) => setWaNumbers(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary !px-3 !py-1.5 text-sm"
                      onClick={sendWhatsApp}
                      disabled={!!busy || !waNumbers.trim() || waConfigured === null}
                    >
                      {busy === "whatsapp" ? "Sending…" : "Send 2 PDFs"}
                    </button>
                  </div>
                  {waResults ? (
                    <ul className="mt-1.5 space-y-0.5 text-xs">
                      {waResults.map((r) => (
                        <li key={r.number} className={r.ok ? "text-[var(--ok)]" : "text-[var(--danger)]"}>
                          {r.ok ? "✓" : "✗"} +{r.number}
                          {r.ok ? ": both PDFs sent" : `: ${r.error}`}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>

        <section className="w-full max-w-md rounded-xl border border-amber-200/80 bg-amber-50/70 p-2 shadow-sm sm:ml-auto">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-[var(--ink)]">Comments</h2>
            <button
              className="btn btn-primary !px-2.5 !py-1 text-xs"
              onClick={saveEdits}
              disabled={!!busy}
            >
              {busy === "save" ? "Saving…" : "Save to PDF"}
            </button>
          </div>
          <div className="mt-1 grid gap-1.5 sm:grid-cols-2">
            <label className="block space-y-0.5 text-[10px]">
              <span className="font-medium text-[var(--muted)]">Pallet note</span>
              <textarea
                className="h-10 w-full resize-none rounded-lg border border-[var(--line)] bg-white px-2 py-1 text-xs"
                value={palletNote}
                onChange={(e) => setPalletNote(e.target.value)}
                placeholder="From Excel…"
              />
            </label>
            <label className="block space-y-0.5 text-[10px]">
              <span className="font-medium text-[var(--muted)]">
                Human comment
              </span>
              <textarea
                className="h-10 w-full resize-none rounded-lg border border-[var(--line)] bg-white px-2 py-1 text-xs"
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                placeholder="Write notes…"
              />
            </label>
          </div>
        </section>
      </div>
    </div>
  );
}

/** Same shapes as the PDF: circle = paid, square = unpaid, triangle = exception. */
function FlagShape({ flag }: { flag: PaymentFlag }) {
  return (
    <svg className={`flag-shape flag-${flag}`} viewBox="0 0 12 12" aria-hidden="true">
      {flag === "paid" ? (
        <circle cx="6" cy="6" r="5" />
      ) : flag === "unpaid" ? (
        <rect x="1" y="1" width="10" height="10" />
      ) : (
        <path d="M6 1 11.5 11H.5Z" />
      )}
    </svg>
  );
}

function FlagButtons({
  label,
  value,
  onToggle,
}: {
  label: string;
  value: PaymentFlag | undefined;
  onToggle: (flag: PaymentFlag) => void;
}) {
  return (
    <span className="flag-buttons" role="group" aria-label={`Payment for ${label}`}>
      {PAYMENT_FLAGS.map((flag) => (
        <button
          key={flag}
          type="button"
          className={`flag-btn flag-${flag}`}
          aria-pressed={value === flag}
          title={value === flag ? `${FLAG_LABELS[flag]} (click to clear)` : FLAG_LABELS[flag]}
          aria-label={`${label}: ${FLAG_LABELS[flag]}`}
          onClick={() => onToggle(flag)}
        >
          <FlagShape flag={flag} />
        </button>
      ))}
      {value ? null : <span className="flag-unset">not set</span>}
    </span>
  );
}

function NoteRow({
  value,
  onChange,
  onBlur,
  indent,
  label,
}: {
  value: string;
  onChange: (text: string) => void;
  onBlur: () => void;
  indent: "mark" | "shop";
  label: string;
}) {
  return (
    <tr className={`note-row ${value.trim() ? "has-note" : ""}`}>
      <td colSpan={3} className={indent === "shop" ? "note-shop" : "note-mark"}>
        <input
          type="text"
          className="note-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder="+ Примечание…"
          aria-label={`Note for ${label}`}
        />
      </td>
    </tr>
  );
}
