# Cloudflare Zero Trust Access Configuration Specification

> **Status:** Prepared for post-Phase-5 manual configuration. **Do NOT apply live changes or deploy without explicit operator approval.**

This document specifies the exact Cloudflare Zero Trust Access applications and path policies protecting the sole-operator management surface while keeping anonymous public customer QR flows unauthenticated and reliable.

---

## 1. Access Architecture Overview

The deployed Cloudflare Pages hostname (e.g., `https://<project>.pages.dev` or custom production domain) hosts both:

1. **Operator-Only Management Surface (Access-Protected)**
2. **Anonymous Customer QR Review Surface & Static Assets (Public / No Access Gate)**

Cloudflare Access sits in front of the operator UI and management APIs as a **defense-in-depth edge perimeter**. Independently, the Fastify backend always enforces `requirePlatformAdmin`, Argon2id credential verification, signed `HttpOnly` operator cookies, fail-closed `Origin`/`Referer` checks on login, and `X-Proxy-Secret` assertion (`REQUIRE_PROXY_SECRET=true`).

---

## 2. Exact Application & Path Policies

Create **Self-Hosted** Access Applications scoped strictly to the operator paths below (never gate the apex `/` or `/assets/*`, because anonymous QR customers on `/q/:code` must load shared SPA JS/CSS bundles).

### A. Protected Operator Paths (Require Cloudflare Access)

| Scope | Application Path Pattern | Policy Action | Recommended Access Rule | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| Operator Portal Root | `<hostname>/operator` | **Allow** | Email equals `<operator-email>` (OTP / IdP) | Protects exact `/operator` entry without wildcard gap |
| Operator Portal Subroutes | `<hostname>/operator/*` | **Allow** | Email equals `<operator-email>` | Protects nested operator workspace navigation |
| Admin Management APIs | `<hostname>/api/v1/admin/*` | **Allow** | Email equals `<operator-email>` | Protects business CRUD, onboarding, suspension, quota/subscription, usage, audit logs, QR asset downloads, and read-only legacy feedback |
| Operator Auth Endpoints | `<hostname>/api/v1/auth/*` | **Allow** | Email equals `<operator-email>` | Shields `/login`, `/logout`, `/logout-all`, and `/me` from unauthenticated credential stuffing / probing |

> **Session Duration & Cookie Settings:**
> - Recommended Access session duration: `24h` (matching backend `OPERATOR_SESSION_TTL_HOURS=24` or shorter per operator security preference).
> - Keep `Enable Binding Cookie` enabled if fixed IP isn't changing frequently, or standard Access JWT cookie (`CF_Authorization`) with `SameSite=Lax`.
> - Ensure **CORS settings** inside Access remain default same-origin (`<hostname>` calls `/api/v1/*` on exact same origin via Cloudflare Pages Function proxy).

### B. Unprotected Public Paths (MUST NOT Require Access)

Verify that **NO** Access Application matches any of the following public customer paths (or add explicit **Bypass** rules if your Zero Trust org uses a broader wildcard app):

| Path Pattern | Access Requirement | Purpose |
| :--- | :--- | :--- |
| `<hostname>/q/*` | **None / Public** | Customer QR landing page, star/emoji rating, service chips, notes, AI draft generation, clipboard copy, Google Review link |
| `<hostname>/api/v1/public/*` | **None / Public** | Anonymous campaign resolution (`GET /qr/:code`), ephemeral session creation (`POST /qr/:code/sessions`), AI review drafting (`POST /qr/:code/generate-draft`) |
| `<hostname>/assets/*` | **None / Public** | Vite static JS/CSS bundles required to render `/q/*` and `/` |
| `<hostname>/` | **None / Public** | Neutral service home page (displays zero tenant data or operator links) |

> **Important Security Warning:** Never create an Access policy on `/*` with exclusions — subtle path normalization mismatches could break anonymous mobile QR scans or expose protected routes. Always attach Access apps explicitly to `/operator`, `/operator/*`, `/api/v1/admin/*`, and `/api/v1/auth/*`.

---

## 3. Interaction Between Cloudflare Access & Backend/Frontend Security

1. **Public QR Customer Independence:**
   - Anonymous customers scanning `/q/:code` never hit `/operator*`, `/api/v1/admin/*`, or `/api/v1/auth/*`.
   - Even if Cloudflare Access blocks or expires for operators, customer QR scanning continues uninterrupted.
2. **Graceful Operator Access Expiry Handling:**
   - When an operator's `CF_Authorization` cookie expires during an active browser session, `functions/api/[[catchall]].ts` forwards requests normally only after Access lets them pass; intercepted responses return a Cloudflare Access `302` redirect to `*.cloudflareaccess.com` or an HTML challenge (`401`/`403` `text/html`).
   - [`apps/frontend/src/api.ts`](../apps/frontend/src/api.ts) explicitly detects `opaqueredirect`, `cloudflareaccess.com` redirects, and HTML `401`/`403` non-JSON responses via `CLOUDFLARE_ACCESS_EXPIRED` (`isAccessAuthError = true`), prompting the operator to refresh and complete edge re-verification rather than showing a misleading password error.
3. **Pages Security Headers (`apps/frontend/public/_headers`):**
   - `/operator`, `/operator/*`, and `/q/*` emit `X-Robots-Tag: noindex, nofollow, noarchive` and `Cache-Control: no-store, private`.
   - All frontend responses emit `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and strict CSP permitting Google Fonts cleanly without breaking React inline styles or clipboard writes.
4. **Render Direct-Origin Protection & Legacy Private Feedback:**
   - `REQUIRE_PROXY_SECRET=true` ensures attackers cannot bypass Cloudflare Pages + Cloudflare Access by calling Render directly (`onrender.com`) without `X-Proxy-Secret`.
   - `ENABLE_PRIVATE_FEEDBACK_INGEST=false` keeps `POST /api/v1/public/qr/:code/feedback` rejected (`403 FEATURE_DISABLED`) while keeping historical feedback read-only for the authenticated operator.

---

## 4. Rollout Verification Checklist (For Future Production Cutover)

1. Confirm `PUBLIC_WEB_URL`, `BACKEND_URL`, `INTERNAL_PROXY_SECRET`, `REQUIRE_PROXY_SECRET=true`, `COOKIE_SECURE=true`, and `ENABLE_PRIVATE_FEEDBACK_INGEST=false` are configured across Cloudflare Pages & Render.
2. Enable the 4 Access self-hosted path policies above for your operator email.
3. Verify from an **incognito mobile device without Access login**:
   - `https://<hostname>/q/<valid-code>` loads fonts/JS assets, creates an anonymous session, generates an AI draft, copies to clipboard cleanly, and opens the validated Google Review URL.
   - `https://<hostname>/operator` and `https://<hostname>/api/v1/admin/overview` redirect to Cloudflare Access login.
   - `https://<hostname>/api/v1/auth/me` is gated by Access prior to reaching backend.
4. Verify from an **authenticated operator browser**:
   - Complete Access login, sign into `/operator`, verify overview, directory, business workspace, and historical read-only feedback load normally.
   - Confirm security headers (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Content-Security-Policy`, `X-Robots-Tag`) via `curl -I`.
