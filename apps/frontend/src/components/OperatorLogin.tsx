import React, { useState, useRef } from 'react';
import { AuthResponseDTO, ErrorCodes } from '@review-system/shared';
import { api } from '../api.js';

export interface OperatorLoginProps {
  onAuthSuccess: (authData: AuthResponseDTO) => void;
  externalError?: string | null;
}

export function OperatorLogin({ onAuthSuccess, externalError = null }: OperatorLoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(externalError);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Synchronous lock prevents duplicate concurrent login submissions
  const isSubmittingRef = useRef(false);

  const validateForm = (): boolean => {
    const errors: Record<string, string> = {};
    const trimmedEmail = email.trim();

    if (!trimmedEmail) {
      errors.email = 'Email address is required';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      errors.email = 'Please enter a valid email address';
    }

    if (!password) {
      errors.password = 'Password is required';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (isSubmittingRef.current) {
      return;
    }

    if (!validateForm()) {
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const res = await api.login({
        email: email.trim(),
        password,
      });

      if (!res.user?.isPlatformAdmin) {
        setErrorMessage('Access denied. Platform operator privileges are required.');
        return;
      }

      onAuthSuccess(res);
    } catch (err: any) {
      const code = err?.code;
      if (code === ErrorCodes.INVALID_CREDENTIALS) {
        setErrorMessage('Invalid email or password.');
      } else if (code === ErrorCodes.FORBIDDEN) {
        setErrorMessage('Access denied. Platform operator privileges are required.');
      } else if (code === ErrorCodes.RATE_LIMITED) {
        setErrorMessage(
          err.message || 'Too many login attempts. Please try again in a few minutes.'
        );
      } else if (code === ErrorCodes.VALIDATION_ERROR && Array.isArray(err?.details)) {
        const backendFieldErrors: Record<string, string> = {};
        for (const detail of err.details) {
          if (detail.field) {
            backendFieldErrors[detail.field] = detail.issue;
          }
        }
        setFieldErrors(backendFieldErrors);
        setErrorMessage('Please check the highlighted fields below.');
      } else {
        setErrorMessage(err?.message || 'Authentication failed. Please try again.');
      }
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const displayedError = errorMessage || externalError;

  return (
    <div
      data-testid="operator-login-form"
      style={{
        maxWidth: '440px',
        margin: '60px auto',
        fontFamily: 'sans-serif',
        padding: '32px 24px',
        backgroundColor: '#ffffff',
        border: '1px solid #e5e7eb',
        borderRadius: '12px',
        boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -2px rgba(0, 0, 0, 0.05)',
      }}
    >
      <div style={{ textAlign: 'center', marginBottom: '24px' }}>
        <h2
          style={{
            margin: '0 0 8px 0',
            fontSize: '22px',
            fontWeight: 700,
            color: '#111827',
          }}
        >
          Operator Console
        </h2>
        <p style={{ margin: 0, fontSize: '14px', color: '#6b7280' }}>
          Sign in with your platform operator credentials to manage businesses and QR campaigns
        </p>
      </div>

      {displayedError && (
        <div
          role="alert"
          aria-live="polite"
          data-testid="operator-login-error-banner"
          style={{
            padding: '12px 14px',
            backgroundColor: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#991b1b',
            borderRadius: '8px',
            fontSize: '14px',
            marginBottom: '20px',
          }}
        >
          {displayedError}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate>
        <div style={{ marginBottom: '16px' }}>
          <label
            htmlFor="operator-login-email"
            style={{
              display: 'block',
              fontSize: '14px',
              fontWeight: 600,
              color: '#374151',
              marginBottom: '6px',
            }}
          >
            Email Address
          </label>
          <input
            id="operator-login-email"
            data-testid="operator-login-email-input"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: '' }));
            }}
            placeholder="operator@example.com"
            disabled={isSubmitting}
            style={{
              width: '100%',
              padding: '10px 12px',
              fontSize: '16px',
              borderRadius: '8px',
              border: fieldErrors.email ? '1px solid #dc2626' : '1px solid #d1d5db',
              boxSizing: 'border-box',
              outline: 'none',
            }}
          />
          {fieldErrors.email && (
            <p
              data-testid="email-error"
              style={{ margin: '6px 0 0 0', fontSize: '13px', color: '#dc2626' }}
            >
              {fieldErrors.email}
            </p>
          )}
        </div>

        <div style={{ marginBottom: '24px' }}>
          <label
            htmlFor="operator-login-password"
            style={{
              display: 'block',
              fontSize: '14px',
              fontWeight: 600,
              color: '#374151',
              marginBottom: '6px',
            }}
          >
            Password
          </label>
          <input
            id="operator-login-password"
            data-testid="operator-login-password-input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: '' }));
            }}
            placeholder="Enter password"
            disabled={isSubmitting}
            style={{
              width: '100%',
              padding: '10px 12px',
              fontSize: '16px',
              borderRadius: '8px',
              border: fieldErrors.password ? '1px solid #dc2626' : '1px solid #d1d5db',
              boxSizing: 'border-box',
              outline: 'none',
            }}
          />
          {fieldErrors.password && (
            <p
              data-testid="password-error"
              style={{ margin: '6px 0 0 0', fontSize: '13px', color: '#dc2626' }}
            >
              {fieldErrors.password}
            </p>
          )}
        </div>

        <button
          type="submit"
          data-testid="operator-login-submit-button"
          disabled={isSubmitting}
          className="touch-press"
          style={{
            width: '100%',
            padding: '12px 16px',
            backgroundColor: isSubmitting ? '#93c5fd' : '#2563eb',
            color: '#ffffff',
            border: 'none',
            borderRadius: '8px',
            fontSize: '16px',
            fontWeight: 600,
            cursor: isSubmitting ? 'not-allowed' : 'pointer',
            minHeight: '48px',
            transition: 'background-color 0.15s ease',
          }}
        >
          {isSubmitting ? 'Signing In...' : 'Sign In'}
        </button>
      </form>
    </div>
  );
}
