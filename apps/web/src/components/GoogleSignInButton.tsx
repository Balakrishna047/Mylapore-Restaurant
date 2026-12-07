'use client';

import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential?: string }) => void;
            auto_select?: boolean;
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              theme?: 'outline' | 'filled_blue' | 'filled_black';
              size?: 'large' | 'medium' | 'small';
              text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
              shape?: 'rectangular' | 'pill' | 'circle' | 'square';
              width?: number;
            }
          ) => void;
        };
      };
    };
  }
}

interface GoogleSignInButtonProps {
  onSuccess?: () => void;
  onError?: (message: string) => void;
}

export default function GoogleSignInButton({ onSuccess, onError }: GoogleSignInButtonProps) {
  const { loginWithGoogle } = useAuth();
  const buttonContainerRef = useRef<HTMLDivElement | null>(null);
  const loginWithGoogleRef = useRef(loginWithGoogle);
  const onSuccessRef = useRef(onSuccess);
  const onErrorRef = useRef(onError);
  loginWithGoogleRef.current = loginWithGoogle;
  onSuccessRef.current = onSuccess;
  onErrorRef.current = onError;

  const [clientId, setClientId] = useState<string | null>(
    () => process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || null
  );
  const [resolved, setResolved] = useState<boolean>(
    () => Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID)
  );
  const [submitting, setSubmitting] = useState(false);
  const [setupHint, setSetupHint] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID) return;

    api
      .getAuthProviders()
      .then((providers) => {
        if (cancelled) return;
        if (providers?.google?.enabled && providers.google.clientId) {
          setClientId(providers.google.clientId);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setResolved(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!clientId || !buttonContainerRef.current) return;

    let cancelled = false;
    const renderGoogleWidget = () => {
      if (cancelled || !buttonContainerRef.current || !window.google?.accounts?.id) return;
      buttonContainerRef.current.innerHTML = '';

      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: async (response) => {
          if (!response?.credential) {
            onErrorRef.current?.('Google Sign-In did not return a credential.');
            return;
          }
          try {
            setSubmitting(true);
            await loginWithGoogleRef.current(response.credential);
            onSuccessRef.current?.();
          } catch (err: any) {
            onErrorRef.current?.(err?.message || 'Google Sign-In failed');
          } finally {
            setSubmitting(false);
          }
        }
      });

      const containerWidth = Math.min(360, buttonContainerRef.current.offsetWidth || 340);
      window.google.accounts.id.renderButton(buttonContainerRef.current, {
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        width: containerWidth
      });
    };

    if (window.google?.accounts?.id) {
      renderGoogleWidget();
      return () => {
        cancelled = true;
      };
    }

    const existingScript = document.querySelector<HTMLScriptElement>('script[data-google-gsi="true"]');
    if (existingScript) {
      existingScript.addEventListener('load', renderGoogleWidget);
      return () => {
        cancelled = true;
        existingScript.removeEventListener('load', renderGoogleWidget);
      };
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.googleGsi = 'true';
    script.onload = renderGoogleWidget;
    script.onerror = () => {
      if (!cancelled) {
        onErrorRef.current?.('Could not load Google Identity Services.');
      }
    };
    document.head.appendChild(script);

    return () => {
      cancelled = true;
    };
  }, [clientId]);

  return (
    <div className="space-y-3">
      <div className="relative flex items-center py-1">
        <div className="flex-grow border-t border-[#E7DFD5]" />
        <span className="shrink mx-3 text-[11px] font-semibold uppercase tracking-wider text-[#78716C]">
          or
        </span>
        <div className="flex-grow border-t border-[#E7DFD5]" />
      </div>

      {clientId ? (
        <div className="flex flex-col items-center">
          <div
            ref={buttonContainerRef}
            className="w-full flex justify-center min-h-[44px]"
            aria-label="Continue with Google"
          />
          {submitting && (
            <p className="mt-2 text-xs text-[#78716C]">Completing Google Sign-In...</p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            disabled={!resolved}
            onClick={() => setSetupHint((prev) => !prev)}
            className="w-full py-2.5 px-4 bg-white hover:bg-[#FAF4E8] border border-[#E7DFD5] text-[#44403C] font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
            <span>{resolved ? 'Continue with Google' : 'Checking Google Sign-In...'}</span>
          </button>
          {setupHint && (
            <p className="text-[11px] text-center text-[#78716C] bg-[#FAF4E8] border border-[#E7DFD5] rounded-xl px-3 py-2">
              Google Sign-In activates automatically once <code className="bg-white px-1 rounded">GOOGLE_CLIENT_ID</code> is configured on the API service.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
