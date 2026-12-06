import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReportView } from './ReportView';
import { SCAM_URL_1, SCAM_URL_2, highReport, pasteReport } from '../test/fixtures';

describe('ReportView: HIGH scam report', () => {
  it('shows score, band badge and source pill', () => {
    render(<ReportView report={highReport()} />);
    expect(screen.getByTestId('score')).toHaveTextContent('100');
    expect(screen.getByTestId('band')).toHaveTextContent('HIGH');
    expect(screen.getByTestId('band')).toHaveClass('band-high');
    expect(screen.getByTestId('source')).toHaveTextContent('EML');
    expect(screen.queryByTestId('degraded')).not.toBeInTheDocument();
    expect(screen.getByText(/Do not reply, click links/)).toBeInTheDocument();
    expect(screen.getByText(/pushes WhatsApp contact/)).toBeInTheDocument();
  });

  it('lists triggered signals by points (descending) with +points, and tucks passed checks in a closed accordion', () => {
    render(<ReportView report={highReport()} />);
    const triggered = within(screen.getByTestId('triggered-signals')).getAllByTestId('signal');
    expect(triggered.map((el) => el.getAttribute('data-code'))).toEqual(['FEE_DEMAND', 'OFF_PLATFORM_CONTACT', 'EXTREME_URGENCY']);
    expect(triggered[0]).toHaveTextContent('+60');
    expect(triggered[0]).toHaveTextContent('CRITICAL');
    expect(triggered[0]).toHaveTextContent('Matched: "security deposit"');

    const inactive = screen.getByTestId('inactive-checks') as HTMLDetailsElement;
    expect(inactive.open).toBe(false);
    expect(within(inactive).getByText(/SPF\/DKIM\/DMARC failure/)).toBeInTheDocument();
  });

  it('renders phishing links as plain, non-clickable text', () => {
    const { container } = render(<ReportView report={highReport()} />);
    expect(screen.getByText(SCAM_URL_1)).toBeInTheDocument();
    expect(screen.getByText(SCAM_URL_2)).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.querySelectorAll('[href]')).toHaveLength(0);
    expect(screen.getByText(SCAM_URL_1).tagName).toBe('CODE');
  });

  it('copies a link to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ReportView report={highReport()} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy link' })[0] as HTMLElement);
    expect(writeText).toHaveBeenCalledWith(SCAM_URL_1);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('shows the deduplicated banner with a working "Re-run fresh check" button', () => {
    const onRerun = vi.fn();
    render(<ReportView report={highReport({ deduplicated: true })} onRerun={onRerun} />);
    expect(screen.getByText('Loaded existing report for this email.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Re-run fresh check' }));
    expect(onRerun).toHaveBeenCalledOnce();
  });

  it('hides the dedupe banner for fresh reports', () => {
    render(<ReportView report={highReport()} />);
    expect(screen.queryByText(/Loaded existing report/)).not.toBeInTheDocument();
  });
});

describe('ReportView: PASTE degraded report', () => {
  it('shows PASTE source, Degraded Mode badge and a collapsed non-fatal warnings notice', () => {
    render(<ReportView report={pasteReport()} />);
    expect(screen.getByTestId('source')).toHaveTextContent('PASTE');
    expect(screen.getByTestId('degraded')).toHaveTextContent('Degraded Mode');
    const warnings = screen.getByTestId('checker-warnings') as HTMLDetailsElement;
    expect(warnings.open).toBe(false);
    expect(warnings).toHaveTextContent('AI extraction was unavailable');
    expect(screen.getByText(/hr@gmail.com/)).toBeInTheDocument();
    expect(screen.getByText('none found')).toBeInTheDocument();
    // The inactive header-auth check explains why it was skipped.
    expect(within(screen.getByTestId('inactive-checks')).getByText(/header checks were skipped/)).toBeInTheDocument();
  });

  it('omits the warnings notice when every check completed', () => {
    render(<ReportView report={pasteReport({ checkerErrors: [] })} />);
    expect(screen.queryByTestId('checker-warnings')).not.toBeInTheDocument();
  });
});
