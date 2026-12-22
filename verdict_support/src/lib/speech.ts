// Shared Web Speech dictation helper for the arena and the sparring room.

export type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

export function recognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** Calm, actionable copy for every microphone failure code. */
export function microphoneErrorMessage(code?: string): string {
  switch (String(code ?? '')) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow it in the browser settings, or type the transcript instead.';
    case 'no-speech':
      return 'No speech was detected. Try again closer to the microphone.';
    case 'audio-capture':
      return 'No microphone was found. Check the device, or type the transcript instead.';
    case 'network':
      return 'Speech recognition lost its network service. Your notes are safe - type the rest.';
    case 'aborted':
      return 'Transcription stopped.';
    default:
      return 'The microphone could not be used. Check browser permission and try again.';
  }
}

/**
 * Start dictation. `onText` receives final and interim text; `onState` receives
 * listening changes and an optional human error. Returns null when the browser
 * has no Web Speech API, permission is denied, or start throws.
 */
export function startDictation(
  onText: (finalText: string, interimText: string) => void,
  onState: (listening: boolean, error?: string) => void,
  lang = 'en-US',
  Constructor: SpeechRecognitionConstructor | null = recognitionConstructor(),
): { stop: () => void } | null {
  if (!Constructor) {
    onState(false, 'Live transcription needs a browser with the Web Speech API (Chrome or Edge). You can still type your outline.');
    return null;
  }
  const recognition = new Constructor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = lang;
  recognition.onresult = event => {
    let finalText = '';
    let interimText = '';
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      const text = result[0]?.transcript ?? '';
      if (result.isFinal) finalText += text;
      else interimText += text;
    }
    onText(finalText, interimText);
  };
  recognition.onerror = event => onState(false, microphoneErrorMessage(event?.error));
  recognition.onend = () => onState(false);
  try {
    recognition.start();
    onState(true);
  } catch {
    onState(false, 'Transcription could not start. Try again in a moment.');
    return null;
  }
  return {
    stop: () => {
      try { recognition.stop(); } catch { /* already stopped */ } finally { onState(false); }
    },
  };
}
