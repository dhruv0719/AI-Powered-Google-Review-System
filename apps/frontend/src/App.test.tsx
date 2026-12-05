import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from './App.js';
import { publicApi } from './services/publicApi.js';
import { api } from './api.js';

describe('App Routing', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. should route /q/:code to QRScanLanding', async () => {
    vi.spyOn(publicApi, 'resolvePublicCampaign').mockResolvedValue({
      tenant: { displayName: 'Harsh Custom Car Accessories', brandColor: '#2563EB' },
      location: {
        name: 'Main Showroom',
        address: 'Adajan Road',
        city: 'Surat',
        googleReviewUrl: 'https://g.page/r/test/review',
      },
      services: [],
    });

    render(
      <MemoryRouter initialEntries={['/q/q_testCode1234567890']}>
        <AppRoutes />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('business-name')).toBeInTheDocument();
    });

    expect(screen.getByTestId('business-name')).toHaveTextContent(
      'Harsh Custom Car Accessories'
    );
    expect(screen.getByTestId('google-review-cta')).toBeInTheDocument();

    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(screen.getByTestId('customer-layout-footer')).toHaveTextContent(
      'Powered by Review System'
    );
  });

  it('2. should route / to neutral public landing with NO login, registration, or /operator links', () => {
    const getMeSpy = vi.spyOn(api, 'getMe');

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(screen.getByTestId('public-service-home')).toBeInTheDocument();
    expect(screen.getByText('Customer Review Assistance')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-login-form')).not.toBeInTheDocument();
    expect(screen.queryByText(/Register Business/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Operator Console/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(getMeSpy).not.toHaveBeenCalled();
  });

  it('3. should route unknown paths to neutral public landing without exposing operator portal', () => {
    render(
      <MemoryRouter initialEntries={['/unknown-owner-path']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(screen.getByTestId('public-service-home')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-login-form')).not.toBeInTheDocument();
  });

  it('4. should route /operator to OperatorPortal showing OperatorLogin without self-service registration', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new Error('Unauthorized'));

    render(
      <MemoryRouter initialEntries={['/operator']}>
        <AppRoutes />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('operator-login-form')).toBeInTheDocument();
    });

    expect(screen.getByText('Operator Console')).toBeInTheDocument();
    expect(screen.getByTestId('operator-login-email-input')).toBeInTheDocument();
    expect(screen.getByTestId('operator-login-password-input')).toBeInTheDocument();
    expect(screen.getByTestId('operator-login-submit-button')).toHaveTextContent(/Sign In/i);
    expect(screen.queryByTestId('auth-mode-register-tab')).not.toBeInTheDocument();
    expect(screen.queryByTestId('register-business-name-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('customer-layout-footer')).not.toBeInTheDocument();
  });
});
