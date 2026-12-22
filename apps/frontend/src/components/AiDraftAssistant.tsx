import { useState, useRef, useEffect } from 'react';
import {
  AiAssistantConstants,
  DraftGenerationRequestInput,
  ErrorCodes,
  isValidGoogleReviewUrl,
} from '@review-system/shared';
import { publicApi, PublicApiError } from '../services/publicApi.js';
import {
  reserveExternalTab,
  navigateReservedTab,
  closeReservedTab,
  initiateClipboardWrite,
} from '../utils/googleReview.js';

export interface AiDraftAssistantProps {
  code: string;
  feedbackText: string;
  rating: number | null;
  serviceIds: string[];
  googleReviewUrl: string;
  brandColor?: string;
  disabled?: boolean;
  onGeneratingChange?: (isGenerating: boolean) => void;
  onRequestSessionRenew?: () => Promise<boolean>;
  onEnsureSession: () => Promise<boolean>;
  onDraftChange?: (draftText: string | null) => void;
  // Preserved for backward compatibility with isolated tests
  onApplyDraft?: (draftText: string) => void;
  onRevertDraft?: (restoredText: string) => void;
  hasAppliedDraft?: boolean;
}

interface ActiveDraftState {
  clientDraftId: string;
  backendDraftText: string;
  generatedFeedback: string;
  generatedRating: number | null;
  generatedServiceIds: string[];
}

export function isGraphemeSupported(): boolean {
  return (
    typeof Intl !== 'undefined' &&
    'Segmenter' in Intl &&
    typeof (Intl as any).Segmenter === 'function'
  );
}

/**
 * Counts user-perceived grapheme clusters using Intl.Segmenter.
 * Handles Unicode combining diacritics, multi-byte code units, and complex ZWJ emojis.
 * Returns null if Intl.Segmenter is not supported by the environment.
 */
export function countGraphemes(text: string): number | null {
  if (!isGraphemeSupported()) {
    return null;
  }
  const normalized = text.normalize('NFC').trim();
  if (normalized.length === 0) return 0;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(segmenter.segment(normalized)).length;
}

export function AiDraftAssistant({
  code,
  feedbackText,
  rating,
  serviceIds,
  googleReviewUrl,
  brandColor = '#006764',
  disabled = false,
  onGeneratingChange,
  onRequestSessionRenew,
  onEnsureSession,
  onDraftChange,
  onApplyDraft,
}: AiDraftAssistantProps) {
  const [isGenerating, setIsGenerating] = useState(false);
  const [authoritativeQuota, setAuthoritativeQuota] = useState<number | null>(null);
  const [activeDraft, setActiveDraft] = useState<ActiveDraftState | null>(null);
  const [insufficientContextNotice, setInsufficientContextNotice] = useState<string | null>(null);
  const [ratingValidationError, setRatingValidationError] = useState<string | null>(null);
  const [serviceValidationError, setServiceValidationError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorCategory, setErrorCategory] = useState<string | null>(null);
  const [isRetryable, setIsRetryable] = useState(false);
  const [isSessionExpired, setIsSessionExpired] = useState(false);
  const [isRenewingSession, setIsRenewingSession] = useState(false);
  const [isRateLimitedCooldown, setIsRateLimitedCooldown] = useState(false);
  const [isFeatureDisabled, setIsFeatureDisabled] = useState(false);
  const [editedDraftText, setEditedDraftText] = useState('');
  const [postState, setPostState] = useState<
    | { status: 'idle' }
    | { status: 'copied_and_opened' }
    | { status: 'popup_blocked' }
    | { status: 'copy_failed'; message: string }
    | { status: 'invalid_url'; message: string }
  >({ status: 'idle' });

  // Clear service validation error when services are selected
  useEffect(() => {
    if (serviceIds && serviceIds.length > 0) {
      setServiceValidationError(null);
    }
  }, [serviceIds]);

  // Clear rating validation error when rating is selected
  useEffect(() => {
    if (typeof rating === 'number' && rating >= 1 && rating <= 5) {
      setRatingValidationError(null);
    }
  }, [rating]);

  // Reset postState to idle when inputs change
  useEffect(() => {
    if (activeDraft) {
      setPostState({ status: 'idle' });
    }
  }, [rating, serviceIds, feedbackText]);

  // Preserves exact { clientDraftId, payload } for deterministic manual retries
  const pendingRequestRef = useRef<{
    clientDraftId: string;
    payload: DraftGenerationRequestInput;
  } | null>(null);

  // Synchronous generation lock to prevent duplicate concurrent calls
  const isGeneratingRef = useRef(false);

  // Tracks mounted state to prevent state updates and unmount leak
  const isMountedRef = useRef(true);

  // Keeps current reference to onGeneratingChange callback
  const onGeneratingChangeRef = useRef(onGeneratingChange);
  useEffect(() => {
    onGeneratingChangeRef.current = onGeneratingChange;
  }, [onGeneratingChange]);

  // Retry cooldown timer (rate limits and provider Retry-After guidance)
  const rateLimitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRetryCooldown = () => {
    if (rateLimitTimerRef.current) {
      clearTimeout(rateLimitTimerRef.current);
      rateLimitTimerRef.current = null;
    }
    setIsRateLimitedCooldown(false);
  };

  const startRetryCooldown = (seconds: number) => {
    if (rateLimitTimerRef.current) {
      clearTimeout(rateLimitTimerRef.current);
    }
    setIsRateLimitedCooldown(true);
    rateLimitTimerRef.current = setTimeout(() => {
      setIsRateLimitedCooldown(false);
      rateLimitTimerRef.current = null;
    }, Math.max(1, Math.ceil(seconds)) * 1000);
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (rateLimitTimerRef.current) {
        clearTimeout(rateLimitTimerRef.current);
      }
      if (isGeneratingRef.current) {
        isGeneratingRef.current = false;
        onGeneratingChangeRef.current?.(false);
      }
    };
  }, []);

  const isBrowserSupported = isGraphemeSupported();
  const isQuotaExhausted = authoritativeQuota === 0;

  // Out-of-sync detection: if user changes rating, services, or comments after generating a draft
  const isDraftOutOfSync =
    activeDraft !== null &&
    (activeDraft.generatedRating !== rating ||
      (feedbackText || '').trim() !== (activeDraft.generatedFeedback || '').trim() ||
      activeDraft.generatedServiceIds.length !== (serviceIds || []).length ||
      (serviceIds || []).some((id) => !activeDraft.generatedServiceIds.includes(id)));

  const handleGenerate = async (isRetry = false) => {
    if (disabled || isGeneratingRef.current || isFeatureDisabled || !isBrowserSupported) {
      return;
    }

    // 1. Compulsory Rating Selection Validation
    if (typeof rating !== 'number' || rating < 1 || rating > 5) {
      setRatingValidationError('Please select an experience rating before polishing with AI.');
      return;
    }
    setRatingValidationError(null);

    // 2. Compulsory Service Selection Validation
    if (!serviceIds || serviceIds.length === 0) {
      setServiceValidationError('Please select at least one service before polishing with AI.');
      return;
    }
    if (serviceIds.length > AiAssistantConstants.MAX_SELECTED_SERVICES) {
      setServiceValidationError(
        `Please select no more than ${AiAssistantConstants.MAX_SELECTED_SERVICES} services before polishing with AI.`
      );
      return;
    }
    setServiceValidationError(null);

    let payloadToSend: DraftGenerationRequestInput;

    if (isRetry) {
      if (!pendingRequestRef.current) return;
      payloadToSend = pendingRequestRef.current.payload;
    } else {
      if (isQuotaExhausted) return;

      const clientDraftId =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `draft_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

      payloadToSend = {
        clientDraftId,
        feedback: (feedbackText || '').trim(),
        rating,
        serviceIds: [...serviceIds],
        // Omit language so the backend applies the business's configured preferred language.
      };

      pendingRequestRef.current = { clientDraftId, payload: payloadToSend };
    }

    isGeneratingRef.current = true;
    setIsGenerating(true);
    onGeneratingChangeRef.current?.(true);
    setErrorMessage(null);
    setErrorCategory(null);
    setInsufficientContextNotice(null);
    setIsRetryable(false);
    setIsSessionExpired(false);
    clearRetryCooldown();
    setPostState({ status: 'idle' });

    try {
      const sessionReady = await onEnsureSession();
      if (!isMountedRef.current) {
        return;
      }
      if (!sessionReady) {
        setErrorMessage(
          'Unable to start a review session. Please check your connection and try again.'
        );
        setIsRetryable(true);
        return;
      }

      const res = await publicApi.generateAiDraft(code, payloadToSend);

      if (!isMountedRef.current) {
        return;
      }

      setAuthoritativeQuota(res.generationsRemaining);

      if (res.status === 'insufficient_context' || !res.draft) {
        const hasWrittenFeedback = (feedbackText || '').trim().length > 0;
        setInsufficientContextNotice(
          hasWrittenFeedback
            ? 'To help the AI assistant write a helpful review, please add a bit more detail about your actual experience, or try rephrasing your comments.'
            : 'We could not generate a draft from your rating and selected services. Please try again, or add a few words about your experience.'
        );
        setActiveDraft(null);
        onDraftChange?.(null);
        pendingRequestRef.current = null;
      } else {
        setInsufficientContextNotice(null);
        setActiveDraft({
          clientDraftId: payloadToSend.clientDraftId,
          backendDraftText: res.draft,
          generatedFeedback: (feedbackText || '').trim(),
          generatedRating: rating,
          generatedServiceIds: [...serviceIds],
        });
        setEditedDraftText(res.draft);
        setPostState({ status: 'idle' });
        onDraftChange?.(res.draft);
        onApplyDraft?.(res.draft);
        pendingRequestRef.current = null;
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) {
        return;
      }
      clearRetryCooldown();
      if (err instanceof PublicApiError) {
        const waitSeconds =
          typeof err.retryAfterSeconds === 'number' &&
          Number.isFinite(err.retryAfterSeconds) &&
          err.retryAfterSeconds > 0
            ? Math.ceil(err.retryAfterSeconds)
            : null;

        switch (err.code) {
          case ErrorCodes.FEATURE_DISABLED:
            setErrorCategory('feature_disabled');
            setIsFeatureDisabled(true);
            setErrorMessage(null);
            setIsRetryable(false);
            setIsSessionExpired(false);
            pendingRequestRef.current = null;
            break;

          case ErrorCodes.INVALID_SESSION:
            setErrorCategory('session_expired');
            setErrorMessage(
              onRequestSessionRenew
                ? 'Your review session has expired. Start a new session to continue.'
                : 'Your review session has expired. Please refresh the page to start a new session.'
            );
            setIsRetryable(false);
            setIsSessionExpired(true);
            pendingRequestRef.current = null;
            break;

          case ErrorCodes.IDEMPOTENCY_KEY_REUSE_PAYLOAD_MISMATCH:
            setErrorCategory('payload_mismatch');
            setErrorMessage(
              'Your comments were updated during draft generation. Tap "Polish with AI" to generate a draft for your updated comments.'
            );
            setIsRetryable(false);
            setIsSessionExpired(false);
            pendingRequestRef.current = null;
            break;

          case ErrorCodes.QUOTA_EXCEEDED:
            setErrorCategory('quota_exceeded');
            setAuthoritativeQuota(0);
            setErrorMessage(
              'Draft generation limit reached (3 of 3 used). You can still edit your feedback and write a review on Google.'
            );
            setIsRetryable(false);
            setIsSessionExpired(false);
            pendingRequestRef.current = null;
            break;

          case ErrorCodes.RATE_LIMITED: {
            const cooldownSeconds = waitSeconds ?? 60;
            setErrorCategory('rate_limited');
            setErrorMessage(
              cooldownSeconds === 60
                ? 'Too many draft requests. Please wait a minute before trying again.'
                : `Too many draft requests. Please wait ${cooldownSeconds} seconds before trying again.`
            );
            setIsRetryable(true);
            startRetryCooldown(cooldownSeconds);
            break;
          }

          case ErrorCodes.CONCURRENT_GENERATION_IN_PROGRESS:
            setErrorCategory('concurrent_generation');
            setErrorMessage(
              'A review draft is currently being prepared. Please wait a moment and tap Retry.'
            );
            setIsRetryable(true);
            break;

          case ErrorCodes.OUTPUT_GUARDRAIL_FAILED: {
            // Prefer the server's specific restricted-claim guidance; otherwise keep a
            // distinct quality-validation message instead of exposing internal reason codes.
            setErrorCategory('quality_validation');
            const restrictedClaimMessage =
              typeof err.message === 'string' && /restrict/i.test(err.message) ? err.message : null;
            setErrorMessage(
              restrictedClaimMessage ||
                "This draft didn't pass our quality and safety validation. Tap Retry to try again, or adjust your feedback."
            );
            setIsRetryable(true);
            break;
          }

          case ErrorCodes.AI_PROVIDER_UNAVAILABLE:
            setErrorCategory('provider_unavailable');
            if (waitSeconds !== null) {
              startRetryCooldown(waitSeconds);
              setErrorMessage(
                `The AI assistant is temporarily unavailable. Please wait ${waitSeconds} seconds before tapping Retry, or continue with your original text.`
              );
            } else {
              setErrorMessage(
                'The AI assistant is temporarily unavailable. Tap Retry to try again in a moment, or continue with your original text.'
              );
            }
            setIsRetryable(true);
            break;

          case ErrorCodes.VALIDATION_ERROR:
            setErrorCategory('invalid_input');
            setErrorMessage(
              err.message || 'Feedback cannot exceed 500 characters to use the AI assistant.'
            );
            setIsRetryable(false);
            setIsSessionExpired(false);
            pendingRequestRef.current = null;
            break;

          case ErrorCodes.CAMPAIGN_INACTIVE:
            setErrorCategory('campaign_inactive');
            setErrorMessage('This review campaign is currently inactive.');
            setIsRetryable(false);
            setIsSessionExpired(false);
            pendingRequestRef.current = null;
            break;

          case ErrorCodes.GOOGLE_REVIEW_URL_REQUIRED:
            setErrorCategory('google_review_url_required');
            setErrorMessage('A Google Review URL is not configured for this location.');
            setIsRetryable(false);
            setIsSessionExpired(false);
            pendingRequestRef.current = null;
            break;

          case ErrorCodes.TENANT_SUSPENDED:
            setErrorCategory('tenant_suspended');
            setErrorMessage('This business service is currently unavailable.');
            setIsRetryable(false);
            setIsSessionExpired(false);
            pendingRequestRef.current = null;
            break;

          default:
            setErrorCategory('unexpected_server_error');
            setErrorMessage(
              'An unexpected server error occurred while preparing your draft. Tap Retry to try again safely.'
            );
            setIsRetryable(true);
            break;
        }
      } else {
        setErrorCategory('network_error');
        setErrorMessage(
          'Unable to connect to the AI assistant due to a network connection issue. Tap Retry to safely check and complete your request.'
        );
        setIsRetryable(true);
      }
    } finally {
      if (isMountedRef.current) {
        isGeneratingRef.current = false;
        setIsGenerating(false);
        onGeneratingChangeRef.current?.(false);
      }
    }
  };

  const handleRenewSession = async () => {
    if (!onRequestSessionRenew || isRenewingSession) return;
    setIsRenewingSession(true);
    try {
      const renewed = await onRequestSessionRenew();
      if (!isMountedRef.current) return;
      if (renewed) {
        setIsSessionExpired(false);
        setErrorMessage(null);
        setAuthoritativeQuota(null);
        pendingRequestRef.current = null;
      } else {
        setErrorMessage(
          'Unable to start a new review session. Please check your connection and try again.'
        );
      }
    } catch {
      if (!isMountedRef.current) return;
      setErrorMessage(
        'Unable to start a new review session. Please check your connection and try again.'
      );
    } finally {
      if (isMountedRef.current) {
        setIsRenewingSession(false);
      }
    }
  };

  /**
   * Action 2: "Post on Google"
   * A. Synchronously initiates clipboard write within the direct user interaction turn.
   * B. Synchronously attempts to reserve a new blank browser tab via direct user interaction.
   * C. Awaits the clipboard write operation.
   * D. If copy succeeds: navigates the reserved tab to validated Google Review URL.
   * E. If popup blocked: transitions button to direct native Google Review link (popup-blocker fallback).
   * F. If copy fails: closes reserved tab, does not navigate, and shows recoverable error.
   */
  const handlePostOnGoogle = async () => {
    if (isDraftOutOfSync) return;
    const textToCopy = (editedDraftText || activeDraft?.backendDraftText || '').trim();
    if (!textToCopy) return;

    if (!googleReviewUrl || !isValidGoogleReviewUrl(googleReviewUrl)) {
      setPostState({
        status: 'invalid_url',
        message: 'A valid Google Review URL is not configured for this location.',
      });
      return;
    }

    // 1. Synchronously initiate clipboard write within the user activation turn BEFORE any popup or await
    const copyPromise = initiateClipboardWrite(textToCopy);

    // 2. Synchronously attempt to reserve a new blank browser tab within the same click turn
    const reservedTab = reserveExternalTab();

    // 3. Await the clipboard operation result
    let copied = false;
    try {
      copied = await copyPromise;
    } catch {
      copied = false;
    }

    // 4. Handle navigation or fallback
    if (copied) {
      if (reservedTab) {
        // Navigate the reserved tab to the validated business Google Review URL
        const navigated = navigateReservedTab(reservedTab, googleReviewUrl);
        if (navigated) {
          setPostState({ status: 'copied_and_opened' });
        } else {
          setPostState({ status: 'popup_blocked' });
        }
      } else {
        // Tab was blocked by browser. Change existing Post on Google control into direct link!
        setPostState({ status: 'popup_blocked' });
      }
    } else {
      // If clipboard copying fails: close reserved tab and DO NOT navigate
      closeReservedTab(reservedTab);
      setPostState({
        status: 'copy_failed',
        message:
          'Draft could not be automatically copied to clipboard. Please copy your draft above, then tap Continue to Google Reviews.',
      });
    }
  };

  // If feature is disabled by backend (503), gracefully render nothing
  if (isFeatureDisabled) {
    return null;
  }

  const isPolishDisabled =
    !isBrowserSupported || isGenerating || isQuotaExhausted || disabled;

  return (
    <div
      data-testid="ai-draft-assistant"
      style={{
        marginTop: '12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      }}
    >
      {/* Trigger Button & Quota Info */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <button
          type="button"
          data-testid="polish-draft-button"
          disabled={isPolishDisabled}
          onClick={() => handleGenerate(false)}
          className="touch-press"
          style={{
            minHeight: '44px',
            padding: '10px 20px',
            borderRadius: '10px',
            fontSize: '14px',
            fontWeight: 600,
            border: isPolishDisabled ? '1px solid #E2ECEB' : '1.5px solid #61B9B5',
            backgroundColor: isPolishDisabled ? '#F6FAF9' : '#E7F3F1',
            color: isPolishDisabled ? '#707978' : (brandColor || '#006764'),
            cursor: isPolishDisabled ? 'not-allowed' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            boxShadow: isPolishDisabled ? 'none' : '0 2px 6px rgba(0, 103, 100, 0.08)',
            transition: 'all 0.15s ease',
          }}
        >
          <span aria-hidden="true">&#10024;</span>
          <span>{isGenerating ? 'Polishing Draft...' : 'Polish with AI ✨'}</span>
        </button>

        {/* Quota Presentation: Soft pill badge */}
        <span
          data-testid="ai-quota-indicator"
          style={{
            fontSize: '12px',
            color: isQuotaExhausted ? '#B91C1C' : '#006764',
            fontWeight: 600,
            backgroundColor: isQuotaExhausted ? '#FEF2F2' : '#F0F7F6',
            border: isQuotaExhausted ? '1px solid #FECACA' : '1px solid #D1E5E3',
            padding: '5px 12px',
            borderRadius: '20px',
            display: 'inline-flex',
            alignItems: 'center',
          }}
        >
          {authoritativeQuota === null
            ? 'Up to 3 AI drafts per visit'
            : isQuotaExhausted
            ? 'Draft limit reached (3/3 used)'
            : `${authoritativeQuota} draft${authoritativeQuota === 1 ? '' : 's'} remaining`}
        </span>
      </div>

      {/* Validation notice: Rating selection required */}
      {ratingValidationError && (
        <div
          role="alert"
          data-testid="ai-rating-validation-error"
          style={{
            padding: '12px 14px',
            backgroundColor: '#FEF2F2',
            borderRadius: '10px',
            border: '1px solid #FECACA',
            fontSize: '13px',
            color: '#B91C1C',
            fontWeight: 500,
          }}
        >
          {ratingValidationError}
        </div>
      )}

      {/* Validation notice: At least 1 service required */}
      {serviceValidationError && (
        <div
          role="alert"
          data-testid="ai-service-validation-error"
          style={{
            padding: '12px 14px',
            backgroundColor: '#FEF2F2',
            borderRadius: '10px',
            border: '1px solid #FECACA',
            fontSize: '13px',
            color: '#B91C1C',
            fontWeight: 500,
          }}
        >
          {serviceValidationError}
        </div>
      )}

      {/* Helper text when browser does not support Intl.Segmenter */}
      {!isBrowserSupported && (
        <p
          data-testid="ai-unsupported-browser-hint"
          style={{ margin: 0, fontSize: '12px', color: '#707978' }}
        >
          AI review assistant is not supported in this browser. Please update your browser to use this feature.
        </p>
      )}

      {/* In-Flight Screen Reader / Visual Indicator */}
      {isGenerating && (
        <div
          role="status"
          aria-live="polite"
          data-testid="ai-generating-indicator"
          style={{
            padding: '14px 16px',
            backgroundColor: '#E7F3F1',
            borderRadius: '10px',
            border: '1px solid #A2D5D1',
            fontSize: '13px',
            color: '#006764',
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span
            style={{
              width: '16px',
              height: '16px',
              borderRadius: '50%',
              border: '2px solid #A2D5D1',
              borderTopColor: '#006764',
              animation: 'spin 1s linear infinite',
              display: 'inline-block',
            }}
            aria-hidden="true"
          />
          <span>Preparing your review draft...</span>
        </div>
      )}

      {/* Insufficient Context Guidance */}
      {insufficientContextNotice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="ai-insufficient-context"
          data-error-category="insufficient_context"
          style={{
            padding: '14px 16px',
            backgroundColor: '#FFFBEB',
            borderRadius: '10px',
            border: '1px solid #FDE68A',
            fontSize: '13px',
            color: '#92400E',
            lineHeight: 1.45,
          }}
        >
          {insufficientContextNotice}
        </div>
      )}

      {/* Error Message with Optional Retry or Session Renewal */}
      {errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="ai-error-notice"
          data-error-category={errorCategory ?? undefined}
          style={{
            padding: '14px 16px',
            backgroundColor: '#FEF2F2',
            borderRadius: '10px',
            border: '1px solid #FECACA',
            fontSize: '13px',
            color: '#B91C1C',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <span>{errorMessage}</span>
          {isSessionExpired && onRequestSessionRenew && (
            <button
              type="button"
              data-testid="ai-renew-session-button"
              disabled={isRenewingSession}
              onClick={handleRenewSession}
              className="touch-press"
              style={{
                alignSelf: 'flex-start',
                minHeight: '36px',
                padding: '6px 14px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: 600,
                backgroundColor: isRenewingSession ? '#BDC9C7' : '#B91C1C',
                color: '#ffffff',
                border: 'none',
                cursor: isRenewingSession ? 'not-allowed' : 'pointer',
              }}
            >
              {isRenewingSession ? 'Starting session...' : 'Start a new review session'}
            </button>
          )}
          {isRetryable && (
            <button
              type="button"
              data-testid="ai-retry-button"
              disabled={isGenerating || isRateLimitedCooldown}
              onClick={() => handleGenerate(true)}
              className="touch-press"
              style={{
                alignSelf: 'flex-start',
                minHeight: '36px',
                padding: '6px 14px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: 600,
                backgroundColor: isGenerating || isRateLimitedCooldown ? '#BDC9C7' : '#B91C1C',
                color: '#ffffff',
                border: 'none',
                cursor: isGenerating || isRateLimitedCooldown ? 'not-allowed' : 'pointer',
              }}
            >
              {isRateLimitedCooldown ? 'Please wait a moment...' : 'Retry'}
            </button>
          )}
        </div>
      )}

      {/* Active AI Draft Preview Card with Exactly TWO Actions: Regenerate & Post on Google */}
      {activeDraft && !isGenerating && (
        <div
          role="region"
          aria-label="AI Generated Review Draft"
          data-testid="ai-draft-card"
          style={{
            padding: '18px 20px',
            backgroundColor: '#F8FCFB',
            borderRadius: '14px',
            border: '1px solid #A2D5D1',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            boxShadow: '0 2px 8px rgba(0, 103, 100, 0.05)',
          }}
        >
          {/* Card Header with Badges (Zero Edit Toggle Button) */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '6px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '14px', fontWeight: 700, color: '#181C1C' }}>
                AI Suggested Review
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  backgroundColor: '#E7F3F1',
                  color: '#006764',
                }}
              >
                Ready for Google
              </span>
            </div>
          </div>

          {/* Draft Content — Directly Editable */}
          <div>
            <textarea
              data-testid="ai-draft-text"
              value={editedDraftText}
              onChange={(e) => {
                const updated = e.target.value;
                setEditedDraftText(updated);
                onDraftChange?.(updated);
                if (postState.status !== 'idle') {
                  setPostState({ status: 'idle' });
                }
              }}
              aria-label="AI Generated Review Draft"
              rows={4}
              style={{
                width: '100%',
                padding: '12px 14px',
                borderRadius: '10px',
                border: '1.5px solid #006764',
                fontSize: '15px',
                lineHeight: 1.5,
                boxSizing: 'border-box',
                fontFamily: 'inherit',
                color: '#181C1C',
                backgroundColor: '#ffffff',
                resize: 'vertical',
              }}
            />
            <span
              style={{
                fontSize: '11px',
                color: postState.status === 'copy_failed' ? '#92400E' : '#707978',
                marginTop: '3px',
                display: 'block',
                fontWeight: postState.status === 'copy_failed' ? 600 : 400,
              }}
            >
              {postState.status === 'copy_failed'
                ? 'Automatic copy failed. Please select and copy your review draft from the box above manually, then tap Continue to Google Reviews below.'
                : 'You can edit this suggested review directly before posting.'}
            </span>
          </div>

          {/* Copy Toast or Failure Alert */}
          {postState.status === 'copied_and_opened' && (
            <div
              role="status"
              aria-live="polite"
              data-testid="ai-post-copied-toast"
              style={{
                padding: '10px 14px',
                backgroundColor: '#DCFCE7',
                borderRadius: '10px',
                border: '1px solid #86EFAC',
                fontSize: '13px',
                color: '#166534',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <span aria-hidden="true">&#10003;</span>
              <span>Draft copied! Google Reviews opened in a new tab. Paste your draft to publish.</span>
            </div>
          )}

          {postState.status === 'popup_blocked' && (
            <div
              role="status"
              aria-live="polite"
              data-testid="ai-post-copied-toast"
              style={{
                padding: '10px 14px',
                backgroundColor: '#DCFCE7',
                borderRadius: '10px',
                border: '1px solid #86EFAC',
                fontSize: '13px',
                color: '#166534',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <span aria-hidden="true">&#10003;</span>
              <span>Draft copied to clipboard! Tap Continue to Google Reviews below to publish.</span>
            </div>
          )}

          {postState.status === 'copy_failed' && (
            <div
              role="alert"
              data-testid="ai-copy-failed-alert"
              style={{
                padding: '12px 14px',
                backgroundColor: '#FFFBEB',
                borderRadius: '10px',
                border: '1px solid #FDE68A',
                fontSize: '13px',
                color: '#92400E',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <span>{postState.message}</span>
              <a
                href={googleReviewUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="copy-failed-google-link"
                style={{
                  alignSelf: 'flex-start',
                  padding: '8px 16px',
                  backgroundColor: brandColor || '#006764',
                  color: '#FFFFFF',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                Continue to Google Reviews &#8599;
              </a>
            </div>
          )}

          {postState.status === 'invalid_url' && (
            <div
              role="alert"
              data-testid="ai-error-notice"
              style={{
                padding: '12px 14px',
                backgroundColor: '#FEF2F2',
                borderRadius: '10px',
                border: '1px solid #FECACA',
                fontSize: '13px',
                color: '#B91C1C',
                fontWeight: 500,
              }}
            >
              {postState.message}
            </div>
          )}

          {/* Out of sync notice if rating, services, or comments changed */}
          {isDraftOutOfSync && (
            <div
              role="status"
              aria-live="polite"
              data-testid="ai-draft-out-of-sync-notice"
              style={{
                padding: '12px 14px',
                backgroundColor: '#FFFBEB',
                borderRadius: '10px',
                border: '1px solid #FDE68A',
                fontSize: '13px',
                color: '#92400E',
                lineHeight: 1.45,
              }}
            >
              Your rating, services, or comments have changed. Please tap Regenerate to update your review draft before posting on Google.
            </div>
          )}

          {/* THE EXACTLY TWO FINAL ACTION BUTTONS: Regenerate and Post on Google */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '10px',
              alignItems: 'center',
              marginTop: '4px',
            }}
          >
            {/* Button 1: Regenerate */}
            <button
              type="button"
              data-testid="ai-regenerate-button"
              disabled={isGenerating || isQuotaExhausted || disabled}
              onClick={() => handleGenerate(false)}
              className="touch-press"
              style={{
                flex: '1 1 120px',
                minHeight: '48px',
                padding: '12px 18px',
                borderRadius: '12px',
                fontSize: '14px',
                fontWeight: 600,
                backgroundColor: '#ffffff',
                color: brandColor || '#006764',
                border: `1.5px solid ${brandColor || '#006764'}`,
                cursor: isGenerating || isQuotaExhausted || disabled ? 'not-allowed' : 'pointer',
                opacity: isGenerating || isQuotaExhausted || disabled ? 0.6 : 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                userSelect: 'none',
                boxSizing: 'border-box',
              }}
            >
              <span aria-hidden="true">&#128259;</span>
              <span>{isGenerating ? 'Regenerating...' : 'Regenerate'}</span>
            </button>

            {/* Button 2: Post on Google (transitions to direct link when popup is blocked) */}
            {postState.status === 'popup_blocked' ? (
              <a
                href={isDraftOutOfSync ? undefined : googleReviewUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="post-to-google-button"
                className="touch-press"
                aria-disabled={isDraftOutOfSync}
                style={{
                  flex: '2 1 180px',
                  minHeight: '48px',
                  padding: '12px 20px',
                  borderRadius: '12px',
                  fontSize: '15px',
                  fontWeight: 700,
                  backgroundColor: isDraftOutOfSync ? '#BDC9C7' : (brandColor || '#006764'),
                  color: '#ffffff',
                  textDecoration: 'none',
                  cursor: isDraftOutOfSync ? 'not-allowed' : 'pointer',
                  opacity: isDraftOutOfSync ? 0.6 : 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: isDraftOutOfSync ? 'none' : '0 4px 12px rgba(0, 103, 100, 0.2)',
                  userSelect: 'none',
                  boxSizing: 'border-box',
                }}
                onClick={(e) => {
                  if (isDraftOutOfSync) {
                    e.preventDefault();
                  }
                }}
              >
                <span>Continue to Google Reviews</span>
                <span aria-hidden="true">&#8599;</span>
              </a>
            ) : (
              <button
                type="button"
                data-testid="post-to-google-button"
                disabled={isDraftOutOfSync}
                onClick={handlePostOnGoogle}
                className="touch-press"
                style={{
                  flex: '2 1 180px',
                  minHeight: '48px',
                  padding: '12px 20px',
                  borderRadius: '12px',
                  fontSize: '15px',
                  fontWeight: 700,
                  backgroundColor: isDraftOutOfSync ? '#BDC9C7' : (brandColor || '#006764'),
                  color: '#ffffff',
                  border: 'none',
                  cursor: isDraftOutOfSync ? 'not-allowed' : 'pointer',
                  opacity: isDraftOutOfSync ? 0.6 : 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: isDraftOutOfSync ? 'none' : '0 4px 12px rgba(0, 103, 100, 0.2)',
                  userSelect: 'none',
                  boxSizing: 'border-box',
                }}
              >
                <span>Post on Google</span>
                <span aria-hidden="true">&#8599;</span>
              </button>
            )}
          </div>

          {/* Microcopy explaining clipboard copy + Google publication */}
          <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: '#707978', textAlign: 'center' }}>
            {postState.status === 'copy_failed'
              ? 'Please copy your draft from the box above before continuing to Google.'
              : 'Your review draft will be copied to your clipboard. Simply paste it into Google to publish!'}
          </p>
        </div>
      )}
    </div>
  );
}
