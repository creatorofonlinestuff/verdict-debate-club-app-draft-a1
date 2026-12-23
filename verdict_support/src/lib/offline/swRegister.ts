// App-shell service worker registration. Production builds only: the dev
// server serves unhashed modules that the worker's asset rules must not pin.
const SW_PATH = '/sw.js';

export function registerServiceWorker(): boolean {
  if (!import.meta.env.PROD) return false;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  try {
    void navigator.serviceWorker.register(SW_PATH).catch(() => {
      // Offline support is an enhancement; the app keeps working online.
    });
    return true;
  } catch {
    return false;
  }
}

// Ask the active worker to broadcast an outbox flush to every client.
export function requestOutboxFlush(): void {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.controller?.postMessage({ type: 'flush-outbox' });
  } catch {
    // The outbox stays queued; the next flush trigger retries.
  }
}

// Subscribe to the worker's flush broadcast; returns the unsubscribe.
export function onOutboxFlush(callback: () => void): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  const listener = (event: MessageEvent) => {
    if ((event.data as { type?: string } | null)?.type === 'verdict-outbox-flush') callback();
  };
  try {
    navigator.serviceWorker.addEventListener('message', listener);
  } catch {
    return () => {};
  }
  return () => navigator.serviceWorker.removeEventListener('message', listener);
}
