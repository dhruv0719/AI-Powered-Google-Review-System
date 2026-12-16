import { useEffect, useState } from 'react';
import {
  AdminTenantDTO,
  BrandVoiceGuidance,
  BusinessAiProfileLimits,
  SubscriptionDTO,
  SubscriptionStatus,
  TenantUsageSummaryDTO,
} from '@review-system/shared';
import { api } from '../api.js';

interface ProfileViewProps {
  tenant: AdminTenantDTO;
  subscription?: SubscriptionDTO | null;
  usage?: TenantUsageSummaryDTO | null;
  onTenantUpdated: (updated: AdminTenantDTO) => void;
  onSubscriptionUpdated?: (updated: SubscriptionDTO) => void;
  onAccessError?: (err: any) => void;
}

const BRAND_SWATCHES = ['#2563EB', '#0F172A', '#059669', '#D97706', '#DC2626', '#7C3AED', '#0284C7'];
const PLAN_OPTIONS = ['pilot_free', 'managed_basic', 'managed_pro', 'custom'] as const;
type PlanOption = (typeof PLAN_OPTIONS)[number];
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function normalizePlan(val?: string | null): PlanOption {
  return (PLAN_OPTIONS as readonly string[]).includes(val || '')
    ? (val as PlanOption)
    : 'pilot_free';
}

function getDefaultMonthKey(): string {
  return new Date().toISOString().slice(0, 7);
}

export function ProfileView({
  tenant,
  subscription: propSubscription,
  usage: propUsage,
  onTenantUpdated,
  onSubscriptionUpdated,
  onAccessError,
}: ProfileViewProps) {
  // Business Settings & Operator CRM State (brandColor-only; NO logoUrl)
  const [displayName, setDisplayName] = useState(tenant.displayName);
  const [brandColor, setBrandColor] = useState(tenant.brandColor || '#2563EB');
  const [ownerContactName, setOwnerContactName] = useState(tenant.ownerContactName || '');
  const [ownerContactEmail, setOwnerContactEmail] = useState(tenant.ownerContactEmail || '');
  const [ownerContactPhone, setOwnerContactPhone] = useState(tenant.ownerContactPhone || '');
  const [operatorNotes, setOperatorNotes] = useState(tenant.operatorNotes || '');

  // Tenant-scoped AI review profile (never exposed on public endpoints)
  const [businessCategory, setBusinessCategory] = useState(tenant.businessCategory || '');
  const [businessDescription, setBusinessDescription] = useState(tenant.businessDescription || '');
  const [brandVoice, setBrandVoice] = useState<keyof typeof BrandVoiceGuidance>(
    (tenant.brandVoice as keyof typeof BrandVoiceGuidance) || 'friendly_professional'
  );
  const [preferredLanguage, setPreferredLanguage] = useState(tenant.preferredLanguage || 'en');
  const [customAiInstructions, setCustomAiInstructions] = useState(
    tenant.customAiInstructions || ''
  );
  const [restrictedClaims, setRestrictedClaims] = useState(tenant.restrictedClaims || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  // Lifecycle Suspend / Reactivate Confirmation State
  const [lifecycleModal, setLifecycleModal] = useState<'suspend' | 'reactivate' | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState('');
  const [savingLifecycle, setSavingLifecycle] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  // Subscription & Configurable Monthly AI Quota State
  const [subscription, setSubscription] = useState<SubscriptionDTO | null>(propSubscription ?? null);
  const [plan, setPlan] = useState<PlanOption>(normalizePlan(propSubscription?.plan));
  const [subStatus, setSubStatus] = useState<SubscriptionStatus>(propSubscription?.status || 'active');
  const [aiMonthlyQuota, setAiMonthlyQuota] = useState(String(propSubscription?.aiMonthlyQuota ?? 200));
  const [amountInr, setAmountInr] = useState(
    propSubscription?.amountInr !== null && propSubscription?.amountInr !== undefined
      ? String(propSubscription.amountInr)
      : ''
  );
  const [billingNotes, setBillingNotes] = useState(propSubscription?.billingNotes || '');
  const [savingSub, setSavingSub] = useState(false);
  const [subMsg, setSubMsg] = useState<string | null>(null);
  const [subError, setSubError] = useState<string | null>(null);

  // Monthly AI Usage Report State
  const [usageMonthKey, setUsageMonthKey] = useState(propUsage?.monthKey || getDefaultMonthKey());
  const [usage, setUsage] = useState<TenantUsageSummaryDTO | null>(propUsage ?? null);
  const [loadingUsage, setLoadingUsage] = useState(false);

  // Sync form inputs when selected tenant or props change
  useEffect(() => {
    setDisplayName(tenant.displayName);
    setBrandColor(tenant.brandColor || '#2563EB');
    setOwnerContactName(tenant.ownerContactName || '');
    setOwnerContactEmail(tenant.ownerContactEmail || '');
    setOwnerContactPhone(tenant.ownerContactPhone || '');
    setOperatorNotes(tenant.operatorNotes || '');
    setBusinessCategory(tenant.businessCategory || '');
    setBusinessDescription(tenant.businessDescription || '');
    setBrandVoice(
      (tenant.brandVoice as keyof typeof BrandVoiceGuidance) || 'friendly_professional'
    );
    setPreferredLanguage(tenant.preferredLanguage || 'en');
    setCustomAiInstructions(tenant.customAiInstructions || '');
    setRestrictedClaims(tenant.restrictedClaims || '');
    setProfileMsg(null);
    setProfileError(null);
  }, [tenant]);

  useEffect(() => {
    if (propSubscription) {
      setSubscription(propSubscription);
      setPlan(normalizePlan(propSubscription.plan));
      setSubStatus(propSubscription.status);
      setAiMonthlyQuota(String(propSubscription.aiMonthlyQuota));
      setAmountInr(
        propSubscription.amountInr !== null && propSubscription.amountInr !== undefined
          ? String(propSubscription.amountInr)
          : ''
      );
      setBillingNotes(propSubscription.billingNotes || '');
    }
  }, [propSubscription]);

  useEffect(() => {
    if (propUsage) {
      setUsage(propUsage);
    }
  }, [propUsage]);

  // Fetch subscription if not provided via props
  useEffect(() => {
    if (propSubscription) return;
    let active = true;
    api
      .getSubscription(tenant.id)
      .then((sub) => {
        if (!active) return;
        setSubscription(sub);
        setPlan(normalizePlan(sub.plan));
        setSubStatus(sub.status);
        setAiMonthlyQuota(String(sub.aiMonthlyQuota));
        setAmountInr(sub.amountInr !== null && sub.amountInr !== undefined ? String(sub.amountInr) : '');
        setBillingNotes(sub.billingNotes || '');
      })
      .catch((err) => {
        if (!active) return;
        if (err?.isAccessAuthError) onAccessError?.(err);
      });
    return () => {
      active = false;
    };
  }, [tenant.id, propSubscription]);

  const loadUsageForMonth = async (monthKey: string) => {
    try {
      setLoadingUsage(true);
      const res = await api.getTenantUsage(tenant.id, monthKey);
      setUsage(res);
    } catch (err: any) {
      if (err?.isAccessAuthError) onAccessError?.(err);
    } finally {
      setLoadingUsage(false);
    }
  };

  useEffect(() => {
    if (propUsage && propUsage.monthKey === usageMonthKey && propUsage.tenantId === tenant.id) {
      return;
    }
    loadUsageForMonth(usageMonthKey);
  }, [tenant.id, usageMonthKey]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setProfileError('Business display name is required.');
      return;
    }
    if (!HEX_COLOR_RE.test(brandColor.trim())) {
      setProfileError('Brand color must be a valid 6-digit hex color (e.g. #2563EB).');
      return;
    }

    try {
      setSavingProfile(true);
      setProfileError(null);
      setProfileMsg(null);
      const updated = await api.updateTenant(tenant.id, {
        displayName: displayName.trim(),
        brandColor: brandColor.trim().toUpperCase(),
        ownerContactName: ownerContactName.trim() || null,
        ownerContactEmail: ownerContactEmail.trim() || null,
        ownerContactPhone: ownerContactPhone.trim() || null,
        operatorNotes: operatorNotes.trim() || null,
        businessCategory: businessCategory.trim() || null,
        businessDescription: businessDescription.trim() || null,
        brandVoice,
        preferredLanguage: preferredLanguage.trim().toLowerCase(),
        customAiInstructions: customAiInstructions.trim() || null,
        restrictedClaims: restrictedClaims.trim() || null,
      });
      onTenantUpdated(updated);
      setProfileMsg('Business settings, AI review profile, and operator CRM notes saved.');
    } catch (err: any) {
      if (err?.isAccessAuthError) onAccessError?.(err);
      setProfileError(err.message || 'Failed to update business settings');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedQuota = parseInt(aiMonthlyQuota, 10);
    if (Number.isNaN(parsedQuota) || parsedQuota < 0 || parsedQuota > 100000) {
      setSubError('Monthly AI quota must be an integer between 0 and 100,000.');
      return;
    }

    let parsedAmount: number | null = null;
    if (amountInr.trim() !== '') {
      parsedAmount = parseInt(amountInr, 10);
      if (Number.isNaN(parsedAmount) || parsedAmount < 0) {
        setSubError('Amount (INR) must be a non-negative integer.');
        return;
      }
    }

    try {
      setSavingSub(true);
      setSubError(null);
      setSubMsg(null);
      const updatedSub = await api.updateSubscription(tenant.id, {
        plan,
        status: subStatus,
        aiMonthlyQuota: parsedQuota,
        amountInr: parsedAmount,
        billingNotes: billingNotes.trim() || null,
      });
      setSubscription(updatedSub);
      onSubscriptionUpdated?.(updatedSub);
      setSubMsg('Subscription plan and monthly AI quota updated.');
      await loadUsageForMonth(usageMonthKey);
    } catch (err: any) {
      if (err?.isAccessAuthError) onAccessError?.(err);
      setSubError(err.message || 'Failed to update subscription');
    } finally {
      setSavingSub(false);
    }
  };

  const handleConfirmLifecycle = async () => {
    if (!lifecycleModal) return;
    try {
      setSavingLifecycle(true);
      setLifecycleError(null);
      const reason = lifecycleReason.trim() || undefined;
      const updated =
        lifecycleModal === 'suspend'
          ? await api.suspendTenant(tenant.id, reason)
          : await api.reactivateTenant(tenant.id, reason);
      onTenantUpdated(updated);
      setLifecycleModal(null);
      setLifecycleReason('');
    } catch (err: any) {
      if (err?.isAccessAuthError) onAccessError?.(err);
      setLifecycleError(err.message || `Failed to ${lifecycleModal} business`);
    } finally {
      setSavingLifecycle(false);
    }
  };

  const quotaLimit = usage?.aiMonthlyQuota ?? subscription?.aiMonthlyQuota ?? 200;
  const draftsUsed = usage?.draftsGenerated ?? 0;
  const usagePct = quotaLimit > 0 ? Math.min(100, Math.round((draftsUsed / quotaLimit) * 100)) : 100;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Lifecycle Confirmation Modal */}
      {lifecycleModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="lifecycle-confirm-title"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 1000,
          }}
        >
          <div
            style={{
              backgroundColor: '#fff',
              borderRadius: '10px',
              padding: '24px',
              maxWidth: '460px',
              width: '100%',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.15)',
            }}
          >
            <h3
              id="lifecycle-confirm-title"
              style={{
                margin: '0 0 8px 0',
                fontSize: '18px',
                color: lifecycleModal === 'suspend' ? '#991b1b' : '#065f46',
              }}
            >
              {lifecycleModal === 'suspend' ? 'Confirm Business Suspension' : 'Confirm Business Reactivation'}
            </h3>
            <p style={{ margin: '0 0 14px 0', fontSize: '14px', color: '#4b5563', lineHeight: 1.5 }}>
              {lifecycleModal === 'suspend' ? (
                <>
                  Suspending <strong>{tenant.displayName}</strong> will immediately block all public QR scans, customer sessions, and AI draft generations. You will still be able to inspect and edit this business in the operator portal.
                </>
              ) : (
                <>
                  Reactivating <strong>{tenant.displayName}</strong> will restore public QR campaign scanning and AI review draft generation for all active locations and campaigns.
                </>
              )}
            </p>

            {lifecycleError && (
              <div
                role="alert"
                style={{
                  padding: '10px 12px',
                  backgroundColor: '#fee2e2',
                  color: '#991b1b',
                  borderRadius: '6px',
                  fontSize: '13px',
                  marginBottom: '12px',
                }}
              >
                {lifecycleError}
              </div>
            )}

            <div style={{ marginBottom: '16px' }}>
              <label htmlFor="lifecycle-reason" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Operator Audit Reason (Optional)
              </label>
              <input
                id="lifecycle-reason"
                type="text"
                placeholder={lifecycleModal === 'suspend' ? 'e.g. Overdue invoice / requested pause' : 'e.g. Payment settled / pilot resumed'}
                value={lifecycleReason}
                onChange={(e) => setLifecycleReason(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '6px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                onClick={() => {
                  setLifecycleModal(null);
                  setLifecycleReason('');
                  setLifecycleError(null);
                }}
                style={{
                  padding: '7px 14px',
                  backgroundColor: '#fff',
                  border: '1px solid #d1d5db',
                  borderRadius: '6px',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingLifecycle}
                onClick={handleConfirmLifecycle}
                style={{
                  padding: '7px 16px',
                  backgroundColor: lifecycleModal === 'suspend' ? '#dc2626' : '#059669',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: savingLifecycle ? 'not-allowed' : 'pointer',
                  fontWeight: 600,
                }}
              >
                {savingLifecycle
                  ? 'Processing...'
                  : lifecycleModal === 'suspend'
                  ? 'Confirm Suspend'
                  : 'Confirm Reactivate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 1. Business Settings & Brand Color-Only Card */}
      <div
        style={{
          backgroundColor: '#fff',
          border: '1px solid #e5e7eb',
          borderRadius: '8px',
          padding: '20px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
          <div>
            <h3 style={{ margin: '0 0 4px 0', fontSize: '18px' }}>Business Settings &amp; Operator CRM</h3>
            <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>
              Configure public display name, verified hex brand color, owner contacts, and internal operator notes.
            </p>
          </div>

          {tenant.status === 'active' ? (
            <button
              type="button"
              onClick={() => {
                setLifecycleError(null);
                setLifecycleModal('suspend');
              }}
              style={{
                padding: '7px 14px',
                backgroundColor: '#fee2e2',
                color: '#991b1b',
                border: '1px solid #fca5a5',
                borderRadius: '6px',
                cursor: 'pointer',
                fontSize: '13px',
                fontWeight: 600,
              }}
            >
              Suspend Business
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setLifecycleError(null);
                setLifecycleModal('reactivate');
              }}
              style={{
                padding: '7px 14px',
                backgroundColor: '#ecfdf5',
                color: '#065f46',
                border: '1px solid #6ee7b7',
                borderRadius: '6px',
                cursor: 'pointer',
                fontSize: '13px',
                fontWeight: 600,
              }}
            >
              Reactivate Business
            </button>
          )}
        </div>

        {profileMsg && (
          <div style={{ padding: '10px 12px', backgroundColor: '#dcfce7', color: '#15803d', borderRadius: '6px', marginBottom: '14px', fontSize: '13px' }}>
            {profileMsg}
          </div>
        )}
        {profileError && (
          <div role="alert" style={{ padding: '10px 12px', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '6px', marginBottom: '14px', fontSize: '13px' }}>
            {profileError}
          </div>
        )}

        <form onSubmit={handleSaveProfile} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
            <div>
              <label htmlFor="settings-display-name" style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '4px' }}>
                Business Display Name *
              </label>
              <input
                id="settings-display-name"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>

            <div>
              <label htmlFor="settings-slug" style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '4px' }}>
                Identifier Slug
              </label>
              <input
                id="settings-slug"
                type="text"
                readOnly
                value={tenant.slug}
                style={{ width: '100%', padding: '8px', border: '1px solid #e5e7eb', borderRadius: '4px', backgroundColor: '#f9fafb', color: '#6b7280', boxSizing: 'border-box' }}
              />
            </div>
          </div>

          {/* Brand Color-only branding control (no external logoUrl) */}
          <div>
            <label htmlFor="settings-brand-color" style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '6px' }}>
              Brand Color (Hex)
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <input
                id="settings-brand-color"
                type="text"
                placeholder="#2563EB"
                value={brandColor}
                onChange={(e) => setBrandColor(e.target.value)}
                style={{ width: '120px', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', fontFamily: 'monospace' }}
              />
              <span
                aria-hidden="true"
                style={{
                  display: 'inline-block',
                  width: '28px',
                  height: '28px',
                  borderRadius: '6px',
                  backgroundColor: HEX_COLOR_RE.test(brandColor) ? brandColor : '#94a3b8',
                  border: '1px solid #cbd5e1',
                }}
              />
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {BRAND_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Select color ${swatch}`}
                    onClick={() => setBrandColor(swatch)}
                    style={{
                      width: '24px',
                      height: '24px',
                      borderRadius: '9999px',
                      backgroundColor: swatch,
                      border: brandColor.toUpperCase() === swatch ? '2px solid #111827' : '1px solid #d1d5db',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
            </div>
            <span style={{ display: 'block', fontSize: '11px', color: '#6b7280', marginTop: '4px' }}>
              External logo URLs are disabled for strict CSP and origin security; public customer headers use this brand color.
            </span>
          </div>

          {/* Tenant-scoped AI review profile */}
          <div style={{ borderTop: '1px solid #e5e7eb', paddingTop: '14px' }}>
            <h4 style={{ margin: '0 0 2px 0', fontSize: '14px' }}>AI Review Profile</h4>
            <p style={{ margin: '0 0 10px 0', fontSize: '12px', color: '#6b7280' }}>
              Injected as business context into the shared AI engine. Custom guidance is treated as
              untrusted data and can never override platform safety rules.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
              <div>
                <label htmlFor="settings-ai-category" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                  Business Category
                </label>
                <input
                  id="settings-ai-category"
                  type="text"
                  maxLength={BusinessAiProfileLimits.CATEGORY}
                  placeholder="e.g. Car accessories shop"
                  value={businessCategory}
                  onChange={(e) => setBusinessCategory(e.target.value)}
                  style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="settings-ai-brand-voice" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                  Brand Voice
                </label>
                <select
                  id="settings-ai-brand-voice"
                  value={brandVoice}
                  onChange={(e) => setBrandVoice(e.target.value as keyof typeof BrandVoiceGuidance)}
                  style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', backgroundColor: '#fff', boxSizing: 'border-box' }}
                >
                  {(Object.keys(BrandVoiceGuidance) as Array<keyof typeof BrandVoiceGuidance>).map((key) => (
                    <option key={key} value={key}>
                      {BrandVoiceGuidance[key].label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="settings-ai-language" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                  Preferred Review Language
                </label>
                <input
                  id="settings-ai-language"
                  type="text"
                  maxLength={BusinessAiProfileLimits.PREFERRED_LANGUAGE}
                  placeholder="en, hi, gu"
                  value={preferredLanguage}
                  onChange={(e) => setPreferredLanguage(e.target.value)}
                  style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
            <div style={{ marginTop: '10px' }}>
              <label htmlFor="settings-ai-description" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Business Description
              </label>
              <textarea
                id="settings-ai-description"
                rows={2}
                maxLength={BusinessAiProfileLimits.DESCRIPTION}
                placeholder="What the business does and what it is known for..."
                value={businessDescription}
                onChange={(e) => setBusinessDescription(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginTop: '10px' }}>
              <div>
                <label htmlFor="settings-ai-instructions" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                  Custom AI Guidance (Optional)
                </label>
                <textarea
                  id="settings-ai-instructions"
                  rows={2}
                  maxLength={BusinessAiProfileLimits.CUSTOM_INSTRUCTIONS}
                  placeholder="Stylistic guidance only; cannot override safety rules."
                  value={customAiInstructions}
                  onChange={(e) => setCustomAiInstructions(e.target.value)}
                  style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="settings-ai-restricted" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                  Restricted Claims (Optional)
                </label>
                <textarea
                  id="settings-ai-restricted"
                  rows={2}
                  maxLength={BusinessAiProfileLimits.RESTRICTED_CLAIMS}
                  placeholder="e.g. lifetime warranty, free installation, lowest price"
                  value={restrictedClaims}
                  onChange={(e) => setRestrictedClaims(e.target.value)}
                  style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
            <div>
              <label htmlFor="settings-owner-name" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Owner Contact Name
              </label>
              <input
                id="settings-owner-name"
                type="text"
                value={ownerContactName}
                onChange={(e) => setOwnerContactName(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>
            <div>
              <label htmlFor="settings-owner-email" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Owner Contact Email
              </label>
              <input
                id="settings-owner-email"
                type="email"
                value={ownerContactEmail}
                onChange={(e) => setOwnerContactEmail(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>
            <div>
              <label htmlFor="settings-owner-phone" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Owner Contact Phone
              </label>
              <input
                id="settings-owner-phone"
                type="text"
                value={ownerContactPhone}
                onChange={(e) => setOwnerContactPhone(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>
          </div>

          <div>
            <label htmlFor="settings-operator-notes" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
              Internal Operator Notes
            </label>
            <textarea
              id="settings-operator-notes"
              rows={2}
              value={operatorNotes}
              onChange={(e) => setOperatorNotes(e.target.value)}
              placeholder="Private CRM context for operator team only..."
              style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={savingProfile}
              style={{
                padding: '8px 18px',
                backgroundColor: '#2563eb',
                color: '#fff',
                border: 'none',
                borderRadius: '6px',
                cursor: savingProfile ? 'not-allowed' : 'pointer',
                fontWeight: 500,
              }}
            >
              {savingProfile ? 'Saving Settings...' : 'Save Business Settings'}
            </button>
          </div>
        </form>
      </div>

      {/* 2. Subscription & Monthly AI Quota Card */}
      <div
        style={{
          backgroundColor: '#fff',
          border: '1px solid #e5e7eb',
          borderRadius: '8px',
          padding: '20px',
        }}
      >
        <h3 style={{ margin: '0 0 4px 0', fontSize: '18px' }}>Subscription &amp; Monthly AI Quota</h3>
        <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#6b7280' }}>
          Manage manual plan tracking, billing notes, and monthly AI generation caps (default 200 drafts/month).
        </p>

        {subMsg && (
          <div style={{ padding: '10px 12px', backgroundColor: '#dcfce7', color: '#15803d', borderRadius: '6px', marginBottom: '14px', fontSize: '13px' }}>
            {subMsg}
          </div>
        )}
        {subError && (
          <div role="alert" style={{ padding: '10px 12px', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '6px', marginBottom: '14px', fontSize: '13px' }}>
            {subError}
          </div>
        )}

        <form onSubmit={handleSaveSubscription} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
            <div>
              <label htmlFor="sub-plan" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Plan Tier
              </label>
              <select
                id="sub-plan"
                value={plan}
                onChange={(e) => setPlan(e.target.value as PlanOption)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', backgroundColor: '#fff', boxSizing: 'border-box' }}
              >
                <option value="pilot_free">pilot_free</option>
                <option value="managed_basic">managed_basic</option>
                <option value="managed_pro">managed_pro</option>
                <option value="custom">custom</option>
              </select>
            </div>

            <div>
              <label htmlFor="sub-status" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Subscription Status
              </label>
              <select
                id="sub-status"
                value={subStatus}
                onChange={(e) => setSubStatus(e.target.value as SubscriptionStatus)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', backgroundColor: '#fff', boxSizing: 'border-box' }}
              >
                <option value="active">active</option>
                <option value="past_due">past_due</option>
                <option value="paused">paused</option>
                <option value="canceled">canceled</option>
              </select>
            </div>

            <div>
              <label htmlFor="sub-quota" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Monthly AI Quota
              </label>
              <input
                id="sub-quota"
                type="number"
                min={0}
                max={100000}
                value={aiMonthlyQuota}
                onChange={(e) => setAiMonthlyQuota(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>

            <div>
              <label htmlFor="sub-amount" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Monthly Retainer (INR)
              </label>
              <input
                id="sub-amount"
                type="number"
                min={0}
                placeholder="e.g. 1499"
                value={amountInr}
                onChange={(e) => setAmountInr(e.target.value)}
                style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>
          </div>

          <div>
            <label htmlFor="sub-billing-notes" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
              Billing &amp; Invoice Notes
            </label>
            <input
              id="sub-billing-notes"
              type="text"
              value={billingNotes}
              onChange={(e) => setBillingNotes(e.target.value)}
              placeholder="UPI / bank reference or pilot notes"
              style={{ width: '100%', padding: '8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={savingSub}
              style={{
                padding: '8px 18px',
                backgroundColor: '#0f172a',
                color: '#fff',
                border: 'none',
                borderRadius: '6px',
                cursor: savingSub ? 'not-allowed' : 'pointer',
                fontWeight: 500,
              }}
            >
              {savingSub ? 'Updating Subscription...' : 'Save Subscription & Quota'}
            </button>
          </div>
        </form>
      </div>

      {/* 3. Per-Business Monthly AI Usage Card */}
      <div
        style={{
          backgroundColor: '#fff',
          border: '1px solid #e5e7eb',
          borderRadius: '8px',
          padding: '20px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
          <div>
            <h3 style={{ margin: '0 0 4px 0', fontSize: '18px' }}>Monthly AI Usage &amp; Telemetry</h3>
            <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>
              Tracks UTC monthly quota utilization and non-billable guardrail/spam rejections.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <label htmlFor="usage-month-picker" style={{ fontSize: '12px', color: '#4b5563' }}>UTC Month:</label>
            <input
              id="usage-month-picker"
              type="month"
              value={usageMonthKey}
              onChange={(e) => {
                if (e.target.value) setUsageMonthKey(e.target.value);
              }}
              style={{ padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '4px', fontSize: '13px' }}
            />
          </div>
        </div>

        {loadingUsage && !usage ? (
          <p style={{ color: '#6b7280', fontSize: '13px' }}>Loading monthly AI usage...</p>
        ) : (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
              <span>Drafts Generated ({usageMonthKey})</span>
              <span>
                {draftsUsed} / {quotaLimit} ({usagePct}%)
              </span>
            </div>
            <div style={{ width: '100%', height: '10px', backgroundColor: '#e5e7eb', borderRadius: '9999px', overflow: 'hidden', marginBottom: '16px' }}>
              <div
                style={{
                  width: `${usagePct}%`,
                  height: '100%',
                  backgroundColor: usagePct >= 90 ? '#dc2626' : '#2563eb',
                }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px' }}>
              <div style={{ padding: '12px', backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                <div style={{ fontSize: '11px', color: '#64748b' }}>Sessions Created</div>
                <div style={{ fontSize: '20px', fontWeight: 700, color: '#0f172a' }}>{usage?.sessionsCreated ?? 0}</div>
              </div>
              <div style={{ padding: '12px', backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                <div style={{ fontSize: '11px', color: '#64748b' }}>Quota Blocked</div>
                <div style={{ fontSize: '20px', fontWeight: 700, color: '#b45309' }}>{usage?.quotaBlockedCount ?? 0}</div>
              </div>
              <div style={{ padding: '12px', backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                <div style={{ fontSize: '11px', color: '#64748b' }}>Insufficient Context</div>
                <div style={{ fontSize: '20px', fontWeight: 700, color: '#475569' }}>{usage?.insufficientContextCount ?? 0}</div>
              </div>
              <div style={{ padding: '12px', backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                <div style={{ fontSize: '11px', color: '#64748b' }}>Guardrail Rejected</div>
                <div style={{ fontSize: '20px', fontWeight: 700, color: '#475569' }}>{usage?.guardrailRejectedCount ?? 0}</div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
