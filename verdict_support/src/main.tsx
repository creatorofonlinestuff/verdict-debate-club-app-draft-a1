import React, { Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { roomCodeFromPath } from './lib/arena';
import './styles/index.css';
import paletteCatalog from './styles/palettes.json';
import { applyPaletteToDocument, parsePaletteCatalog, readStoredPalette } from './lib/palette-generator';

// The arena pulls in the formal-semantics solvers, the streaming grader and
// the failover WAL: keep it out of the first paint for non-arena routes.
const Arena = lazy(() => import('./components/Arena').then(module => ({ default: module.Arena })));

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
  return roomCodeFromPath(path)
    ? <Suspense fallback={<p className="ri-note" role="status">Loading the arena…</p>}><Arena /></Suspense>
    : <App />;
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
