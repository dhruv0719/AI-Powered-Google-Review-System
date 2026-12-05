import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OperatorPortal } from './OperatorPortal.js';
import { api } from '../api.js';
import { AuthResponseDTO, LocationDTO, TenantDTO } from '@review-system/shared';

describe('OperatorPortal Component Tests', () => {
  const tenantOne: TenantDTO = {
    id: 'tnt_1',
    slug: 'apex-detailing',
    displayName: 'Apex Detailing',
    role: 'owner',
    status: 'active',
    brandColor: '#2563EB',
  };

  const tenantTwoSuspended: TenantDTO = {
    id: 'tnt_2',
    slug: 'suspended-garage',
    displayName: 'Suspended Garage',
    role: 'owner',
    status: 'suspended',
    brandColor: '#0F172A',
  };

  const mockAuthWithTenants: AuthResponseDTO = {
    user: {
      id: 'usr_op_1',
      email: 'operator@platform.test',
      fullName: 'Solo Founder',
      isPlatformAdmin: true,
      isActive: true,
      lastLoginAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
    activeTenant: tenantOne,
    availableTenants: [tenantOne, tenantTwoSuspended],
  };

  const mockAuthZeroTenants: AuthResponseDTO = {
    user: mockAuthWithTenants.user,
    activeTenant: null,
    availableTenants: [],
  };

  const sampleLocation: LocationDTO = {
    id: 'loc_1',
    tenantId: 'tnt_1',
    name: 'Main Studio',
    address: '100 Car Way',
    city: 'Surat',
    state: 'Gujarat',
    postalCode: '395009',
    phone: '+919876543210',
    googleReviewUrl: 'https://g.page/r/test/review',
    isPrimary: true,
    isActive: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. restores operator session on mount and renders managed console without showing (owner) role labels', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue(mockAuthWithTenants);
    const locSpy = vi.spyOn(api, 'getLocations').mockResolvedValue({
      locations: [sampleLocation],
    });

    render(<OperatorPortal />);

    await waitFor(() => {
      expect(screen.getByText('Operator Console')).toBeInTheDocument();
    });

    expect(screen.getByText('Solo Founder')).toBeInTheDocument();
    expect(screen.getByTestId('operator-logout-button')).toBeInTheDocument();
    expect(locSpy).toHaveBeenCalledWith('tnt_1');

    const select = screen.getByTestId('operator-tenant-select');
    expect(select).toHaveTextContent('Apex Detailing');
    expect(select).toHaveTextContent('Suspended Garage (suspended)');
    expect(select).not.toHaveTextContent('(owner)');
  });

  it('2. renders OperatorLogin when unauthenticated or when getMe returns a non-admin user', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValueOnce({
      ...mockAuthWithTenants,
      user: { ...mockAuthWithTenants.user, isPlatformAdmin: false },
    });

    render(<OperatorPortal />);

    await waitFor(() => {
      expect(screen.getByTestId('operator-login-form')).toBeInTheDocument();
    });
    expect(screen.getByTestId('operator-login-error-banner')).toHaveTextContent(
      /Platform operator privileges are required/i
    );
  });

  it('3. allows operator with 0 businesses to stay signed in and onboard first business (brandColor-only, no logoUrl)', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue(mockAuthZeroTenants);
    const createTenantSpy = vi.spyOn(api, 'createTenant').mockResolvedValue(tenantOne);
    const getLocSpy = vi.spyOn(api, 'getLocations').mockResolvedValue({ locations: [] });

    render(<OperatorPortal />);

    await waitFor(() => {
      expect(screen.getByTestId('operator-create-business-card')).toBeInTheDocument();
    });

    expect(screen.getByText(/Create Your First Managed Business/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Logo URL/i)).not.toBeInTheDocument();
    expect(getLocSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('operator-new-business-name-input'), {
      target: { value: 'Apex Detailing' },
    });
    fireEvent.click(screen.getByTestId('operator-create-business-submit'));

    await waitFor(() => {
      expect(createTenantSpy).toHaveBeenCalledWith({
        displayName: 'Apex Detailing',
        brandColor: '#2563EB',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('operator-tenant-select')).toHaveValue('tnt_1');
    });
    await waitFor(() => {
      expect(getLocSpy).toHaveBeenCalledWith('tnt_1', 'all');
    });
  });

  it('4. switches selected business statelessly in UI and surfaces suspended business notice cleanly', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue(mockAuthWithTenants);
    const locSpy = vi.spyOn(api, 'getLocations').mockResolvedValue({ locations: [] });

    render(<OperatorPortal />);

    await waitFor(() => {
      expect(screen.getByTestId('operator-tenant-select')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('operator-tenant-select'), {
      target: { value: 'tnt_2' },
    });

    await waitFor(() => {
      expect(locSpy).toHaveBeenCalledWith('tnt_2');
    });
    expect(screen.getByTestId('operator-suspended-banner')).toBeInTheDocument();
  });

  it('5. handles location-loading failure without clearing operator authentication', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue(mockAuthWithTenants);
    vi.spyOn(api, 'getLocations').mockRejectedValue(new Error('Locations DB unavailable'));

    render(<OperatorPortal />);

    await waitFor(() => {
      expect(screen.getByText('Solo Founder')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('operator-login-form')).not.toBeInTheDocument();
  });

  it('6. handles logout success and preserves session on logout failure', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue(mockAuthWithTenants);
    vi.spyOn(api, 'getLocations').mockResolvedValue({ locations: [] });
    const logoutSpy = vi
      .spyOn(api, 'logout')
      .mockRejectedValueOnce(new Error('Network error logging out'))
      .mockResolvedValueOnce({ status: 'logged_out' });

    render(<OperatorPortal />);

    await waitFor(() => {
      expect(screen.getByTestId('operator-logout-button')).toBeInTheDocument();
    });

    // Logout error keeps operator logged in
    fireEvent.click(screen.getByTestId('operator-logout-button'));
    await waitFor(() => {
      expect(screen.getByTestId('operator-logout-error')).toHaveTextContent(
        /Network error logging out/i
      );
    });
    expect(screen.getByText('Solo Founder')).toBeInTheDocument();

    // Retry succeeds and transitions back to OperatorLogin
    fireEvent.click(screen.getByTestId('operator-logout-button'));
    await waitFor(() => {
      expect(screen.getByTestId('operator-login-form')).toBeInTheDocument();
    });
    expect(logoutSpy).toHaveBeenCalledTimes(2);
  });
});
