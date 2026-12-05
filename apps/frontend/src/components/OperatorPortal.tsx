import { useEffect, useState } from 'react';
import {
  AdminPlatformOverviewDTO,
  AdminTenantDTO,
  AdminTenantDetailDTO,
  LocationDTO,
  SubscriptionDTO,
  TenantUsageSummaryDTO,
  UserDTO,
} from '@review-system/shared';
import { api } from '../api.js';
import { OperatorLogin } from './OperatorLogin.js';
import { LocationsView } from './LocationsView.js';
import { ServicesView } from './ServicesView.js';
import { CampaignsView } from './CampaignsView.js';
import { FeedbackInboxView } from './FeedbackInboxView.js';
import { ProfileView } from './ProfileView.js';
import { OperatorOnboardingModal } from './OperatorOnboardingModal.js';
import { OperatorAuditLogsView } from './OperatorAuditLogsView.js';

type GlobalTab = 'directory' | 'usage' | 'audit';
type WorkspaceTab = 'locations' | 'services' | 'campaigns' | 'feedback' | 'settings';

function getCurrentMonthKey(): string {
  return new Date().toISOString().slice(0, 7);
}

export function OperatorPortal() {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionCheckError, setSessionCheckError] = useState<string | null>(null);
  const [accessAuthError, setAccessAuthError] = useState<string | null>(null);

  // Top-level operator navigation & overview
  const [globalTab, setGlobalTab] = useState<GlobalTab>('directory');
  const [overview, setOverview] = useState<AdminPlatformOverviewDTO | null>(null);

  // Business Directory state
  const [tenants, setTenants] = useState<AdminTenantDTO[]>([]);
  const [dirSearchInput, setDirSearchInput] = useState('');
  const [dirSearchApplied, setDirSearchApplied] = useState('');
  const [dirStatusFilter, setDirStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [dirPage, setDirPage] = useState(1);
  const [dirTotal, setDirTotal] = useState(0);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);
  const dirLimit = 10;

  // Global Monthly Usage Report state
  const [usageMonthKey, setUsageMonthKey] = useState(getCurrentMonthKey());
  const [globalUsage, setGlobalUsage] = useState<TenantUsageSummaryDTO[]>([]);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);

  // Onboarding wizard modal
  const [showOnboardingWizard, setShowOnboardingWizard] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  // Selected Business Workspace state
  const [selectedTenant, setSelectedTenant] = useState<AdminTenantDTO | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<AdminTenantDetailDTO | null>(null);
  const [locations, setLocations] = useState<LocationDTO[]>([]);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('locations');
  const [activeLocationForServices, setActiveLocationForServices] = useState<LocationDTO | null>(null);
  const [activeLocationForCampaigns, setActiveLocationForCampaigns] = useState<LocationDTO | null>(null);

  const handlePossibleAccessError = (err: any) => {
    if (err?.isAccessAuthError || err?.code === 'CLOUDFLARE_ACCESS_EXPIRED') {
      setAccessAuthError(
        err.message ||
          'Cloudflare Access verification expired or redirected. Refresh this page to re-verify Access, then continue.'
      );
    }
  };

  const fetchOverview = async () => {
    try {
      const ov = await api.getOverview();
      setOverview(ov);
    } catch (err: any) {
      handlePossibleAccessError(err);
    }
  };

  const fetchDirectory = async (opts?: {
    search?: string;
    status?: 'all' | 'active' | 'suspended';
    page?: number;
  }) => {
    try {
      setDirLoading(true);
      setDirError(null);
      const res = await api.getTenants({
        search: opts?.search !== undefined ? opts.search : dirSearchApplied || undefined,
        status: opts?.status !== undefined ? opts.status : dirStatusFilter,
        page: opts?.page !== undefined ? opts.page : dirPage,
        limit: dirLimit,
      });
      setTenants(res.tenants);
      setDirTotal(res.pagination.total);
    } catch (err: any) {
      handlePossibleAccessError(err);
      setDirError(err.message || 'Failed to load business directory');
    } finally {
      setDirLoading(false);
    }
  };

  const fetchGlobalUsage = async (monthKey: string) => {
    try {
      setUsageLoading(true);
      setUsageError(null);
      const res = await api.getGlobalUsage(monthKey);
      setGlobalUsage(res.tenants);
    } catch (err: any) {
      handlePossibleAccessError(err);
      setUsageError(err.message || 'Failed to load platform AI usage');
    } finally {
      setUsageLoading(false);
    }
  };

  const loadTenantWorkspaceData = async (tenantId: string) => {
    try {
      const [detail, locRes] = await Promise.all([
        api.getTenantDetail(tenantId),
        api.getLocations(tenantId, 'all'),
      ]);
      setSelectedDetail(detail);
      setSelectedTenant(detail.tenant);
      setLocations(locRes.locations);
    } catch (err: any) {
      handlePossibleAccessError(err);
      try {
        const locRes = await api.getLocations(tenantId, 'all');
        setLocations(locRes.locations);
      } catch {
        setLocations([]);
      }
    }
  };

  const checkSession = async () => {
    try {
      setLoading(true);
      setSessionCheckError(null);
      setAccessAuthError(null);

      const data = await api.getMe();
      if (!data?.user?.isPlatformAdmin) {
        setUser(null);
        setAuthError('Operator access is restricted to authorized platform administrators.');
        return;
      }

      setAuthError(null);
      setUser(data.user);
      await Promise.all([
        fetchOverview(),
        fetchDirectory({ search: '', status: 'all', page: 1 }),
      ]);
    } catch (err: any) {
      setUser(null);
      if (err?.isAccessAuthError || err?.code === 'CLOUDFLARE_ACCESS_EXPIRED') {
        setAccessAuthError(err.message);
        setSessionCheckError(err.message);
        return;
      }
      if (
        err?.status === 401 ||
        err?.code === 'UNAUTHORIZED' ||
        /^(unauthorized|authentication required|not authenticated)$/i.test(String(err?.message || '').trim())
      ) {
        setAuthError(null);
        return;
      }
      setSessionCheckError(err?.message || 'Unable to verify session. Please retry.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    checkSession();
  }, []);

  useEffect(() => {
    if (!user?.isPlatformAdmin) return;
    fetchDirectory();
  }, [dirSearchApplied, dirStatusFilter, dirPage]);

  useEffect(() => {
    if (!user?.isPlatformAdmin || globalTab !== 'usage') return;
    fetchGlobalUsage(usageMonthKey);
  }, [globalTab, usageMonthKey, user?.isPlatformAdmin]);

  const handleAuthSuccess = async (data: { user: UserDTO }) => {
    if (!data?.user?.isPlatformAdmin) {
      setUser(null);
      setAuthError('Operator access is restricted to authorized platform administrators.');
      return;
    }

    setAuthError(null);
    setAccessAuthError(null);
    setSessionCheckError(null);
    setUser(data.user);
    setSelectedTenant(null);
    setGlobalTab('directory');
    await Promise.all([
      fetchOverview(),
      fetchDirectory({ search: '', status: 'all', page: 1 }),
    ]);
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore logout network error when clearing client state
    } finally {
      setUser(null);
      setSelectedTenant(null);
      setSelectedDetail(null);
      setTenants([]);
      setOverview(null);
      setAuthError(null);
    }
  };

  const openBusinessWorkspace = async (tenant: AdminTenantDTO, initialTab: WorkspaceTab = 'locations') => {
    setSelectedTenant(tenant);
    setSelectedDetail(null);
    setActiveLocationForServices(null);
    setActiveLocationForCampaigns(null);
    setWorkspaceTab(initialTab);
    await loadTenantWorkspaceData(tenant.id);
  };

  const handleBackToDirectory = async () => {
    setSelectedTenant(null);
    setSelectedDetail(null);
    setActiveLocationForServices(null);
    setActiveLocationForCampaigns(null);
    await Promise.all([fetchOverview(), fetchDirectory()]);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setDirPage(1);
    setDirSearchApplied(dirSearchInput.trim());
  };

  if (loading) {
    return (
      <div style={{ padding: '40px', textAlign: 'center', fontFamily: 'system-ui, sans-serif' }}>
        <p style={{ color: '#4b5563' }}>Verifying operator session...</p>
      </div>
    );
  }

  if (sessionCheckError) {
    return (
      <div
        style={{
          maxWidth: '480px',
          margin: '60px auto',
          padding: '28px',
          backgroundColor: '#fff',
          border: '1px solid #fca5a5',
          borderRadius: '10px',
          textAlign: 'center',
          fontFamily: 'system-ui, sans-serif',
        }}
      >
        <h2 style={{ margin: '0 0 8px 0', color: '#991b1b', fontSize: '18px' }}>
          {accessAuthError ? 'Edge Access Verification Required' : 'Operator Session Unavailable'}
        </h2>
        <p style={{ margin: '0 0 18px 0', fontSize: '14px', color: '#4b5563' }}>{sessionCheckError}</p>
        <div style={{ display: 'flex', justifyContent: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={checkSession}
            style={{
              padding: '8px 18px',
              backgroundColor: '#2563eb',
              color: '#fff',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontWeight: 500,
            }}
          >
            Retry Session Check
          </button>
          {accessAuthError && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 18px',
                backgroundColor: '#0f172a',
                color: '#fff',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                fontWeight: 500,
              }}
            >
              Refresh Page
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!user) {
    return <OperatorLogin onAuthSuccess={handleAuthSuccess} externalError={authError} />;
  }

  const totalDirPages = Math.max(1, Math.ceil(dirTotal / dirLimit));
  const tenantNameMap = new Map(tenants.map((t) => [t.id, t]));

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#f3f4f6', fontFamily: 'system-ui, sans-serif' }}>
      {/* Top Operator Bar */}
      <header
        style={{
          backgroundColor: '#0f172a',
          color: '#fff',
          borderBottom: '1px solid #1e293b',
          padding: '12px 24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontWeight: 700, fontSize: '18px', letterSpacing: '-0.02em' }}>
              ReviewOps Admin
            </span>
            <span
              style={{
                fontSize: '11px',
                padding: '2px 8px',
                borderRadius: '9999px',
                backgroundColor: '#1e293b',
                color: '#93c5fd',
                fontWeight: 600,
              }}
            >
              PLATFORM OPERATOR
            </span>
          </div>

          {!selectedTenant && (
            <nav aria-label="Operator Sections" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'directory', label: 'Businesses & Overview' },
                  { id: 'usage', label: 'AI Usage Report' },
                  { id: 'audit', label: 'Audit Logs' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setGlobalTab(tab.id)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    fontSize: '13px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    backgroundColor: globalTab === tab.id ? '#2563eb' : 'transparent',
                    color: globalTab === tab.id ? '#fff' : '#cbd5e1',
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', color: '#cbd5e1' }}>{user.email}</span>
          <button
            type="button"
            onClick={handleLogout}
            style={{
              padding: '6px 12px',
              backgroundColor: 'transparent',
              color: '#fca5a5',
              border: '1px solid #475569',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '13px',
            }}
          >
            Sign Out
          </button>
        </div>
      </header>

      {/* Main Content Container */}
      <main style={{ maxWidth: '1080px', margin: '0 auto', padding: '24px 16px' }}>
        {/* Cloudflare Access Expiry / HTML Redirect Alert */}
        {accessAuthError && (
          <div
            role="alert"
            style={{
              marginBottom: '18px',
              padding: '14px 16px',
              backgroundColor: '#fffbeb',
              border: '1px solid #f59e0b',
              borderRadius: '8px',
              color: '#92400e',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
            }}
          >
            <div>
              <strong>Cloudflare Access Session Notice:</strong> {accessAuthError}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '6px 12px',
                backgroundColor: '#d97706',
                color: '#fff',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: '12px',
              }}
            >
              Refresh &amp; Re-Verify Access
            </button>
          </div>
        )}

        {bannerMessage && (
          <div
            style={{
              marginBottom: '16px',
              padding: '12px 16px',
              backgroundColor: '#dcfce7',
              border: '1px solid #86efac',
              borderRadius: '8px',
              color: '#15803d',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '14px',
            }}
          >
            <span>{bannerMessage}</span>
            <button
              type="button"
              onClick={() => setBannerMessage(null)}
              style={{ background: 'none', border: 'none', color: '#15803d', cursor: 'pointer', fontWeight: 700 }}
            >
              &times;
            </button>
          </div>
        )}

        {/* SELECTED BUSINESS WORKSPACE */}
        {selectedTenant ? (
          <div>
            {/* Workspace Header */}
            <div
              style={{
                backgroundColor: '#fff',
                border: '1px solid #e5e7eb',
                borderRadius: '8px',
                padding: '16px 20px',
                marginBottom: '16px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={handleBackToDirectory}
                  style={{
                    padding: '6px 12px',
                    backgroundColor: '#f1f5f9',
                    border: '1px solid #cbd5e1',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontSize: '13px',
                    fontWeight: 500,
                  }}
                >
                  &larr; Back to Businesses
                </button>
                <span
                  aria-hidden="true"
                  style={{
                    width: '16px',
                    height: '16px',
                    borderRadius: '4px',
                    backgroundColor: selectedTenant.brandColor || '#2563EB',
                    border: '1px solid #cbd5e1',
                  }}
                />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <h1 style={{ margin: 0, fontSize: '20px' }}>{selectedTenant.displayName}</h1>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: '9999px',
                        backgroundColor: selectedTenant.status === 'active' ? '#dcfce7' : '#fee2e2',
                        color: selectedTenant.status === 'active' ? '#15803d' : '#991b1b',
                      }}
                    >
                      {selectedTenant.status.toUpperCase()}
                    </span>
                  </div>
                  <div style={{ fontSize: '12px', color: '#6b7280' }}>
                    Slug: <code>{selectedTenant.slug}</code>
                    {selectedDetail && (
                      <>
                        {' '}&bull; Locations: {selectedDetail.stats.activeLocationCount}/{selectedDetail.stats.locationCount}
                        {' '}&bull; Active QRs: {selectedDetail.stats.activeCampaignCount}
                        {' '}&bull; Monthly AI: {selectedDetail.usage.draftsGenerated}/{selectedDetail.usage.aiMonthlyQuota}
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Suspended Tenant Management Notice (Operator retains full access) */}
            {selectedTenant.status !== 'active' && (
              <div
                role="status"
                style={{
                  marginBottom: '16px',
                  padding: '12px 16px',
                  backgroundColor: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: '8px',
                  color: '#991b1b',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px',
                  fontSize: '13px',
                }}
              >
                <span>
                  <strong>Business Suspended:</strong> Public customer QR scans and AI drafts are disabled, but all operator configuration and reactivation tools remain active below.
                </span>
                {workspaceTab !== 'settings' && (
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('settings')}
                    style={{
                      padding: '5px 12px',
                      backgroundColor: '#059669',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: '12px',
                    }}
                  >
                    Open Settings to Reactivate
                  </button>
                )}
              </div>
            )}

            {/* Business Workspace Tabs */}
            <div
              style={{
                display: 'flex',
                gap: '16px',
                borderBottom: '1px solid #e5e7eb',
                marginBottom: '20px',
                paddingBottom: '8px',
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setWorkspaceTab('locations');
                  setActiveLocationForServices(null);
                  setActiveLocationForCampaigns(null);
                  loadTenantWorkspaceData(selectedTenant.id);
                }}
                style={{
                  padding: '6px 12px',
                  fontWeight:
                    workspaceTab === 'locations' || workspaceTab === 'services' || workspaceTab === 'campaigns'
                      ? 600
                      : 400,
                  color:
                    workspaceTab === 'locations' || workspaceTab === 'services' || workspaceTab === 'campaigns'
                      ? '#2563eb'
                      : '#4b5563',
                  borderBottom:
                    workspaceTab === 'locations' || workspaceTab === 'services' || workspaceTab === 'campaigns'
                      ? '2px solid #2563eb'
                      : 'none',
                  background: 'none',
                  borderTop: 'none',
                  borderLeft: 'none',
                  borderRight: 'none',
                  cursor: 'pointer',
                  fontSize: '14px',
                }}
              >
                Locations &amp; QR Campaigns
              </button>

              <button
                type="button"
                onClick={() => setWorkspaceTab('settings')}
                style={{
                  padding: '6px 12px',
                  fontWeight: workspaceTab === 'settings' ? 600 : 400,
                  color: workspaceTab === 'settings' ? '#2563eb' : '#4b5563',
                  borderBottom: workspaceTab === 'settings' ? '2px solid #2563eb' : 'none',
                  background: 'none',
                  borderTop: 'none',
                  borderLeft: 'none',
                  borderRight: 'none',
                  cursor: 'pointer',
                  fontSize: '14px',
                }}
              >
                Settings, Billing &amp; Usage
              </button>

              <button
                type="button"
                onClick={() => setWorkspaceTab('feedback')}
                style={{
                  padding: '6px 12px',
                  fontWeight: workspaceTab === 'feedback' ? 600 : 400,
                  color: workspaceTab === 'feedback' ? '#2563eb' : '#4b5563',
                  borderBottom: workspaceTab === 'feedback' ? '2px solid #2563eb' : 'none',
                  background: 'none',
                  borderTop: 'none',
                  borderLeft: 'none',
                  borderRight: 'none',
                  cursor: 'pointer',
                  fontSize: '14px',
                }}
              >
                Historical Feedback (Read-Only)
              </button>
            </div>

            {workspaceTab === 'services' && activeLocationForServices ? (
              <ServicesView
                tenantId={selectedTenant.id}
                location={activeLocationForServices}
                onBack={() => {
                  setActiveLocationForServices(null);
                  setWorkspaceTab('locations');
                }}
              />
            ) : workspaceTab === 'campaigns' && activeLocationForCampaigns ? (
              <CampaignsView
                tenantId={selectedTenant.id}
                location={activeLocationForCampaigns}
                onBack={() => {
                  setActiveLocationForCampaigns(null);
                  setWorkspaceTab('locations');
                }}
              />
            ) : workspaceTab === 'locations' ? (
              <LocationsView
                tenantId={selectedTenant.id}
                onSelectLocationForServices={(loc) => {
                  setActiveLocationForServices(loc);
                  setWorkspaceTab('services');
                }}
                onSelectLocationForCampaigns={(loc) => {
                  setActiveLocationForCampaigns(loc);
                  setWorkspaceTab('campaigns');
                }}
              />
            ) : workspaceTab === 'feedback' ? (
              <FeedbackInboxView tenantId={selectedTenant.id} locations={locations} />
            ) : (
              <ProfileView
                tenant={selectedTenant}
                subscription={selectedDetail?.subscription}
                usage={selectedDetail?.usage}
                onAccessError={handlePossibleAccessError}
                onTenantUpdated={(updated) => {
                  setSelectedTenant(updated);
                  setSelectedDetail((prev) => (prev ? { ...prev, tenant: updated } : prev));
                  setTenants((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
                  fetchOverview();
                }}
                onSubscriptionUpdated={(updatedSub: SubscriptionDTO) => {
                  setSelectedDetail((prev) =>
                    prev
                      ? {
                          ...prev,
                          subscription: updatedSub,
                          usage: { ...prev.usage, aiMonthlyQuota: updatedSub.aiMonthlyQuota },
                        }
                      : prev
                  );
                  fetchOverview();
                }}
              />
            )}
          </div>
        ) : globalTab === 'usage' ? (
          /* GLOBAL MONTHLY AI USAGE REPORT */
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div
              style={{
                backgroundColor: '#fff',
                border: '1px solid #e5e7eb',
                borderRadius: '8px',
                padding: '16px 20px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: '18px' }}>Per-Business AI Usage Report</h2>
                <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#6b7280' }}>
                  Monthly AI review draft consumption across all managed businesses (UTC calendar month).
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <label htmlFor="global-usage-month" style={{ fontSize: '13px', color: '#4b5563' }}>
                  Month:
                </label>
                <input
                  id="global-usage-month"
                  type="month"
                  value={usageMonthKey}
                  onChange={(e) => {
                    if (e.target.value) setUsageMonthKey(e.target.value);
                  }}
                  style={{ padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: '6px' }}
                />
              </div>
            </div>

            {usageError && (
              <div role="alert" style={{ padding: '12px 16px', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '6px' }}>
                {usageError}
              </div>
            )}

            {usageLoading ? (
              <p style={{ color: '#6b7280' }}>Loading usage summary...</p>
            ) : globalUsage.length === 0 ? (
              <div style={{ padding: '32px', textAlign: 'center', backgroundColor: '#fff', border: '1px dashed #d1d5db', borderRadius: '8px', color: '#6b7280' }}>
                No managed businesses found for {usageMonthKey}.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {globalUsage.map((row) => {
                  const biz = tenantNameMap.get(row.tenantId);
                  const pct =
                    row.aiMonthlyQuota > 0
                      ? Math.min(100, Math.round((row.draftsGenerated / row.aiMonthlyQuota) * 100))
                      : 100;

                  return (
                    <div
                      key={row.tenantId}
                      style={{
                        backgroundColor: '#fff',
                        border: '1px solid #e5e7eb',
                        borderRadius: '8px',
                        padding: '14px 18px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '12px',
                      }}
                    >
                      <div style={{ minWidth: '220px', flex: '1 1 260px' }}>
                        <div style={{ fontWeight: 600, fontSize: '15px', marginBottom: '4px' }}>
                          {biz?.displayName || row.tenantId}
                        </div>
                        <div style={{ fontSize: '12px', color: '#4b5563', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                          <span>
                            Drafts: <strong>{row.draftsGenerated} / {row.aiMonthlyQuota}</strong> ({pct}%)
                          </span>
                          <span>Sessions: {row.sessionsCreated}</span>
                          <span>Quota Blocked: {row.quotaBlockedCount}</span>
                          <span>Rejected Inputs: {row.insufficientContextCount + row.guardrailRejectedCount}</span>
                        </div>
                      </div>

                      {biz && (
                        <button
                          type="button"
                          onClick={() => openBusinessWorkspace(biz, 'settings')}
                          style={{
                            padding: '6px 12px',
                            backgroundColor: '#f1f5f9',
                            border: '1px solid #cbd5e1',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            fontWeight: 500,
                          }}
                        >
                          Manage Quota &rarr;
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : globalTab === 'audit' ? (
          /* PAGINATED READ-ONLY AUDIT LOGS */
          <OperatorAuditLogsView tenants={tenants} onAccessError={handlePossibleAccessError} />
        ) : (
          /* PLATFORM OVERVIEW & SEARCHABLE BUSINESS DIRECTORY */
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Platform Overview Metrics Strip */}
            {overview && (
              <section aria-label="Platform Overview">
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                    gap: '12px',
                  }}
                >
                  <div style={{ backgroundColor: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '14px 16px' }}>
                    <div style={{ fontSize: '12px', color: '#6b7280' }}>Total Businesses</div>
                    <div style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}>{overview.totalBusinesses}</div>
                    <div style={{ fontSize: '11px', color: '#4b5563', marginTop: '2px' }}>
                      {overview.activeBusinesses} active &bull; {overview.suspendedBusinesses} suspended
                    </div>
                  </div>
                  <div style={{ backgroundColor: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '14px 16px' }}>
                    <div style={{ fontSize: '12px', color: '#6b7280' }}>Locations &amp; QR Codes</div>
                    <div style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}>{overview.activeCampaigns}</div>
                    <div style={{ fontSize: '11px', color: '#4b5563', marginTop: '2px' }}>
                      Active QRs across {overview.totalLocations} locations
                    </div>
                  </div>
                  <div style={{ backgroundColor: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '14px 16px' }}>
                    <div style={{ fontSize: '12px', color: '#6b7280' }}>AI Drafts ({overview.currentMonthKey})</div>
                    <div style={{ fontSize: '24px', fontWeight: 700, color: '#2563eb' }}>
                      {overview.currentMonthDraftsGenerated}
                    </div>
                    <div style={{ fontSize: '11px', color: '#4b5563', marginTop: '2px' }}>
                      {overview.currentMonthSessionsCreated} customer sessions
                    </div>
                  </div>
                  <div style={{ backgroundColor: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '14px 16px' }}>
                    <div style={{ fontSize: '12px', color: '#6b7280' }}>Quota Blocks &amp; Audits</div>
                    <div style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}>
                      {overview.totalAuditEvents}
                    </div>
                    <div style={{ fontSize: '11px', color: '#4b5563', marginTop: '2px' }}>
                      {overview.currentMonthQuotaBlockedCount} quota blocks this month
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Directory Search, Status Filters, and Onboard Trigger */}
            <div
              style={{
                backgroundColor: '#fff',
                border: '1px solid #e5e7eb',
                borderRadius: '8px',
                padding: '16px 20px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: '18px' }}>Managed Business Directory</h2>
                <p style={{ margin: '2px 0 0 0', fontSize: '13px', color: '#6b7280' }}>
                  Select a business to manage locations, services, QR campaigns, quota, or status.
                </p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <form onSubmit={handleSearchSubmit} style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <input
                    type="search"
                    aria-label="Search businesses"
                    placeholder="Search name, slug, contact..."
                    value={dirSearchInput}
                    onChange={(e) => setDirSearchInput(e.target.value)}
                    style={{ padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: '6px', fontSize: '13px', minWidth: '190px' }}
                  />
                  <button
                    type="submit"
                    style={{
                      padding: '7px 12px',
                      backgroundColor: '#f1f5f9',
                      border: '1px solid #cbd5e1',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontSize: '13px',
                    }}
                  >
                    Search
                  </button>
                </form>

                <select
                  aria-label="Filter directory by status"
                  value={dirStatusFilter}
                  onChange={(e) => {
                    setDirStatusFilter(e.target.value as 'all' | 'active' | 'suspended');
                    setDirPage(1);
                  }}
                  style={{
                    padding: '7px 10px',
                    border: '1px solid #d1d5db',
                    borderRadius: '6px',
                    fontSize: '13px',
                    backgroundColor: '#fff',
                  }}
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active Only</option>
                  <option value="suspended">Suspended Only</option>
                </select>

                <button
                  type="button"
                  onClick={() => setShowOnboardingWizard(true)}
                  style={{
                    padding: '8px 16px',
                    backgroundColor: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontWeight: 600,
                    fontSize: '13px',
                  }}
                >
                  + Onboard Business
                </button>
              </div>
            </div>

            {dirError && (
              <div role="alert" style={{ padding: '12px 16px', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '6px' }}>
                {dirError}
              </div>
            )}

            {/* Directory Rows */}
            {dirLoading ? (
              <p style={{ color: '#6b7280' }}>Loading managed businesses...</p>
            ) : tenants.length === 0 ? (
              <div
                style={{
                  backgroundColor: '#fff',
                  border: '1px dashed #d1d5db',
                  borderRadius: '8px',
                  padding: '40px 24px',
                  textAlign: 'center',
                }}
              >
                <h3 style={{ margin: '0 0 8px 0', fontSize: '17px' }}>No Managed Businesses Found</h3>
                <p style={{ margin: '0 0 16px 0', color: '#6b7280', fontSize: '14px' }}>
                  {dirSearchApplied || dirStatusFilter !== 'all'
                    ? 'Try clearing your search or status filter.'
                    : 'Use the Onboard Business wizard to provision your first client location and QR campaign.'}
                </p>
                {!dirSearchApplied && dirStatusFilter === 'all' && (
                  <button
                    type="button"
                    onClick={() => setShowOnboardingWizard(true)}
                    style={{
                      padding: '9px 18px',
                      backgroundColor: '#2563eb',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    + Onboard First Business
                  </button>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {tenants.map((t) => {
                  const isSuspended = t.status !== 'active';
                  return (
                    <div
                      key={t.id}
                      style={{
                        backgroundColor: isSuspended ? '#fef2f2' : '#fff',
                        border: `1px solid ${isSuspended ? '#fecaca' : '#e5e7eb'}`,
                        borderRadius: '8px',
                        padding: '16px 20px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '12px',
                      }}
                    >
                      <div style={{ flex: '1 1 280px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span
                            aria-hidden="true"
                            style={{
                              width: '12px',
                              height: '12px',
                              borderRadius: '3px',
                              backgroundColor: t.brandColor || '#2563EB',
                            }}
                          />
                          <strong style={{ fontSize: '16px', color: '#0f172a' }}>{t.displayName}</strong>
                          <code style={{ fontSize: '11px', color: '#64748b', backgroundColor: '#f1f5f9', padding: '1px 6px', borderRadius: '4px' }}>
                            {t.slug}
                          </code>
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: '9999px',
                              backgroundColor: isSuspended ? '#fee2e2' : '#dcfce7',
                              color: isSuspended ? '#991b1b' : '#15803d',
                            }}
                          >
                            {t.status.toUpperCase()}
                          </span>
                        </div>

                        <div style={{ fontSize: '12px', color: '#4b5563', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                          {t.ownerContactName && <span>Contact: {t.ownerContactName}</span>}
                          {t.ownerContactEmail && <span>{t.ownerContactEmail}</span>}
                          {t.summary && (
                            <>
                              <span>
                                Locations: {t.summary.activeLocationCount}/{t.summary.locationCount}
                              </span>
                              <span>Active QRs: {t.summary.activeCampaignCount}</span>
                              <span>
                                Monthly AI: {t.summary.currentMonthDraftsGenerated}/{t.summary.aiMonthlyQuota}
                              </span>
                              <span>Plan: {t.summary.plan}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => openBusinessWorkspace(t, 'locations')}
                        style={{
                          padding: '8px 14px',
                          backgroundColor: '#0f172a',
                          color: '#fff',
                          border: 'none',
                          borderRadius: '6px',
                          cursor: 'pointer',
                          fontWeight: 500,
                          fontSize: '13px',
                        }}
                      >
                        Manage Business &rarr;
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Directory Pagination */}
            {totalDirPages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px' }}>
                <button
                  type="button"
                  disabled={dirPage <= 1}
                  onClick={() => setDirPage((p) => Math.max(1, p - 1))}
                  style={{
                    padding: '6px 12px',
                    border: '1px solid #d1d5db',
                    borderRadius: '6px',
                    backgroundColor: '#fff',
                    cursor: dirPage <= 1 ? 'not-allowed' : 'pointer',
                    opacity: dirPage <= 1 ? 0.5 : 1,
                  }}
                >
                  &larr; Previous
                </button>
                <span style={{ fontSize: '13px', color: '#4b5563' }}>
                  Page {dirPage} of {totalDirPages} ({dirTotal} businesses)
                </span>
                <button
                  type="button"
                  disabled={dirPage >= totalDirPages}
                  onClick={() => setDirPage((p) => Math.min(totalDirPages, p + 1))}
                  style={{
                    padding: '6px 12px',
                    border: '1px solid #d1d5db',
                    borderRadius: '6px',
                    backgroundColor: '#fff',
                    cursor: dirPage >= totalDirPages ? 'not-allowed' : 'pointer',
                    opacity: dirPage >= totalDirPages ? 0.5 : 1,
                  }}
                >
                  Next &rarr;
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Business Onboarding Wizard Modal */}
      {showOnboardingWizard && (
        <OperatorOnboardingModal
          onClose={() => setShowOnboardingWizard(false)}
          onAccessError={handlePossibleAccessError}
          onOnboarded={async (newTenant) => {
            setShowOnboardingWizard(false);
            setBannerMessage(`Successfully onboarded "${newTenant.displayName}".`);
            await Promise.all([fetchOverview(), fetchDirectory()]);
            await openBusinessWorkspace(newTenant, 'locations');
          }}
        />
      )}
    </div>
  );
}
