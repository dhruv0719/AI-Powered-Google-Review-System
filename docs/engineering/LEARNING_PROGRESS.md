# Learning Progress

## Curriculum & Investigation Status

| Phase | Topic | Status | Notes |
| :--- | :--- | :--- | :--- |
| Phase 1 | Repository Reconnaissance | **Completed** | Repo structure, entry points, dependencies, and initial discrepancies verified from source. |
| Phase 2 | Complete System Architecture | Pending | Next recommended investigation: request routing, trust boundaries, operator vs public boundaries, and Cloudflare/Render/Neon topology. |
| Phase 3 | Feature-by-Feature Deep Investigation | Pending | — |
| Phase 4 | Backend Engineering Deep Dive | Pending | — |
| Phase 5 | Database Engineering Deep Dive | Pending | — |
| Phase 6 | AI Engineering Deep Dive | Pending | — |
| Phase 7 | Security and Reliability | Pending | — |
| Phase 8 | Testing and Debugging | Pending | — |
| Phase 9 | Deployment and Production Engineering | Pending | — |

## Phase 1 Baseline Questions / Exercises Assigned

1. **System Boundary Diagnostic:** Why does `workers/warmup/src/index.ts` strictly forbid calling `/ready` and allow only `/health`? What concrete infrastructure side effect would calling `/ready` every 6 minutes cause?
2. **Proxy & Trust Boundary Check:** Looking at `functions/api/[[catchall]].ts` and `apps/backend/src/server.ts`, what happens if an attacker discovers the direct Render backend origin URL (`*.onrender.com`) and sends `x-forwarded-client-ip: 1.2.3.4` directly to Render without going through Cloudflare Pages?
3. **Config Discrepancy Inspection:** Compare `apps/backend/.env.example` / root `.env.example` against root `package.json`, and compare `workers/warmup/src/index.ts` comments vs constants.

## Observed Strengths & Weaknesses

- *Baseline established; to be updated based on your answers in Phase 2.*
