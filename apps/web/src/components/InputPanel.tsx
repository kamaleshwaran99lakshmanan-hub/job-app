import { useId, useState, type DragEvent, type FormEvent } from 'react';
import { CheckPasteEmailRequestSchema } from '@job-assistant/shared';
import type { PasteInput } from '../api/client';
import { formatBytes, validateEmlFile } from '../lib/files';

export type Submission = { type: 'eml'; file: File } | { type: 'paste'; input: PasteInput };

interface Props {
  busy: boolean;
  onSubmit: (submission: Submission) => void;
}

type Tab = 'eml' | 'paste';

export function InputPanel({ busy, onSubmit }: Props) {
  const [tab, setTab] = useState<Tab>('eml');
  return (
    <section className="card" aria-label="Email input">
      <div className="tabs" role="tablist">
        <TabButton id="eml" active={tab === 'eml'} onClick={() => setTab('eml')}>
          Upload .eml <span className="tab-hint">full check</span>
        </TabButton>
        <TabButton id="paste" active={tab === 'paste'} onClick={() => setTab('paste')}>
          Paste text <span className="tab-hint">degraded mode</span>
        </TabButton>
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'eml' ? <UploadForm busy={busy} onSubmit={onSubmit} /> : <PasteForm busy={busy} onSubmit={onSubmit} />}
      </div>
    </section>
  );
}

function TabButton(props: { id: Tab; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      id={`tab-${props.id}`}
      aria-selected={props.active}
      aria-controls={`panel-${props.id}`}
      className={`tab${props.active ? ' active' : ''}`}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

function UploadForm({ busy, onSubmit }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputId = useId();

  const select = (candidate: File | undefined) => {
    if (!candidate) return;
    const problem = validateEmlFile(candidate);
    setError(problem);
    setFile(problem ? null : candidate);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    select(e.dataTransfer.files[0]);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (file && !busy) onSubmit({ type: 'eml', file });
  };

  return (
    <form onSubmit={submit}>
      <div
        className={`dropzone${dragging ? ' dragging' : ''}`}
        data-testid="dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <p>
          <strong>Drag and drop an .eml file here</strong>, or
        </p>
        <label htmlFor={inputId} className="btn btn-secondary">
          Choose file
        </label>
        <input
          id={inputId}
          className="visually-hidden"
          type="file"
          accept=".eml,message/rfc822"
          data-testid="eml-input"
          onChange={(e) => {
            select(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <p className="muted small">Max 5 MB. Attachments are discarded; the raw email is never stored.</p>
      </div>
      {file && (
        <p className="file-chip" data-testid="selected-file">
          <span>{file.name}</span> <span className="muted">{formatBytes(file.size)}</span>
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn-primary" type="submit" disabled={!file || busy}>
        {busy ? 'Checking…' : 'Run full check'}
      </button>
    </form>
  );
}

function PasteForm({ busy, onSubmit }: Props) {
  const [sender, setSender] = useState('');
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const input: PasteInput = {
      content,
      ...(sender.trim() ? { sender: sender.trim() } : {}),
      ...(subject.trim() ? { subject: subject.trim() } : {}),
    };
    const parsed = CheckPasteEmailRequestSchema.safeParse(input);
    if (!parsed.success || !content.trim()) {
      setError(
        content.trim()
          ? (parsed.error?.issues[0]?.message ?? 'Invalid input.')
          : 'Paste the email text to check.',
      );
      return;
    }
    setError(null);
    onSubmit({ type: 'paste', input });
  };

  return (
    <form onSubmit={submit}>
      <div className="banner banner-warn" role="note">
        <strong>Degraded mode.</strong> Pasted text has no headers, so SPF / DKIM / DMARC and sender
        alignment checks are skipped. Upload the original .eml for a full check.
      </div>
      <div className="grid-2">
        <label className="field">
          <span>Sender (optional)</span>
          <input value={sender} onChange={(e) => setSender(e.target.value)} placeholder="Name <hr@company.com>" maxLength={320} />
        </label>
        <label className="field">
          <span>Subject (optional)</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Interview invitation" maxLength={998} />
        </label>
      </div>
      <label className="field">
        <span>Email text (required)</span>
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={10}
          maxLength={200_000}
          placeholder="Paste the full email body here…"
        />
      </label>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn-primary" type="submit" disabled={busy}>
        {busy ? 'Checking…' : 'Check pasted email'}
      </button>
    </form>
  );
}
