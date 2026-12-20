import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Arena } from './components/Arena';
import { roomCodeFromPath } from './lib/arena';
import './styles/index.css';
import paletteCatalog from './styles/palettes.json';
import { applyPaletteToDocument, parsePaletteCatalog, readStoredPalette } from './lib/palette-generator';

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
  return roomCodeFromPath(path) ? <Arena /> : <App />;
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
