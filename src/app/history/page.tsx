import Link from "next/link";
import { StatusBadge } from "@/components/StatusBadge";
import { prisma } from "@/lib/db";
import { checkIsCurrent } from "@/lib/conversion/access";
import { describeProblem } from "@/lib/conversion/fixPack";
import { parseLineNotes, parsePivot } from "@/lib/conversion/service";
import { shipmentStage, type ShipmentStage } from "@/lib/conversion/stage";
import type { VerificationError } from "@/lib/types";

export const dynamic = "force-dynamic";

function stageOf(c: {
  createdAt: Date;
  arrivedAt: Date | null;
  pivotJson: string;
  lineNotesJson: string;
}): ShipmentStage {
  let marks: string[] = [];
  try {
    marks = parsePivot(c.pivotJson).marks.map((m) => m.mark);
  } catch {
    // keep empty: stage still shows transit / arrival
  }
  return shipmentStage({
    shippedAt: c.createdAt,
    arrivedAt: c.arrivedAt,
    marks,
    lineNotes: parseLineNotes(c.lineNotesJson),
  });
}

function parseErrors(json: string): VerificationError[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default async function HistoryPage() {
  const conversions = await prisma.conversion.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      agentRuns: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  const needsFix = conversions.filter((c) => c.status === "needs_fix").length;
  const stages = new Map(conversions.map((c) => [c.id, stageOf(c)]));
  const flagsNeeded = [...stages.values()].filter((s) => s.kind === "flags_needed").length;

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            href="/"
            className="text-sm text-[var(--muted)] hover:text-[var(--ink)]"
          >
            ← Upload desk
          </Link>
          <h1 className="mt-2 text-4xl font-semibold">Conversion history</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Open any DR to edit, regenerate, or check its PDFs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-[var(--muted)]">
            {conversions.length} record{conversions.length === 1 ? "" : "s"}
            {needsFix ? ` · ${needsFix} need${needsFix === 1 ? "s" : ""} fixing` : ""}
            {flagsNeeded
              ? ` · ${flagsNeeded} arrived DR${flagsNeeded === 1 ? "" : "s"} need${flagsNeeded === 1 ? "s" : ""} payment flags`
              : ""}
          </span>
          {needsFix ? (
            <a
              href="/api/conversions/fix-pack"
              download
              className="btn btn-primary text-sm"
              title="ZIP with each failing DR's Excel, both PDFs and why it failed, ready to give to an agent"
            >
              Download fix pack ({needsFix})
            </a>
          ) : (
            <span className="btn btn-secondary text-sm opacity-60" aria-disabled="true">
              Nothing to fix
            </span>
          )}
        </div>
      </section>

      <section className="panel p-6">
        {conversions.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">
            No conversions yet.{" "}
            <Link href="/" className="font-semibold text-[var(--accent)]">
              Upload an Excel file
            </Link>{" "}
            to start.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>DR</th>
                  <th>File</th>
                  <th>Status</th>
                  <th>Shipment</th>
                  <th>Last check</th>
                  <th>Why it needs fixing</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {conversions.map((c) => {
                  const last = c.agentRuns[0];
                  const stage = stages.get(c.id)!;
                  return (
                    <tr key={c.id}>
                      <td>
                        <Link
                          href={`/workspace?ids=${c.id}`}
                          className="font-semibold text-[var(--accent)] underline-offset-2 hover:underline"
                        >
                          {c.drCode}
                        </Link>
                      </td>
                      <td>{c.sourceFilename}</td>
                      <td>
                        <StatusBadge status={c.status} />
                      </td>
                      <td>
                        <span className={`status-pill stage-${stage.kind}`}>{stage.label}</span>
                      </td>
                      <td>{last && checkIsCurrent(c.status) ? `${last.confidence}%` : "—"}</td>
                      <td className="text-xs text-[var(--warn)]">
                        {c.status === "needs_fix" && last
                          ? describeProblem(parseErrors(last.errorsJson), last.summary)
                          : ""}
                      </td>
                      <td>{new Date(c.updatedAt).toLocaleString()}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
