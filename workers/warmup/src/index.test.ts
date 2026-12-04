
import { describe, it, expect, vi } from 'vitest';
import worker, { isWithinWarmupWindow, pingBackendHealth } from './index.js';

describe('Cloudflare Warm-Up Worker Unit Tests', () => {
  describe('isWithinWarmupWindow (IST Business Hours Scheduling)', () => {
    it('skips before pre-warm start at 09:54 AM IST', () => {
      expect(isWithinWarmupWindow(new Date('2026-12-04T04:00:00Z'))).toBe(false);
      expect(isWithinWarmupWindow(new Date('2026-12-04T04:18:00Z'))).toBe(false);
      expect(isWithinWarmupWindow(new Date('2026-12-04T04:23:00Z'))).toBe(false);
    });

    it('starts pre-warming at 09:54 AM IST', () => {
      expect(isWithinWarmupWindow(new Date('2026-12-04T04:24:00Z'))).toBe(true);
      expect(isWithinWarmupWindow(new Date('2026-12-04T04:30:00Z'))).toBe(true);
    });

    it('remains active throughout business hours', () => {
      expect(isWithinWarmupWindow(new Date('2026-12-04T08:00:00Z'))).toBe(true);
      expect(isWithinWarmupWindow(new Date('2026-12-04T12:00:00Z'))).toBe(true);
      expect(isWithinWarmupWindow(new Date('2026-12-04T16:24:00Z'))).toBe(true);
    });

    it('allows the final ping at 10:00 PM IST', () => {
      expect(isWithinWarmupWindow(new Date('2026-12-04T16:30:00Z'))).toBe(true);
    });

    it('skips after 10:00 PM IST', () => {
      expect(isWithinWarmupWindow(new Date('2026-12-04T16:36:00Z'))).toBe(false);
      expect(isWithinWarmupWindow(new Date('2026-12-04T16:54:00Z'))).toBe(false);
      expect(isWithinWarmupWindow(new Date('2026-12-04T17:00:00Z'))).toBe(false);
      expect(isWithinWarmupWindow(new Date('2026-12-04T20:00:00Z'))).toBe(false);
    });
  });

  describe('pingBackendHealth', () => {
    it('5. should successfully ping /health', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
      });

      const res = await pingBackendHealth(
        'https://backend.onrender.com/health',
        mockFetch as any
      );

      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://backend.onrender.com/health',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'User-Agent': 'Cloudflare-Warmup-Worker/1.0',
          }),
        })
      );
    });

    it('6. strictly rejects any ping attempt to /ready', async () => {
      const mockFetch = vi.fn();

      const res = await pingBackendHealth(
        'https://backend.onrender.com/ready',
        mockFetch as any
      );

      expect(res.ok).toBe(false);
      expect(res.message).toContain('prohibited');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('7. safely handles network errors without crashing', async () => {
      const mockFetch = vi.fn().mockRejectedValue(
        new Error('Render connection timeout')
      );

      const res = await pingBackendHealth(
        'https://backend.onrender.com/health',
        mockFetch as any,
        { retryDelayMs: 0 }
      );

      expect(res.ok).toBe(false);
      expect(res.status).toBe('error');
      expect(res.message).toContain('Render connection timeout');
      expect(res.attempts).toBe(2);
    });

    it('8. retries once on transient 502 and succeeds on retry', async () => {
      let callCount = 0;

      const mockFetch = vi.fn().mockImplementation(async () => {
        callCount++;

        if (callCount === 1) {
          return { status: 502, ok: false };
        }

        return { status: 200, ok: true };
      });

      const res = await pingBackendHealth(
        'https://backend.onrender.com/health',
        mockFetch as any,
        { retryDelayMs: 0 }
      );

      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect(res.attempts).toBe(2);
      expect(callCount).toBe(2);
    });

    it('9. retries once on transient 503 and fails safely if retry fails', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        status: 503,
        ok: false,
      });

      const res = await pingBackendHealth(
        'https://backend.onrender.com/health',
        mockFetch as any,
        { retryDelayMs: 0 }
      );

      expect(res.ok).toBe(false);
      expect(res.status).toBe(503);
      expect(res.attempts).toBe(2);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('10. does not retry non-transient status codes', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        status: 403,
        ok: false,
      });

      const res = await pingBackendHealth(
        'https://backend.onrender.com/health',
        mockFetch as any,
        { retryDelayMs: 0 }
      );

      expect(res.ok).toBe(false);
      expect(res.status).toBe(403);
      expect(res.attempts).toBe(1);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('11. handles timeout and does not retry after timeout', async () => {
      const mockFetch = vi.fn().mockImplementation((_url, init) => {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        });
      });

      const res = await pingBackendHealth(
        'https://backend.onrender.com/health',
        mockFetch as any,
        {
          timeoutMs: 50,
          retryDelayMs: 0,
        }
      );

      expect(res.ok).toBe(false);
      expect(res.status).toBe('error');
      expect(res.timedOut).toBe(true);
      expect(res.message).toContain('timed out');
      expect(res.attempts).toBe(1);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('12. supports requests completing within extended timeout', async () => {
      const mockFetch = vi.fn().mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { status: 200, ok: true };
      });

      const res = await pingBackendHealth(
        'https://backend.onrender.com/health',
        mockFetch as any,
        {
          timeoutMs: 200,
          retryDelayMs: 0,
        }
      );

      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect(res.timedOut).toBe(false);
      expect(res.elapsedMs).toBeGreaterThanOrEqual(40);
    });
  });

  describe('scheduled handler integration', () => {
    const mockEnv = {
      BACKEND_HEALTH_URL: 'https://backend.onrender.com/health',
    };

    it('13. skips ping before pre-warm window', async () => {
      const waitUntil = vi.fn();

      await worker.scheduled(
        {
          cron: '*/6 4-16 * * *',
          scheduledTime: new Date('2026-12-04T04:18:00Z').getTime(),
        },
        mockEnv,
        { waitUntil }
      );

      expect(waitUntil).not.toHaveBeenCalled();
    });

    it('14. invokes ping at pre-warm start', async () => {
      const waitUntil = vi.fn();

      await worker.scheduled(
        {
          cron: '*/6 4-16 * * *',
          scheduledTime: new Date('2026-12-04T04:24:00Z').getTime(),
        },
        mockEnv,
        { waitUntil }
      );

      expect(waitUntil).toHaveBeenCalled();
    });

    it('15. invokes ping at business closing time', async () => {
      const waitUntil = vi.fn();

      await worker.scheduled(
        {
          cron: '*/6 4-16 * * *',
          scheduledTime: new Date('2026-12-04T16:30:00Z').getTime(),
        },
        mockEnv,
        { waitUntil }
      );

      expect(waitUntil).toHaveBeenCalled();
    });

    it('16. skips ping after business closing time', async () => {
      const waitUntil = vi.fn();

      await worker.scheduled(
        {
          cron: '*/6 4-16 * * *',
          scheduledTime: new Date('2026-12-04T16:36:00Z').getTime(),
        },
        mockEnv,
        { waitUntil }
      );

      expect(waitUntil).not.toHaveBeenCalled();
    });
  });
});
