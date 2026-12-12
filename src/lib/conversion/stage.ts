import { isPaymentFlag, type LineNotes } from "../types";

/**
 * Where a DR's goods are. The PDFs are made when the container ships; payment
 * flags are set when it arrives 25–35 days later.
 */
export type ShipmentStage =
  | { kind: "in_transit"; days: number; label: string }
  | { kind: "flags_needed"; missing: number; label: string }
  | { kind: "flags_set"; label: string };

const DAY_MS = 24 * 60 * 60 * 1000;

export function shipmentStage(input: {
  shippedAt: Date | string;
  arrivedAt: Date | string | null;
  marks: string[];
  lineNotes: LineNotes;
  now?: Date;
}): ShipmentStage {
  if (!input.arrivedAt) {
    const now = input.now ?? new Date();
    const days = Math.max(
      0,
      Math.floor((now.getTime() - new Date(input.shippedAt).getTime()) / DAY_MS),
    );
    return { kind: "in_transit", days, label: `In transit · day ${days}` };
  }
  const missing = input.marks.filter(
    (mark) => !isPaymentFlag(input.lineNotes[mark]?.flag),
  ).length;
  if (missing > 0) {
    return {
      kind: "flags_needed",
      missing,
      label: `Arrived · ${missing} flag${missing === 1 ? "" : "s"} missing`,
    };
  }
  return { kind: "flags_set", label: "Arrived · flags set" };
}
