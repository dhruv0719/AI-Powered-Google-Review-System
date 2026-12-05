import React, { useState, useEffect } from 'react';
import { TenantDTO, UserDTO, LocationDTO, AuthResponseDTO } from '@review-system/shared';
import { api } from '../api.js';
import { OperatorLogin } from './OperatorLogin.js';
import { LocationsView } from './LocationsView.js';
import { ServicesView } from './ServicesView.js';
import { CampaignsView } from './CampaignsView.js';
import { FeedbackInboxView } from './FeedbackInboxView.js';
import { ProfileView } from './ProfileView.js';

export function OperatorPortal() {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [availableTenants, setAvailableTenants] = useState<TenantDTO[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'locations' | 'feedback' | 'profile'>('locations');
  const [selectedLocationForServices, setSelectedLocationForServices] = useState<LocationDTO | null>(null);
  const [selectedLocationForCampaigns, setSelectedLocationForCampaigns] = useState<LocationDTO | null>(null);
  const [locations, setLocations] = useState<LocationDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Create-business inline onboarding form (brandColor-only policy; no arbitrary logoUrl)
  const [showCreateBusiness, setShowCreateBusiness] = useState(false);
  const [newBusinessName, setNewBusinessName] = useState('');
  const [newBusinessColor, setNewBusinessColor] = useState('#2563EB');
  const [creatingBusiness, setCreatingBusiness] = useState(false);

  const selectedTenant =
    availableTenants.find((t) => t.id === selectedTenantId) ??
    availableTenants[0] ??
    null;

  const loadLocationsForTenant = async (tenantId: string) => {
    try {
      const locRes = await api.getLocations(tenantId);
      setLocations(locRes.locations);
    } catch (locErr: any) {
      // Handled separately from operator authentication failure
      console.warn('[OperatorPortal] Location loading failure:', locErr);
    }
  };

  const fetchSession = async () => {
    try {
      setLoading(true);
      setError(null);
      setAuthError(null);
      const res = await api.getMe();

      if (!res.user?.isPlatformAdmin) {
        setUser(null);
        setAvailableTenants([]);
        setSelectedTenantId(null);
        setAuthError('Access denied. Platform operator privileges are required.');
        return;
      }

      setUser(res.user);
      setAvailableTenants(res.availableTenants);

      const initialTenant =
        res.availableTenants.find((t) => t.id === res.activeTenant?.id) ??
        res.activeTenant ??
        res.availableTenants[0] ??
        null;

      setSelectedTenantId(initialTenant?.id ?? null);
      if (initialTenant) {
        await loadLocationsForTenant(initialTenant.id);
      } else {
        setLocations([]);
      }
    } catch {
      setUser(null);
      setAvailableTenants([]);
      setSelectedTenantId(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSession();
  }, []);

  const handleAuthSuccess = async (authData: AuthResponseDTO) => {
    if (!authData.user?.isPlatformAdmin) {
      setAuthError('Access denied. Platform operator privileges are required.');
      return;
    }

    setUser(authData.user);
    setAvailableTenants(authData.availableTenants);
    setAuthError(null);
    setError(null);
    setLogoutError(null);

    const initialTenant =
      authData.availableTenants.find((t) => t.id === authData.activeTenant?.id) ??
      authData.activeTenant ??
      authData.availableTenants[0] ??
      null;

    setSelectedTenantId(initialTenant?.id ?? null);
    if (initialTenant) {
      await loadLocationsForTenant(initialTenant.id);
    } else {
      setLocations([]);
    }
  };

  const handleLogout = async () => {
    try {
      setIsLoggingOut(true);
      setLogoutError(null);
      await api.logout();
      setUser(null);
      setAvailableTenants([]);
      setSelectedTenantId(null);
      setLocations([]);
      setSelectedLocationForServices(null);
      setSelectedLocationForCampaigns(null);
      setError(null);
      setAuthError(null);
    } catch (err: any) {
      // Do not clear client session state if server logout fails
      setLogoutError(err?.message || 'Failed to log out. Please try again.');
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleSelectTenant = async (tenantId: string) => {
    setError(null);
    setSelectedLocationForServices(null);
    setSelectedLocationForCampaigns(null);
    setSelectedTenantId(tenantId);
    await loadLocationsForTenant(tenantId);
  };

  const handleCreateBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBusinessName.trim()) return;

    try {
      setCreatingBusiness(true);
      setError(null);
      const created = await api.createTenant({
        displayName: newBusinessName.trim(),
        brandColor: newBusinessColor,
      });

      setAvailableTenants((prev) => [...prev, created]);
      setSelectedTenantId(created.id);
      setSelectedLocationForServices(null);
      setSelectedLocationForCampaigns(null);
      setActiveTab('locations');
      setLocations([]);
      setNewBusinessName('');
      setNewBusinessColor('#2563EB');
      setShowCreateBusiness(false);
    } catch (err: any) {
      setError(err?.message || 'Failed to create business');
    } finally {
      setCreatingBusiness(false);
    }
  };

  if (loading) {
    return (
      <div
        data-testid="operator-loading"
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          height: '100vh',
          fontFamily: 'sans-serif',
          color: '#6b7280',
        }}
      >
        Loading operator console...
      </div>
    );
  }

  if (!user || !user.isPlatformAdmin) {
    return <OperatorLogin onAuthSuccess={handleAuthSuccess} externalError={authError} />;
  }

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#f3f4f6', fontFamily: 'sans-serif' }}>
      {/* Top Navigation Bar */}
      <header
        style={{
          backgroundColor: '#fff',
          borderBottom: '1px solid #e5e7eb',
          padding: '12px 24px',
        }}
      >
        <div
          style={{
            maxWidth: '1000px',
            margin: '0 auto',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '18px', fontWeight: 700, color: '#1e40af' }}>
              Operator Console
            </span>

            {selectedTenant && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '12px', color: '#6b7280' }}>Business:</span>
                <select
                  data-testid="operator-tenant-select"
                  value={selectedTenant.id}
                  onChange={(e) => handleSelectTenant(e.target.value)}
                  style={{
                    padding: '4px 8px',
                    fontSize: '13px',
                    borderRadius: '4px',
                    border: '1px solid #d1d5db',
                  }}
                >
                  {availableTenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.displayName}
                      {t.status !== 'active' ? ` (${t.status})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              data-testid="operator-new-business-toggle"
              onClick={() => setShowCreateBusiness((prev) => !prev)}
              style={{
                padding: '5px 10px',
                fontSize: '12px',
                fontWeight: 600,
                color: '#1d4ed8',
                backgroundColor: '#eff6ff',
                border: '1px solid #bfdbfe',
                borderRadius: '6px',
                cursor: 'pointer',
              }}
            >
              {showCreateBusiness ? 'Close' : '+ New Business'}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '16px', fontSize: '13px' }}>
            <span style={{ color: '#4b5563' }}>
              Operator: <strong>{user.fullName}</strong>
            </span>
            <button
              type="button"
              data-testid="operator-logout-button"
              onClick={handleLogout}
              disabled={isLoggingOut}
              className="touch-press"
              style={{
                padding: '6px 14px',
                fontSize: '13px',
                fontWeight: 600,
                color: '#dc2626',
                backgroundColor: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '6px',
                cursor: isLoggingOut ? 'not-allowed' : 'pointer',
                minHeight: '36px',
              }}
            >
              {isLoggingOut ? 'Logging out...' : 'Log Out'}
            </button>
          </div>
        </div>
      </header>

      {/* General dashboard error banner */}
      {error && (
        <div
          role="alert"
          aria-live="polite"
          data-testid="operator-dashboard-error"
          style={{
            maxWidth: '1000px',
            margin: '16px auto 0',
            padding: '12px 16px',
            backgroundColor: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#991b1b',
            borderRadius: '6px',
            fontSize: '14px',
          }}
        >
          {error}
        </div>
      )}

      {/* Logout error banner */}
      {logoutError && (
        <div
          role="alert"
          aria-live="polite"
          data-testid="operator-logout-error"
          style={{
            maxWidth: '1000px',
            margin: '16px auto 0',
            padding: '12px 16px',
            backgroundColor: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#991b1b',
            borderRadius: '6px',
            fontSize: '14px',
          }}
        >
          {logoutError}
        </div>
      )}

      {/* Business creation card (when toggled OR when zero businesses exist yet) */}
      {(showCreateBusiness || !selectedTenant) && (
        <section
          data-testid="operator-create-business-card"
          style={{
            maxWidth: '640px',
            margin: '24px auto 0',
            backgroundColor: '#ffffff',
            border: '1px solid #e5e7eb',
            borderRadius: '10px',
            padding: '20px 24px',
          }}
        >
          <h2 style={{ margin: '0 0 6px 0', fontSize: '17px', fontWeight: 700, color: '#111827' }}>
            {selectedTenant ? 'Add Managed Business' : 'Create Your First Managed Business'}
          </h2>
          <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#6b7280' }}>
            {selectedTenant
              ? 'Create a new business workspace to configure its locations, services, and QR campaigns.'
              : 'No businesses exist yet. Add a client business below to configure its Google review flow.'}
          </p>

          <form onSubmit={handleCreateBusiness} style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 240px' }}>
              <label
                htmlFor="new-business-name"
                style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '4px', color: '#374151' }}
              >
                Business Name *
              </label>
              <input
                id="new-business-name"
                data-testid="operator-new-business-name-input"
                type="text"
                required
                minLength={2}
                value={newBusinessName}
                onChange={(e) => setNewBusinessName(e.target.value)}
                placeholder="e.g. Apex Auto Spa"
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  fontSize: '14px',
                  border: '1px solid #d1d5db',
                  borderRadius: '6px',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <div>
              <label
                htmlFor="new-business-color"
                style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '4px', color: '#374151' }}
              >
                Brand Color
              </label>
              <input
                id="new-business-color"
                data-testid="operator-new-business-color-input"
                type="color"
                value={newBusinessColor}
                onChange={(e) => setNewBusinessColor(e.target.value)}
                style={{
                  height: '38px',
                  width: '56px',
                  padding: '2px',
                  border: '1px solid #d1d5db',
                  borderRadius: '6px',
                  backgroundColor: '#ffffff',
                }}
              />
            </div>

            <button
              type="submit"
              data-testid="operator-create-business-submit"
              disabled={creatingBusiness}
              style={{
                padding: '9px 18px',
                backgroundColor: '#2563eb',
                color: '#ffffff',
                border: 'none',
                borderRadius: '6px',
                fontSize: '14px',
                fontWeight: 600,
                cursor: creatingBusiness ? 'not-allowed' : 'pointer',
              }}
            >
              {creatingBusiness ? 'Creating...' : 'Create Business'}
            </button>
          </form>
        </section>
      )}

      {/* Selected Business Workspace */}
      {selectedTenant && (
        <>
          {selectedTenant.status !== 'active' && (
            <div
              data-testid="operator-suspended-banner"
              style={{
                maxWidth: '1000px',
                margin: '16px auto 0',
                padding: '10px 16px',
                backgroundColor: '#fffbeb',
                border: '1px solid #fde68a',
                color: '#92400e',
                borderRadius: '6px',
                fontSize: '13px',
              }}
            >
              This business is currently <strong>{selectedTenant.status}</strong>. Public QR links are disabled while operator inspection remains open.
            </div>
          )}

          {/* Main Tab Navigation */}
          <div style={{ backgroundColor: '#fff', borderBottom: '1px solid #e5e7eb', marginTop: showCreateBusiness ? '20px' : '0' }}>
            <div
              style={{
                maxWidth: '1000px',
                margin: '0 auto',
                padding: '0 24px',
                display: 'flex',
                gap: '24px',
              }}
            >
              <button
                onClick={() => {
                  setSelectedLocationForServices(null);
                  setSelectedLocationForCampaigns(null);
                  setActiveTab('locations');
                }}
                style={{
                  padding: '12px 0',
                  border: 'none',
                  background: 'none',
                  cursor: 'pointer',
                  fontSize: '14px',
                  fontWeight:
                    activeTab === 'locations' &&
                    !selectedLocationForServices &&
                    !selectedLocationForCampaigns
                      ? 600
                      : 400,
                  color: activeTab === 'locations' ? '#2563eb' : '#6b7280',
                  borderBottom: activeTab === 'locations' ? '2px solid #2563eb' : '2px solid transparent',
                }}
              >
                Locations &amp; Review URLs
              </button>
              <button
                onClick={() => {
                  setSelectedLocationForServices(null);
                  setSelectedLocationForCampaigns(null);
                  setActiveTab('feedback');
                }}
                style={{
                  padding: '12px 0',
                  border: 'none',
                  background: 'none',
                  cursor: 'pointer',
                  fontSize: '14px',
                  fontWeight: activeTab === 'feedback' ? 600 : 400,
                  color: activeTab === 'feedback' ? '#2563eb' : '#6b7280',
                  borderBottom: activeTab === 'feedback' ? '2px solid #2563eb' : '2px solid transparent',
                }}
              >
                Legacy Feedback
              </button>
              <button
                onClick={() => {
                  setSelectedLocationForServices(null);
                  setSelectedLocationForCampaigns(null);
                  setActiveTab('profile');
                }}
                style={{
                  padding: '12px 0',
                  border: 'none',
                  background: 'none',
                  cursor: 'pointer',
                  fontSize: '14px',
                  fontWeight: activeTab === 'profile' ? 600 : 400,
                  color: activeTab === 'profile' ? '#2563eb' : '#6b7280',
                  borderBottom: activeTab === 'profile' ? '2px solid #2563eb' : '2px solid transparent',
                }}
              >
                Business Profile
              </button>
            </div>
          </div>

          {/* Main Content View */}
          <main style={{ maxWidth: '1000px', margin: '24px auto', padding: '0 24px' }}>
            {selectedLocationForServices ? (
              <ServicesView
                tenantId={selectedTenant.id}
                location={selectedLocationForServices}
                onBack={() => setSelectedLocationForServices(null)}
              />
            ) : selectedLocationForCampaigns ? (
              <CampaignsView
                tenantId={selectedTenant.id}
                location={selectedLocationForCampaigns}
                onBack={() => {
                  setSelectedLocationForCampaigns(null);
                  loadLocationsForTenant(selectedTenant.id);
                }}
              />
            ) : activeTab === 'locations' ? (
              <LocationsView
                key={selectedTenant.id}
                tenantId={selectedTenant.id}
                onSelectLocationForServices={(loc) => setSelectedLocationForServices(loc)}
                onSelectLocationForCampaigns={(loc) => setSelectedLocationForCampaigns(loc)}
              />
            ) : activeTab === 'feedback' ? (
              <FeedbackInboxView
                key={selectedTenant.id}
                tenantId={selectedTenant.id}
                locations={locations}
              />
            ) : (
              <ProfileView
                key={selectedTenant.id}
                tenant={selectedTenant}
                onTenantUpdated={(updated) => {
                  setAvailableTenants((prev) =>
                    prev.map((t) => (t.id === updated.id ? updated : t))
                  );
                }}
              />
            )}
          </main>
        </>
      )}
    </div>
  );
}
