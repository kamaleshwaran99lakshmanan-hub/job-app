import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InputPanel } from './InputPanel';

function fileOf(name: string, size: number): File {
  const f = new File(['x'], name, { type: 'message/rfc822' });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

describe('InputPanel', () => {
  it('rejects an .eml over 5 MB on the client and never submits it', () => {
    const onSubmit = vi.fn();
    render(<InputPanel busy={false} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByTestId('eml-input'), { target: { files: [fileOf('huge.eml', 5 * 1024 * 1024 + 1)] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/limit is 5\.0 MB/);
    expect(screen.queryByTestId('selected-file')).not.toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Run full check' });
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form') as HTMLFormElement);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('accepts a valid .eml, shows name and size, and submits it', () => {
    const onSubmit = vi.fn();
    render(<InputPanel busy={false} onSubmit={onSubmit} />);
    const file = fileOf('offer.eml', 2048);
    fireEvent.drop(screen.getByTestId('dropzone'), { dataTransfer: { files: [file] } });
    expect(screen.getByTestId('selected-file')).toHaveTextContent('offer.eml');
    expect(screen.getByTestId('selected-file')).toHaveTextContent('2.0 KB');
    fireEvent.click(screen.getByRole('button', { name: 'Run full check' }));
    expect(onSubmit).toHaveBeenCalledWith({ type: 'eml', file });
  });

  it('disables submit while a check is running (no double submits)', () => {
    render(<InputPanel busy onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste text/ }));
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
  });

  it('paste tab explains degraded mode, requires text, and submits optional fields only when set', () => {
    const onSubmit = vi.fn();
    render(<InputPanel busy={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste text/ }));
    expect(screen.getByRole('note')).toHaveTextContent(/SPF \/ DKIM \/ DMARC.*skipped/);

    fireEvent.click(screen.getByRole('button', { name: 'Check pasted email' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Paste the email text');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Email text/), { target: { value: 'Pay a fee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check pasted email' }));
    expect(onSubmit).toHaveBeenCalledWith({ type: 'paste', input: { content: 'Pay a fee' } });

    fireEvent.change(screen.getByLabelText(/Sender/), { target: { value: 'HR <hr@x.com>' } });
    fireEvent.change(screen.getByLabelText(/Subject/), { target: { value: 'Offer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check pasted email' }));
    expect(onSubmit).toHaveBeenLastCalledWith({ type: 'paste', input: { content: 'Pay a fee', sender: 'HR <hr@x.com>', subject: 'Offer' } });
  });
});
