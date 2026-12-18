import type { IntegrityEvent } from '../../../shared/round-integrity.js';

export type {
  IntegrityEvent,
  IntegrityMode,
  IntegritySnapshot,
  IntegrityState,
} from '../../../shared/round-integrity.js';

export {
  applyIntegrityEvent,
  createIntegrityState,
  DEFAULT_INTEGRITY_MODE,
  integritySnapshot,
  INTEGRITY_EVENTS,
  INTEGRITY_MODES,
  parseIntegrityState,
  setIntegrityMode,
  strikeLimitFor,
  unlockIntegrityState,
} from '../../../shared/round-integrity.js';

export interface IntegrityWatcherOptions {
  onViolation: (event: IntegrityEvent, detail?: string) => void;
  documentTarget?: EventTarget;
  windowTarget?: EventTarget;
  isHidden?: () => boolean;
  isFullscreen?: () => boolean;
  pasteThresholdBytes?: number;
  dedupeMs?: number;
  now?: () => number;
}

export function watchRoundIntegrity(options: IntegrityWatcherOptions): () => void {
  const documentTarget = options.documentTarget ?? (typeof document === 'undefined' ? undefined : document);
  const windowTarget = options.windowTarget ?? (typeof window === 'undefined' ? undefined : window);
  if (!documentTarget || !windowTarget) return () => {};
  const threshold = options.pasteThresholdBytes ?? 2048;
  const dedupeMs = options.dedupeMs ?? 750;
  const now = options.now ?? Date.now;
  const lastReported = new Map<IntegrityEvent, number>();

  const report = (event: IntegrityEvent, detail?: string) => {
    const at = now();
    if ((lastReported.get(event) ?? -Infinity) + dedupeMs > at) return;
    lastReported.set(event, at);
    options.onViolation(event, detail);
  };

  const onVisibilityChange = () => {
    const hidden = options.isHidden ? options.isHidden() : Boolean((documentTarget as Document).hidden);
    if (hidden) report('tab_hidden');
  };
  const onBlur = () => report('window_blur');
  const onFullscreenChange = () => {
    if (options.isFullscreen && !options.isFullscreen()) report('fullscreen_exit');
  };
  const onPaste = (event: Event) => {
    const text = (event as ClipboardEvent).clipboardData?.getData('text') ?? '';
    if (text.length > threshold) report('external_paste', `Pasted ${text.length} characters from outside the app.`);
  };

  documentTarget.addEventListener('visibilitychange', onVisibilityChange);
  windowTarget.addEventListener('blur', onBlur);
  documentTarget.addEventListener('fullscreenchange', onFullscreenChange);
  documentTarget.addEventListener('paste', onPaste);

  return () => {
    documentTarget.removeEventListener('visibilitychange', onVisibilityChange);
    windowTarget.removeEventListener('blur', onBlur);
    documentTarget.removeEventListener('fullscreenchange', onFullscreenChange);
    documentTarget.removeEventListener('paste', onPaste);
    lastReported.clear();
  };
}
