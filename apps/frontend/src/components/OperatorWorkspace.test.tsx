import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LocationsView } from './LocationsView.js';
import { ServicesView } from './ServicesView.js';
import { FeedbackInboxView } from './FeedbackInboxView.js';
import { ProfileView } from './ProfileView.js';
import { OperatorAuditLogsView } from './OperatorAuditLogsView.js';
import { OperatorOnboardingModal } from './OperatorOnboardingModal.js';
import { api } from '../api.js';
import {
  AdminTenantDTO,
  LocationDTO,
  ServiceDTO,
  SubscriptionDTO,
  TenantUsageSummaryDTO,
} from '@review-system/shared';

vi.mock('../api.js', () => ({
  api: {
    getLocations: vi.fn(),
    createLocation: vi.fn(),
    updateLocation: vi.fn(),
    getServices: vi.fn(),
    createService: vi.fn(),
    updateService: vi.fn(),
    getFeedback: vi.fn(),
    getSubscription: vi.fn(),
    updateSubscription: vi.fn(),
    getTenantUsage: vi.fn(),
    updateTenant: vi.fn(),
    suspendTenant: vi.fn(),
    reactivateTenant: vi.fn(),
    getAuditLogs: vi.fn(),
    onboardTenant: vi.fn(),
  },
}));

const sampleTenant: AdminTenantDTO = {
  id: 't1',
  slug: 'zenith-auto',
  displayName: 'Zenith Auto Care',
  status: 'active',
  brandColor: '#2563EB',
  businessCategory: 'Car accessories shop',
  businessDescription: 'Seat covers and car audio installation.',
  brandVoice: 'friendly_professional',
  preferredLanguage: 'en',
  customAiInstructions: null,
  restrictedClaims: 'lifetime warranty',
  ownerContactName: 'Ravi Kumar',
  ownerContactEmail: 'ravi@zenithauto.test',
  ownerContactPhone: '+91 9876543210',
  operatorNotes: 'Pilot client',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

const sampleLocation: LocationDTO = {
  id: 'l1',
  tenantId: 't1',
  name: 'Indiranagar Bay',
  address: '100 Feet Road',
  city: 'Bengaluru',
  state: 'KA',
  postalCode: '560038',
  phone: '+91 8012345678',
  googleReviewUrl: 'https://g.page/r/zenith-old/review',
  isPrimary: true,
  isActive: true,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

describe('Phase 4 Operator Workspace Component Suites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. LocationsView supports editing location metadata and validates Google Review URLs', async () => {
    (api.getLocations as any).mockResolvedValue({ locations: [sampleLocation] });
    (api.updateLocation as any).mockResolvedValue({
      ...sampleLocation,
      name: 'Indiranagar Flagship',
      googleReviewUrl: 'https://g.page/r/zenith-new/review',
    });

    render(
      <LocationsView
        tenantId="t1"
        onSelectLocationForServices={vi.fn()}
        onSelectLocationForCampaigns={vi.fn()}
      />
    );

    await screen.findByText('Indiranagar Bay');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Location' }));

    const nameInput = screen.getByLabelText(/Location Name/i) as HTMLInputElement;
    const urlInput = screen.getByLabelText(/Google Review URL/i) as HTMLInputElement;

    // Invalid non-Google HTTP URL must be rejected cleanly before API call
    fireEvent.change(urlInput, { target: { value: 'http://evil-phishing.example.com/review' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Location Changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid Google Review URL/i);
    expect(api.updateLocation).not.toHaveBeenCalled();

    // Valid HTTPS Google URL saves via /admin endpoint wrapper
    fireEvent.change(nameInput, { target: { value: 'Indiranagar Flagship' } });
    fireEvent.change(urlInput, { target: { value: 'https://g.page/r/zenith-new/review' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Location Changes' }));

    await waitFor(() => {
      expect(api.updateLocation).toHaveBeenCalledWith(
        't1',
        'l1',
        expect.objectContaining({
          name: 'Indiranagar Flagship',
          googleReviewUrl: 'https://g.page/r/zenith-new/review',
        })
      );
    });
  });

  it('2. ServicesView supports inline service editing of name, description, and displayOrder', async () => {
    const svc: ServiceDTO = {
      id: 's1',
      tenantId: 't1',
      locationId: 'l1',
      name: 'Basic Wash',
      description: 'Exterior foam wash',
      displayOrder: 1,
      isActive: true,
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-01T10:00:00.000Z',
    };
    (api.getServices as any).mockResolvedValue({ services: [svc] });
    (api.updateService as any).mockResolvedValue({ ...svc, name: 'Ceramic Express', displayOrder: 2 });

    render(<ServicesView tenantId="t1" location={sampleLocation} onBack={vi.fn()} />);

    await screen.findByText('Basic Wash');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Service' }));

    const editName = screen.getByDisplayValue('Basic Wash');
    const editOrder = screen.getByDisplayValue('1');
    fireEvent.change(editName, { target: { value: 'Ceramic Express' } });
    fireEvent.change(editOrder, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Service' }));

    await waitFor(() => {
      expect(api.updateService).toHaveBeenCalledWith('t1', 'l1', 's1', {
        name: 'Ceramic Express',
        description: 'Exterior foam wash',
        displayOrder: 2,
      });
    });
  });

  it('3. FeedbackInboxView displays historical feedback strictly read-only with no mutation controls', async () => {
    (api.getFeedback as any).mockResolvedValue({
      feedback: [
        {
          id: 'fb1',
          tenantId: 't1',
          locationId: 'l1',
          rating: 2,
          feedbackText: 'Waiting room was warm.',
          customerContact: 'customer@example.com',
          status: 'new',
          createdAt: '2026-10-15T09:30:00.000Z',
          services: [{ serviceId: 's1', name: 'AC Service' }],
        },
      ],
      pagination: { total: 1, page: 1, limit: 10, totalPages: 1 },
    });

    render(<FeedbackInboxView tenantId="t1" locations={[sampleLocation]} />);

    expect(await screen.findByText(/Historical Private Feedback \(Read-Only\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Waiting room was warm/i)).toBeInTheDocument();
    expect(screen.getByText(/Historical record/i)).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: /Mark Reviewed/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Archive/i })).not.toBeInTheDocument();
  });

  it('4. ProfileView enforces brandColor-only settings, Suspend/Reactivate confirmations, Subscription quota (default 200), and usage view', async () => {
    const sub: SubscriptionDTO = {
      tenantId: 't1',
      plan: 'pilot_free',
      status: 'active',
      aiMonthlyQuota: 200,
      billingNotes: null,
      amountInr: null,
      currentPeriodEnd: null,
      updatedAt: '2026-11-01T10:00:00.000Z',
    };
    const usage: TenantUsageSummaryDTO = {
      tenantId: 't1',
      monthKey: '2026-12',
      draftsGenerated: 42,
      insufficientContextCount: 3,
      guardrailRejectedCount: 1,
      quotaBlockedCount: 0,
      sessionsCreated: 55,
      aiMonthlyQuota: 200,
      updatedAt: '2026-12-05T10:00:00.000Z',
    };

    const onTenantUpdated = vi.fn();
    const onSubscriptionUpdated = vi.fn();

    (api.updateTenant as any).mockResolvedValue({ ...sampleTenant, brandColor: '#059669' });
    (api.suspendTenant as any).mockResolvedValue({ ...sampleTenant, status: 'suspended' });
    (api.reactivateTenant as any).mockResolvedValue({ ...sampleTenant, status: 'active' });
    (api.updateSubscription as any).mockResolvedValue({
      ...sub,
      plan: 'managed_pro',
      aiMonthlyQuota: 350,
    });
    (api.getTenantUsage as any).mockResolvedValue({ ...usage, aiMonthlyQuota: 350 });

    const { rerender } = render(
      <ProfileView
        tenant={sampleTenant}
        subscription={sub}
        usage={usage}
        onTenantUpdated={onTenantUpdated}
        onSubscriptionUpdated={onSubscriptionUpdated}
      />
    );

    // No external logoUrl field anywhere
    expect(screen.queryByLabelText(/logo/i)).not.toBeInTheDocument();
    expect(screen.getByText(/42 \/ 200/)).toBeInTheDocument();

    // Update brandColor & settings
    fireEvent.click(screen.getByRole('button', { name: 'Select color #059669' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Business Settings' }));

    await waitFor(() => {
      expect(api.updateTenant).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({
          displayName: 'Zenith Auto Care',
          brandColor: '#059669',
        })
      );
    });

    // Update Subscription & Quota (200 -> 350)
    fireEvent.change(screen.getByLabelText(/Plan Tier/i), { target: { value: 'managed_pro' } });
    fireEvent.change(screen.getByLabelText(/Monthly AI Quota/i), { target: { value: '350' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Subscription & Quota' }));

    await waitFor(() => {
      expect(api.updateSubscription).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({
          plan: 'managed_pro',
          aiMonthlyQuota: 350,
        })
      );
    });

    // Suspend opens confirmation modal first
    fireEvent.click(screen.getByRole('button', { name: 'Suspend Business' }));
    expect(api.suspendTenant).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Operator Audit Reason/i), {
      target: { value: 'Unpaid retainer' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Suspend' }));

    await waitFor(() => {
      expect(api.suspendTenant).toHaveBeenCalledWith('t1', 'Unpaid retainer');
      expect(onTenantUpdated).toHaveBeenCalledWith(expect.objectContaining({ status: 'suspended' }));
    });

    // Suspended business remains configurable & shows Reactivate Business confirmation flow
    rerender(
      <ProfileView
        tenant={{ ...sampleTenant, status: 'suspended' }}
        subscription={sub}
        usage={usage}
        onTenantUpdated={onTenantUpdated}
        onSubscriptionUpdated={onSubscriptionUpdated}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Business' }));
    expect(api.reactivateTenant).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Reactivate' }));

    await waitFor(() => {
      expect(api.reactivateTenant).toHaveBeenCalledWith('t1', undefined);
    });
  });

  it('5. OperatorAuditLogsView renders read-only paginated audit logs with filters', async () => {
    (api.getAuditLogs as any).mockResolvedValue({
      logs: [
        {
          id: 'log1',
          actorUserId: 'op1',
          actorEmail: 'op@platform.test',
          action: 'tenant.suspended',
          targetTenantId: 't1',
          targetEntityType: 'tenant',
          targetEntityId: 't1',
          metadata: { reason: 'Overdue' },
          ipAddress: '127.0.0.1',
          createdAt: '2026-12-01T12:00:00.000Z',
        },
      ],
      pagination: { page: 1, limit: 15, total: 20, totalPages: 2 },
    });

    render(<OperatorAuditLogsView tenants={[sampleTenant]} />);

    expect(await screen.findByText('tenant.suspended')).toBeInTheDocument();
    expect(screen.getAllByText('Zenith Auto Care').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Page 1 of 2 \(20 events\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    await waitFor(() => {
      expect(api.getAuditLogs).toHaveBeenCalledWith(
        expect.objectContaining({ page: 2, limit: 15 })
      );
    });
  });

  it('6. OperatorOnboardingModal validates Google URL prerequisite & onboards business atomically without logoUrl', async () => {
    (api.onboardTenant as any).mockResolvedValue({
      tenant: sampleTenant,
      subscription: { tenantId: 't1', aiMonthlyQuota: 200, plan: 'pilot_free', status: 'active' },
      primaryLocation: sampleLocation,
      services: [],
      campaign: null,
    });
    const onOnboarded = vi.fn();

    render(<OperatorOnboardingModal onClose={vi.fn()} onOnboarded={onOnboarded} />);

    expect(screen.queryByLabelText(/logo/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Business Name \*/i), {
      target: { value: 'Zenith Auto Care' },
    });
    fireEvent.change(screen.getByLabelText(/Location Name \*/i), {
      target: { value: 'Indiranagar Bay' },
    });
    fireEvent.change(screen.getByLabelText(/Service 1 name/i), {
      target: { value: 'Wheel Alignment' },
    });

    // Submitting with starter QR checked & blank Google Review URL fails clearly
    fireEvent.click(screen.getByRole('button', { name: 'Complete Onboarding' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Google Review URL is required/i);
    expect(api.onboardTenant).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Google Review URL/i), {
      target: { value: 'https://g.page/r/zenith-auto/review' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Complete Onboarding' }));

    await waitFor(() => {
      expect(api.onboardTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          business: expect.objectContaining({
            displayName: 'Zenith Auto Care',
            brandColor: '#2563EB',
            aiMonthlyQuota: 200,
          }),
          primaryLocation: expect.objectContaining({
            name: 'Indiranagar Bay',
            googleReviewUrl: 'https://g.page/r/zenith-auto/review',
          }),
          services: [expect.objectContaining({ name: 'Wheel Alignment', displayOrder: 1 })],
          campaign: { name: 'Front Desk QR' },
        })
      );
      expect(onOnboarded).toHaveBeenCalledWith(sampleTenant);
    });
  });
});
