import { useState } from 'react';
import {
  AdminTenantDTO,
  BrandVoiceGuidance,
  BusinessAiProfileLimits,
  isValidGoogleReviewUrl,
} from '@review-system/shared';
import { api } from '../api.js';

interface OperatorOnboardingModalProps {
  onClose: () => void;
  onOnboarded: (tenant: AdminTenantDTO) => void;
  onAccessError?: (err: any) => void;
}

interface WizardServiceRow {
  name: string;
  description: string;
}

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
type PlanOption = 'pilot_free' | 'managed_basic' | 'managed_pro' | 'custom';

export function OperatorOnboardingModal({
  onClose,
  onOnboarded,
  onAccessError,
}: OperatorOnboardingModalProps) {
  // Business fields (brandColor-only; NO arbitrary logoUrl)
  const [displayName, setDisplayName] = useState('');
  const [slug, setSlug] = useState('');
  const [brandColor, setBrandColor] = useState('#2563EB');
  const [ownerContactName, setOwnerContactName] = useState('');
  const [ownerContactEmail, setOwnerContactEmail] = useState('');
  const [ownerContactPhone, setOwnerContactPhone] = useState('');
  const [operatorNotes, setOperatorNotes] = useState('');
  const [plan, setPlan] = useState<PlanOption>('pilot_free');
  const [aiMonthlyQuota, setAiMonthlyQuota] = useState('200');

  // Business-specific AI profile (tenant-scoped; never exposed on public endpoints)
  const [businessCategory, setBusinessCategory] = useState('');
  const [businessDescription, setBusinessDescription] = useState('');
  const [brandVoice, setBrandVoice] = useState<keyof typeof BrandVoiceGuidance>('friendly_professional');
  const [preferredLanguage, setPreferredLanguage] = useState('en');
  const [customAiInstructions, setCustomAiInstructions] = useState('');
  const [restrictedClaims, setRestrictedClaims] = useState('');

  // Primary location fields
  const [locationName, setLocationName] = useState('');
  const [googleReviewUrl, setGoogleReviewUrl] = useState('');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');

  // Initial services list
  const [services, setServices] = useState<WizardServiceRow[]>([{ name: '', description: '' }]);

  // Optional initial QR campaign
  const [createCampaign, setCreateCampaign] = useState(true);
  const [campaignName, setCampaignName] = useState('Front Desk QR');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateServiceRow = (idx: number, field: keyof WizardServiceRow, value: string) => {
    setServices((prev) => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!displayName.trim()) {
      setError('Business display name is required.');
      return;
    }
    if (!HEX_COLOR_RE.test(brandColor.trim())) {
      setError('Brand color must be a valid 6-digit hex code (e.g. #2563EB).');
      return;
    }
    if (!locationName.trim()) {
      setError('Primary location name is required.');
      return;
    }

    const trimmedGoogleUrl = googleReviewUrl.trim();
    if (trimmedGoogleUrl && !isValidGoogleReviewUrl(trimmedGoogleUrl)) {
      setError(
        'Google Review URL must be a valid HTTPS link on an approved Google domain (g.page, search.google.com, maps.app.goo.gl, maps.google.com, google.com).'
      );
      return;
    }
    if (createCampaign && !trimmedGoogleUrl) {
      setError('A valid Google Review URL is required on the primary location before generating an initial QR campaign.');
      return;
    }

    const parsedQuota = parseInt(aiMonthlyQuota, 10);
    if (Number.isNaN(parsedQuota) || parsedQuota < 0 || parsedQuota > 100000) {
      setError('Monthly AI quota must be a non-negative integer.');
      return;
    }

    const validServices = services
      .filter((s) => s.name.trim().length > 0)
      .map((s, idx) => ({
        name: s.name.trim(),
        description: s.description.trim() || null,
        displayOrder: idx + 1,
      }));

    try {
      setSubmitting(true);
      const res = await api.onboardTenant({
        business: {
          displayName: displayName.trim(),
          slug: slug.trim() || undefined,
          brandColor: brandColor.trim().toUpperCase(),
          ownerContactName: ownerContactName.trim() || null,
          ownerContactEmail: ownerContactEmail.trim() || null,
          ownerContactPhone: ownerContactPhone.trim() || null,
          operatorNotes: operatorNotes.trim() || null,
          plan,
          aiMonthlyQuota: parsedQuota,
          businessCategory: businessCategory.trim() || null,
          businessDescription: businessDescription.trim() || null,
          brandVoice,
          preferredLanguage: preferredLanguage.trim().toLowerCase(),
          customAiInstructions: customAiInstructions.trim() || null,
          restrictedClaims: restrictedClaims.trim() || null,
        },
        primaryLocation: {
          name: locationName.trim(),
          city: city.trim() || null,
          phone: phone.trim() || null,
          googleReviewUrl: trimmedGoogleUrl || null,
        },
        services: validServices,
        campaign: createCampaign && campaignName.trim() ? { name: campaignName.trim() } : undefined,
      });

      onOnboarded(res.tenant);
    } catch (err: any) {
      if (err?.isAccessAuthError) onAccessError?.(err);
      setError(err.message || 'Failed to onboard managed business');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboard-wizard-title"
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
          maxWidth: '680px',
          width: '100%',
          maxHeight: '92vh',
          overflowY: 'auto',
          boxShadow: '0 20px 25px -5px rgba(0,0,0,0.15)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <div>
            <h2 id="onboard-wizard-title" style={{ margin: 0, fontSize: '20px' }}>
              Onboard Managed Business
            </h2>
            <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#6b7280' }}>
              Atomically create business profile, subscription quota, primary branch, service chips, and optional starter QR.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close onboarding wizard"
            onClick={onClose}
            style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#6b7280' }}
          >
            &times;
          </button>
        </div>

        {error && (
          <div role="alert" style={{ padding: '10px 12px', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '6px', fontSize: '13px', marginBottom: '14px' }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Section 1: Business & Subscription */}
          <fieldset style={{ border: '1px solid #e5e7eb', borderRadius: '8px', padding: '14px', margin: 0 }}>
            <legend style={{ padding: '0 6px', fontSize: '13px', fontWeight: 600, color: '#0f172a' }}>
              1. Business Profile &amp; Quota
            </legend>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
              <div>
                <label htmlFor="wiz-display-name" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                  Business Name *
                </label>
                <input
                  id="wiz-display-name"
                  type="text"
                  required
                  placeholder="e.g. Zenith Dental Care"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-slug" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Custom Slug (Optional)
                </label>
                <input
                  id="wiz-slug"
                  type="text"
                  placeholder="zenith-dental"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-brand-color" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Brand Color *
                </label>
                <input
                  id="wiz-brand-color"
                  type="text"
                  value={brandColor}
                  onChange={(e) => setBrandColor(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box', fontFamily: 'monospace' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-quota" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Monthly AI Quota
                </label>
                <input
                  id="wiz-quota"
                  type="number"
                  min={0}
                  max={100000}
                  value={aiMonthlyQuota}
                  onChange={(e) => setAiMonthlyQuota(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-plan" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Plan
                </label>
                <select
                  id="wiz-plan"
                  value={plan}
                  onChange={(e) => setPlan(e.target.value as PlanOption)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', backgroundColor: '#fff', boxSizing: 'border-box' }}
                >
                  <option value="pilot_free">pilot_free</option>
                  <option value="managed_basic">managed_basic</option>
                  <option value="managed_pro">managed_pro</option>
                  <option value="custom">custom</option>
                </select>
              </div>
              <div>
                <label htmlFor="wiz-owner-name" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Owner Name
                </label>
                <input
                  id="wiz-owner-name"
                  type="text"
                  placeholder="Optional CRM contact"
                  value={ownerContactName}
                  onChange={(e) => setOwnerContactName(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-owner-email" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Owner Email
                </label>
                <input
                  id="wiz-owner-email"
                  type="email"
                  placeholder="owner@business.com"
                  value={ownerContactEmail}
                  onChange={(e) => setOwnerContactEmail(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-owner-phone" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Owner Phone
                </label>
                <input
                  id="wiz-owner-phone"
                  type="text"
                  placeholder="+91 ..."
                  value={ownerContactPhone}
                  onChange={(e) => setOwnerContactPhone(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
            <div style={{ marginTop: '10px' }}>
              <label htmlFor="wiz-notes" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                Operator Notes
              </label>
              <input
                id="wiz-notes"
                type="text"
                value={operatorNotes}
                onChange={(e) => setOperatorNotes(e.target.value)}
                placeholder="Internal notes"
                style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>

            {/* Tenant-scoped AI review profile */}
            <div style={{ marginTop: '16px', paddingTop: '12px', borderTop: '1px solid #e5e7eb' }}>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#0f172a', marginBottom: '2px' }}>
                AI Review Profile
              </div>
              <p style={{ margin: '0 0 10px 0', fontSize: '11px', color: '#6b7280' }}>
                Injected into the shared Groq engine as business context. Custom guidance is treated as untrusted data and can never override platform safety rules.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
                <div>
                  <label htmlFor="wiz-ai-category" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                    Business Category
                  </label>
                  <input
                    id="wiz-ai-category"
                    type="text"
                    maxLength={BusinessAiProfileLimits.CATEGORY}
                    placeholder="e.g. Car accessories shop"
                    value={businessCategory}
                    onChange={(e) => setBusinessCategory(e.target.value)}
                    style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label htmlFor="wiz-ai-brand-voice" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                    Brand Voice
                  </label>
                  <select
                    id="wiz-ai-brand-voice"
                    value={brandVoice}
                    onChange={(e) => setBrandVoice(e.target.value as keyof typeof BrandVoiceGuidance)}
                    style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', backgroundColor: '#fff', boxSizing: 'border-box' }}
                  >
                    {(Object.keys(BrandVoiceGuidance) as Array<keyof typeof BrandVoiceGuidance>).map((key) => (
                      <option key={key} value={key}>
                        {BrandVoiceGuidance[key].label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="wiz-ai-language" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                    Preferred Review Language
                  </label>
                  <input
                    id="wiz-ai-language"
                    type="text"
                    maxLength={BusinessAiProfileLimits.PREFERRED_LANGUAGE}
                    placeholder="en, hi, gu"
                    value={preferredLanguage}
                    onChange={(e) => setPreferredLanguage(e.target.value)}
                    style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>
              <div style={{ marginTop: '10px' }}>
                <label htmlFor="wiz-ai-description" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Business Description
                </label>
                <textarea
                  id="wiz-ai-description"
                  rows={2}
                  maxLength={BusinessAiProfileLimits.DESCRIPTION}
                  placeholder="What the business does and what it is known for..."
                  value={businessDescription}
                  onChange={(e) => setBusinessDescription(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', marginTop: '10px' }}>
                <div>
                  <label htmlFor="wiz-ai-instructions" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                    Custom AI Guidance (Optional)
                  </label>
                  <textarea
                    id="wiz-ai-instructions"
                    rows={2}
                    maxLength={BusinessAiProfileLimits.CUSTOM_INSTRUCTIONS}
                    placeholder="Stylistic guidance only; cannot override safety rules."
                    value={customAiInstructions}
                    onChange={(e) => setCustomAiInstructions(e.target.value)}
                    style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label htmlFor="wiz-ai-restricted" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                    Restricted Claims (Optional)
                  </label>
                  <textarea
                    id="wiz-ai-restricted"
                    rows={2}
                    maxLength={BusinessAiProfileLimits.RESTRICTED_CLAIMS}
                    placeholder="e.g. lifetime warranty, free installation, lowest price"
                    value={restrictedClaims}
                    onChange={(e) => setRestrictedClaims(e.target.value)}
                    style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>
            </div>
          </fieldset>

          {/* Section 2: Primary Location */}
          <fieldset style={{ border: '1px solid #e5e7eb', borderRadius: '8px', padding: '14px', margin: 0 }}>
            <legend style={{ padding: '0 6px', fontSize: '13px', fontWeight: 600, color: '#0f172a' }}>
              2. Primary Location &amp; Google Review URL
            </legend>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
              <div>
                <label htmlFor="wiz-loc-name" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                  Location Name *
                </label>
                <input
                  id="wiz-loc-name"
                  type="text"
                  required
                  placeholder="e.g. Main Branch"
                  value={locationName}
                  onChange={(e) => setLocationName(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-loc-city" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  City
                </label>
                <input
                  id="wiz-loc-city"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label htmlFor="wiz-loc-phone" style={{ display: 'block', fontSize: '12px', marginBottom: '4px' }}>
                  Branch Phone
                </label>
                <input
                  id="wiz-loc-phone"
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
            <div style={{ marginTop: '10px' }}>
              <label htmlFor="wiz-google-url" style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
                Google Review URL {createCampaign ? '*' : '(Optional)'}
              </label>
              <input
                id="wiz-google-url"
                type="url"
                placeholder="https://g.page/r/.../review"
                value={googleReviewUrl}
                onChange={(e) => setGoogleReviewUrl(e.target.value)}
                style={{ width: '100%', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px', boxSizing: 'border-box' }}
              />
            </div>
          </fieldset>

          {/* Section 3: Initial Services */}
          <fieldset style={{ border: '1px solid #e5e7eb', borderRadius: '8px', padding: '14px', margin: 0 }}>
            <legend style={{ padding: '0 6px', fontSize: '13px', fontWeight: 600, color: '#0f172a' }}>
              3. Initial Services (Optional)
            </legend>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {services.map((svc, idx) => (
                <div key={idx} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="text"
                    placeholder={`Service #${idx + 1} name`}
                    aria-label={`Service ${idx + 1} name`}
                    value={svc.name}
                    onChange={(e) => updateServiceRow(idx, 'name', e.target.value)}
                    style={{ flex: '1 1 160px', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px' }}
                  />
                  <input
                    type="text"
                    placeholder="Short description (optional)"
                    aria-label={`Service ${idx + 1} description`}
                    value={svc.description}
                    onChange={(e) => updateServiceRow(idx, 'description', e.target.value)}
                    style={{ flex: '1 1 180px', padding: '7px 8px', border: '1px solid #d1d5db', borderRadius: '4px' }}
                  />
                  {services.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setServices((prev) => prev.filter((_, i) => i !== idx))}
                      style={{ padding: '6px 10px', border: '1px solid #fca5a5', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
              <div>
                <button
                  type="button"
                  onClick={() => setServices((prev) => [...prev, { name: '', description: '' }])}
                  style={{ padding: '5px 10px', fontSize: '12px', border: '1px solid #d1d5db', backgroundColor: '#f8fafc', borderRadius: '4px', cursor: 'pointer' }}
                >
                  + Add Another Service
                </button>
              </div>
            </div>
          </fieldset>

          {/* Section 4: Starter QR Campaign */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', padding: '10px 14px', backgroundColor: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 500, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={createCampaign}
                onChange={(e) => setCreateCampaign(e.target.checked)}
              />
              Create starter QR Campaign
            </label>
            {createCampaign && (
              <input
                type="text"
                aria-label="Starter Campaign Name"
                placeholder="Campaign name"
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
                style={{ flex: '1 1 200px', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '4px' }}
              />
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
            <button
              type="button"
              onClick={onClose}
              style={{ padding: '8px 16px', border: '1px solid #d1d5db', backgroundColor: '#fff', borderRadius: '6px', cursor: 'pointer' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              style={{
                padding: '8px 20px',
                backgroundColor: '#2563eb',
                color: '#fff',
                border: 'none',
                borderRadius: '6px',
                cursor: submitting ? 'not-allowed' : 'pointer',
                fontWeight: 600,
              }}
            >
              {submitting ? 'Onboarding...' : 'Complete Onboarding'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
