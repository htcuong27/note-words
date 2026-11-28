import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { getTranslations } from '../utils/i18n';

export default function GoogleSignInButton({
  clientId,
  uiLang = 'vi',
  onCredential,
  onError,
  disabled = false,
}) {
  const containerRef = useRef(null);
  const onCredentialRef = useRef(onCredential);
  onCredentialRef.current = onCredential;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const [scriptReady, setScriptReady] = useState(
    () => typeof window !== 'undefined' && Boolean(window.google?.accounts?.id)
  );
  const [loadFailed, setLoadFailed] = useState(false);

  const t = getTranslations(uiLang).auth;

  useEffect(() => {
    if (!clientId) return;
    if (window.google?.accounts?.id) {
      setScriptReady(true);
      setLoadFailed(false);
      return;
    }

    let attempts = 0;
    const maxAttempts = 50; // ~5 seconds
    const timer = setInterval(() => {
      attempts += 1;
      if (window.google?.accounts?.id) {
        clearInterval(timer);
        setScriptReady(true);
        setLoadFailed(false);
      } else if (attempts >= maxAttempts) {
        clearInterval(timer);
        setLoadFailed(true);
      }
    }, 100);

    return () => clearInterval(timer);
  }, [clientId]);

  useEffect(() => {
    if (!clientId || !scriptReady || !containerRef.current || disabled) return;
    const googleId = window.google?.accounts?.id;
    if (!googleId) return;

    try {
      containerRef.current.innerHTML = '';
      googleId.initialize({
        client_id: clientId,
        callback: (response) => {
          if (response?.credential) {
            onCredentialRef.current?.(response.credential);
          } else {
            onErrorRef.current?.(t.signInFailed);
          }
        },
        ux_mode: 'popup',
      });

      googleId.renderButton(containerRef.current, {
        theme: 'outline',
        size: 'large',
        type: 'standard',
        shape: 'pill',
        text: 'signin_with',
        locale: uiLang === 'en' ? 'en' : 'vi',
        width: 260,
      });
    } catch (err) {
      onErrorRef.current?.(err?.message || t.signInFailed);
    }
  }, [clientId, scriptReady, uiLang, disabled, t.signInFailed]);

  if (!clientId) {
    return null;
  }

  if (loadFailed) {
    return (
      <div
        role="alert"
        className="inline-flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800"
      >
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t.gisLoadFailed}</span>
      </div>
    );
  }

  if (!scriptReady) {
    return (
      <div className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-600">
        <Loader2 className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
        <span>{t.loadingGoogle}</span>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={disabled ? 'pointer-events-none opacity-60' : 'inline-flex justify-center'}
    />
  );
}
