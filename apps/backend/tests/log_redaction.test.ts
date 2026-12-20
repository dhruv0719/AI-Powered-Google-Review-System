import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { buildServer } from '../src/server.js';

describe('Log Redaction Integration Tests', () => {
  it('should redact sensitive PII (feedback, contact, password, cookie) from logs', async () => {
    let loggedData = '';

    const server = Fastify({
      logger: {
        level: 'info',
        stream: {
          write: (msg: string) => {
            loggedData += msg;
          },
        },
        redact: {
          paths: [
            'req.body.password',
            'req.body.feedback',
            'req.body.feedbackText',
            'req.body.customerContact',
            'req.body.feedback_text',
            'req.body.customer_contact',
            'req.headers.cookie',
            'body.password',
            'body.feedback',
            'body.feedbackText',
            'body.customerContact',
            'body.feedback_text',
            'body.customer_contact',
            'headers.cookie',
            'res.body.draft',
          ],
          censor: '[REDACTED]',
        },
      },
    });

    server.post('/test-log', async (req, reply) => {
      req.log.info({ body: req.body }, 'Processing feedback submission');
      return reply.send({ ok: true });
    });

    await server.ready();

    const secretPassword = 'SUPER_SECRET_PASSWORD_123';
    const secretFeedback = 'VERY_SENSITIVE_CUSTOMER_FEEDBACK';
    const secretContact = 'confidential_user@example.com';

    await server.inject({
      method: 'POST',
      url: '/test-log',
      headers: {
        cookie: 'customer_session=secret_token_12345',
      },
      payload: {
        password: secretPassword,
        feedbackText: secretFeedback,
        customerContact: secretContact,
      },
    });

    await server.close();

    // Verify raw secret values are NEVER present in logged output
    expect(loggedData).not.toContain(secretPassword);
    expect(loggedData).not.toContain(secretFeedback);
    expect(loggedData).not.toContain(secretContact);
    expect(loggedData).not.toContain('secret_token_12345');

    // Verify censor token is present
    expect(loggedData).toContain('[REDACTED]');
  });

  it('uses the real app logger serializers/redaction to prevent rawPayload, message, and stack leaks', async () => {
    const marker = 'AUD01_LOG_MARKER_7f3c2b9a_DO_NOT_LOG';
    const logs: string[] = [];
    const stream = {
      write: (msg: string) => {
        logs.push(msg);
      },
    };

    const server = buildServer({ logger: { level: 'info', stream } });
    await server.ready();

    const legacyError = new Error(`RAW_SECRET_MESSAGE_${marker}`);
    legacyError.name = 'LegacyProviderError';
    Object.assign(legacyError, {
      code: 'LEGACY_PROVIDER_CODE',
      providerName: 'legacy-provider',
      reasonCode: 'RAW_PROVIDER_FAILURE',
      rawPayload: {
        pii: marker,
        nested: { customer: marker },
      },
    });

    const log = server.log as unknown as {
      error: (obj: unknown, msg?: string) => void;
    };

    log.error({ err: legacyError }, 'legacy err key');
    log.error({ error: legacyError }, 'legacy error key');
    log.error(legacyError, 'legacy direct error');
    log.error({ rawPayload: { pii: marker } }, 'top-level rawPayload');
    log.error({ nested: { rawPayload: { pii: marker } } }, 'nested rawPayload');
    log.error({ a: { b: { rawPayload: { pii: marker } } } }, 'deep rawPayload');
    log.error(
      { rawPayload: { pii: marker }, err: { rawPayload: { pii: marker } } },
      'combined rawPayload'
    );

    await server.close();

    const loggedData = logs.join('\n');
    expect(loggedData).not.toContain(marker);
    expect(loggedData).not.toContain('RAW_SECRET_MESSAGE');

    // Structured safe metadata is preserved.
    expect(loggedData).toContain('LegacyProviderError');
    expect(loggedData).toContain('LEGACY_PROVIDER_CODE');
    expect(loggedData).toContain('legacy-provider');
    expect(loggedData).toContain('RAW_PROVIDER_FAILURE');

    // Redaction censor is used for rawPayload fields.
    expect(loggedData).toContain('[REDACTED]');
  });
});
