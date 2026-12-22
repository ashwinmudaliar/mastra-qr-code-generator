import { z } from "zod";
import type { HistoricalScanDay, ScanCount } from "../types";

const count = z.number().int().positive().max(2_147_483_647);
const name = z.string().min(1).max(320).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
const breakdown = z.array(z.object({ name, scans: count }).strict())
  .refine(rows => new Set(rows.map(row => row.name)).size === rows.length);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
});
const historicalDaySchema = z.object({
  code_id: z.string().uuid(),
  source: z.literal("qr_code_generator_pro"),
  source_ref: z.string().min(1).max(256),
  source_date: date,
  scan_count: count,
  unique_scan_count: z.number().int().nonnegative().nullable(),
  country_counts: breakdown,
  city_counts: breakdown,
  operating_system_counts: breakdown,
}).refine(row => (row.unique_scan_count === null || row.unique_scan_count <= row.scan_count) &&
  [row.country_counts, row.city_counts, row.operating_system_counts].every(rows => sumScanCounts(rows) <= row.scan_count));

export function sumScanCounts(rows: ScanCount[]): number {
  return rows.reduce((total, row) => total + row.scans, 0);
}

/** Service-only imported daily aggregates. Never expand these into visits. */
export function parseHistoricalScanDay(input: unknown): HistoricalScanDay {
  const result = historicalDaySchema.safeParse(input);
  if (!result.success) throw new Error("Historical scan report is invalid.");
  const row = result.data;
  return {
    codeId: row.code_id, source: row.source, sourceRef: row.source_ref, sourceDate: row.source_date,
    scans: row.scan_count, uniqueScanCount: row.unique_scan_count,
    countryCounts: row.country_counts, cityCounts: row.city_counts, operatingSystemCounts: row.operating_system_counts,
  };
}
