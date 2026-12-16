import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OperatorPortal } from './OperatorPortal.js';
import { api } from '../api.js';
import {
  AdminPlatformOverviewDTO,
  AdminTenantDTO,
  AdminTenantDetailDTO,
  UserDTO,
} from '@review-system/shared';

vi.mock('../api.js', () => ({
  api: {
    getMe: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    getOverview: vi.fn(),
    getTenants: vi.fn(),
    getTenantDetail: vi.fn(),
    getGlobalUsage: vi.fn(),
    getAuditLogs: vi.fn(),
    onboardTenant: vi.fn(),
    getLocations: vi.fn(),
    updateTenant: vi.fn(),
    suspendTenant: vi.fn(),
    reactivateTenant: vi.fn(),
    getSubscription: vi.fn(),
    updateSubscription: vi.fn(),
    getTenantUsage: vi.fn(),
    getFeedback: vi.fn(),
    getCampaignQrPngUrl: vi.fn(() => '/api/v1/admin/qr.png'),
    getCampaignQrSvgUrl: vi.fn(() => '/api/v1/admin/qr.svg'),
  },
}));

const operatorUser: UserDTO = {
  id: 'u-op-1',
  email: 'operator@platform.test',
  fullName: 'Platform Operator',
  isPlatformAdmin: true,
  createdAt: '2026-11-01T10:00:00.000Z',
};

const sampleOverview: AdminPlatformOverviewDTO = {
  totalBusinesses: 2,
  activeBusinesses: 1,
  suspendedBusinesses: 1,
  canceledBusinesses: 0,
  totalLocations: 3,
  activeCampaigns: 2,
  currentMonthKey: '2026-12',
  currentMonthDraftsGenerated: 47,
  currentMonthSessionsCreated: 62,
  currentMonthQuotaBlockedCount: 1,
  totalAuditEvents: 9,
};

const activeTenant: AdminTenantDTO = {
  id: 't1',
  slug: 'apex-salon',
  displayName: 'Apex Hair Salon',
  status: 'active',
  brandColor: '#2563EB',
  businessCategory: 'Beauty salon',
  businessDescription: 'Haircuts, styling, and colouring.',
  brandVoice: 'friendly',
  preferredLanguage: 'en',
  customAiInstructions: null,
  restrictedClaims: null,
  ownerContactName: 'Neha Sharma',
  ownerContactEmail: 'neha@apex.test',
  ownerContactPhone: '+91 9811122233',
  operatorNotes: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  summary: {
    locationCount: 1,
    activeLocationCount: 1,
    activeCampaignCount: 2,
    plan: 'pilot_free',
    subscriptionStatus: 'active',
    aiMonthlyQuota: 200,
    currentMonthDraftsGenerated: 47,
    currentMonthSessionsCreated: 62,
  },
};

const suspendedTenant: AdminTenantDTO = {
  ...activeTenant,
  id: 't2',
  slug: 'paused-spa',
  displayName: 'Paused Spa Studio',
  status: 'suspended',
  brandColor: '#DC2626',
};

const activeDetail: AdminTenantDetailDTO = {
  tenant: activeTenant,
  subscription: {
    tenantId: 't1',
    plan: 'pilot_free',
    status: 'active',
    aiMonthlyQuota: 200,
    billingNotes: null,
    amountInr: null,
    currentPeriodEnd: null,
    updatedAt: '2026-11-01T10:00:00.000Z',
  },
  usage: {
    tenantId: 't1',
    monthKey: '2026-12',
    draftsGenerated: 47,
    insufficientContextCount: 2,
    guardrailRejectedCount: 0,
    quotaBlockedCount: 1,
    sessionsCreated: 62,
    aiMonthlyQuota: 200,
    updatedAt: '2026-12-05T10:00:00.000Z',
  },
  stats: {
    locationCount: 1,
    activeLocationCount: 1,
    activeCampaignCount: 2,
    historicalFeedbackCount: 4,
  },
};

describe('OperatorPortal Phase 4 Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. loads overview and searchable, filterable business directory for authenticated platform admin', async () => {
    (api.getMe as any).mockResolvedValue({ user: operatorUser, tenants: [] });
    (api.getOverview as any).mockResolvedValue(sampleOverview);
    (api.getTenants as any).mockResolvedValue({
      tenants: [activeTenant, suspendedTenant],
      pagination: { page: 1, limit: 10, total: 2, totalPages: 1 },
    });

    render(<OperatorPortal />);

    expect(await screen.findByText('Apex Hair Salon')).toBeInTheDocument();
    expect(screen.getByText('Paused Spa Studio')).toBeInTheDocument();
    expect(screen.getAllByText('47').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Monthly AI: 47/200').length).toBeGreaterThanOrEqual(1);

    // Filter directory by suspended status
    fireEvent.change(screen.getByLabelText('Filter directory by status'), {
      target: { value: 'suspended' },
    });

    await waitFor(() => {
      expect(api.getTenants).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'suspended', page: 1 })
      );
    });

    // Search directory by query
    fireEvent.change(screen.getByLabelText('Search businesses'), {
      target: { value: 'apex' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => {
      expect(api.getTenants).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'apex', page: 1 })
      );
    });
  });

  it('2. renders OperatorLogin when unauthenticated or when getMe returns a non-admin user', async () => {
    const unauthorizedErr = new Error('Unauthorized');
    (unauthorizedErr as any).status = 401;
    (unauthorizedErr as any).code = 'UNAUTHORIZED';
    (api.getMe as any).mockRejectedValue(unauthorizedErr);

    const { unmount } = render(<OperatorPortal />);
    expect(await screen.findByTestId('operator-login-form')).toBeInTheDocument();
    expect(screen.getByText('Operator Console')).toBeInTheDocument();
    unmount();

    (api.getMe as any).mockResolvedValue({
      user: { ...operatorUser, isPlatformAdmin: false },
      tenants: [],
    });
    render(<OperatorPortal />);
    expect(await screen.findByText(/Operator access is restricted to authorized platform administrators/i)).toBeInTheDocument();
  });

  it('3. allows operator with 0 businesses to stay signed in and onboard first business (brandColor-only, no logoUrl)', async () => {
    (api.getMe as any).mockResolvedValue({ user: operatorUser, tenants: [] });
    (api.getOverview as any).mockResolvedValue({ ...sampleOverview, totalBusinesses: 0 });
    (api.getTenants as any).mockResolvedValue({
      tenants: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
    });
    (api.onboardTenant as any).mockResolvedValue({
      tenant: activeTenant,
      subscription: activeDetail.subscription,
      primaryLocation: { id: 'l1', tenantId: 't1', name: 'Main Branch', isPrimary: true, isActive: true, createdAt: '2026-12-01' },
      services: [],
      campaign: null,
    });
    (api.getTenantDetail as any).mockResolvedValue(activeDetail);
    (api.getLocations as any).mockResolvedValue({ locations: [] });

    render(<OperatorPortal />);
    expect(await screen.findByText('No Managed Businesses Found')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '+ Onboard First Business' }));
    expect(await screen.findByText('Onboard Managed Business')).toBeInTheDocument();
    expect(screen.queryByLabelText(/logo/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Business Name \*/i), { target: { value: 'Apex Hair Salon' } });
    fireEvent.change(screen.getByLabelText(/Location Name \*/i), { target: { value: 'Main Branch' } });
    fireEvent.change(screen.getByLabelText(/Google Review URL/i), { target: { value: 'https://g.page/r/apex/review' } });
    fireEvent.click(screen.getByRole('button', { name: 'Complete Onboarding' }));

    await waitFor(() => {
      expect(api.onboardTenant).toHaveBeenCalled();
    });
  });

  it('4. keeps suspended businesses fully manageable inside workspace with Settings/Reactivate access', async () => {
    (api.getMe as any).mockResolvedValue({ user: operatorUser, tenants: [] });
    (api.getOverview as any).mockResolvedValue(sampleOverview);
    (api.getTenants as any).mockResolvedValue({
      tenants: [suspendedTenant],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
    });
    (api.getTenantDetail as any).mockResolvedValue({
      ...activeDetail,
      tenant: suspendedTenant,
    });
    (api.getLocations as any).mockResolvedValue({ locations: [] });
    (api.getTenantUsage as any).mockResolvedValue(activeDetail.usage);

    render(<OperatorPortal />);
    expect(await screen.findByText('Paused Spa Studio')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Manage Business/i }));

    expect(await screen.findByText(/Business Suspended:/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Settings to Reactivate' })).toBeInTheDocument();
  });

  it('5. navigates between Businesses Overview, AI Usage Report, and Read-Only Audit Logs', async () => {
    (api.getMe as any).mockResolvedValue({ user: operatorUser, tenants: [] });
    (api.getOverview as any).mockResolvedValue(sampleOverview);
    (api.getTenants as any).mockResolvedValue({
      tenants: [activeTenant],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
    });
    (api.getGlobalUsage as any).mockResolvedValue({
      monthKey: '2026-12',
      tenants: [activeDetail.usage],
    });
    (api.getAuditLogs as any).mockResolvedValue({
      logs: [
        {
          id: 'audit-1',
          actorUserId: 'u-op-1',
          actorEmail: 'operator@platform.test',
          action: 'subscription.updated',
          targetTenantId: 't1',
          targetEntityType: 'subscription',
          targetEntityId: 'sub-1',
          metadata: { aiMonthlyQuota: 200 },
          ipAddress: '127.0.0.1',
          createdAt: '2026-12-05T10:00:00.000Z',
        },
      ],
      pagination: { page: 1, limit: 15, total: 1, totalPages: 1 },
    });

    render(<OperatorPortal />);
    await screen.findByText('Apex Hair Salon');

    fireEvent.click(screen.getByRole('button', { name: 'AI Usage Report' }));
    expect(await screen.findByText('Per-Business AI Usage Report')).toBeInTheDocument();
    expect(screen.getByText(/47 \/ 200/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Audit Logs' }));
    expect(await screen.findByText('Operator Audit Logs (Read-Only)')).toBeInTheDocument();
    expect(screen.getByText('subscription.updated')).toBeInTheDocument();
  });

  it('6. handles transient getMe errors and Cloudflare Access session expiry distinctly from invalid login credentials', async () => {
    const accessErr = new Error(
      'Cloudflare Access verification expired or redirected. Refresh this page to complete Access verification, then sign in again.'
    );
    (accessErr as any).code = 'CLOUDFLARE_ACCESS_EXPIRED';
    (accessErr as any).isAccessAuthError = true;

    (api.getMe as any)
      .mockRejectedValueOnce(accessErr)
      .mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHORIZED' }));

    render(<OperatorPortal />);
    expect(await screen.findByText('Edge Access Verification Required')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh Page' })).toBeInTheDocument();
    expect(screen.queryByText(/Invalid email or password/i)).not.toBeInTheDocument();

    // Retry recovers back to OperatorLogin
    fireEvent.click(screen.getByRole('button', { name: 'Retry Session Check' }));
    expect(await screen.findByTestId('operator-login-form')).toBeInTheDocument();
  });

  it('7. supports clean operator sign-out back to OperatorLogin', async () => {
    (api.getMe as any).mockResolvedValue({ user: operatorUser, tenants: [] });
    (api.getOverview as any).mockResolvedValue(sampleOverview);
    (api.getTenants as any).mockResolvedValue({
      tenants: [activeTenant],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
    });
    (api.logout as any).mockResolvedValue({ status: 'ok' });

    render(<OperatorPortal />);
    await screen.findByText('Apex Hair Salon');

    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    expect(await screen.findByTestId('operator-login-form')).toBeInTheDocument();
  });
});
