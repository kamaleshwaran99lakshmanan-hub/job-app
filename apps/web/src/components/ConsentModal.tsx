import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api/errors';

interface Props {
  onAccept: () => Promise<void>;
  onDecline: () => void;
}

export function ConsentModal({ onAccept, onDecline }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    acceptRef.current?.focus();
  }, []);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAccept();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="consent-title" aria-describedby="consent-body">
        <h2 id="consent-title">Your consent</h2>
        <div id="consent-body" className="modal-body">
          <p>Under India&apos;s DPDP Act we need your explicit consent before we process your email. Here is exactly what happens:</p>
          <ul>
            <li>
              <strong>Read-only access.</strong> Gmail access is limited to reading messages. We cannot send, delete or modify anything in your
              mailbox.
            </li>
            <li>
              <strong>Only job-related mail is kept.</strong> Newsletters, promotions, OTPs and bank alerts are skipped before any analysis and
              are never stored.
            </li>
            <li>
              <strong>Metadata, not bodies.</strong> We store sender, subject, extracted details and the risk report. Raw email bodies and
              attachments are not stored.
            </li>
            <li>
              <strong>Your control.</strong> You can delete any stored email at any time. Your Google refresh token is stored encrypted.
            </li>
          </ul>
        </div>
        {error && (
          <div className="banner banner-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onDecline} disabled={busy}>
            Decline and log out
          </button>
          <button ref={acceptRef} type="button" className="btn btn-primary" onClick={() => void accept()} disabled={busy}>
            {busy ? 'Saving…' : 'I agree'}
          </button>
        </div>
      </div>
    </div>
  );
}
