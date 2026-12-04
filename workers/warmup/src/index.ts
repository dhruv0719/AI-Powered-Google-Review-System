/**
 * Cloudflare Scheduled Warm-Up Worker (Source Preparation Only)
 *
 * PURPOSE:
 * Periodically pings the Render backend's liveness endpoint (`GET /health`)
 * to prevent the free instance from spinning down during store operating hours.
 *
 * CRITICAL ARCHITECTURAL CONSTRAINTS:
 * 1. Target Endpoint: MUST call `GET /health` ONLY. NEVER call `/ready`.
 *    `/health` tests process liveness without touching Neon PostgreSQL.
 *    `/ready` executes a database query, which would wake or keep Neon active unnecessarily.
 * 2. Operating Hours (India Standard Time - UTC+5:30):
 *    - Pre-warm window starts: 9:54 AM IST (04:24 UTC) to have Render fully warm by 10:00 AM shop opening.
 *    - Operating window closes: 9:00 PM IST (15:30 UTC) when physical client locations close.
 *    - UTC Minute Boundaries: 04:24 UTC (264 mins) through 15:30 UTC (930 mins).
 * 3. Cron Schedule: `* /6 4-15 * * *` fires every 6 minutes between 04:00 and 15:59 UTC.
 *    - Triggers at 04:00, 04:06, 04:12, 04:18 (< 04:24 UTC) are safely SKIPPED.
 *    - Triggers from 04:24 UTC through 15:30 UTC SEND PINGS (112 pings/day).
 *    - Triggers at 15:36, 15:42, 15:48, 15:54 (> 15:30 UTC) are safely SKIPPED.
 *    - Off-hours (16:00 to 03:59 UTC) are NOT scheduled, consuming 0 Worker invocations.
 * 4. Safety & Failure Handling:
 *    - Cold-start timeout: 85 seconds (carefully bounded up to 90s, safely under Cloudflare Worker's 100s ceiling).
 *    - Bounded retry: at most 1 retry on transient failures (502, 503, 504, or network drops) if the first attempt did not time out.
 *    - Handles transient network drops gracefully without unhandled promise rejections.
 *    - Logs elapsed time, HTTP status, and timeout state for observability.
 *    - NEVER exposes API keys, database credentials, or proxy secrets.
 *    - Completely isolated from Cloudflare Pages `_routes.json`.
 */

export interface Env {
  BACKEND_HEALTH_URL?: string;
}

export interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

/**
 * 09:54 AM IST = 04:24 UTC (pre-warm)
 * 10:00 PM IST = 16:30 UTC (business closing)
 */
export const WARMUP_START_UTC_MINUTES = 264; // 04:24 UTC
export const WARMUP_END_UTC_MINUTES = 990;   // 16:30 UTC

/** Default timeout covering Render Free cold-start spin-up (50-75s) within Cloudflare 100s limits */
export const DEFAULT_WARMUP_TIMEOUT_MS = 85_000;
/** Pause before at most one retry on transient failure */
export const DEFAULT_RETRY_DELAY_MS = 5_000;

export interface PingHealthOptions {
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface PingResult {
  status: number | 'error';
  ok: boolean;
  message: string;
  elapsedMs: number;
  timedOut: boolean;
  attempts: number;
}

/**
 * Checks whether the timestamp falls within the IST pre-warm
 * and business operating window:
 * 04:24 UTC (09:54 AM IST) through 16:30 UTC (10:00 PM IST).
 */
export function isWithinWarmupWindow(date: Date): boolean {
  const currentUtcMinutes =
    date.getUTCHours() * 60 + date.getUTCMinutes();

  return (
    currentUtcMinutes >= WARMUP_START_UTC_MINUTES &&
    currentUtcMinutes <= WARMUP_END_UTC_MINUTES
  );
}

/**
 * Checks whether an HTTP status code or error is transient and candidate for bounded retry.
 */
export function isTransientHealthFailure(status: number | 'error'): boolean {
  if (status === 'error') return true;
  return status === 502 || status === 503 || status === 504;
}

/**
 * Executes a single ping attempt against the URL.
 */
async function executeSinglePing(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<{ status: number | 'error'; ok: boolean; message: string; elapsedMs: number; timedOut: boolean }> {
  const startTime = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Cloudflare-Warmup-Worker/1.0',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    clearTimeout(timeout);
    const elapsedMs = Date.now() - startTime;
    console.log(
      `[WarmupWorker] Response received: HTTP ${response.status} in ${elapsedMs}ms (timedOut: false)`
    );

    return {
      status: response.status,
      ok: response.ok,
      message: `Ping completed with HTTP ${response.status} in ${elapsedMs}ms`,
      elapsedMs,
      timedOut: false,
    };
  } catch (err: unknown) {
    clearTimeout(timeout);
    const elapsedMs = Date.now() - startTime;
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[WarmupWorker] Request failed in ${elapsedMs}ms (timedOut: ${timedOut}): ${errorMsg}`
    );

    return {
      status: 'error',
      ok: false,
      message: timedOut
        ? `Ping timed out after ${timeoutMs}ms (${elapsedMs}ms elapsed)`
        : `Ping failed: ${errorMsg}`,
      elapsedMs,
      timedOut,
    };
  }
}

/**
 * Executes health ping against the configured backend URL with bounded cold-start timeout (default 85s)
 * and at most one bounded retry on transient failures (502, 503, 504, or network error).
 */
export async function pingBackendHealth(
  url: string,
  fetchFn: typeof fetch = fetch,
  options?: PingHealthOptions
): Promise<PingResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WARMUP_TIMEOUT_MS;
  const maxRetries = options?.maxRetries ?? 1;
  const retryDelayMs = options?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const sleep = options?.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  // Validate that the URL points to /health and NEVER /ready
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' ||
      parsed.pathname !== '/health'
    ) {
      console.error('[WarmupWorker] REJECTED: Only HTTPS /health is permitted; /ready or other paths are prohibited.');
      return {
        status: 'error',
        ok: false,
        message: 'Calling non-health or non-HTTPS endpoints is prohibited. Only HTTPS /health is permitted',
        elapsedMs: 0,
        timedOut: false,
        attempts: 0,
      };
    }
  } catch {
    console.error('[WarmupWorker] Invalid BACKEND_HEALTH_URL:', url);
    return {
      status: 'error',
      ok: false,
      message: 'Invalid URL',
      elapsedMs: 0,
      timedOut: false,
      attempts: 0,
    };
  }

  // Attempt 1
  let result = await executeSinglePing(url, fetchFn, timeoutMs);
  let totalElapsedMs = result.elapsedMs;

  // Check if at most one bounded retry is justified:
  // Must be transient failure (502, 503, 504, or network error), NOT a timeout (which already consumed ~85s),
  // and retries permitted.
  if (!result.ok && isTransientHealthFailure(result.status) && !result.timedOut && maxRetries > 0) {
    console.log(
      `[WarmupWorker] Transient failure on attempt 1 (status: ${result.status}, elapsed: ${result.elapsedMs}ms). Waiting ${retryDelayMs}ms before 1 bounded retry...`
    );
    await sleep(retryDelayMs);
    totalElapsedMs += retryDelayMs;

    const retryResult = await executeSinglePing(url, fetchFn, timeoutMs);
    totalElapsedMs += retryResult.elapsedMs;

    return {
      status: retryResult.status,
      ok: retryResult.ok,
      message: retryResult.message,
      elapsedMs: totalElapsedMs,
      timedOut: retryResult.timedOut,
      attempts: 2,
    };
  }

  return {
    status: result.status,
    ok: result.ok,
    message: result.message,
    elapsedMs: totalElapsedMs,
    timedOut: result.timedOut,
    attempts: 1,
  };
}

export default {
  async scheduled(event: ScheduledEvent, env: Env, ctx: { waitUntil: (p: Promise<any>) => void }): Promise<void> {
    const eventDate = new Date(event.scheduledTime || Date.now());

    if (!isWithinWarmupWindow(eventDate)) {
      console.log(
        `[WarmupWorker] Outside operating window (${eventDate.toISOString()}). Skipping ping.`
      );
      return;
    }

    const healthUrl = env.BACKEND_HEALTH_URL;
    if (!healthUrl) {
      console.error('[WarmupWorker] BACKEND_HEALTH_URL environment variable is not configured.');
      return;
    }

    ctx.waitUntil(
      (async () => {
        const result = await pingBackendHealth(healthUrl);
        console.log(
          `[WarmupWorker] Completed: ${result.message} (status: ${result.status}, elapsed: ${result.elapsedMs}ms, timedOut: ${result.timedOut}, attempts: ${result.attempts})`
        );
      })()
    );
  },
};
