import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { getTranslations } from '../utils/i18n';

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';
let gisLoadPromise = null;

function loadGoogleIdentityScript() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('No window'));
  }
  if (window.google?.accounts?.id) {
    return Promise.resolve();
  }
  if (gisLoadPromise) {
    return gisLoadPromise;
  }

  gisLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_SRC}"]`);
    const finish = (ok) => {
      if (ok && window.google?.accounts?.id) {
        resolve();
      } else {
        gisLoadPromise = null;
        reject(new Error('GIS load failed'));
      }
    };

    const script = existing || document.createElement('script');
    const timeout = setTimeout(() => finish(Boolean(window.google?.accounts?.id)), 8000);

    const onLoad = () => {
      clearTimeout(timeout);
      finish(true);
    };
    const onError = () => {
      clearTimeout(timeout);
      finish(false);
    };

    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });

    if (!existing) {
      script.src = GIS_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });

  return gisLoadPromise;
}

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

    let cancelled = false;
    loadGoogleIdentityScript()
      .then(() => {
        if (!cancelled) {
          setScriptReady(true);
          setLoadFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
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
