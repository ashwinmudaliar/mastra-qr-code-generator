import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { assertGoogleRequestOrigin, assertGoogleUser, completeGoogleLogin, googleLoginConfig } from "../lib/server/google-auth";
import { POST as passwordLogin } from "../app/api/auth/login/route";
import { POST as passwordSignup } from "../app/api/auth/signup/route";
import { POST as googleStart } from "../app/api/auth/google/route";
import { POST as logout } from "../app/api/auth/logout/route";
import { authenticatedContext, getContext } from "../lib/server/context";
import { archiveCode, createCode, getHistoricalScanDays, getScans, listCodes, restoreCode, updateCode } from "../lib/server/repository";
import { codeInputSchema } from "../lib/server/validation";

const env = { QR_GOOGLE_LOGIN: "1", QR_ADMIN_EMAILS: "ashwin@mastra.ai", QR_STUDIO_ORIGIN: "https://studio.example.com" };
const config = googleLoginConfig(env);
const allowed = {
  id: "owner", email: "ashwin@mastra.ai", email_confirmed_at: "2026-11-19T00:00:00Z",
  identities: [{ provider: "google", identity_data: { email: "ashwin@mastra.ai", email_verified: true } }], app_metadata: {}, user_metadata: {},
} as unknown as User;

test("Google access fails closed without an exact email list and a fixed HTTPS root", () => {
  for (const patch of [
    { QR_ADMIN_EMAILS: "" }, { QR_ADMIN_EMAILS: "@mastra.ai" }, { QR_ADMIN_EMAILS: "*@mastra.ai" },
    { QR_STUDIO_ORIGIN: "" }, { QR_STUDIO_ORIGIN: "http://studio.example.com" },
    { QR_STUDIO_ORIGIN: "https://studio.example.com/path" }, { QR_STUDIO_ORIGIN: "https://user@studio.example.com" },
    { QR_STUDIO_ORIGIN: "https://studio.example.com?next=evil" }, { QR_STUDIO_ORIGIN: "https://studio.example.com/#fragment" },
    { QR_STUDIO_ORIGIN: "https://studio.example.com:444" }, { QR_PRIVATE_PREVIEW: "1" }, { QR_LOCAL_PREVIEW: "1" },
  ]) assert.throws(() => googleLoginConfig({ ...env, ...patch }), { status: 503 });
  assert.deepEqual(googleLoginConfig({ ...env, QR_ADMIN_EMAILS: " ASHWIN@MASTRA.AI " }), config);
});

const teamOwnerId = "00000000-0000-4000-8000-000000000001";
const team = googleLoginConfig({ ...env, QR_TEAM_OWNER_ID: teamOwnerId });
function member(email: string, identityEmail = email, verified = true): User {
  return { ...allowed, id: "member", email, identities: [{
    ...allowed.identities![0], identity_data: { email: identityEmail, email_verified: verified },
  }] };
}

test("team mode admits verified Mastra Google identities independently of the legacy email list", () => {
  assert.equal(team.teamOwnerId, teamOwnerId);
  assert.doesNotThrow(() => assertGoogleUser(allowed, team));
  assert.doesNotThrow(() => assertGoogleUser(member("Editor@Mastra.ai", "editor@mastra.ai"), team));
  assert.throws(() => assertGoogleUser(member("editor@mastra.ai"), config), { status: 403 });
  for (const id of ["", " ", "*", "mastra.ai", "abc", teamOwnerId + "/"]) {
    assert.throws(() => googleLoginConfig({ ...env, QR_TEAM_OWNER_ID: id }), { status: 503 });
  }
});

test("team mode rejects lookalikes, unverified or mismatched emails and editable claims", () => {
  const user = member("editor@mastra.ai");
  for (const invalid of [
    ...["editor@gmail.com", "editor@sub.mastra.ai", "editor@mastra.ai.example", "editor@evilastra.ai",
      "editor@@mastra.ai", "@mastra.ai"].map(email => member(email)),
    member(user.email!, "editor@example.com"), member(user.email!, user.email!, false),
    { ...user, email_confirmed_at: undefined },
    { ...user, identities: [{ ...user.identities![0], provider: "email" }] },
    { ...user, identities: [], user_metadata: { provider: "google", email: user.email, email_verified: true } },
  ]) assert.throws(() => assertGoogleUser(invalid, team), { status: 403 });
});

test("team callback accepts a new verified member and signs outsiders out", async () => {
  const request = new Request(team.origin + "/auth/callback?code=valid");
  const { auth } = authDouble(member("editor@mastra.ai"));
  assert.equal((await completeGoogleLogin(request, auth, team)).headers.get("location"), team.origin + "/");
  const outsider = authDouble(member("editor@example.org"));
  assert.equal((await completeGoogleLogin(request, outsider.auth, team)).headers.get("location"), team.origin + "/?auth=denied");
  assert.deepEqual(outsider.calls.at(-1), ["signOut", { scope: "local" }]);
});

test("a teammate keeps their identity while every management request targets the shared library", async () => {
  const scopes: string[] = [];
  const historyRequests: URLSearchParams[] = [];
  let row: Record<string, unknown> = {};
  const db = createClient("https://example.invalid", "fake", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const { searchParams, pathname } = new URL(String(url));
      if (init?.method === "POST") {
        row = JSON.parse(String(init.body));
        scopes.push(row.owner_id as string);
        return Response.json(row);
      }
      const scans = pathname.endsWith("qr_studio_scans");
      const history = pathname.endsWith("qr_studio_historical_scan_days");
      const filter = searchParams.get(scans || history ? "qr_studio_codes.owner_id" : "owner_id");
      scopes.push(filter?.replace(/^eq[.]/, "") ?? "missing");
      if (history) {
        historyRequests.push(searchParams);
        return Response.json([{code_id: row.id, source: "qr_code_generator_pro", source_ref: "fictional",
          source_date: "2027-02-01", scan_count: 4, unique_scan_count: 3,
          country_counts: [{name: "GB", scans: 4}], city_counts: [{name: "Example City", scans: 3}],
          operating_system_counts: [{name: "Example OS", scans: 2}]}]);
      }
      return Response.json(scans ? [] : [{...row, scans: [{count: 2}]}]);
    } },
  });
  const ctx = authenticatedContext(db, member("editor@mastra.ai"), team);
  assert.deepEqual(ctx.user, { id: "member", email: "editor@mastra.ai" });
  assert.throws(() => authenticatedContext(db, member("outsider@example.org"), team), { status: 403 });
  const code = await createCode(ctx, codeInputSchema.parse({ name: "Test", destination: "https://example.org" }));
  const codes = await listCodes(ctx);
  assert.equal(codes[0].id, code.id);
  assert.equal(codes[0].scans, 6);
  assert.equal(codes[0].historicalScans, 4);
  const updated = await updateCode(ctx, code.id, { name: "Edited" });
  await getScans(ctx, codes, 30);
  const history = await getHistoricalScanDays(ctx, codes, 2, new Date("2027-02-02T12:00:00Z"));
  const archived = await archiveCode(ctx, code.id);
  const restored = await restoreCode(ctx, code.id);
  for (const result of [updated, archived, restored]) {
    assert.equal(result.scans, 6);
    assert.equal(result.historicalScans, 4);
  }
  assert.equal(history[0].scans, 4);
  assert.deepEqual(scopes, Array(11).fill(teamOwnerId));
  assert.equal(historyRequests.length, 5);
  assert.equal(historyRequests[2].get("code_id"), `eq.${code.id}`);
  assert.deepEqual(historyRequests[2].getAll("source_date"), ["gte.2027-02-01", "lte.2027-02-02"]);
});

test("OAuth start requires the fixed request origin and browser Origin, without trusting forwarded headers", () => {
  assert.doesNotThrow(() => assertGoogleRequestOrigin(new Request(`${config.origin}/api/auth/google`, { headers: { Origin: config.origin } }), config));
  for (const request of [
    new Request(`${config.origin}/api/auth/google`),
    new Request(`${config.origin}/api/auth/google`, { headers: { Origin: "https://evil.example" } }),
    new Request(`${config.origin}/api/auth/google`, { headers: { Origin: config.origin, "Sec-Fetch-Site": "cross-site" } }),
    new Request("https://evil.example/api/auth/google", { headers: { Origin: config.origin, Host: "studio.example.com", "X-Forwarded-Host": "studio.example.com" } }),
  ]) assert.throws(() => assertGoogleRequestOrigin(request, config), { status: 403 });
});

test("access checks the verified email and real Google identity, never editable user metadata", () => {
  assert.doesNotThrow(() => assertGoogleUser(allowed, config));
  assert.doesNotThrow(() => assertGoogleUser({ ...allowed, email: "ASHWIN@MASTRA.AI" }, config));
  for (const user of [
    { ...allowed, email: "someone@mastra.ai" }, { ...allowed, email: "ashwin@mastra.ai.evil.example" },
    { ...allowed, email_confirmed_at: undefined }, { ...allowed, email: undefined },
    { ...allowed, identities: [], user_metadata: { provider: "google", email: allowed.email } },
    { ...allowed, email: "intruder@example.com", user_metadata: { email: allowed.email, role: "admin" } },
  ]) assert.throws(() => assertGoogleUser(user, config), { status: 403 });
});

function authDouble(user: User | null, exchangeError = false, userError = false) {
  const calls: unknown[] = [];
  const auth = {
    exchangeCodeForSession: async (code: string) => { calls.push(["exchange", code]); return { error: exchangeError ? new Error("invalid code") : null }; },
    getUser: async () => { calls.push(["getUser"]); return { data: { user }, error: userError ? new Error("invalid session") : null }; },
    signOut: async (options: unknown) => { calls.push(["signOut", options]); return { error: null }; },
  } as unknown as Pick<SupabaseClient["auth"], "exchangeCodeForSession" | "getUser" | "signOut">;
  return { auth, calls };
}

test("callback exchanges PKCE then verifies the user; ignores open-redirect parameters", async () => {
  const { auth, calls } = authDouble(allowed);
  const response = await completeGoogleLogin(new Request(`${config.origin}/auth/callback?code=one-use-code&next=https://evil.example&returnTo=//evil.example`), auth, config);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), `${config.origin}/`);
  assert.match(response.headers.get("cache-control")!, /no-store/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(calls, [["exchange", "one-use-code"], ["getUser"]]);
});

test("callback signs unauthorized and unverified accounts out before denying access", async () => {
  for (const user of [{ ...allowed, email: "someone@mastra.ai" }, { ...allowed, identities: [] }, null]) {
    const { auth, calls } = authDouble(user);
    const response = await completeGoogleLogin(new Request(`${config.origin}/auth/callback?code=valid`), auth, config);
    assert.equal(response.headers.get("location"), `${config.origin}/?auth=denied`);
    assert.deepEqual(calls, [["exchange", "valid"], ["getUser"], ["signOut", { scope: "local" }]]);
  }
  const { auth, calls } = authDouble(allowed, false, true);
  const response = await completeGoogleLogin(new Request(`${config.origin}/auth/callback?code=valid`), auth, config);
  assert.equal(response.headers.get("location"), `${config.origin}/?auth=denied`);
  assert.equal(calls.length, 3);
});

test("failed or cross-host callbacks never establish access", async () => {
  for (const query of ["", "?error=access_denied&code=bad", `?code=${"x".repeat(2049)}`]) {
    const { auth, calls } = authDouble(allowed);
    const response = await completeGoogleLogin(new Request(`${config.origin}/auth/callback${query}`), auth, config);
    assert.equal(response.headers.get("location"), `${config.origin}/?auth=failed`);
    assert.deepEqual(calls, []);
  }
  const { auth, calls } = authDouble(allowed, true);
  assert.equal((await completeGoogleLogin(new Request(`${config.origin}/auth/callback?code=expired`), auth, config)).headers.get("location"), `${config.origin}/?auth=failed`);
  assert.deepEqual(calls, [["exchange", "expired"]]);
  await assert.rejects(completeGoogleLogin(new Request("https://evil.example/auth/callback?code=valid"), auth, config), { status: 403 });
});

test("Google mode disables password routes and rejects invalid setup before reading cookies", async () => {
  const keys = [...Object.keys(env), "QR_PRIVATE_PREVIEW", "QR_LOCAL_PREVIEW"];
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, env);
    delete process.env.QR_PRIVATE_PREVIEW; delete process.env.QR_LOCAL_PREVIEW;
    for (const handler of [passwordLogin, passwordSignup]) {
      const result = await handler(new Request(`${config.origin}/api/auth/login`, { method: "POST", headers: { Origin: config.origin }, body: "{}" }));
      assert.equal(result.status, 403);
      assert.match((await result.json()).error, /Use Google/);
    }
    const result = await googleStart(new Request(`${config.origin}/api/auth/google`, { method: "POST", headers: { Origin: "https://evil.example" } }));
    assert.equal(result.status, 403);
    for (const request of [
      new Request(`${config.origin}/api/auth/logout`, { method: "POST" }),
      new Request("https://evil.example/api/auth/logout", { method: "POST", headers: { Origin: config.origin, Host: "studio.example.com", "X-Forwarded-Host": "studio.example.com" } }),
    ]) assert.equal((await logout(request)).status, 403);
    process.env.QR_ADMIN_EMAILS = "";
    await assert.rejects(getContext(new Request(`${config.origin}/api/codes`)), { status: 503 });
    assert.equal((await logout(new Request(`${config.origin}/api/auth/logout`, { method: "POST", headers: { Origin: config.origin } }))).status, 503);
  } finally {
    for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
