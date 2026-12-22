import type { Analytics, QRCodeRecord, ScanRecord, UTMSettings, DeviceType, HistoricalScanDay, HistoricalScanSource } from "../types";
import { sumScanCounts } from "./historical-scans";

export function destinationWithUTM(destination: string, utm: UTMSettings): string {
  const url = new URL(destination);
  if (utm.enabled) {
    const values = { utm_source: utm.source, utm_medium: utm.medium, utm_campaign: utm.campaign, utm_content: utm.content };
    for (const [key, value] of Object.entries(values)) if (value.trim()) url.searchParams.set(key, value.trim());
  }
  return url.toString();
}
export function isAvailable(code: Pick<QRCodeRecord, "status" | "expiresAt"> & Partial<Pick<QRCodeRecord, "archivedAt">>, now = Date.now()) {
  return !code.archivedAt && code.status === "active" && (!code.expiresAt || new Date(code.expiresAt).getTime() > now);
}
export function deviceFromUserAgent(ua: string): DeviceType {
  if (/ipad|tablet|kindle|silk/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) return "Tablet";
  if (/iphone|ipod|android|mobile/i.test(ua)) return "Mobile";
  if (/windows|macintosh|linux|cros/i.test(ua)) return "Desktop";
  return "Other";
}
export function shouldCountVisit(request: Request) {
  if (request.method !== "GET" || request.headers.has("next-router-prefetch") || /prefetch/i.test(request.headers.get("purpose") ?? "") || /prefetch/i.test(request.headers.get("sec-purpose") ?? "")) return false;
  return !/bot|crawler|spider|slurp|facebookexternalhit|preview|headless/i.test(request.headers.get("user-agent") ?? "");
}
function safeGeo(value: string | null): string {
  if (!value) return "Unknown";
  try { value = decodeURIComponent(value); } catch { return "Unknown"; }
  return value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0,120) || "Unknown";
}
export function scanMetadata(request: Request, vercel = process.env.VERCEL === "1") {
  return {
    country: vercel ? safeGeo(request.headers.get("x-vercel-ip-country")) : "Unknown",
    region: vercel ? safeGeo(request.headers.get("x-vercel-ip-country-region")) : "Unknown",
    city: vercel ? safeGeo(request.headers.get("x-vercel-ip-city")) : "Unknown",
    device: deviceFromUserAgent(request.headers.get("user-agent") ?? ""),
  };
}
export function aggregateAnalytics(codes: QRCodeRecord[], scans: ScanRecord[], periodDays: number, now = new Date(), historicalDays: HistoricalScanDay[] = []): Analytics {
  const byDate = new Map<string, number>();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - periodDays + 1);
  for (let i=0;i<periodDays;i++) { const d = new Date(start); d.setUTCDate(d.getUTCDate()+i); byDate.set(d.toISOString().slice(0,10),0); }
  const codeMap = new Map(codes.map(c=>[c.id,c]));
  const filtered = scans.filter(s=>codeMap.has(s.codeId) && new Date(s.scannedAt)>=start && new Date(s.scannedAt)<now);
  const countries = new Map<string,number>();
  const cities = new Map<string,number>();
  const devices = new Map<string,number>();
  const perCode = new Map<string,number>();
  const events = new Map<string,number>();
  const books = new Map<string,number>();
  const eligibleByCode = new Map<string,number>();
  const eligibleByEvent = new Map<string,number>();
  const eligibleByBook = new Map<string,number>();
  const historicalByDate = new Map<string,number>();
  const historicalByCode = new Map<string,number>();
  const historicalByEvent = new Map<string,number>();
  const historicalByBook = new Map<string,number>();
  const operatingSystems = new Map<string,number>();
  const historicalSources = new Map<HistoricalScanDay["source"], HistoricalScanSource>();
  let eligibleScans = 0;
  for(const scan of filtered) {
    const date = scan.scannedAt.slice(0,10);
    byDate.set(date,(byDate.get(date)??0)+1);
    countries.set(scan.country,(countries.get(scan.country)??0)+1);
    const city = scan.city === "Unknown" ? "Unknown" : `${scan.city}, ${scan.country}`;
    cities.set(city,(cities.get(city)??0)+1);
    devices.set(scan.device,(devices.get(scan.device)??0)+1);
    perCode.set(scan.codeId,(perCode.get(scan.codeId)??0)+1);
    const code = codeMap.get(scan.codeId)!;
    const event = code.event || "No event label";
    const book = code.book || "No book label";
    events.set(event,(events.get(event)??0)+1);
    books.set(book,(books.get(book)??0)+1);
    if (scan.booksAttributionEligible === true) {
      eligibleScans++;
      eligibleByCode.set(scan.codeId, (eligibleByCode.get(scan.codeId) ?? 0) + 1);
      eligibleByEvent.set(event, (eligibleByEvent.get(event) ?? 0) + 1);
      eligibleByBook.set(book, (eligibleByBook.get(book) ?? 0) + 1);
    }
  }
  let historicalScans = 0;
  const increment = (map: Map<string,number>, key: string, scans: number) => map.set(key,(map.get(key)??0)+scans);
  // Each provider row is a source-reported day, with independent marginal
  // dimensions. Never infer an individual visit, device, city-country pairing,
  // timestamp or conversion eligibility from those distributions.
  for (const row of historicalDays) {
    const code = codeMap.get(row.codeId);
    if (!code || !byDate.has(row.sourceDate)) continue;
    historicalScans += row.scans;
    const event = code.event || "No event label";
    const book = code.book || "No book label";
    increment(byDate,row.sourceDate,row.scans);
    increment(perCode,row.codeId,row.scans);
    increment(events,event,row.scans);
    increment(books,book,row.scans);
    increment(historicalByDate,row.sourceDate,row.scans);
    increment(historicalByCode,row.codeId,row.scans);
    increment(historicalByEvent,event,row.scans);
    increment(historicalByBook,book,row.scans);
    for (const count of row.countryCounts) increment(countries,count.name,count.scans);
    for (const count of row.cityCounts) increment(cities,count.name,count.scans);
    for (const count of row.operatingSystemCounts) increment(operatingSystems,count.name,count.scans);

    const summary = historicalSources.get(row.source) ?? { source: row.source, name: "QR Code Generator PRO", scans: 0,
      countryScans: 0, cityScans: 0, operatingSystemScans: 0, firstSourceDate: row.sourceDate, lastSourceDate: row.sourceDate };
    summary.scans += row.scans;
    summary.countryScans += sumScanCounts(row.countryCounts);
    summary.cityScans += sumScanCounts(row.cityCounts);
    summary.operatingSystemScans += sumScanCounts(row.operatingSystemCounts);
    if (row.sourceDate < summary.firstSourceDate) summary.firstSourceDate = row.sourceDate;
    if (row.sourceDate > summary.lastSourceDate) summary.lastSourceDate = row.sourceDate;
    historicalSources.set(row.source, summary);
  }
  const entries = (map:Map<string,number>)=>[...map].map(([name,scans])=>({name,scans})).sort((a,b)=>b.scans-a.scans);
  return {
    totalScans:filtered.length+historicalScans, eligibleScans, historicalScans, historicalSources:[...historicalSources.values()],
    activeCodes:codes.filter(c=>isAvailable(c,now.getTime())).length,
    countries:[...countries.keys()].filter(c=>c!=="Unknown").length,
    periodDays,
    byDay:[...byDate].map(([date,scans])=>({date,scans,historicalScans:historicalByDate.get(date)??0})),
    byCountry:entries(countries), byCity:entries(cities), byDevice:entries(devices),
    byOperatingSystem:entries(operatingSystems),
    byEvent:entries(events).map(row=>({...row,eligibleScans:eligibleByEvent.get(row.name)??0,historicalScans:historicalByEvent.get(row.name)??0})),
    byBook:entries(books).map(row=>({...row,eligibleScans:eligibleByBook.get(row.name)??0,historicalScans:historicalByBook.get(row.name)??0})),
    byCode:codes.map(c=>({id:c.id,name:c.name,scans:perCode.get(c.id)??0,eligibleScans:eligibleByCode.get(c.id)??0,historicalScans:historicalByCode.get(c.id)??0})).sort((a,b)=>b.scans-a.scans),
    recent:[...filtered].sort((a,b)=>b.scannedAt.localeCompare(a.scannedAt)).slice(0,100).map(s=>({...s,codeName:codeMap.get(s.codeId)!.name})),
  };
}
