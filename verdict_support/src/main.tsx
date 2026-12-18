import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/index.css';

const savedTheme = localStorage.getItem('verdict-color-theme');
document.documentElement.dataset.theme = ['garden', 'rose', 'dusk'].includes(savedTheme || '') ? savedTheme! : 'garden';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
