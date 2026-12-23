import React, { Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { roomCodeFromPath } from './lib/arena';
import './styles/index.css';
import paletteCatalog from './styles/palettes.json';
import { applyPaletteToDocument, parsePaletteCatalog, readStoredPalette } from './lib/palette-generator';
import { registerServiceWorker } from './lib/offline/swRegister';

// The arena pulls in the formal-semantics solvers, the streaming grader and
// the failover WAL: keep it out of the first paint for non-arena routes.
const Arena = lazy(() => import('./components/Arena').then(module => ({ default: module.Arena })));
// The sandbox is a complete round in one route: keep it out of the first paint.
const SandboxRound = lazy(() => import('./components/SandboxRound').then(module => ({ default: module.SandboxRound })));
const ClubRoom = lazy(() => import('./components/ClubRoom').then(module => ({ default: module.ClubRoom })));

const savedTheme = localStorage.getItem('verdict-color-theme');
document.documentElement.dataset.theme = ['garden', 'rose', 'dusk', 'parchment', 'velvet', 'linen', 'espresso'].includes(savedTheme || '') ? savedTheme! : 'parchment';
const savedPalette = readStoredPalette(parsePaletteCatalog(paletteCatalog), localStorage);
if (savedPalette) applyPaletteToDocument(savedPalette, document.documentElement);

function Root() {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  if (roomCodeFromPath(path)) return <Suspense fallback={<p className="ri-note" role="status">Loading the arena…</p>}><Arena /></Suspense>;
  if (path === '/sandbox' || path.startsWith('/sandbox/')) return <Suspense fallback={<p className="ri-note" role="status">Loading the sandbox round…</p>}><SandboxRound /></Suspense>;
  if (path === '/club' || path.startsWith('/club/')) return <Suspense fallback={<p className="ri-note" role="status">Loading the club room…</p>}><ClubRoom /></Suspense>;
  return <App />;
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);

// Offline-first shell: production only, and never allowed to block first paint.
registerServiceWorker();
