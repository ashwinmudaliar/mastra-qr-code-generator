import assert from "node:assert/strict";
import test from "node:test";
import { aggregateAnalytics, destinationWithUTM, deviceFromUserAgent, isAvailable, scanMetadata, shouldCountVisit } from "../lib/server/analytics";
import { codeInputSchema, codePatchSchema, normalizeDestination, parseInput, assertSameOrigin } from "../lib/server/validation";
import { DEFAULT_DESIGN } from "../lib/qr-design";
import { parseHistoricalScanDay } from "../lib/server/historical-scans";
import type { HistoricalScanDay, QRCodeRecord, ScanRecord } from "../lib/types";
import { matchesCodeKind, parseCodeKindFilter } from "../lib/code-kind";

const code:QRCodeRecord={id:"a",codeKind:"event",legacyPrintedUrl:"",slug:"abcdefghijkl",name:"Books at Summit",destination:"https://www.mastrabooks.dev/?edition=2#books",event:"Summit",book:"Principles",placement:"Booth",status:"active",expiresAt:null,archivedAt:null,createdAt:"2027-01-01T00:00:00Z",updatedAt:"2027-01-01T00:00:00Z",scans:0,design:DEFAULT_DESIGN,utm:{enabled:true,source:"event",medium:"qr",campaign:"summit 2027",content:"principles"}};
const scan=(id:string,time:string,country="US",codeId="a"):ScanRecord=>({id,codeId,scannedAt:time,country,region:"CA",city:"San Francisco",device:"Mobile"});
test("UTM attribution preserves existing query and hash and safely encodes campaign",()=>{
  const url=new URL(destinationWithUTM(code.destination,code.utm));
  assert.equal(url.searchParams.get("edition"),"2");assert.equal(url.hash,"#books");
  assert.equal(url.searchParams.get("utm_campaign"),"summit 2027");
  assert.equal(destinationWithUTM(code.destination,{...code.utm,enabled:false}),code.destination);
});
test("pause, archive and expiration stop redirects",()=>{
  assert.equal(isAvailable(code,Date.parse("2027-02-01")),true);
  assert.equal(isAvailable({...code,status:"paused"}),false);
  assert.equal(isAvailable({...code,archivedAt:"2027-01-01T00:00:00Z"}),false);
  assert.equal(isAvailable({...code,expiresAt:"2027-01-01T00:00:00Z"},Date.parse("2027-01-01")),false);
});
test("only public web destinations are accepted",()=>{
  for(const bad of ["javascript:alert(1)","data:text/html,x","https://user:pw@example.com","http://127.0.0.1/admin","http://localhost","http://10.0.0.1","http://[::1]"])assert.throws(()=>normalizeDestination(bad));
  assert.equal(normalizeDestination("https://www.mastrabooks.dev"),"https://www.mastrabooks.dev/");
});
test("schema rejects injected owner, script logos, malformed status and invalid expiry",()=>{
  const{ id,slug,createdAt,updatedAt,scans,archivedAt,...input}=code;
  assert.equal(parseInput(codeInputSchema,input).name,code.name);
  for(const extra of [{owner_id:"someone-else"},{archivedAt:null},{archived_at:null},{status:"deleted"},{expiresAt:"never"},{design:{...DEFAULT_DESIGN,logoData:"data:image/svg+xml;base64,PHN2Zz4="}}])assert.throws(()=>parseInput(codeInputSchema,{...input,...extra}));
  assert.deepEqual(parseInput(codePatchSchema,{status:"paused"}),{status:"paused"});
  assert.throws(()=>parseInput(codePatchSchema,{}));
});
test("geography is ignored off Vercel and decoded without retaining IP addresses",()=>{
  const req=new Request("http://localhost/q/abcdefghijkl",{headers:{"x-vercel-ip-country":"US","x-vercel-ip-city":"San%20Francisco","x-forwarded-for":"1.2.3.4","user-agent":"Mozilla/5.0 (iPhone) Mobile"}});
  assert.equal(scanMetadata(req,false).country,"Unknown");
  const meta=scanMetadata(req,true);assert.equal(meta.city,"San Francisco");assert.equal(meta.device,"Mobile");assert.equal(Object.values(meta).includes("1.2.3.4"),false);
});
test("HEAD, bot, and prefetch traffic are excluded from scan count",()=>{
  assert.equal(shouldCountVisit(new Request("https://example.com",{method:"HEAD"})),false);
  assert.equal(shouldCountVisit(new Request("https://example.com",{headers:{"user-agent":"Googlebot"}})),false);
  assert.equal(shouldCountVisit(new Request("https://example.com",{headers:{purpose:"prefetch"}})),false);
  assert.equal(shouldCountVisit(new Request("https://example.com",{headers:{"user-agent":"iPhone Mobile"}})),true);
  assert.equal(deviceFromUserAgent("Mozilla Android tablet"),"Tablet");
});
test("analytics includes UTC boundary, excludes other-owner and old/future rows, fills missing days",()=>{
  const report=aggregateAnalytics([code],[scan("old","2027-01-01T00:00:00Z"),scan("a","2027-01-02T00:00:00Z"),scan("b","2027-01-03T10:00:00Z","Unknown"),scan("future","2027-01-04T00:00:00Z"),scan("foreign","2027-01-03T00:00:00Z","US","unowned")],2,new Date("2027-01-03T12:00:00Z"));
  assert.equal(report.totalScans,2);assert.equal(report.countries,1);assert.equal(report.activeCodes,1);
  assert.deepEqual(report.byDay,[{date:"2027-01-02",scans:1,historicalScans:0},{date:"2027-01-03",scans:1,historicalScans:0}]);
  assert.equal(report.recent[0].id,"b");assert.equal(report.byCode[0].scans,2);
});
test("cross-site mutations are rejected",()=>{
  assert.throws(()=>assertSameOrigin(new Request("https://qr.example.com/api/codes",{headers:{origin:"https://evil.example.com"}})));
  assert.doesNotThrow(()=>assertSameOrigin(new Request("https://qr.example.com/api/codes",{headers:{origin:"https://qr.example.com"}})));
});
test("event and book comparisons combine placements without mixing campaigns",()=>{
  const codes=[code,{...code,id:"b",name:"Summit slide",placement:"Slide"},{...code,id:"c",name:"Meetup books",event:"Meetup",book:"Patterns"}];
  const report=aggregateAnalytics(codes,[scan("one","2027-01-03T01:00:00Z"),scan("two","2027-01-03T02:00:00Z","US","b"),scan("three","2027-01-03T03:00:00Z","DE","c")],7,new Date("2027-01-03T12:00:00Z"));
  assert.deepEqual(report.byEvent,[{name:"Summit",scans:2,eligibleScans:0,historicalScans:0},{name:"Meetup",scans:1,eligibleScans:0,historicalScans:0}]);
  assert.deepEqual(report.byBook,[{name:"Principles",scans:2,eligibleScans:0,historicalScans:0},{name:"Patterns",scans:1,eligibleScans:0,historicalScans:0}]);
});

test("archived codes retain scan totals and comparisons without counting as active",()=>{
  const archived={...code,status:"paused" as const,archivedAt:"2027-01-03T10:00:00Z"};
  const result=aggregateAnalytics([archived],[scan("before-archive","2027-01-03T02:00:00Z")],7,new Date("2027-01-03T12:00:00Z"));
  assert.equal(result.activeCodes,0);assert.equal(result.totalScans,1);
  assert.deepEqual(result.byCode,[{id:code.id,name:code.name,scans:1,eligibleScans:0,historicalScans:0}]);
  assert.equal(result.recent[0].codeName,code.name);
});

test("same-origin browser writes accept the request Host without trusting forwarded hosts",()=>{
  assert.doesNotThrow(()=>assertSameOrigin(new Request("http://localhost:3147/api/codes",{headers:{host:"127.0.0.1:3147",origin:"http://127.0.0.1:3147"}})));
  assert.throws(()=>assertSameOrigin(new Request("http://localhost:3147/api/codes",{headers:{host:"127.0.0.1:3147",origin:"https://evil.example.com","x-forwarded-host":"evil.example.com"}})));
});


test("permanent cover metadata preserves legacy printed links without replacing the Studio destination",()=>{
  const {id,slug,createdAt,updatedAt,scans,archivedAt,...input}=code;
  const cover = parseInput(codeInputSchema,{...input,codeKind:"permanent_book_cover",book:"Agents in Production",legacyPrintedUrl:"https://qr.example.invalid/fixture"});
  assert.equal(cover.codeKind,"permanent_book_cover"); assert.equal(cover.legacyPrintedUrl,"https://qr.example.invalid/fixture"); assert.equal(cover.destination,input.destination);
  assert.throws(()=>parseInput(codePatchSchema,{codeKind:"other"}));
  for (const legacyPrintedUrl of ["http://example.com","https://user:pass@example.com","https://localhost"]) assert.throws(()=>parseInput(codePatchSchema,{legacyPrintedUrl}));
  assert.deepEqual(parseInput(codePatchSchema,{name:"Updated"}),{name:"Updated"});
  assert.equal(matchesCodeKind(cover,"permanent_book_cover"),true);
  assert.equal(matchesCodeKind(cover,"event"),false);
  assert.equal(matchesCodeKind({},"event"),true);
  assert.equal(parseCodeKindFilter(null),"all"); assert.equal(parseCodeKindFilter("wrong"),null);
});

test("historical and non-Books visits remain total scans but only eligible visits enter conversion denominator",()=>{
  const cover={...code,id:"cover",codeKind:"permanent_book_cover" as const,book:"Agents in Production",placement:"Back of book"};
  const time="2027-01-03T02:00:00Z";
  const report=aggregateAnalytics([code,cover],[scan("historic-book",time,"US","cover"),{...scan("connected-book",time,"US","cover"),booksAttributionEligible:true},scan("non-books",time)],7,new Date("2027-01-03T12:00:00Z"));
  assert.equal(report.totalScans,3); assert.equal(report.eligibleScans,1);
  assert.deepEqual(report.byCode.find(row=>row.id==="cover"),{id:"cover",name:cover.name,scans:2,eligibleScans:1,historicalScans:0});
  assert.equal(report.byCode.find(row=>row.id==="a")?.eligibleScans,0);
  assert.equal(report.byBook.find(row=>row.name==="Agents in Production")?.eligibleScans,1);
});

const providerDay = {
  code_id: "12345678-0000-4000-8000-000000000123",
  source: "qr_code_generator_pro", source_ref: "https://qr.example.invalid/fictional",
  source_date: "2027-02-01", scan_count: 7, unique_scan_count: 6,
  country_counts: [{name: "GB", scans: 4}, {name: "DE", scans: 3}],
  city_counts: [{name: "Sample City", scans: 5}],
  operating_system_counts: [{name: "Sample OS", scans: 2}],
};

test("imported daily counts enrich aggregates and retain partial independent dimensions without generating visits", () => {
  const cover = {...code, id: providerDay.code_id, codeKind: "permanent_book_cover" as const, book: "Example Book", event: "Cover"};
  const imported = parseHistoricalScanDay(providerDay);
  const laterDay: HistoricalScanDay = {...imported, sourceDate: "2027-02-02", scans: 2, uniqueScanCount: null, countryCounts: [{name: "GB", scans: 2}], cityCounts: [], operatingSystemCounts: []};
  const history = [imported, laterDay, {...imported, sourceDate: "2027-01-31"}, {...imported, sourceDate: "2027-02-03"}, {...imported, codeId: "unowned"}];
  const live = {...scan("live-cover", "2027-02-01T10:00:00Z", "US", cover.id), booksAttributionEligible: true};
  const eventVisit = scan("live-event", "2027-02-02T10:00:00Z");
  const report = aggregateAnalytics([code, cover], [live, eventVisit], 2, new Date("2027-02-02T12:00:00Z"), history);
  assert.equal(report.totalScans, 11);
  assert.equal(report.historicalScans, 9);
  assert.equal(report.eligibleScans, 1);
  assert.equal(report.countries, 3);
  assert.deepEqual(report.byDay, [{date: "2027-02-01", scans: 8, historicalScans: 7}, {date: "2027-02-02", scans: 3, historicalScans: 2}]);
  assert.deepEqual(report.byCode[0], {id: cover.id, name: cover.name, scans: 10, eligibleScans: 1, historicalScans: 9});
  assert.deepEqual(report.byEvent[0], {name: "Cover", scans: 10, eligibleScans: 1, historicalScans: 9});
  assert.deepEqual(report.byBook[0], {name: "Example Book", scans: 10, eligibleScans: 1, historicalScans: 9});
  assert.deepEqual(report.byCountry, [{name: "GB", scans: 6}, {name: "DE", scans: 3}, {name: "US", scans: 2}]);
  assert.deepEqual(report.byCity, [{name: "Sample City", scans: 5}, {name: "San Francisco, US", scans: 2}]);
  assert.deepEqual(report.byOperatingSystem, [{name: "Sample OS", scans: 2}]);
  assert.deepEqual(report.byDevice, [{name: "Mobile", scans: 2}]);
  assert.deepEqual(report.recent.map(row => row.id), [eventVisit.id, live.id]);
  assert.deepEqual(report.historicalSources, [{source: "qr_code_generator_pro", name: "QR Code Generator PRO", scans: 9,
    countryScans: 9, cityScans: 5, operatingSystemScans: 2, firstSourceDate: "2027-02-01", lastSourceDate: "2027-02-02"}]);
  const eventOnly = aggregateAnalytics([code], [live, eventVisit], 2, new Date("2027-02-02T12:00:00Z"), history);
  assert.equal(eventOnly.totalScans, 1);
  assert.equal(eventOnly.historicalScans, 0);
  assert.deepEqual(eventOnly.historicalSources, []);
});

test("imported report parser validates each dimension independently", () => {
  assert.equal(parseHistoricalScanDay(providerDay).uniqueScanCount, 6);
  assert.equal(parseHistoricalScanDay({...providerDay, unique_scan_count: null}).uniqueScanCount, null);
  for (const patch of [
    {source: "unknown"}, {source_date: "2027-02-30"}, {scan_count: 0}, {scan_count: 1.5},
    {unique_scan_count: 8}, {unique_scan_count: -1}, {country_counts: [{name: "GB", scans: 8}]},
    {city_counts: [{name: "Sample City", scans: 1}, {name: "Sample City", scans: 1}]},
    {operating_system_counts: [{name: "Sample OS", scans: -1}]},
    {operating_system_counts: [{name: "Sample OS", scans: 0}]},
    {operating_system_counts: [{name: "Sample OS", scans: 1.5}]},
    {country_counts: [{name: "  ", scans: 1}]},
    {city_counts: [{name: "Sample City", scans: 1, country: "GB"}]},
  ]) assert.throws(() => parseHistoricalScanDay({...providerDay, ...patch}), /Historical scan report is invalid/);
});
