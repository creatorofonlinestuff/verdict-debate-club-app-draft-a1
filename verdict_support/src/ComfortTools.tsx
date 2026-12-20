import { useEffect, useRef, useState, type FormEvent } from 'react';
import palettesJson from './styles/palettes.json';
import { localApi } from './lib/local-api';
import {
  CUSTOM_PALETTES_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  applyPaletteToDocument,
  generatePalette,
  parseAiPalette,
  parsePaletteCatalog,
  parseStoredPalettes,
  type PaletteDefinition,
} from './lib/palette-generator';

type ThemeName = 'garden' | 'rose' | 'dusk' | 'parchment' | 'velvet' | 'linen' | 'espresso';
const baseThemes: { id: ThemeName; label: string; colors: string[] }[] = [
  { id: 'garden', label: 'Quiet garden', colors: ['#3E6557', '#CFCEE3', '#D99AE0', '#146133'] },
  { id: 'rose', label: 'Rose and moss', colors: ['#952334', '#220217', '#FDDDF2', '#8AB63A'] },
  { id: 'dusk', label: 'Dusty dusk', colors: ['#725775', '#592736', '#3A2A22', '#171A31'] },
  { id: 'parchment', label: 'Archival parchment', colors: ['#FAF8F5', '#6B1D2F', '#B0763A', '#2B2622'] },
  { id: 'velvet', label: 'Velvet midnight', colors: ['#12100E', '#6B1D2F', '#C89B5C', '#F3EDE4'] },
  { id: 'linen', label: 'Linen navy', colors: ['#FAF7F2', '#101A47', '#B5B569', '#464F73'] },
  { id: 'espresso', label: 'Espresso gold', colors: ['#14100E', '#E5A93C', '#7DD3A8', '#FAF3E8'] },
];
const paletteCatalog = parsePaletteCatalog(palettesJson);

export function ThemePicker() {
  const [theme, setTheme] = useState<ThemeName>(() => {
    const saved = localStorage.getItem('verdict-color-theme');
    return baseThemes.some(item => item.id === saved) ? saved as ThemeName : 'parchment';
  });
  const [customPalettes, setCustomPalettes] = useState<PaletteDefinition[]>(() => parseStoredPalettes(localStorage.getItem(CUSTOM_PALETTES_STORAGE_KEY)));
  const [paletteId, setPaletteId] = useState<string | null>(() => localStorage.getItem(PALETTE_STORAGE_KEY));
  const [prompt, setPrompt] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generatorNote, setGeneratorNote] = useState('');
  const allPalettes = [...paletteCatalog, ...customPalettes];

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('verdict-color-theme', theme);
  }, [theme]);

  useEffect(() => {
    const palette = allPalettes.find(item => item.id === paletteId) ?? null;
    applyPaletteToDocument(palette, document.documentElement);
    if (palette) localStorage.setItem(PALETTE_STORAGE_KEY, palette.id);
    else localStorage.removeItem(PALETTE_STORAGE_KEY);

  }, [paletteId, customPalettes]);

  async function generatePaletteFromPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (generating) return;
    setGenerating(true);
    setGeneratorNote('');
    const idea = prompt.trim() || 'a calm debate club palette';
    let generated: PaletteDefinition | null = null;
    try {
      const result = await localApi<{ palette: unknown }>('/api/palette/generate', { method: 'POST', body: { prompt: idea } });
      generated = parseAiPalette(result.palette);
    } catch {
      generated = null;
    }
    const palette = generated ?? generatePalette(idea);
    setGeneratorNote(generated ? 'Designed with the AI colour studio.' : 'AI colour studio unavailable - designed locally instead.');
    const next = [palette, ...customPalettes.filter(item => item.id !== palette.id)].slice(0, 12);
    setCustomPalettes(next);
    localStorage.setItem(CUSTOM_PALETTES_STORAGE_KEY, JSON.stringify(next));
    setPaletteId(palette.id);
    setGenerating(false);
  }

  return <details className="theme-picker">
    <summary aria-label="Choose a comfortable colour theme"><span aria-hidden="true">◐</span><b>Comfort colours</b></summary>
    <div className="theme-options" role="group" aria-label="Choose a colour theme">
      <p>Base theme</p>
      {baseThemes.map(item => <button type="button" key={item.id} aria-pressed={!paletteId && theme === item.id} onClick={() => { setTheme(item.id); setPaletteId(null); }}>
        <span className="theme-swatches" aria-hidden="true">{item.colors.map(color => <i key={color} style={{ background: color }} />)}</span>
        <span>{item.label}</span>{!paletteId && theme === item.id && <b aria-hidden="true">✓</b>}
      </button>)}
      <p>Palette library</p>
      {allPalettes.map(item => <button type="button" key={item.id} aria-pressed={paletteId === item.id} onClick={() => setPaletteId(item.id)}>
        <span className="theme-swatches" aria-hidden="true">{item.colors.map(color => <i key={color} style={{ background: color }} />)}</span>
        <span>{item.name}</span>{paletteId === item.id && <b aria-hidden="true">✓</b>}
      </button>)}
      <form className="palette-generator" onSubmit={generatePaletteFromPrompt}>
        <label htmlFor="palette-prompt">Design a custom palette</label>
        <div className="palette-generator-row">
          <input id="palette-prompt" value={prompt} onChange={event => setPrompt(event.target.value)} maxLength={120} placeholder="e.g. calm forest for a final" />
          <button type="submit" className="button secondary" disabled={generating}>{generating ? 'Designing…' : 'Generate'}</button>
        </div>
        {generatorNote && <p className="palette-note" role="status">{generatorNote}</p>}
      </form>
    </div>
  </details>;
}

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

export function VoiceTextarea({ id, label, value, onChange, rows = 3, placeholder, hint, required, minLength, maxLength }: {
  id: string; label: string; value: string; onChange: (value: string) => void; rows?: number; placeholder?: string; hint?: string; required?: boolean; minLength?: number; maxLength?: number;
}) {
  const [listening, setListening] = useState(false);
  const [status, setStatus] = useState('');
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const valueRef = useRef(value);

  useEffect(() => { valueRef.current = value; }, [value]);

  useEffect(() => () => recognition.current?.stop(), []);

  function toggleSpeech() {
    if (listening) { recognition.current?.stop(); setListening(false); setStatus('Voice input paused.'); return; }
    const speechWindow = window as typeof window & { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor };
    const SpeechRecognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!SpeechRecognition) { setStatus('Voice input is not supported in this browser. You can still type here.'); return; }
    const current = new SpeechRecognition();
    current.lang = navigator.language || 'en-US';
    current.interimResults = false;
    current.continuous = true;
    current.onresult = event => {
      const phrases: string[] = [];
      for (let index = event.resultIndex; index < event.results.length; index++) {
        if (event.results[index].isFinal) phrases.push(event.results[index][0].transcript.trim());
      }
      if (phrases.length) {
        const next = [valueRef.current.trim(), phrases.join(' ')].filter(Boolean).join(' ');
        valueRef.current = next;
        onChange(next);
      }
    };
    current.onerror = () => { setListening(false); setStatus('Voice input stopped. Check microphone access or continue by typing.'); };
    current.onend = () => setListening(false);
    recognition.current = current;
    try { current.start(); setListening(true); setStatus('Listening. Your words will appear in the text box.'); }
    catch { setListening(false); setStatus('Voice input could not start. You can continue by typing.'); }
  }

  return <div className="voice-field">
    <label className="field" htmlFor={id}>{label}<textarea id={id} rows={rows} value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} required={required} minLength={minLength} maxLength={maxLength} /></label>
    <div className="voice-controls"><button type="button" className={`voice-button ${listening ? 'listening' : ''}`} aria-pressed={listening} onClick={toggleSpeech}><span aria-hidden="true">{listening ? '■' : '◖'}</span>{listening ? 'Stop listening' : 'Speak'}</button><span role="status" aria-live="polite">{status || hint || 'Your browser provides speech input; Verdict Support does not store audio.'}</span></div>
  </div>;
}
