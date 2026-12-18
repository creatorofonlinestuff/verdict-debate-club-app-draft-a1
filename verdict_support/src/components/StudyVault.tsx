import { useState, useRef, useEffect, type FormEvent } from 'react';
import { generateBadgeDataUri } from '../lib/badge-generator';
import { eveningNudge, uploadConfirmation, instantExamArtifactPrompt, FORGETTING_CURVE_STATS } from '../lib/stats-reminders';

type UploadedNote = {
  id: string;
  subject: string;
  chapter: string;
  source: 'school' | 'tuition';
  date: string;
  text: string;
  badgeSeed: string;
  badgeMood: 'focused' | 'streak' | 'mastery';
  createdAt: string;
};

type VaultProps = {
  displayName: string;
  studentId: string;
  notes?: UploadedNote[];
  onNotesChange?: (notes: UploadedNote[]) => void;
};

export function StudyVault({ displayName, studentId, notes: initialNotes, onNotesChange }: VaultProps) {
  const [notes, setNotes] = useState<UploadedNote[]>(initialNotes ?? []);
  const [uploadCount, setUploadCount] = useState(notes.length);
  const [file, setFile] = useState<File | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [subject, setSubject] = useState('');
  const [chapter, setChapter] = useState('');
  const [source, setSource] = useState<'school' | 'tuition'>('school');
  const [showNudge, setShowNudge] = useState(true);
  const [lastBadge, setLastBadge] = useState<string | null>(null);
  const [lastArtifact, setLastArtifact] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setUploadCount(notes.length);
  }, [notes]);

  const lastUpload = notes[0];

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const f = event.target.files?.[0];
    if (!f) return;
    setFile(f);
    // Simulate OCR/text extraction — in production, this would call an OCR service
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      setPreviewText(text.slice(0, 500));
    };
    reader.readAsText(f).catch(() => {});
  };

  const handleUpload = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file) return;

    const count = uploadCount + 1;
    const today = new Date().toISOString().split('T')[0];
    const badgeSeed = `${studentId}-${subject || 'subject'}-${chapter || 'topic'}-${count}`;
    const badgeMood: 'focused' | 'streak' | 'mastery' = count % 3 === 0 ? 'mastery' : count % 2 === 0 ? 'streak' : 'focused';

    const note: UploadedNote = {
      id: crypto.randomUUID(),
      subject: subject || 'General',
      chapter: chapter || 'Untitled',
      source,
      date: today,
      text: previewText || file.name,
      badgeSeed,
      badgeMood,
      createdAt: new Date().toISOString(),
    };

    const updated = [note, ...notes];
    setNotes(updated);
    setUploadCount(count);
    setFile(null);
    setPreviewText('');
    setSubject('');
    setChapter('');
    setShowNudge(false);
    setLastBadge(generateBadgeDataUri(badgeSeed, 96));
    setLastArtifact(instantExamArtifactPrompt(previewText || file.name));
    onNotesChange?.(updated);
  };

  return (
    <section className="study-vault" aria-label="Study Vault">
      <div className="vault-header">
        <div className="vault-avatar">{displayName.slice(0, 1).toUpperCase()}</div>
        <div>
          <h2>Study Vault</h2>
          <p>Permanent storage for your school and tuition notes. Upload once, keep forever.</p>
        </div>
      </div>

      {showNudge && (
        <div className="vault-nudge">
          <span className="nudge-icon">⚠️</span>
          <div className="nudge-content">
            <p className="nudge-stat">{FORGETTING_CURVE_STATS.twentyFourHour}</p>
            <p className="nudge-text">{eveningNudge()}</p>
            <p className="nudge-math">{FORGETTING_CURVE_STATS.tenMinuteReview}</p>
          </div>
        </div>
      )}

      <form className="vault-upload" onSubmit={handleUpload}>
        <div className="upload-dropzone">
          <input
            ref={fileInput}
            type="file"
            accept="image/*,.pdf,.txt,.md"
            onChange={handleFileChange}
            className="file-input"
            aria-label="Upload note photo or document"
          />
          <label className="dropzone-label" onClick={() => fileInput.current?.click()}>
            {file ? <span className="file-name">{file.name}</span> : <span className="dropzone-icon">📎</span>}
            <span className="dropzone-text">Snap a photo of today's school or tuition page</span>
            <span className="dropzone-hint">PDF, image, or text — no naming required</span>
          </label>
        </div>

        <div className="upload-meta">
          <div className="meta-field">
            <label>Subject <span className="muted">(auto-detected)</span></label>
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="e.g. Physics"
              autoComplete="off"
            />
          </div>
          <div className="meta-field">
            <label>Chapter <span className="muted">(auto-detected)</span></label>
            <input
              value={chapter}
              onChange={(e) => setChapter(e.target.value)}
              placeholder="e.g. Kinematics"
              autoComplete="off"
            />
          </div>
          <div className="meta-field">
            <label>Source</label>
            <select value={source} onChange={(e) => setSource(e.target.value as 'school' | 'tuition')}>
              <option value="school">School Notes</option>
              <option value="tuition">Tuition Notes</option>
            </select>
          </div>
        </div>

        <button className="button primary full" type="submit" disabled={!file}>
          Save to Vault
        </button>
      </form>

      {lastBadge && lastArtifact && (
        <div className="vault-confirmation">
          <div className="confirmation-badge">
            <img src={lastBadge} alt="Study badge" className="badge-img" />
            <span className="badge-label">Session badge unlocked</span>
          </div>
          <div className="confirmation-artifact">
            <h3>Instant exam value</h3>
            <pre className="artifact-text">{lastArtifact}</pre>
            <p className="confirmation-note">Upload again tomorrow to keep the streak and unlock more badges.</p>
          </div>
        </div>
      )}

      <div className="vault-library">
        <h3>Your Vault</h3>
        <div className="library-list">
          {notes.length ? (
            notes.map((note) => (
              <article key={note.id} className="library-item">
                <div className="item-badge">
                  <img src={generateBadgeDataUri(note.badgeSeed, 40)} alt="badge" className="item-badge-img" />
                </div>
                <div className="item-info">
                  <div className="item-header">
                    <span className="item-source">{note.source === 'tuition' ? 'Tuition' : 'School'}</span>
                    <time>{note.date}</time>
                  </div>
                  <div className="item-subject">{note.subject}</div>
                  <div className="item-chapter">{note.chapter}</div>
                  <div className="item-preview">{note.text}</div>
                </div>
              </article>
            ))
          ) : (
            <div className="empty-vault">
              <p>Your notes will appear here after your first upload.</p>
              <p className="empty-hint">Upload today's page — 67% of it is gone by tomorrow without review.</p>
            </div>
          )}
        </div>
      </div>

      <div className="vault-stats">
        <div className="stat-card">
          <span className="stat-label">Total uploads</span>
          <b className="stat-value">{notes.length}</b>
        </div>
        <div className="stat-card">
          <span className="stat-label">Subjects tracked</span>
          <b className="stat-value">{new Set(notes.map(n => n.subject)).size}</b>
        </div>
        <div className="stat-card">
          <span className="stat-label">Time potentially saved</span>
          <b className="stat-value">{notes.length * 45} min</b>
          <span className="stat-note">of re-learning avoided</span>
        </div>
      </div>
    </section>
  );
}
