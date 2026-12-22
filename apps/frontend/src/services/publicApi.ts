import {
  PublicQRResolutionDTO,
  PublicSessionResponseDTO,
  CreatePrivateFeedbackInput,
  DraftGenerationRequestInput,
  DraftGenerationResponseDTO,
} from '@review-system/shared';

const API_BASE = '/api/v1';

export class PublicApiError extends Error {
  statusCode?: number;
  code?: string;
  details?: unknown;
  retryAfterSeconds?: number;

  constructor(
    message: string,
    statusCode?: number,
    code?: string,
    details?: unknown,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'PublicApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function parseRetryAfterSeconds(
  errorPayload: unknown,
  retryAfterHeader?: string | null
): number | undefined {
  const payloadSeconds =
    errorPayload && typeof errorPayload === 'object'
      ? (errorPayload as { retryAfterSeconds?: unknown }).retryAfterSeconds
      : undefined;

  for (const candidate of [payloadSeconds, retryAfterHeader]) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const parsed =
      typeof candidate === 'number'
        ? candidate
        : typeof candidate === 'string'
          ? Number(candidate.trim())
          : Number.NaN;
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }
  return undefined;
}

export interface ColdStartProgress {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  isColdStart: boolean;
}

export interface ResolveCampaignOptions {
  signal?: AbortSignal;
  retryDelays?: number[];
  onProgress?: (info: ColdStartProgress) => void;
}

/**
 * Exponential backoff schedule with capped maximum delay covering Render Free cold-start spin-up (~60-90s).
 * Total retry delay budget: 3s + 6s + 12s + 18s + 22s + 24s + 25s = 110 seconds across 8 total attempts.
 */
export const DEFAULT_COLD_START_DELAYS = [3000, 6000, 12000, 18000, 22000, 24000, 25000];

export interface CreateSessionOptions {
  signal?: AbortSignal;
  retryDelays?: number[];
}

export const DEFAULT_SESSION_RETRY_DELAYS = [1000, 2000, 4000];

/**
 * Determines whether an error is a transient upstream network or gateway failure
 * (502 Bad Gateway, 503 Service Unavailable, 504 Gateway Timeout, or network drop)
 * indicative of a backend cold start.
 * Explicitly excludes client/validation errors (400, 403, 404, 429).
 */
export function isTransientColdStartError(err: unknown): boolean {
  if (err instanceof PublicApiError) {
    return err.statusCode === 502 || err.statusCode === 503 || err.statusCode === 504;
  }
  if (err instanceof TypeError) {
    return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes('networkerror') || msg.includes('failed to fetch') || msg.includes('load failed');
  }
  return false;
}

async function publicRequest<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const hasBody = options.body !== undefined && options.body !== null;
  const headers: Record<string, string> = {
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string>),
  };

  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers,
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const errorMsg = data?.error?.message || `Request failed with status ${res.status}`;
    const retryAfterHeader =
      typeof res.headers?.get === 'function' ? res.headers.get('Retry-After') : null;
    const retryAfterSeconds = parseRetryAfterSeconds(data?.error, retryAfterHeader);
    throw new PublicApiError(
      errorMsg,
      res.status,
      data?.error?.code,
      data?.error?.details,
      retryAfterSeconds
    );
  }

  return data as T;
}

async function resolvePublicCampaignWithRetry(
  code: string,
  options?: ResolveCampaignOptions
): Promise<PublicQRResolutionDTO> {
  const delays = options?.retryDelays ?? DEFAULT_COLD_START_DELAYS;
  const maxAttempts = delays.length + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options?.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    try {
      const result = await publicRequest<PublicQRResolutionDTO>(
        `/public/qr/${encodeURIComponent(code)}`,
        { signal: options?.signal }
      );
      return result;
    } catch (err: unknown) {
      if (options?.signal?.aborted) {
        throw err;
      }

      const isColdStart = isTransientColdStartError(err);
      const hasMoreAttempts = attempt < maxAttempts;

      if (!isColdStart || !hasMoreAttempts) {
        throw err;
      }

      const baseDelay = delays[attempt - 1] ?? 5000;
      // Add ±10% jitter to prevent synchronized retry waves
      const jitter = Math.floor((Math.random() * 0.2 - 0.1) * baseDelay);
      const delayMs = Math.max(100, baseDelay + jitter);

      if (options?.onProgress) {
        options.onProgress({
          attempt: attempt + 1,
          maxAttempts,
          delayMs,
          isColdStart: true,
        });
      }

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(resolve, delayMs);
        if (options?.signal) {
          const abortHandler = () => {
            clearTimeout(timeout);
            options.signal?.removeEventListener('abort', abortHandler);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          options.signal.addEventListener('abort', abortHandler, { once: true });
        }
      });
    }
  }

  throw new PublicApiError('Review service is currently unavailable. Please try again.', 503);
}

async function createPublicSessionWithRetry(
  code: string,
  options?: CreateSessionOptions
): Promise<PublicSessionResponseDTO> {
  const delays = options?.retryDelays ?? DEFAULT_SESSION_RETRY_DELAYS;
  const maxAttempts = delays.length + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options?.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    try {
      const result = await publicRequest<PublicSessionResponseDTO>(
        `/public/qr/${encodeURIComponent(code)}/sessions`,
        {
          method: 'POST',
          signal: options?.signal,
        }
      );
      return result;
    } catch (err: unknown) {
      if (options?.signal?.aborted) {
        throw err;
      }

      const isColdStart = isTransientColdStartError(err);
      const hasMoreAttempts = attempt < maxAttempts;

      if (!isColdStart || !hasMoreAttempts) {
        throw err;
      }

      const baseDelay = delays[attempt - 1] ?? 1000;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(resolve, baseDelay);
        if (options?.signal) {
          const abortHandler = () => {
            clearTimeout(timeout);
            options.signal?.removeEventListener('abort', abortHandler);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          options.signal.addEventListener('abort', abortHandler, { once: true });
        }
      });
    }
  }

  throw new PublicApiError('Review session service is currently unavailable. Please try again.', 503);
}

export const publicApi = {
  resolvePublicCampaign: (
    code: string,
    options?: ResolveCampaignOptions
  ): Promise<PublicQRResolutionDTO> =>
    resolvePublicCampaignWithRetry(code, options),

  createPublicSession: (
    code: string,
    options?: CreateSessionOptions
  ): Promise<PublicSessionResponseDTO> =>
    createPublicSessionWithRetry(code, options),

  submitPublicFeedback: (
    code: string,
    data: CreatePrivateFeedbackInput
  ): Promise<{ success: boolean; feedbackId: string; message: string }> =>
    publicRequest<{ success: boolean; feedbackId: string; message: string }>(
      `/public/qr/${encodeURIComponent(code)}/feedback`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    ),

  generateAiDraft: (
    code: string,
    data: DraftGenerationRequestInput
  ): Promise<DraftGenerationResponseDTO> =>
    publicRequest<DraftGenerationResponseDTO>(
      `/public/qr/${encodeURIComponent(code)}/generate-draft`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    ),
};
