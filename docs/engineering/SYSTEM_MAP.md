# System Map — Phase 1 Repository Reconnaissance

> Verified directly against source files in `D:\AI-Powered-Google-Review-System`. Unverified subsystems are tracked in [OPEN_QUESTIONS.md](./OPEN_QUESTIONS.md).

## 1. Repository Root & Workspace Topology

- **Repository Root:** `D:\AI-Powered-Google-Review-System`
- **Monorepo Configuration:**
  - `package.json` defines npm workspaces `["packages/*", "apps/*"]` (`package-lock.json` is committed) with root scripts `build`, `test`, `lint`, `dev:backend`, and `dev:frontend`.
  - `pnpm-workspace.yaml` also declares `packages/*` and `apps/*`, and `.env.example` refers to `pnpm dev` (no `dev` script exists in root `package.json`).
  - `workers/warmup` is a standalone TypeScript package outside both `package.json` workspaces and `pnpm-workspace.yaml`.
- **Root Infrastructure Files:**
  - `tsconfig.base.json` — TypeScript `ES2022` / `NodeNext` strict configuration.
  - `wrangler.toml` — Cloudflare Pages configuration (`pages_build_output_dir = "apps/frontend/dist"`).
  - `.env.example` — Root environment reference pointing to package templates.

## 2. Directory Map

| Path | Role | Verified Contents |
| :--- | :--- | :--- |
| `apps/backend/` | API server, AI pipeline, DB schema & migrations | `src/`, `drizzle/`, `scripts/`, `tests/`, `drizzle.config.ts`, `vitest.config.ts`, `.env.example` |
| `apps/frontend/` | React SPA (public QR experience + operator console) | `src/`, `public/` (`_headers`, `_routes.json`), `index.html`, `vite.config.ts`, `.env.example` |
| `packages/shared/` | Shared DTOs, Zod schemas, constants, URL/AI profile utils | `src/constants/`, `src/contracts/`, `src/schemas/`, `src/utils/` |
| `functions/api/` | Cloudflare Pages Function edge reverse proxy | `[[catchall]].ts` |
| `workers/warmup/` | Cloudflare Cron Worker for Render cold-start prevention | `wrangler.toml`, `src/index.ts`, `src/index.test.ts` |
| `docs/` | Prior specification, architecture, security & deployment docs | Product, AI, API, DB, Cloudflare Access, and architecture docs (not yet audited against code) |
| `docs/engineering/` | Verified engineering knowledge base (this investigation) | `SYSTEM_MAP.md`, `OPEN_QUESTIONS.md`, `LEARNING_PROGRESS.md` |

## 3. Application Entry Points

### Backend (`@review-system/backend`)
- **HTTP Process Entrypoint:** `apps/backend/src/index.ts` — validates env (`getEnv()`), executes startup migrations (`runMigrations()`), starts background cleanup (`startCleanupJob(getDb())`), builds Fastify server (`buildServer()`), binds `HOST:PORT`, and handles `SIGINT`/`SIGTERM` graceful shutdown.
- **Fastify Server Factory:** `apps/backend/src/server.ts` (`buildServer()`) — configures proxy identity verification hook, Helmet, per-route Rate Limit, CORS, Cookie signing, `authPlugin`, `/health`, `/ready`, route plugins under `/api/v1/*`, and centralized error handling.
- **Migration CLI Entrypoint:** `apps/backend/src/drizzle/migrate.ts` (`npm run db:migrate`) — acquires session-level PostgreSQL advisory lock (`pg_advisory_lock`) over direct `MIGRATION_DATABASE_URL` when configured.
- **Operator Provisioning CLI:** `apps/backend/scripts/bootstrap-operator.ts` (`npm run operator:bootstrap`) — out-of-band operator account provisioning/promotion.
- **Verification / Smoke Scripts:** `apps/backend/scripts/smoke-groq-provider.ts`, `test-postgres-concurrency.ts`, `test-postgres-ai-concurrency.ts`.

### Frontend (`@review-system/frontend`)
- **HTML / DOM Entrypoint:** `apps/frontend/index.html` -> `apps/frontend/src/main.tsx` -> `apps/frontend/src/App.tsx` (`AppRoutes`).
- **Active Routes (`AppRoutes`):**
  - `/q/:code` -> `PublicCustomerLayout` -> `QRScanLanding` -> `CustomerReviewFlow`
  - `/operator` and `/operator/*` -> `OperatorPortal`
  - `/*` -> `PublicServiceHome`
- **Note:** `apps/frontend/src/pages/CustomerLanding.tsx` exists on disk as a preserved legacy page and is not wired into `App.tsx`.

### Edge & Background Infrastructure
- **Pages API Proxy:** `functions/api/[[catchall]].ts` (`onRequest`) — matched via `apps/frontend/public/_routes.json` (`/api/*`). Strips untrusted forwarding headers, injects `x-forwarded-client-ip` from `cf-connecting-ip` and `x-proxy-secret` from `INTERNAL_PROXY_SECRET`, and forwards to `BACKEND_URL`.
- **Warmup Worker:** `workers/warmup/src/index.ts` (`scheduled`) — runs on cron `*/6 4-16 * * *` (`workers/warmup/wrangler.toml`), calling `GET /health` during the configured UTC window.

### Shared Package (`@review-system/shared`)
- **Barrel Entrypoint:** `packages/shared/src/index.ts` — exports constants, Zod validation schemas, TypeScript DTO contracts, `google_url.ts`, and `ai_profile.ts`.

## 4. Technology & Dependency Inventory

- **Frontend:** React `^18.3.1`, React DOM `^18.3.1`, React Router DOM `^7.18.6`, Zod `4.6.7`, Vite `^6.0.3`, TypeScript `^5.7.2`, Vitest `^5.1.1`, Testing Library (`@testing-library/react` `^16.3.3`, `@testing-library/jest-dom` `^8.0.0`), `jsdom` `^31.0.1`. (No Tailwind or external client state library is installed.)
- **Backend:** Node.js (`@types/node` `^22.10.2`), Fastify `^5.2.0` (`@fastify/cookie`, `@fastify/cors`, `@fastify/helmet`, `@fastify/rate-limit`), TypeScript `^5.7.2`, `tsx` `^4.19.2`, Zod `^4.6.7`, Pino `^9.6.0`, Argon2 `^0.41.1`, `qrcode` `^1.5.4`, `dotenv` `^16.4.7`, Vitest `^5.1.1`.
- **Database & ORM:** PostgreSQL via `postgres` (`postgres.js` `^3.4.5`) and Drizzle ORM `^0.45.4` (`drizzle-kit` `^0.31.11`); in-memory PGlite (`@electric-sql/pglite` `^0.2.14`) fallback when `DATABASE_URL` is unset (used in dev/test). Runtime uses pooled `DATABASE_URL`; migrations require direct non-pooled `MIGRATION_DATABASE_URL` in production.
- **AI Integration:** Native `fetch` against Groq OpenAI-compatible Chat Completions endpoint (`https://api.groq.com/openai/v1/chat/completions`, default model `openai/gpt-oss-20b`, strict JSON schema `response_format`, `max_completion_tokens: 500`), plus `MockAiProvider` (`AI_PROVIDER=mock|groq`). No third-party Groq SDK is installed.
- **Hosting / Edge:** Cloudflare Pages + Pages Functions + Scheduled Worker (`wrangler` `4.168.0` at root), Render backend target (evidenced by `workers/warmup/wrangler.toml` and retry/cold-start config), Neon PostgreSQL (evidenced by `.env.example`, `env.ts` `-pooler` check, and `migrate.ts`).

## 5. Major Application Modules

### Backend (`apps/backend/src/`)
- **Routing (`routes/`):**
  - `public.routes.ts` (`/api/v1/public`): `GET /qr/:code`, `POST /qr/:code/sessions`, `POST /qr/:code/feedback` (gated by `ENABLE_PRIVATE_FEEDBACK_INGEST`, defaulting `false`), `POST /qr/:code/generate-draft`.
  - `auth.routes.ts` (`/api/v1/auth`): `POST /login` (operator-only; public `/register` retired), `POST /logout`, `POST /logout-all`, `GET|POST /me`.
  - `admin.routes.ts` (`/api/v1/admin`): `GET /overview`, `GET /usage`, `GET /audit-logs`.
  - `tenant.routes.ts` (`/api/v1/admin/tenants`): CRUD, `/onboard`, `/suspend`, `/reactivate`, `/subscription`, `/usage`.
  - `location.routes.ts`, `service.routes.ts`, `campaign.routes.ts` (includes QR `.svg` / `.png`, `/rotate`, `/revoke`), `feedback.routes.ts` (strictly read-only historical feedback).
- **Auth & Access Control (`plugins/auth.ts`, `utils/tenant_auth.ts`, `utils/csrf.ts`, `utils/crypto.ts`, `utils/audit.ts`):** Cookie session validation requiring `isPlatformAdmin && isActive`, origin verification, Argon2 hashing, audit logging.
- **AI Subsystem (`ai/`):** 13 core modules + 4 adapter files (`ai_orchestrator.ts`, `session_guard.ts`, `budget_guard.ts`, `business_profile.ts`, `input_validator.ts`, `instruction_sanitizer.ts`, `third_party_allegation_guard.ts`, `pii_redactor.ts`, `prompt_engine.ts`, `restricted_claims.ts`, `output_validator.ts`, `fingerprint.ts`, `types.ts`, and `adapters/`).
- **Database & Retention (`drizzle/schema.ts`, `db/index.ts`, `drizzle/migrate.ts`, `jobs/cleanup.ts`):** 15 tables in `schema.ts`, 8 forward migrations, 3 rollback scripts, periodic cleanup and quota reservation recovery.

### Frontend (`apps/frontend/src/`)
- **Public Customer Experience:** `QRScanLanding.tsx`, `CustomerReviewFlow.tsx`, `AiDraftAssistant.tsx`, `PrivateFeedbackForm.tsx`, `PublicServiceHome.tsx`, `services/publicApi.ts`.
- **Operator Console:** `OperatorPortal.tsx`, `OperatorLogin.tsx`, `OperatorOnboardingModal.tsx`, `LocationsView.tsx`, `ServicesView.tsx`, `CampaignsView.tsx`, `ProfileView.tsx`, `FeedbackInboxView.tsx`, `OperatorAuditLogsView.tsx`, `api.ts`.

### Test Suites
- **Backend:** 42 `*.test.ts` files in `apps/backend/tests/` + concurrency scripts.
- **Frontend:** 13 `*.test.*` files across `apps/frontend/src/`.
- **Warmup Worker:** `workers/warmup/src/index.test.ts`.
