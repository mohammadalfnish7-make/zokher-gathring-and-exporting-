/**
 * PDFs can be downloaded and sent as soon as both are made. The agent check is
 * optional (manual button) and no longer gates them. "draft" means a save is
 * in progress or regenerating failed, so the files on disk may be out of date.
 */
export function pdfsReady(status: string): boolean {
  return status !== "draft";
}

/** True when the last agent check ran on the current PDFs (any regenerate resets status to "generated"). */
export function checkIsCurrent(status: string): boolean {
  return status === "verified" || status === "needs_fix";
}
