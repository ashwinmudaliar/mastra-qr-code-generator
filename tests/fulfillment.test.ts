import assert from "node:assert/strict";
import test from "node:test";
import type { FulfillmentReport, QRCodeRecord } from "../lib/types";
import { fetchFulfillment, fulfillmentFilters, parseFulfillmentReport } from "../lib/server/fulfillment";
import { report as previewReport, type StoredRequest } from "../supabase/functions/books-preview-gateway/core";

const id = "11111111-1111-4111-8111-111111111111";
const metrics = { requests: 1, booksRequested: 20, booksShipped: 20, deliveredOrders: 1, needsAttention: 0 };
const report: FulfillmentReport = { version: 1, preview: true, updatedAt: "2026-11-18T12:00:00.000Z", totals: metrics,
  byCode: [{ codeId: id, event: "Original event", book: "Campaign book", placement: "Booth", ...metrics }],
  byCountry: [{ name: "US", ...metrics }], byCity: [{ name: "Austin", ...metrics }], coverage: { trackedRequests: 1, untrackedDeliveryRequests: 0 } };
const filters = { codeIds: [id], from: "2026-11-01T00:00:00.000Z", to: "2026-11-18T12:00:00.000Z", event: "Original event" };
const env = { QR_BOOKS_PREVIEW_ORIGIN: "https://books-private.vercel.app", QR_BOOKS_REPORT_URL: "https://books-private.vercel.app/api/qr/report", QR_BOOKS_REPORT_KEY: "unit-test-only-report-key-with-32-characters", QR_BOOKS_PROTECTION_BYPASS: "unit-test-only-protection-value" };
const liveEnv = { ...env, QR_PUBLIC_SCAN_ORIGIN: "https://qr.mastrabooks.dev", NEXT_PUBLIC_QR_SCAN_ORIGIN: "https://qr.mastrabooks.dev",
  VERCEL_ENV: "production", QR_BOOKS_LIVE_REPORT_ENABLED: "1", QR_BOOKS_REPORT_URL: "https://mastrabooks.dev/api/qr/report",
  QR_GOOGLE_LOGIN: "1", QR_TEAM_OWNER_ID: id, QR_STUDIO_ORIGIN: "https://mastra-qr-studio.vercel.app" };
const liveMetrics = { ...metrics, requests: 2, convertedVisits: 1 };
const liveReport = { ...report, preview: false, totals: liveMetrics,
  byCode: [{ ...report.byCode[0], ...liveMetrics }], byCountry: [{ name: "US", ...liveMetrics }], byCity: [{ name: "Austin", ...liveMetrics }],
  coverage: { trackedRequests: 1, untrackedDeliveryRequests: 1 } };

test("report filters use authorized codes, preserve UTC visit cohort, and pass frozen event filter", () => {
  const codes = [{ id, event: "Renamed event" }] as QRCodeRecord[];
  const actual = fulfillmentFilters(new URL("https://studio.test/api/fulfillment?days=30&event=Original+event"), codes, new Date("2026-11-18T12:00:00.000Z"));
  assert.deepEqual(actual, { codeIds: [id], event: "Original event", from: "2026-10-20T00:00:00.000Z", to: "2026-11-18T12:00:00.000Z" });
  assert.throws(() => fulfillmentFilters(new URL("https://studio.test/api/fulfillment?codeId=foreign"), codes));
  for (const days of ["0", "367", "1.5", "oops"]) assert.throws(() => fulfillmentFilters(new URL(`https://studio.test/api/fulfillment?days=${days}`), codes));
});

test("live event filters select the same current code cohort as scans even after renames", () => {
  const codes = [{ id, event: "Renamed event" }, { id: "22222222-2222-4222-8222-222222222222", event: "Original event" }] as QRCodeRecord[];
  const now = new Date("2026-11-18T12:00:00.000Z");
  const actual = fulfillmentFilters(new URL("https://studio.test/api/fulfillment?days=30&event=Renamed+event"), codes, now, true);
  assert.deepEqual(actual, { codeIds: [id], from: "2026-10-20T00:00:00.000Z", to: "2026-11-18T12:00:00.000Z" });
});

test("optional explicit UTC cutoff keeps scan and conversion cohorts aligned across midnight", () => {
  const now = new Date("2026-12-22T00:00:10.000Z");
  const cutoff = "2026-12-21T23:59:59.000Z";
  const codes = [{ id, event: "Event" }] as QRCodeRecord[];
  assert.deepEqual(fulfillmentFilters(new URL(`https://studio.test/api/fulfillment?days=1&to=${cutoff}`), codes, now, true), {
    codeIds: [id], from: "2026-12-21T00:00:00.000Z", to: cutoff,
  });
  for (const value of ["yesterday", "2026-12-21", "2020-01-01T00:00:00.000Z", "2026-12-22T00:02:00.000Z"]) {
    assert.throws(() => fulfillmentFilters(new URL(`https://studio.test/api/fulfillment?to=${value}`), codes, now, true));
  }
});

test("code category filters select only matching owned code IDs, including archived cover codes", () => {
  const coverId = "22222222-2222-4222-8222-222222222222";
  const codes = [{ id, event: "Conference" }, { id: coverId, event: "All events", codeKind: "permanent_book_cover", archivedAt: "2026-12-18T12:00:00.000Z" }] as unknown as QRCodeRecord[];
  assert.deepEqual(fulfillmentFilters(new URL("https://studio.test/api/fulfillment?kind=permanent_book_cover"), codes).codeIds, [coverId]);
  assert.deepEqual(fulfillmentFilters(new URL("https://studio.test/api/fulfillment?kind=event"), codes).codeIds, [id]);
  assert.deepEqual(fulfillmentFilters(new URL("https://studio.test/api/fulfillment?kind=all"), codes).codeIds, [id, coverId]);
  assert.throws(() => fulfillmentFilters(new URL(`https://studio.test/api/fulfillment?kind=event&codeId=${coverId}`), codes));
  assert.throws(() => fulfillmentFilters(new URL("https://studio.test/api/fulfillment?kind=foreign"), codes));
});

test("private Books request uses server-only credentials, no redirects, and scoped payload", async () => {
  const result = await fetchFulfillment("private", filters, env, async (url, options) => {
    assert.equal(String(url), env.QR_BOOKS_REPORT_URL);
    assert.equal(options?.redirect, "manual");
    assert.deepEqual(JSON.parse(String(options?.body)), filters);
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${env.QR_BOOKS_REPORT_KEY}`);
    assert.equal(headers.get("x-vercel-protection-bypass"), env.QR_BOOKS_PROTECTION_BYPASS);
    return Response.json(report);
  });
  assert.equal(result.status, "connected");
  assert.deepEqual(result.report, report);
  assert.equal(JSON.stringify(result).includes(env.QR_BOOKS_REPORT_KEY), false);
});

test("reports reject out-of-scope codes, inconsistent totals and unexpected personal fields", () => {
  assert.deepEqual(parseFulfillmentReport(report, [id]), report);
  assert.throws(() => parseFulfillmentReport(report, []));
  assert.throws(() => parseFulfillmentReport({ ...report, totals: { ...metrics, requests: 2 } }, [id]));
  assert.throws(() => parseFulfillmentReport({ ...report, recipients: ["private@example.invalid"] }, [id]));
});

test("outage, invalid endpoint or production response does not become an empty success", async () => {
  for (const response of [Response.json({ secret: "upstream details" }, { status: 503 }), new Response(null, { status: 302, headers: { location: "https://other.example" } }), Response.json({ ...report, preview: false })]) {
    const result = await fetchFulfillment("private", filters, env, async () => response);
    assert.equal(result.status, "unavailable");
    assert.equal(result.report, null);
    assert.equal(JSON.stringify(result).includes("upstream details"), false);
  }
  let calls = 0;
  const result = await fetchFulfillment("private", filters, { ...env, QR_BOOKS_REPORT_URL: "https://other.vercel.app/api/qr/report" }, async () => { calls++; return Response.json(report); });
  assert.equal(result.status, "unavailable"); assert.equal(calls, 0);
  assert.equal((await fetchFulfillment("supabase", filters, env)).status, "not_configured");
});

test("live reporting uses the canonical Books endpoint, deduplicated visits and scoped server credentials", async () => {
  const result = await fetchFulfillment("supabase", filters, liveEnv, async (url, options) => {
    assert.equal(String(url), "https://mastrabooks.dev/api/qr/report");
    assert.equal(options?.redirect, "manual");
    assert.equal(options?.cache, "no-store");
    assert.deepEqual(JSON.parse(String(options?.body)), filters);
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${liveEnv.QR_BOOKS_REPORT_KEY}`);
    assert.equal(headers.has("x-vercel-protection-bypass"), false);
    return Response.json(liveReport);
  });
  assert.equal(result.status, "connected");
  assert.deepEqual(result.report, liveReport);
  assert.equal(result.previewOrigin, undefined);
  assert.equal(JSON.stringify(result).includes(liveEnv.QR_BOOKS_REPORT_KEY), false);
});

test("live reports require converted visits for all metric groups and consistent counts", () => {
  assert.deepEqual(parseFulfillmentReport(liveReport, [id]), liveReport);
  for (const value of [
    { ...report, preview: false },
    { ...liveReport, totals: { ...liveMetrics, convertedVisits: 2 } },
    { ...liveReport, totals: { ...liveMetrics, convertedVisits: 3 } },
    { ...liveReport, byCity: [{ name: "Austin", ...metrics }] },
    { ...liveReport, byCode: [{ ...liveReport.byCode[0], convertedVisits: 3 }] },
  ]) assert.throws(() => parseFulfillmentReport(value, [id]));
});

test("live reporting cannot use preview responses, a mismatching host, or a non-production mode", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; return Response.json(report); };
  for (const badEnv of [{ ...liveEnv, QR_BOOKS_LIVE_REPORT_ENABLED: "0" }, { ...liveEnv, VERCEL_ENV: "preview" },
    { ...liveEnv, QR_GOOGLE_LOGIN: "0" }, { ...liveEnv, QR_PUBLIC_SCAN_ORIGIN: "https://example.invalid", NEXT_PUBLIC_QR_SCAN_ORIGIN: "https://example.invalid" }]) {
    assert.equal((await fetchFulfillment("supabase", filters, badEnv, fetcher)).status, "not_configured");
  }
  assert.equal((await fetchFulfillment("private", filters, liveEnv, fetcher)).status, "not_configured");
  for (const badEnv of [{ ...liveEnv, QR_BOOKS_REPORT_URL: env.QR_BOOKS_REPORT_URL }, { ...liveEnv, QR_TEAM_OWNER_ID: "" }]) {
    assert.equal((await fetchFulfillment("supabase", filters, badEnv, fetcher)).status, "unavailable");
  }
  assert.equal(calls, 0);
  assert.equal((await fetchFulfillment("supabase", filters, liveEnv, fetcher)).status, "unavailable");
  assert.equal(calls, 1);
});

test("live reporting merges disjoint batches and sums converted visits by geography", async () => {
  const codeIds = Array.from({ length: 501 }, (_, index) => `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`);
  const calls: string[][] = [];
  const result = await fetchFulfillment("supabase", { ...filters, codeIds }, liveEnv, async (url, options) => {
    const ids = JSON.parse(String(options?.body)).codeIds as string[];
    calls.push(ids);
    return Response.json({ ...liveReport, byCode: [{ ...liveReport.byCode[0], codeId: ids[0] }] });
  });
  assert.deepEqual(calls.map(ids => ids.length), [500, 1]);
  assert.equal(result.status, "connected");
  assert.deepEqual(result.report?.totals, { requests: 4, booksRequested: 40, booksShipped: 40, deliveredOrders: 2, needsAttention: 0, convertedVisits: 2 });
  assert.deepEqual(result.report?.byCity, [{ name: "Austin", ...result.report!.totals }]);
});

test("archiving preserves fulfilled totals and individual code/event reporting scope", () => {
  const now = new Date("2026-11-18T12:00:00.000Z");
  const code = { id, event: "Original event", status: "active", archivedAt: null } as QRCodeRecord;
  const request = { attribution: { codeId: id, visitedAt: "2026-11-17T12:00:00.000Z", event: "Original event", book: "Both", placement: "Table" }, books: { Principles: 2, Patterns: 2 }, country: "United States", city: "Austin", status: "delivered", shippedAt: "2026-11-18T09:00:00.000Z", deliveredAt: "2026-11-18T11:00:00.000Z" } as StoredRequest;
  const expected = { requests: 1, booksRequested: 4, booksShipped: 4, deliveredOrders: 1, needsAttention: 0 };
  for (const archivedAt of [null, "2026-11-18T11:30:00.000Z"]) {
    for (const query of ["", `?codeId=${id}&event=Original+event`]) {
      const scoped = fulfillmentFilters(new URL(`https://studio.test/api/fulfillment${query}`), [{ ...code, archivedAt }], now);
      assert.deepEqual(scoped.codeIds, [id]);
      assert.deepEqual(previewReport([request], scoped, now.toISOString()).totals, expected);
    }
  }
});
