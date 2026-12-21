import { createHmac } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ATTRIBUTION_KEYS = ["v", "codeId", "visitId", "visitedAt", "event", "book", "placement"];

export function booksAttributionSigningEnabled(secret: string | undefined): secret is string {
  return !!secret && secret.length >= 32 && secret.length <= 512;
}

function validAttribution(value: unknown, now: number): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  if (Object.keys(data).length !== ATTRIBUTION_KEYS.length ||
      !ATTRIBUTION_KEYS.every(key => Object.prototype.hasOwnProperty.call(data, key)) ||
      data.v !== 1 || typeof data.codeId !== "string" || !UUID.test(data.codeId) ||
      typeof data.visitId !== "string" || !UUID.test(data.visitId) || typeof data.visitedAt !== "string") return false;
  const time = Date.parse(data.visitedAt);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== data.visitedAt ||
      now - time < -60_000 || now - time > 24 * 60 * 60 * 1000) return false;
  return [data.event, data.book, data.placement].every(label =>
    typeof label === "string" && label.length <= 160 && !/[\u0000-\u001f\u007f]/.test(label));
}

/** Sign only persisted, counted visits for the live ordinary Books form. */
export function booksAttributionDestination(destination: string, attribution: unknown, secret: string | undefined, now = Date.now()): string {
  const url = new URL(destination);
  if (url.protocol !== "https:" || url.port || url.pathname !== "/" ||
      !["mastrabooks.dev", "www.mastrabooks.dev"].includes(url.hostname)) return destination;

  // A saved link must never replay someone else's pasted visit reference.
  url.searchParams.delete("qr_ref");
  if (booksAttributionSigningEnabled(secret) && validAttribution(attribution, now)) {
    const encoded = Buffer.from(JSON.stringify(attribution)).toString("base64url");
    const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
    const token = `${encoded}.${signature}`;
    if (token.length <= 4096) url.searchParams.set("qr_ref", token);
  }

  return url.toString();
}
