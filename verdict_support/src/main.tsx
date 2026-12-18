import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/index.css';
import paletteCatalog from './styles/palettes.json';
import { applyPaletteToDocument, parsePaletteCatalog, readStoredPalette } from './lib/palette-generator';

const savedTheme = localStorage.getItem('verdict-color-theme');
document.documentElement.dataset.theme = ['garden', 'rose', 'dusk'].includes(savedTheme || '') ? savedTheme! : 'garden';
const savedPalette = readStoredPalette(parsePaletteCatalog(paletteCatalog), localStorage);
if (savedPalette) applyPaletteToDocument(savedPalette, document.documentElement);

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
