import type { QRDesign } from "./qr-design";
export type { QRDesign } from "./qr-design";
export type CodeStatus = "active" | "paused";
export type CodeKind = "event" | "permanent_book_cover";
export type UTMSettings = {
  enabled: boolean;
  source: string;
  medium: string;
  campaign: string;
  content: string;
};
export type QRCodeInput = {
  codeKind: CodeKind;
  legacyPrintedUrl: string;
  name: string;
  destination: string;
  event: string;
  book: string;
  placement: string;
  status: CodeStatus;
  expiresAt: string | null;
  design: QRDesign;
  utm: UTMSettings;
};
export type QRCodeRecord = QRCodeInput & {
  id: string;
  slug: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  scans: number;
  historicalScans?: number;
};
export type DeviceType = "Mobile" | "Tablet" | "Desktop" | "Other";
export type ScanRecord = {
  id: string;
  codeId: string;
  scannedAt: string;
  country: string;
  region: string;
  city: string;
  device: DeviceType;
  booksAttributionEligible?: boolean;
};
export type ScanCount = { name: string; scans: number };
export type HistoricalScanDay = {
  codeId: string;
  source: "qr_code_generator_pro";
  sourceRef: string;
  sourceDate: string;
  scans: number;
  uniqueScanCount: number | null;
  countryCounts: ScanCount[];
  cityCounts: ScanCount[];
  operatingSystemCounts: ScanCount[];
};
export type HistoricalScanSource = {
  source: HistoricalScanDay["source"];
  name: string;
  scans: number;
  countryScans: number;
  cityScans: number;
  operatingSystemScans: number;
  firstSourceDate: string;
  lastSourceDate: string;
};
export type Analytics = {
  totalScans: number;
  historicalScans: number;
  historicalSources: HistoricalScanSource[];
  eligibleScans: number;
  activeCodes: number;
  countries: number;
  periodDays: number;
  byDay: { date: string; scans: number; historicalScans: number }[];
  byCountry: { name: string; scans: number }[];
  byEvent: { name: string; scans: number; eligibleScans: number; historicalScans: number }[];
  byBook: { name: string; scans: number; eligibleScans: number; historicalScans: number }[];
  byCity: { name: string; scans: number }[];
  byDevice: { name: string; scans: number }[];
  byOperatingSystem: ScanCount[];
  byCode: { id: string; name: string; scans: number; eligibleScans: number; historicalScans: number }[];
  recent: (ScanRecord & { codeName: string })[];
};
export type SessionInfo = {
  configured: boolean;
  mode: "local" | "supabase" | "private";
  authProvider?: "google";
  error?: string;
  user: { id: string; email: string } | null;
  booksPreviewOrigin?: string;
  publicScanOrigin?: string;
};

export type FulfillmentMetrics = {
  requests: number;
  convertedVisits?: number;
  booksRequested: number;
  booksShipped: number;
  deliveredOrders: number;
  needsAttention: number;
};
export type FulfillmentReport = {
  version: 1;
  preview: boolean;
  updatedAt: string;
  totals: FulfillmentMetrics;
  byCode: (FulfillmentMetrics & { codeId: string; event: string; book: string; placement: string })[];
  byCountry: (FulfillmentMetrics & { name: string })[];
  byCity: (FulfillmentMetrics & { name: string })[];
  coverage: { trackedRequests: number; untrackedDeliveryRequests: number };
};
export type FulfillmentResponse = {
  status: "connected" | "unavailable" | "not_configured";
  report: FulfillmentReport | null;
  previewOrigin?: string;
  message?: string;
};
