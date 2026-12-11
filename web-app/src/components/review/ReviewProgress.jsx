import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { CloudUpload } from 'lucide-react';

export default function ReviewProgress({
  t,
  remainingCount,
  reviewedCount,
  pendingSyncs,
  progressPercent,
}) {
  const barRef = useRef(null);
  const tweenRef = useRef(null);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;

    const targetScale = Math.max(0, Math.min(1, Number(progressPercent || 0) / 100));
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    tweenRef.current?.kill();
    tweenRef.current = gsap.to(bar, {
      scaleX: targetScale,
      duration: reduceMotion ? 0 : 0.45,
      ease: 'power3.out',
      overwrite: 'auto',
    });

    return () => {
      tweenRef.current?.kill();
    };
  }, [progressPercent]);

  return (
    <div className="space-y-1.5">
      <div className="nw-tabular flex items-center justify-between text-xs text-stone-600">
        <span>
          {t.remainingPrefix}{' '}
          <strong className="text-stone-900">{remainingCount}</strong>{' '}
          {t.remainingUnit} · {t.answeredPrefix}{' '}
          <strong className="text-stone-900">{reviewedCount}</strong>{' '}
          {t.answeredUnit}
        </span>
        <span className="inline-flex items-center gap-1" role="status" aria-live="polite">
          {pendingSyncs > 0 ? (
            <>
              <CloudUpload
                className="h-3.5 w-3.5 animate-pulse text-blue-700"
                aria-hidden="true"
              />
              <span className="font-medium text-blue-700">
                {t.syncing(pendingSyncs)}
              </span>
            </>
          ) : (
            <span>{t.completedPct(progressPercent)}</span>
          )}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={t.progressAria}
        aria-valuenow={progressPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 w-full overflow-hidden rounded-full bg-stone-200/90"
      >
        <div
          ref={barRef}
          className="h-full w-full origin-left rounded-full bg-blue-700 will-change-transform"
          style={{ transform: 'scaleX(0)' }}
        />
      </div>
    </div>
  );
}
