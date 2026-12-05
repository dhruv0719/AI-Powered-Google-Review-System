import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api } from './api.js';

describe('Phase 4 API Client: /api/v1/admin/* & Cloudflare Access Handling', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mockJsonFetch(payload: unknown = {}) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      type: 'basic',
      redirected: false,
      url: 'http://localhost/api/v1/admin/test',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => payload,
    });
    globalThis.fetch = fetchMock as any;
    return fetchMock;
  }

  it('1. routes ALL operator management requests to /api/v1/admin/* and never /api/v1/owner/*', async () => {
    const fetchMock = mockJsonFetch({});

    await api.getOverview();
    await api.getGlobalUsage('2026-12');
    await api.getAuditLogs({ tenantId: 't1', action: 'tenant.updated', page: 2, limit: 15 });
    await api.getTenants({ search: 'apex', status: 'suspended', page: 1, limit: 10 });
    await api.createTenant({ displayName: 'Apex Studio', brandColor: '#2563EB' });
    await api.onboardTenant({
      business: { displayName: 'Apex Studio', brandColor: '#2563EB' },
      primaryLocation: { name: 'Main' },
      services: [],
    });
    await api.getTenantDetail('t1');
    await api.updateTenant('t1', { displayName: 'Apex Pro', brandColor: '#0F172A' });
    await api.suspendTenant('t1', 'Overdue');
    await api.reactivateTenant('t1', 'Paid');
    await api.getSubscription('t1');
    await api.updateSubscription('t1', { aiMonthlyQuota: 350, plan: 'managed_pro' });
    await api.getTenantUsage('t1', '2026-12');
    await api.getLocations('t1', 'all');
    await api.createLocation('t1', { name: 'Branch 1' });
    await api.updateLocation('t1', 'l1', { googleReviewUrl: 'https://g.page/r/abc/review' });
    await api.getServices('t1', 'l1', 'active');
    await api.createService('t1', 'l1', { name: 'Oil Change' });
    await api.updateService('t1', 'l1', 's1', { name: 'Full Service' });
    await api.getCampaigns('t1', 'l1');
    await api.createCampaign('t1', 'l1', { name: 'Counter QR' });
    await api.updateCampaign('t1', 'l1', 'c1', { status: 'inactive' });
    await api.rotateCampaign('t1', 'l1', 'c1');
    await api.revokeCampaign('t1', 'l1', 'c1');
    await api.getFeedback('t1', { status: 'all', page: 1 });

    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.length).toBe(25);
    for (const url of calledUrls) {
      expect(url).toContain('/api/v1/admin/');
      expect(url).not.toContain('/api/v1/owner/');
    }

    expect(api.getCampaignQrSvgUrl('t1', 'l1', 'c1')).toBe(
      '/api/v1/admin/tenants/t1/locations/l1/campaigns/c1/qr.svg'
    );
    expect(api.getCampaignQrPngUrl('t1', 'l1', 'c1', 512)).toBe(
      '/api/v1/admin/tenants/t1/locations/l1/campaigns/c1/qr.png?size=512'
    );

    // Ensure retired/forbidden helpers are absent
    expect((api as any).updateFeedbackStatus).toBeUndefined();
    expect((api as any).register).toBeUndefined();
    expect((api as any).switchTenant).toBeUndefined();
  });

  it('2. detects Cloudflare Access HTML interstitial / redirect without confusing it with INVALID_CREDENTIALS', async () => {
    // Case A: Cloudflare Access 403 HTML page
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      type: 'basic',
      redirected: false,
      url: 'https://reviewops.example.com/api/v1/admin/overview',
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    }) as any;

    await expect(api.getOverview()).rejects.toMatchObject({
      code: 'CLOUDFLARE_ACCESS_EXPIRED',
      isAccessAuthError: true,
    });

    // Case B: Opaque redirect / redirected to *.cloudflareaccess.com
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      type: 'basic',
      redirected: true,
      url: 'https://myteam.cloudflareaccess.com/cdn-cgi/access/login/...',
      headers: new Headers({ 'content-type': 'text/html' }),
      json: async () => ({}),
    }) as any;

    await expect(api.getMe()).rejects.toMatchObject({
      code: 'CLOUDFLARE_ACCESS_EXPIRED',
      isAccessAuthError: true,
    });

    // Case C: Genuine backend JSON INVALID_CREDENTIALS preserves backend code & is NOT tagged as Access expiry
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      type: 'basic',
      redirected: false,
      url: 'http://localhost/api/v1/auth/login',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
      }),
    }) as any;

    await expect(api.login({ email: 'op@test.com', password: 'wrong' })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
  });
});
