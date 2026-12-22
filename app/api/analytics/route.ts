import { getContext } from "@/lib/server/context";
import { getHistoricalScanDays, getScans, listCodes } from "@/lib/server/repository";
import { aggregateAnalytics } from "@/lib/server/analytics";
import { matchesCodeKind, parseCodeKindFilter } from "@/lib/code-kind";
import { ApiError, apiError, json } from "@/lib/server/validation";
export const dynamic="force-dynamic";
export async function GET(request:Request) { try {
  const ctx=await getContext(request);const url=new URL(request.url);
  const days=Number(url.searchParams.get("days")??30);
  if(!Number.isInteger(days)||days<1||days>366)throw new ApiError(400,"Choose a period between 1 and 366 days.");
  const kind=parseCodeKindFilter(url.searchParams.get("kind"));
  if(!kind)throw new ApiError(400,"Choose a valid QR code type.");
  let codes=(await listCodes(ctx,false)).filter(code=>matchesCodeKind(code,kind));const codeId=url.searchParams.get("codeId");
  const event=url.searchParams.get("event");
  if(event)codes=codes.filter(c=>c.event===event);
  if(codeId){codes=codes.filter(c=>c.id===codeId);if(!codes.length)throw new ApiError(404,"This code was not found.");}
  const serverNow=new Date();const cutoff=url.searchParams.get("to");const to=cutoff ? new Date(cutoff) : serverNow;
  if(cutoff && (!Number.isFinite(to.getTime()) || to.toISOString()!==cutoff || to.getTime()<serverNow.getTime()-86400000 || to.getTime()>serverNow.getTime()+60000))throw new ApiError(400,"Choose a valid recent UTC reporting cutoff.");
  const [scans,historicalDays]=await Promise.all([getScans(ctx,codes,days,to),getHistoricalScanDays(ctx,codes,days,to)]);
  return json(aggregateAnalytics(codes,scans,days,to,historicalDays));
}catch(e){return apiError(e);} }
