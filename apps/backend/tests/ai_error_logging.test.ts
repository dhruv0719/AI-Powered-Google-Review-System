import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { createTestApp, seedTenantWithAdminAccess } from './setup.js';
import {
  CustomerSessionConstants,
  ErrorCodes,
} from '@review-system/shared';
import { locations, services, qrCampaigns } from '../src/drizzle/schema.js';
import { resetEnv } from '../src/config/env.js';
import { AiOrchestrator } from '../src/ai/ai_orchestrator.js';
import { AiBudgetGuard } from '../src/ai/budget_guard.js';
import { GroqAiProvider } from '../src/ai/adapters/groq_provider.js';
import {
  AiGenerationOptions,
  AiGenerationResult,
  AiProviderTimeoutError,
} from '../src/ai/types.js';

class SwitchableProvider {
  public readonly providerName = 'groq';
  public handler!: (options: AiGenerationOptions) => Promise<AiGenerationResult>;

  public async generateDraft(options: AiGenerationOptions): Promise<AiGenerationResult> {
    return this.handler(options);
  }
}

function createMockResponse(body: unknown, status = 200, ok = true): Response {
  return {
    status,
    ok,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as unknown as Response;
}

function parseLogLines(logs: string[]): Array<Record<string, any>> {
  return logs
    .join('')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, any>;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is Record<string, any> => entry !== null);
}

describe('AUD-01 safe AI/provider error logging', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  let app: FastifyInstance;
  let db: any;
  let logs: string[];
  let provider: SwitchableProvider;
  let fixture: {
    campaignCode: string;
    serviceId: string;
    sessionCookie: string;
  };

  beforeEach(async () => {
    process.env.ENABLE_AI_ASSISTANT = 'true';
    process.env.NODE_ENV = 'test';
    resetEnv();

    logs = [];
    provider = new SwitchableProvider();

    const testSetup = await createTestApp({
      logger: {
        level: 'info',
        stream: {
          write: (msg: string) => {
            logs.push(msg);
          },
        },
      },
      aiOrchestrator: new AiOrchestrator(
        provider,
        new AiBudgetGuard({
          maxRequestsPerMinute: 1000,
          maxTokensPerMinute: 10_000_000,
          maxRequestsPerDay: 10_000,
          maxTokensPerDay: 100_000_000,
        })
      ),
    });
    app = testSetup.app;
    db = testSetup.db;

    const seeded = await seedTenantWithAdminAccess(app, db, {
      email: `audit_log_${crypto.randomUUID().slice(0, 8)}@test.com`,
      businessName: 'Logging Safety Motors',
    });

    const [location] = await db
      .insert(locations)
      .values({
        tenantId: seeded.tenantId,
        name: 'Main Branch',
        address: '1 Test Street',
        googleReviewUrl: 'https://g.page/r/logging-safety/review',
        isActive: true,
        isPrimary: true,
      })
      .returning();

    const [service] = await db
      .insert(services)
      .values({
        tenantId: seeded.tenantId,
        locationId: location.id,
        name: 'Seat Cover Installation',
        isActive: true,
      })
      .returning();

    const [campaign] = await db
      .insert(qrCampaigns)
      .values({
        tenantId: seeded.tenantId,
        locationId: location.id,
        name: 'Logging Safety QR',
        code: `q_${crypto.randomBytes(16).toString('base64url')}`,
        status: 'active',
      })
      .returning();

    const sessionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${campaign.code}/sessions`,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(sessionRes.statusCode).toBe(201);

    const sessionCookie = sessionRes.cookies.find(
      (cookie) => cookie.name === CustomerSessionConstants.COOKIE_NAME
    )!.value;

    fixture = {
      campaignCode: campaign.code,
      serviceId: service.id,
      sessionCookie,
    };
  });

  afterEach(async () => {
    await app.close();
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
    resetEnv();
    vi.restoreAllMocks();
  });

  async function generateDraft() {
    return app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${fixture.campaignCode}/generate-draft`,
      headers: { origin: 'http://localhost:5173' },
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: fixture.sessionCookie },
      payload: {
        clientDraftId: crypto.randomUUID(),
        feedback: 'The seat covers were fitted neatly and look great.',
        rating: 5,
        serviceIds: [fixture.serviceId],
      },
    });
  }

  it('never logs malformed Groq output containing PII markers and preserves safe metadata', async () => {
    const marker = 'AUD01_GROQ_PII_MARKER_7c1e9a3b_SHOULD_NEVER_BE_LOGGED';
    const groqProvider = new GroqAiProvider({ apiKey: 'gsk_test_aud01_key' });

    globalThis.fetch = vi.fn().mockResolvedValue(
      createMockResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: `{"status":"generated","draft":"${marker}`,
            },
          },
        ],
      })
    );

    provider.handler = (options) => groqProvider.generateDraft(options);

    const res = await generateDraft();
    expect(res.statusCode).toBe(500);
    const body = res.json();
    expect(body.error.code).toBe(ErrorCodes.INTERNAL_ERROR);
    expect(body.error.requestId).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain(marker);
    expect(JSON.stringify(body)).not.toContain('rawPayload');

    const rawLogs = logs.join('\n');
    expect(rawLogs).not.toContain(marker);
    expect(rawLogs).not.toContain('rawPayload');

    const records = parseLogLines(logs);
    const errorLog = records.find((entry) => entry.msg === 'AI draft generation failed unexpectedly');
    expect(errorLog).toBeDefined();
    expect(errorLog).toMatchObject({
      requestId: body.error.requestId,
      errorName: 'AiMalformedResponseError',
      errorCode: 'MALFORMED_PROVIDER_OUTPUT',
      providerName: 'groq',
      reasonCode: 'INVALID_JSON_CONTENT',
    });
    expect(errorLog).not.toHaveProperty('rawPayload');
  });

  it('logs expected provider failures and timeouts with safe structured metadata only', async () => {
    const marker = 'AUD01_PROVIDER_FAILURE_MARKER_4d8e2f6a';
    const groqProvider = new GroqAiProvider({ apiKey: 'gsk_test_aud01_key' });

    globalThis.fetch = vi.fn().mockResolvedValue(
      createMockResponse({ error: { message: marker } }, 503, false)
    );
    provider.handler = (options) => groqProvider.generateDraft(options);

    const unavailableRes = await generateDraft();
    expect(unavailableRes.statusCode).toBe(502);
    expect(unavailableRes.json().error.code).toBe(ErrorCodes.AI_PROVIDER_UNAVAILABLE);
    expect(JSON.stringify(unavailableRes.json())).not.toContain(marker);

    let records = parseLogLines(logs);
    const unavailableLog = records.find((entry) => entry.msg === 'AI provider unavailable');
    expect(unavailableLog).toBeDefined();
    expect(unavailableLog).toMatchObject({
      errorName: 'AiProviderUnavailableError',
      errorCode: 'AI_PROVIDER_UNAVAILABLE',
      providerName: 'groq',
      reasonCode: 'UPSTREAM_5XX',
    });
    expect(typeof unavailableLog!.requestId).toBe('string');
    expect(unavailableLog!.requestId.length).toBeGreaterThan(0);
    expect(logs.join('')).not.toContain(marker);

    provider.handler = async () => {
      const timeoutError = new AiProviderTimeoutError(`Timed out with ${marker}`, {
        providerName: 'groq',
        reasonCode: 'PROVIDER_TIMEOUT',
      });
      (timeoutError as any).rawPayload = { pii: marker };
      throw timeoutError;
    };

    const timeoutRes = await generateDraft();
    expect(timeoutRes.statusCode).toBe(504);
    expect(timeoutRes.json().error.code).toBe(ErrorCodes.AI_PROVIDER_UNAVAILABLE);
    expect(JSON.stringify(timeoutRes.json())).not.toContain(marker);

    records = parseLogLines(logs);
    const timeoutLogs = records.filter((entry) => entry.msg === 'AI provider timed out');
    const timeoutLog = timeoutLogs[timeoutLogs.length - 1];
    expect(timeoutLog).toBeDefined();
    expect(timeoutLog).toMatchObject({
      errorName: 'AiProviderTimeoutError',
      errorCode: 'AI_PROVIDER_TIMEOUT',
      providerName: 'groq',
      reasonCode: 'PROVIDER_TIMEOUT',
    });
    expect(typeof timeoutLog!.requestId).toBe('string');
    expect(timeoutLog!.requestId.length).toBeGreaterThan(0);
    expect(logs.join('')).not.toContain(marker);
  });

  it('sanitizes unexpected provider/DB-like errors without exposing raw payloads or internals', async () => {
    const marker = 'AUD01_UNEXPECTED_ERROR_MARKER_9b2d5c7e';
    provider.handler = async () => {
      const unexpectedError = new Error(`Database write failed: ${marker}`) as Error & {
        code?: string;
        rawPayload?: unknown;
      };
      unexpectedError.code = 'DB_WRITE_FAILED';
      unexpectedError.rawPayload = { row: { customer: marker } };
      throw unexpectedError;
    };

    const res = await generateDraft();
    expect(res.statusCode).toBe(500);
    const body = res.json();
    expect(body.error.code).toBe(ErrorCodes.INTERNAL_ERROR);
    expect(body.error.requestId).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain(marker);
    expect(JSON.stringify(body)).not.toContain('DB_WRITE_FAILED');
    expect(JSON.stringify(body)).not.toContain('rawPayload');
    expect(JSON.stringify(body)).not.toContain('Database write failed');

    const rawLogs = logs.join('\n');
    expect(rawLogs).not.toContain(marker);
    expect(rawLogs).not.toContain('Database write failed');

    const records = parseLogLines(logs);
    const errorLog = records.find((entry) => entry.msg === 'AI draft generation failed unexpectedly');
    expect(errorLog).toBeDefined();
    expect(errorLog).toMatchObject({
      requestId: body.error.requestId,
      errorName: 'Error',
      errorCode: 'DB_WRITE_FAILED',
      providerName: 'groq',
      reasonCode: 'UNEXPECTED_ERROR',
    });
    expect(errorLog).not.toHaveProperty('rawPayload');
  });
});
