import { FastifyRequest, FastifyReply } from 'fastify';
import { getEnv } from '../config/env.js';
import { ErrorCodes } from '@review-system/shared';

/**
 * Validates Origin or Referer header for authenticated cookie-session requests (or login CSRF).
 * - When `requireHeader` is true (default), rejects requests missing BOTH Origin and Referer with 403.
 * - Matches against PUBLIC_WEB_URL, ALLOWED_ORIGINS, or exact same host+scheme.
 */
export function verifyAuthenticatedOrigin(
  request: FastifyRequest,
  reply: FastifyReply,
  options?: { requireHeader?: boolean }
): boolean {
  const origin = request.headers.origin;
  const referer = request.headers.referer;
  const requireHeader = options?.requireHeader ?? true;

  let originHeader: string;
  if (origin) {
    originHeader = Array.isArray(origin) ? origin[0] : origin;
  } else if (referer) {
    originHeader = Array.isArray(referer) ? referer[0] : referer;
  } else {
    if (!requireHeader) {
      return true;
    }
    reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: 'Origin or Referer header required for state-changing requests',
      },
    });
    return false;
  }

  try {
    const originUrl = new URL(originHeader);
    const requestOrigin = originUrl.origin;
    const env = getEnv();

    const trustedOrigins = new Set<string>();
    if (env.PUBLIC_WEB_URL) {
      try {
        trustedOrigins.add(new URL(env.PUBLIC_WEB_URL).origin);
      } catch {
        trustedOrigins.add(env.PUBLIC_WEB_URL);
      }
    }

    if (env.ALLOWED_ORIGINS) {
      for (const rawOrigin of env.ALLOWED_ORIGINS.split(',')) {
        const trimmed = rawOrigin.trim();
        if (trimmed) {
          try {
            trustedOrigins.add(new URL(trimmed).origin);
          } catch {
            trustedOrigins.add(trimmed);
          }
        }
      }
    }

    const host = request.headers.host;
    let isDirectHostMatch = false;
    let hasHostMismatch = false;
    let hasSchemeMismatch = false;

    if (host) {
      const normalizedOriginHost = originUrl.host.replace(/:(80|443)$/, '');
      const normalizedTargetHost = host.replace(/:(80|443)$/, '');
      const isSameHost = normalizedOriginHost === normalizedTargetHost;
      const isSameScheme = request.protocol ? originUrl.protocol === `${request.protocol}:` : true;
      if (isSameHost && isSameScheme) {
        isDirectHostMatch = true;
      } else if (!isSameHost) {
        hasHostMismatch = true;
      } else if (!isSameScheme) {
        hasSchemeMismatch = true;
      }
    }

    if (!isDirectHostMatch && !trustedOrigins.has(requestOrigin)) {
      let message = 'Cross-Site Request Forgery blocked: untrusted origin';
      if (hasHostMismatch) {
        message = 'Cross-Site Request Forgery blocked: host mismatch';
      } else if (hasSchemeMismatch) {
        message = 'Cross-Site Request Forgery blocked: scheme mismatch';
      }

      reply.status(403).send({
        error: {
          code: ErrorCodes.FORBIDDEN,
          message,
        },
      });
      return false;
    }

    return true;
  } catch {
    reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: 'Invalid origin or referer header',
      },
    });
    return false;
  }
}

/**
 * Validates Origin or Referer header for state-changing public endpoints.
 * - Rejects requests where BOTH Origin and Referer are absent with 403.
 * - Matches against the canonical PUBLIC_WEB_URL origin.
 * - In non-production (test/dev), also accepts localhost origin variations.
 */
export function validatePublicOrigin(request: FastifyRequest, reply: FastifyReply): boolean {
  const env = getEnv();
  const origin = request.headers.origin;
  const referer = request.headers.referer;

  let targetUrl: string;

  if (origin) {
    // If Origin is present, validate Origin strictly. Referer must NEVER override a mismatched Origin.
    targetUrl = Array.isArray(origin) ? origin[0] : origin;
  } else if (referer) {
    // Only use Referer when Origin is absent
    targetUrl = Array.isArray(referer) ? referer[0] : referer;
  } else {
    // Both are absent
    reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: 'Origin or Referer header required for state-changing public requests',
      },
    });
    return false;
  }

  try {
    const requestOrigin = new URL(targetUrl).origin;
    const canonicalOrigin = new URL(env.PUBLIC_WEB_URL).origin;

    if (requestOrigin === canonicalOrigin) {
      return true;
    }

    // In non-production, permit localhost/127.0.0.1 origins
    if (env.NODE_ENV !== 'production') {
      const parsedReq = new URL(requestOrigin);
      const parsedCanonical = new URL(canonicalOrigin);
      const isLocalHost = (host: string) => host === 'localhost' || host === '127.0.0.1';

      if (isLocalHost(parsedReq.hostname) && isLocalHost(parsedCanonical.hostname)) {
        return true;
      }
    }

    reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: origin ? 'Untrusted Origin header' : 'Untrusted Referer header',
      },
    });
    return false;
  } catch {
    reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: 'Invalid Origin or Referer header',
      },
    });
    return false;
  }
}
