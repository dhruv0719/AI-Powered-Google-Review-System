import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OperatorLogin } from './OperatorLogin.js';
import { api } from '../api.js';
import { AuthResponseDTO, ErrorCodes } from '@review-system/shared';

describe('OperatorLogin Component Tests', () => {
  const mockOperatorAuth: AuthResponseDTO = {
    user: {
      id: 'usr_op_1',
      email: 'operator@platform.test',
      fullName: 'Solo Founder',
      isPlatformAdmin: true,
      isActive: true,
      lastLoginAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
    activeTenant: null,
    availableTenants: [],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. renders pure operator login form without any self-service registration UI or api.register method', () => {
    render(<OperatorLogin onAuthSuccess={vi.fn()} />);

    expect(screen.getByTestId('operator-login-form')).toBeInTheDocument();
    expect(screen.getByText('Operator Console')).toBeInTheDocument();
    expect(screen.getByTestId('operator-login-email-input')).toBeInTheDocument();
    expect(screen.getByTestId('operator-login-password-input')).toBeInTheDocument();
    expect(screen.getByTestId('operator-login-submit-button')).toHaveTextContent(/Sign In/i);

    // Self-service registration elements must be completely absent
    expect(screen.queryByTestId('auth-mode-register-tab')).not.toBeInTheDocument();
    expect(screen.queryByTestId('register-business-name-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('register-full-name-input')).not.toBeInTheDocument();
    expect(screen.queryByText(/Register Business/i)).not.toBeInTheDocument();
    expect((api as any).register).toBeUndefined();
    expect((api as any).switchTenant).toBeUndefined();
  });

  it('2. validates email format and requires non-empty password without imposing client min-length on login', async () => {
    const loginSpy = vi.spyOn(api, 'login').mockResolvedValue(mockOperatorAuth);
    const onAuthSuccess = vi.fn();

    render(<OperatorLogin onAuthSuccess={onAuthSuccess} />);

    // Empty submit shows required field errors without invoking api.login
    fireEvent.click(screen.getByTestId('operator-login-submit-button'));
    expect(screen.getByTestId('email-error')).toHaveTextContent(/Email address is required/i);
    expect(screen.getByTestId('password-error')).toHaveTextContent(/Password is required/i);
    expect(loginSpy).not.toHaveBeenCalled();

    // Valid email + short password still allowed to reach backend authentication check
    fireEvent.change(screen.getByTestId('operator-login-email-input'), {
      target: { value: 'operator@platform.test' },
    });
    fireEvent.change(screen.getByTestId('operator-login-password-input'), {
      target: { value: 'pass' },
    });
    fireEvent.click(screen.getByTestId('operator-login-submit-button'));

    await waitFor(() => {
      expect(loginSpy).toHaveBeenCalledWith({
        email: 'operator@platform.test',
        password: 'pass',
      });
    });
    expect(onAuthSuccess).toHaveBeenCalledWith(mockOperatorAuth);
  });

  it('3. fails closed in UI if returned user lacks isPlatformAdmin privilege', async () => {
    const nonAdminResponse: AuthResponseDTO = {
      ...mockOperatorAuth,
      user: {
        ...mockOperatorAuth.user,
        isPlatformAdmin: false,
      },
    };
    vi.spyOn(api, 'login').mockResolvedValue(nonAdminResponse);
    const onAuthSuccess = vi.fn();

    render(<OperatorLogin onAuthSuccess={onAuthSuccess} />);

    fireEvent.change(screen.getByTestId('operator-login-email-input'), {
      target: { value: 'owner@example.com' },
    });
    fireEvent.change(screen.getByTestId('operator-login-password-input'), {
      target: { value: 'Password123!' },
    });
    fireEvent.click(screen.getByTestId('operator-login-submit-button'));

    await waitFor(() => {
      expect(screen.getByTestId('operator-login-error-banner')).toBeInTheDocument();
    });

    expect(screen.getByTestId('operator-login-error-banner')).toHaveTextContent(
      /Platform operator privileges are required/i
    );
    expect(onAuthSuccess).not.toHaveBeenCalled();
  });

  it('4. displays clear messages on 401 INVALID_CREDENTIALS, 403 FORBIDDEN, and 429 RATE_LIMITED', async () => {
    const onAuthSuccess = vi.fn();

    const forbiddenErr = new Error('Forbidden');
    (forbiddenErr as any).code = ErrorCodes.FORBIDDEN;
    vi.spyOn(api, 'login').mockRejectedValueOnce(forbiddenErr);

    render(<OperatorLogin onAuthSuccess={onAuthSuccess} />);

    fireEvent.change(screen.getByTestId('operator-login-email-input'), {
      target: { value: 'nonadmin@example.com' },
    });
    fireEvent.change(screen.getByTestId('operator-login-password-input'), {
      target: { value: 'StrongPass123!' },
    });
    fireEvent.click(screen.getByTestId('operator-login-submit-button'));

    await waitFor(() => {
      expect(screen.getByTestId('operator-login-error-banner')).toHaveTextContent(
        /Platform operator privileges are required/i
      );
    });

    const invalidErr = new Error('Invalid email or password');
    (invalidErr as any).code = ErrorCodes.INVALID_CREDENTIALS;
    vi.spyOn(api, 'login').mockRejectedValueOnce(invalidErr);

    fireEvent.click(screen.getByTestId('operator-login-submit-button'));
    await waitFor(() => {
      expect(screen.getByTestId('operator-login-error-banner')).toHaveTextContent(
        /Invalid email or password/i
      );
    });

    const rateErr = new Error('Too many login attempts. Please try again in a few minutes.');
    (rateErr as any).code = ErrorCodes.RATE_LIMITED;
    vi.spyOn(api, 'login').mockRejectedValueOnce(rateErr);

    fireEvent.click(screen.getByTestId('operator-login-submit-button'));
    await waitFor(() => {
      expect(screen.getByTestId('operator-login-error-banner')).toHaveTextContent(
        /Too many login attempts/i
      );
    });
  });

  it('5. prevents duplicate submissions via synchronous ref lock', async () => {
    let resolveLogin: (val: AuthResponseDTO) => void;
    const slowLogin = new Promise<AuthResponseDTO>((resolve) => {
      resolveLogin = resolve;
    });
    const loginSpy = vi.spyOn(api, 'login').mockImplementation(() => slowLogin);

    render(<OperatorLogin onAuthSuccess={vi.fn()} />);

    fireEvent.change(screen.getByTestId('operator-login-email-input'), {
      target: { value: 'operator@platform.test' },
    });
    fireEvent.change(screen.getByTestId('operator-login-password-input'), {
      target: { value: 'OperatorPass123!' },
    });

    const submitBtn = screen.getByTestId('operator-login-submit-button');
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    expect(loginSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveLogin!(mockOperatorAuth);
    });
  });
});
