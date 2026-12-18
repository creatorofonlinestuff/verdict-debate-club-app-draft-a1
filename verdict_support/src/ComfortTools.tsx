import { useEffect, useRef, useState } from 'react';

type ThemeName = 'garden' | 'rose' | 'dusk';
const themes: { id: ThemeName; label: string; colors: string[] }[] = [
  { id: 'garden', label: 'Quiet garden', colors: ['#3E6557', '#CFCEE3', '#D99AE0', '#146133'] },
  { id: 'rose', label: 'Rose and moss', colors: ['#952334', '#220217', '#FDDDF2', '#8AB63A'] },
  { id: 'dusk', label: 'Dusty dusk', colors: ['#725775', '#592736', '#3A2A22', '#171A31'] },
];

export function ThemePicker() {
  const [theme, setTheme] = useState<ThemeName>(() => {
    const saved = localStorage.getItem('verdict-color-theme');
    return themes.some(item => item.id === saved) ? saved as ThemeName : 'garden';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('verdict-color-theme', theme);
  }, [theme]);
  return <details className="theme-picker">
    <summary aria-label="Choose a comfortable colour theme"><span aria-hidden="true">◐</span><b>Comfort colours</b></summary>
    <div className="theme-options" role="group" aria-label="Choose a colour theme">
      <p>Choose a softer palette</p>
      {themes.map(item => <button type="button" key={item.id} aria-pressed={theme === item.id} onClick={() => setTheme(item.id)}>
        <span className="theme-swatches" aria-hidden="true">{item.colors.map(color => <i key={color} style={{ background: color }} />)}</span>
        <span>{item.label}</span>{theme === item.id && <b aria-hidden="true">✓</b>}
      </button>)}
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
