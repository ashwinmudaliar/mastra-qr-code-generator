import type { SupabaseClient, User } from "@supabase/supabase-js";
import { ApiError } from "./validation";

type AuthEnvironment = Record<string, string | undefined>;
export type GoogleLoginConfig = { origin: string; emails: string[]; teamOwnerId?: string };

export function isGoogleLogin(env: AuthEnvironment = process.env) {
  return env.QR_GOOGLE_LOGIN === "1";
}

export function googleLoginConfig(env: AuthEnvironment = process.env): GoogleLoginConfig {
  const emails = (env.QR_ADMIN_EMAILS ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
  const teamOwnerId = env.QR_TEAM_OWNER_ID?.trim();
  const validAudience = env.QR_TEAM_OWNER_ID !== undefined
    ? !!teamOwnerId && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(teamOwnerId)
    : emails.length > 0 && emails.every(email => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email));
  let origin: URL;
  try { origin = new URL(env.QR_STUDIO_ORIGIN ?? ""); }
  catch { throw new ApiError(503, "Google sign-in is not configured yet."); }
  if (!validAudience ||
    origin.protocol !== "https:" || origin.username || origin.password || origin.port ||
    origin.pathname !== "/" || origin.search || origin.hash || !origin.hostname.includes(".") ||
    env.QR_PRIVATE_PREVIEW === "1" || env.QR_LOCAL_PREVIEW === "1") {
    throw new ApiError(503, "Google sign-in is not configured yet.");
  }
  return { origin: origin.origin, emails, teamOwnerId };
}

export function assertGoogleRequestOrigin(request: Request, config: GoogleLoginConfig, requireOrigin = true) {
  // Use the fixed deployment address, never forwarded-host or user-supplied return URLs.
  if (new URL(request.url).origin !== config.origin ||
    (requireOrigin && request.headers.get("origin") !== config.origin) ||
    (requireOrigin && request.headers.get("sec-fetch-site") === "cross-site")) {
    throw new ApiError(403, "Open QR Studio at its sign-in address to continue.");
  }
}

export function assertGoogleUser(user: User, config: GoogleLoginConfig) {
  const email = user.email?.toLowerCase() ?? "";
  const inAudience = config.teamOwnerId
    ? /^[a-z0-9._%+-]+@mastra\.ai$/.test(email)
    : config.emails.includes(email);
  // Only trust the identity returned by getUser(), never the editable profile.
  const verified = user.identities?.some(({ provider, identity_data: data }) =>
    provider === "google" && data?.email_verified === true &&
    typeof data.email === "string" && data.email.toLowerCase() === email);
  if (!user.email_confirmed_at || !inAudience || !verified) {
    throw new ApiError(403, "This Google account does not have access to QR Studio.");
  }
}

export function authRedirect(config: GoogleLoginConfig, result?: "failed" | "denied") {
  const url = new URL("/", config.origin);
  if (result) url.searchParams.set("auth", result);
  return new Response(null, { status: 303, headers: {
    Location: url.toString(), "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer",
  } });
}

export async function completeGoogleLogin(request: Request, auth: Pick<SupabaseClient["auth"], "exchangeCodeForSession" | "getUser" | "signOut">, config: GoogleLoginConfig) {
  assertGoogleRequestOrigin(request, config, false);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  if (!code || code.length > 2048 || url.searchParams.has("error")) return authRedirect(config, "failed");
  const { error } = await auth.exchangeCodeForSession(code);
  if (error) return authRedirect(config, "failed");
  // The exchange's session object is not the authorization boundary. Fetch the current user.
  const { data: { user }, error: userError } = await auth.getUser();
  try {
    if (userError || !user) throw new ApiError(403, "Sign-in could not be verified.");
    assertGoogleUser(user, config);
  } catch {
    await auth.signOut({ scope: "local" });
    return authRedirect(config, "denied");
  }
  return authRedirect(config);
}
