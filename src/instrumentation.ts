import type { Instrumentation } from "next";

/**
 * Any server error nobody caught (a page or route crashing) also sends a
 * WhatsApp alert to ALERT_WHATSAPP. Errors the routes handle themselves are
 * reported where they happen (see src/lib/alerts.ts).
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportProblem } = await import("./lib/alerts");
  const digest =
    typeof err === "object" && err !== null && "digest" in err ? String(err.digest) : undefined;
  await reportProblem({
    what: `Server error on ${request.method} ${request.path.split("?")[0]}`,
    error: err,
    details: [`Route: ${context.routePath} (${context.routeType})`, digest ? `Digest: ${digest}` : null]
      .filter(Boolean)
      .join("\n"),
  }).catch((e) => console.error("[alert] failed", e));
};
