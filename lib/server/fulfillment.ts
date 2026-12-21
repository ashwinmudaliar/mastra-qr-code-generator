import { z } from "zod";
import type { FulfillmentResponse, QRCodeRecord } from "../types";
import type { RequestContext } from "./context";
import { booksPreviewOrigin } from "./attribution";
import { ApiError } from "./validation";
import { publicScanOrigin } from "./public-scanning";
import { googleLoginConfig, isGoogleLogin } from "./google-auth";

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const metricsShape = { requests: count, booksRequested: count, booksShipped: count, deliveredOrders: count, needsAttention: count };
const reportMetricsShape = { ...metricsShape, convertedVisits: count.optional() };
const text = z.string().max(160);
const metricsSchema = z.object(reportMetricsShape).strict();
const reportSchema = z.object({
  version: z.literal(1),
  preview: z.boolean(),
  updatedAt: z.string().datetime({ offset: true }),
  totals: metricsSchema,
  byCode: z.array(z.object({ ...reportMetricsShape, codeId: z.string().uuid(), event: text, book: text, placement: text }).strict()).max(10_000),
  byCountry: z.array(z.object({ ...reportMetricsShape, name: z.string().max(100) }).strict()).max(10_000),
  byCity: z.array(z.object({ ...reportMetricsShape, name: z.string().max(320) }).strict()).max(10_000),
  coverage: z.object({ trackedRequests: count, untrackedDeliveryRequests: count }).strict(),
}).strict();
type Report = z.infer<typeof reportSchema>;
type Metrics = z.infer<typeof metricsSchema>;
const metricKeys = Object.keys(metricsShape) as (keyof typeof metricsShape)[];
const zeroMetrics = (live: boolean): Metrics => ({ requests: 0, booksRequested: 0, booksShipped: 0, deliveredOrders: 0, needsAttention: 0, ...(live ? { convertedVisits: 0 } : {}) });
function addMetrics(target: Metrics, source: Metrics) {
  for (const key of metricKeys) target[key] += source[key];
  if (target.convertedVisits !== undefined && source.convertedVisits !== undefined) target.convertedVisits += source.convertedVisits;
}
type Environment = Record<string, string | undefined>;
type Fetcher = typeof fetch;
const LIVE_REPORT_URL = "https://mastrabooks.dev/api/qr/report";
const LIVE_SCANNER_ORIGIN = "https://qr.mastrabooks.dev";
const LIVE_STUDIO_ORIGIN = "https://mastra-qr-studio.vercel.app";

export function liveReportMode(mode: RequestContext["mode"], env: Environment = process.env): boolean {
  return publicScanOrigin(env) === LIVE_SCANNER_ORIGIN && mode === "supabase" &&
    env.VERCEL_ENV === "production" && env.QR_BOOKS_LIVE_REPORT_ENABLED === "1" &&
    isGoogleLogin(env) && env.QR_STUDIO_ORIGIN === LIVE_STUDIO_ORIGIN;
}

export function fulfillmentFilters(url: URL, codes: QRCodeRecord[], now = new Date(), live = false) {
  const days = Number(url.searchParams.get("days") ?? 30);
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new ApiError(400, "Choose a period between 1 and 366 days.");
  const codeId = url.searchParams.get("codeId") ?? url.searchParams.get("code");
  const event = url.searchParams.get("event");
  if (event && event.length > 160) throw new ApiError(400, "Choose an event from your workspace.");
  const requestedTo = url.searchParams.get("to");
  const to = requestedTo === null ? now : new Date(requestedTo);
  if (!Number.isFinite(to.getTime()) || (requestedTo !== null && (to.toISOString() !== requestedTo ||
      to.getTime() < now.getTime() - 24 * 60 * 60 * 1000 || to.getTime() > now.getTime() + 60_000))) {
    throw new ApiError(400, "Choose a current reporting cutoff.");
  }
  // Archived codes retain an authorized reporting identity; filter only by
  // explicit code/event selection, never by current library visibility/status.
  const kind = url.searchParams.get("kind") || "all";
  if (!["all", "event", "permanent_book_cover"].includes(kind)) throw new ApiError(400, "Choose a code category.");
  let scoped = kind === "all" ? codes : codes.filter(code =>
    ((code as QRCodeRecord & { codeKind?: string }).codeKind ?? "event") === kind);
  // Live scan analytics uses the code's current event label. Scope the same
  // code IDs for conversion, leaving the original visit labels in the report.
  if (live && event) scoped = scoped.filter(code => code.event === event);
  if (codeId) {
    scoped = scoped.filter(code => code.id === codeId);
    if (!scoped.length) throw new ApiError(404, "This code was not found.");
  }
  const from = new Date(to);
  from.setUTCHours(0, 0, 0, 0);
  from.setUTCDate(from.getUTCDate() - days + 1);
  return { codeIds: scoped.map(code => code.id), from: from.toISOString(), to: to.toISOString(), ...(!live && event ? { event } : {}) };
}

export function parseFulfillmentReport(value: unknown, allowedIds: readonly string[]): Report {
  const report = reportSchema.parse(value);
  const allowed = new Set(allowedIds);
  if (report.byCode.some(row => !allowed.has(row.codeId))) throw new Error("Report included an out-of-scope code");
  for (const metric of metricKeys) {
    if (report.byCode.reduce((sum, row) => sum + row[metric], 0) !== report.totals[metric]) {
      throw new Error("Report totals do not match scoped codes");
    }
  }
  if (!report.preview) {
    // A live conversion counts a unique signed visit with at least one durable
    // book order. It can never exceed the number of logical requests.
    const groups = [report.totals, ...report.byCode, ...report.byCountry, ...report.byCity];
    if (groups.some(group => group.convertedVisits === undefined || group.convertedVisits > group.requests) ||
        report.byCode.reduce((sum, row) => sum + (row.convertedVisits ?? 0), 0) !== report.totals.convertedVisits) {
      throw new Error("Live report contains inconsistent converted visits");
    }
  }
  if (report.coverage.trackedRequests + report.coverage.untrackedDeliveryRequests !== report.totals.requests) {
    throw new Error("Report coverage does not match requests");
  }
  return report;
}

function mergeReports(reports: Report[], preview: boolean): Report {
  const result: Report = {
    version: 1, preview, updatedAt: reports[0].updatedAt, totals: zeroMetrics(!preview),
    byCode: [], byCountry: [], byCity: [], coverage: { trackedRequests: 0, untrackedDeliveryRequests: 0 },
  };
  for (const report of reports) {
    if (report.preview !== preview) throw new Error("Report does not match the configured environment");
    if (Date.parse(report.updatedAt) < Date.parse(result.updatedAt)) result.updatedAt = report.updatedAt;
    addMetrics(result.totals, report.totals);
    result.byCode.push(...report.byCode);
    result.coverage.trackedRequests += report.coverage.trackedRequests;
    result.coverage.untrackedDeliveryRequests += report.coverage.untrackedDeliveryRequests;
  }
  for (const key of ["byCountry", "byCity"] as const) {
    const grouped = new Map<string, Metrics & { name: string }>();
    for (const report of reports) for (const row of report[key]) {
      const target = grouped.get(row.name) ?? { name: row.name, ...zeroMetrics(!preview) };
      addMetrics(target, row);
      grouped.set(row.name, target);
    }
    result[key] = [...grouped.values()].sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name));
  }
  return result;
}

async function limitedResponse(response: Response): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > 5_000_000 || !response.body) throw new Error("Invalid report size");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 5_000_000) { await reader.cancel(); throw new Error("Report too large"); }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function fetchFulfillment(
  mode: RequestContext["mode"], filters: ReturnType<typeof fulfillmentFilters>,
  env: Environment = process.env, fetcher: Fetcher = fetch,
): Promise<FulfillmentResponse> {
  const publicOrigin = publicScanOrigin(env);
  const live = liveReportMode(mode, env);
  const previewOrigin = publicOrigin ? undefined : booksPreviewOrigin(mode, env);
  const hasKey = !!env.QR_BOOKS_REPORT_KEY && env.QR_BOOKS_REPORT_KEY.length >= 32 && env.QR_BOOKS_REPORT_KEY.length <= 512;
  if (publicOrigin && (!live || !hasKey || !env.QR_BOOKS_REPORT_URL)) {
    return { status: "not_configured", report: null, message: "Live fulfillment reporting is not connected yet." };
  }
  if (!publicOrigin && (mode === "supabase" || !previewOrigin || !env.QR_BOOKS_REPORT_URL || !hasKey)) {
    return { status: "not_configured", report: null, previewOrigin, message: "Books fulfillment is not connected in this preview." };
  }
  try {
    const url = new URL(env.QR_BOOKS_REPORT_URL!);
    if (live) {
      const google = googleLoginConfig(env);
      if (!google.teamOwnerId || url.href !== LIVE_REPORT_URL) throw new Error("Live Books report configuration is invalid");
    } else if (url.origin !== previewOrigin || url.pathname !== "/api/qr/report" || url.search || url.hash || url.username || url.password) {
      throw new Error("Report endpoint must match the private Books preview");
    }
    const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${env.QR_BOOKS_REPORT_KEY}` };
    if (!live && env.QR_BOOKS_PROTECTION_BYPASS && url.protocol === "https:" && url.hostname.endsWith(".vercel.app")) {
      headers["x-vercel-protection-bypass"] = env.QR_BOOKS_PROTECTION_BYPASS;
    }
    const reports: Report[] = [];
    const batches = Math.max(1, Math.ceil(filters.codeIds.length / 500));
    for (let i = 0; i < batches; i++) {
      const codeIds = filters.codeIds.slice(i * 500, (i + 1) * 500);
      const response = await fetcher(url, {
        method: "POST", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(10_000), headers,
        body: JSON.stringify({ ...filters, codeIds }),
      });
      if (!response.ok) throw new Error("Books reporting unavailable");
      reports.push(parseFulfillmentReport(await limitedResponse(response), codeIds));
    }
    return { status: "connected", report: mergeReports(reports, !live), previewOrigin };
  } catch {
    // Do not echo upstream errors, customer data, endpoint secrets, or pretend
    // that an outage means there were zero requests. The client keeps its cache.
    return { status: "unavailable", report: null, previewOrigin, message: "Fulfillment results could not be refreshed. Try again shortly." };
  }
}
