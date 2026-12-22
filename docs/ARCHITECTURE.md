# Architecture

## Management and scanning

**Private workspace management:** the browser talks to relative Next.js `/api/*` routes behind Vercel Deployment Protection. `QR_PRIVATE_PREVIEW=1` activates one persistent workspace without creating a Supabase Auth user or app login session. The server requires Vercel's preview environment and its generated deployment hostname, then calls `workspace-gateway` with the server-only `QR_WORKSPACE_GATEWAY_KEY`. The gateway fixes the workspace ID in deployed configuration, validates each supported operation, and scopes all code/report queries to it. Clients cannot supply a workspace, owner, table, or query. The browser never receives the gateway credential.

Vercel protection is the access boundary in this mode; the environment and hostname checks prevent accidental activation elsewhere. Vercel protection must cover every account-free Studio deployment and API. The intended reviewer is one person, but authorized Vercel members, granted users, and holders of a protection bypass share the same workspace. This is not per-user authorization within the app.

**Google sign-in.** Each team member uses a separate Supabase session. Every management request calls `auth.getUser()` and requires a confirmed address on the exact `mastra.ai` domain that matches a verified Google identity. Editable profile data cannot grant access. Google mode requires a fixed HTTPS `QR_STUDIO_ORIGIN` and rejects local and private bypass flags.

The app scopes codes and Results to the server-only `QR_TEAM_OWNER_ID` while querying as the signed-in member. Postgres RLS independently checks the Google identity and resolves the owner from `qr_studio_private.team_library`. That owner also scopes the public scanner. New codes use the same owner as existing ones, so adding teammates requires no changes to codes, scans or printed links.

Without `QR_TEAM_OWNER_ID`, Google mode requires an exact `QR_ADMIN_EMAILS` allowlist. Per-owner database access requires an empty team configuration. See [rollback](MAINTENANCE.md#failure-and-rollback) before switching modes.

`POST /api/auth/google` begins the PKCE flow only from the fixed dashboard origin. The callback exchanges the code and rechecks authorization before opening Codes; redirects use fixed paths and ignore caller-supplied return destinations. An unauthorized callback signs out locally. Server-managed session cookies are HTTP-only, Secure and SameSite=Lax. Supabase creates an Auth user on the first Google sign-in. Studio disables its password and signup endpoints. Logout is a same-origin POST.

**Public scanning:** `scanner/` is an independent Vercel project, `mastra-qr-scanner`, with no Studio bundle or management routes. It serves GET/HEAD `/q/<12-character-slug>` at `https://qr.mastrabooks.dev`. GET/HEAD `/` redirects to the fixed Studio address; other paths return 404 and unsupported methods return 405. Its only database access is `public-scan-gateway`, authenticated with a separate bearer and bound to a fixed workspace or owner in deployed configuration. It validates the slug, classifies the visit, and receives a destination after gateway availability checks and optional scan recording. Responses use `302`, `Cache-Control: private, no-store, max-age=0`, and `Referrer-Policy: no-referrer`. Editing a destination preserves the slug.

The scanner uses a dedicated server-only Books signing secret to attach a visit reference only after its gateway records an eligible visit to the production Books root. It has no workspace key, full-project database key, app account session, Books report key, or Books preview credentials. Distributed request limits belong at the scanner’s Vercel firewall; in-memory serverless counters and bot classification are insufficient.

**Export origin:** QR artwork uses `NEXT_PUBLIC_QR_SCAN_ORIGIN` when configured, otherwise the Studio browser origin. The Studio server confirms public-link mode with matching `QR_PUBLIC_SCAN_ORIGIN`; only configure this after the public scanner is verified. The dashboard stays private through its active authentication mode. Existing preview exports retain their original URL. The protected Next.js `/q/<slug>` route and its original `scan-gateway` remain available for isolated preview checks.

Vercel holds independent random bearer keys for the private scan, public scan, and workspace gateways. Each deployed function holds its key's SHA-256 verifier; Supabase's built-in full-project credential stays inside the Edge Function runtime. Neither scan gateway can list codes, edit them, or retrieve reports. The public gateway filters every lookup to its fixed ownership scope. During the account transition it accepts only the original workspace with no owner, or the verified owner with no workspace; afterward it accepts only that owner. It never accepts a caller-selected scope. The workspace gateway supports only management operations for its fixed workspace and is revoked after the transfer. Unsubstituted verifier/configuration placeholders fail closed. A direct service-role scan implementation remains an optional alternative, not the preferred deployment.

A scan-storage failure must not strand a visitor: a valid destination still redirects, with a server-side error logged. Lookup failure returns an unavailable page rather than an invented destination. Archived/paused/expired codes return `410`; unknown codes return `404`.

Archival retains the code row and all scan references. `DELETE /api/codes/:id` and the gateway's legacy `delete` operation set `archived_at` and pause the code; neither permanently deletes it. `POST /api/codes/:id/restore` clears the archive marker and leaves the code paused. Ordinary updates exclude archived rows atomically, so a stale editor cannot reactivate them. All authorized code lists include archived identities for scan and fulfillment reporting; only the library's default presentation hides them. Browser roles cannot DELETE or TRUNCATE code rows. Exact synthetic-fixture purges are an operator-only maintenance action, not an application endpoint.

## Stored data

| Table | Purpose | Access |
| --- | --- | --- |
| `qr_studio_private.team_library` | Shared owner configured once by an administrator | Private lookup for RLS, no browser access |
| `qr_studio_workspaces` | Persistent private workspace identity | Server-managed; no anonymous or ordinary authenticated access |
| `qr_studio_codes` | Owner or private workspace, random 12-character slug, destination, labels, status/expiry, design, UTMs, timestamps | Members use library-scoped RLS. The private gateway filters by workspace. |
| `qr_studio_scans` | Code reference, UTC timestamp, country/region/city, coarse device | Members read through library codes. The workspace gateway reads its own scans. The scan gateway records visits. |
| `qr_studio_historical_scan_days` | External provider reference, source date, total and optional unique count, independent country/city/OS distributions | Members read through library codes; imports are service-only. |

Every code has exactly one ownership scope: `owner_id` references an Auth user, or `private_workspace_id` references a private workspace. A database constraint rejects both-set and neither-set rows. RLS hides private workspace rows from both anonymous and authenticated Data API clients. Gateway service credentials bypass RLS, so the gateways must enforce their own ownership filters.

Logos are decoded and re-encoded as small raster data URLs inside the design JSON; there is no separate file bucket. Input accepts PNG/JPEG/WebP up to 2 MB, normalizes to a maximum 256 px dimension, and rejects active SVG content.

The initial schema is versioned under `supabase/migrations/`. `supabase/schema.sql` is an explanatory copy of that initial schema, not a migration runner. Append migrations rather than rewriting applied history.

## Counting and attribution

- Each GET to a tracking link can count once. Known bots, prefetches, and HEAD requests are excluded; detection is best effort.
- No raw IP address, full user-agent string, visitor cookie, or unique-person identifier is stored.
- Vercel-supplied network geography is used only in Vercel runtime. Missing fields become `Unknown`; local review does not manufacture geography.
- Native reports aggregate in UTC, group by event/book/code and coarse location/device, and expose the latest 100 recorded visits. Imported external daily counts contribute to totals and the corresponding code/event/book and date groups. They preserve the provider’s reported dates (timezone may be unknown) and independently reported geography and operating-system distributions. Partial dimension coverage remains visible. Device and recent-visit data include native visits only. Imported counts are ineligible for fulfillment conversion rates. CSV exports of recent visits are not complete event-history exports.
- Event/book/placement labels identify the code's campaign. Location cannot establish which booth or event a person attended.
- UTM parameters preserve other query parameters and URL fragments. Fulfillment conversion reporting requires an integration with the destination site.
- The protected Books preview integration, when public-link mode is disabled, adds a signed reference only for a recorded visit to the standard Books root intake. Separate partner/card/Agents in Prod routes are excluded. Saved destinations and slugs stay unchanged; a configured private preview rewrites the Books root destination to the protected test portal. See [Books attribution](FULFILLMENT.md).
- In public-link mode the scanner signs live Books intake visits, and the gateway records conversion eligibility on the visit itself. The authenticated shared-library Studio can retrieve live fulfillment aggregates from the pinned production endpoint with the dedicated report key. Older protected preview deployments retain their isolated simulation. See [Books attribution](FULFILLMENT.md) for the live activation sequence and conversion metric.
- Fulfillment reports use the original visit date and frozen event labels. Existing scan reports group by the code's current labels. The UI explains historical-label selections and does not calculate a misleading conversion rate across those definitions.
- Scan records currently have no automatic retention/expiry policy. Analytics reads paginated records and aggregates in the application; high-volume traffic will need database aggregation and a retention decision.

## Source map

| Area | Files |
| --- | --- |
| Workspace shell, editor and its state | `components/studio.tsx`, `app/page.tsx` |
| Codes list and Results | `components/codes-list.tsx`, `components/results.tsx`, `components/scan-chart.tsx` |
| Shared controls (fields, menu, dialog) | `components/ui.tsx` |
| Visual system | `app/globals.css`, `docs/DESIGN.md` |
| Artwork, upload normalization, downloads | `lib/qr-design.ts`, `lib/qr-export.ts`, `components/qr-preview.tsx` |
| Sticker sheets | `lib/sticker-sheet.ts`, `components/sticker-sheet-dialog.tsx` |
| Tracking link and draft placeholder | `lib/tracking-link.ts`, `app/q/[slug]/route.ts` |
| API validation and ownership | `lib/server/validation.ts`, `lib/server/context.ts`, `lib/server/repository.ts` |
| Protected private workspace | `lib/server/private-preview.ts`, `supabase/functions/workspace-gateway/` |
| Visit classification and reports | `lib/server/analytics.ts`, `app/api/analytics/route.ts` |
| Public scan path | `scanner/`, `supabase/functions/public-scan-gateway/` |
| Protected preview scan path | `app/q/[slug]/route.ts`, `supabase/functions/scan-gateway/` |
| Auth | `lib/server/google-auth.ts`, `lib/supabase/`, `app/api/auth/`, `app/auth/callback/route.ts` |
| Local-only storage | `lib/server/local-store.ts` |

Client/server contracts live in `lib/types.ts`. The database uses snake_case columns; repository conversion exposes camelCase API fields. Keep partial-update validation and owner/workspace filtering when changing the contracts. Local review remains a distinct development + explicit flag + loopback-only file store; it never becomes hosted persistence.

## Boundaries

This is a Mastra event/book QR workspace, not a complete commercial QR SaaS clone. It has no billing, team roles, SSO provisioning, precise GPS, unique-visitor tracking, production fulfillment reporting, or dynamic file/vCard/Wi-Fi content. The Books connection currently uses isolated test requests and explicit simulated fulfillment. Do not imply capabilities or production evidence that have not been activated and verified.
