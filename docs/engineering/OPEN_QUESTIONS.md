# Open Questions — Investigation Tracker

Questions uncovered during source-code verification that must be answered in upcoming phases.

## Phase 1 (Repository Reconnaissance) Unresolved Items

1. **Workspace Tooling Mismatch (`npm` vs `pnpm`):** Root `package.json` defines npm workspace commands (`npm run ... --workspaces`) alongside `package-lock.json`, while `pnpm-workspace.yaml` and `.env.example` describe a `pnpm` monorepo (`pnpm dev`). Which package manager is canonical in CI/deployment and local development?
2. **Warmup Worker Window Discrepancy:** In `workers/warmup/src/index.ts`, the file header comment (line 14) states closing time is `9:00 PM IST (15:30 UTC)` and `112 pings/day`, whereas executable constants (lines 41–44) configure `WARMUP_END_UTC_MINUTES = 990` (`16:30 UTC` / `10:00 PM IST`). Which window is intended in production?
3. **Warmup Worker Staging vs Production URL:** `workers/warmup/wrangler.toml` hardcodes `BACKEND_HEALTH_URL = "https://google-review-staging-api.onrender.com/health"`. How is the production warmup target configured?
4. **Public QR Feature Flag Contract Gap:** `PublicQRResolutionDTO` (`packages/shared/src/contracts/index.ts`) declares optional `features?: { aiAssistantEnabled: boolean }`, yet `GET /api/v1/public/qr/:code` (`apps/backend/src/routes/public.routes.ts` lines 287–299) omits `features`. How does the frontend (`QRScanLanding` / `CustomerReviewFlow` / `AiDraftAssistant`) know whether `ENABLE_AI_ASSISTANT` is enabled?
5. **Retired / Preserved Legacy Code Scope:**
   - `apps/frontend/src/pages/CustomerLanding.tsx` is unreferenced in `App.tsx`. Is `PrivateFeedbackForm.tsx` still rendered anywhere in `CustomerReviewFlow.tsx`?
   - `tenant_memberships` table and `buildServer` `authRegisterMax` option remain in code despite operator-only auth (`auth.routes.ts`). What legacy surface remains active or exposed?
6. **Private Feedback Endpoint vs Feature Gate:** `ENABLE_PRIVATE_FEEDBACK_INGEST` defaults to `false`, and `feedback.routes.ts` is read-only. Does `POST /api/v1/public/qr/:code/feedback` still contain full legacy write logic behind the feature flag, and is it reachable or tested?
7. **Proxy Secret Enforcement in Staging vs Local vs Production:** `buildServer` (`apps/backend/src/server.ts`) only enforces `INTERNAL_PROXY_SECRET` rejection when `configuredSecret` is truthy AND `REQUIRE_PROXY_SECRET` is true. How do `functions/api/[[catchall]].ts`, `apps/frontend/src/api.ts` (Cloudflare Access handling), and `apps/backend/src/server.ts` interact end-to-end?
8. **AI Quota Reservation & Concurrency Mechanics:** How do `ephemeral_sessions.generation_lock_token`, `tenant_ai_quota_reservations`, `AiBudgetGuard`, and PGlite vs Postgres behave under concurrent load and crash recovery?
