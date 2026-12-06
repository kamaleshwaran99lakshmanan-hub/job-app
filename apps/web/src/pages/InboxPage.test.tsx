import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { highReport, jsonResponse, list, listItem, me } from '../test/fixtures';
import { callsTo, route } from '../test/route';

const ITEMS = [
  listItem({ emailId: 'e_high', subject: 'Pay security deposit now', band: 'HIGH', score: 95, source: 'EML', sender: 'hr@scam.example', claimedCompany: 'Globex', roleTitle: 'Backend Engineer', compensation: 'Rs 20 LPA' }),
  listItem({ emailId: 'e_low', subject: 'Interview invitation', band: 'LOW', score: 8, source: 'GMAIL' }),
];

async function openInbox(handlers: Parameters<typeof route>[0] = {}, user = me()) {
  const fetchMock = route({ '/auth/me': () => jsonResponse(user), '/emails?': () => jsonResponse(list(ITEMS)), ...handlers });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inbox Dashboard' }));
  await screen.findByRole('region', { name: 'Inbox dashboard' });
  return fetchMock;
}

const rows = () => screen.queryAllByTestId('email-row');

describe('InboxPage', () => {
  it('loads GET /emails and renders band, score, subject, sender, source and extracted details', async () => {
    const fetchMock = await openInbox();
    await waitFor(() => expect(rows()).toHaveLength(2));
    const high = rows()[0] as HTMLElement;
    expect(within(high).getByText('HIGH')).toBeInTheDocument();
    expect(within(high).getByText('95')).toBeInTheDocument();
    expect(within(high).getByText('Pay security deposit now')).toBeInTheDocument();
    expect(within(high).getByText('hr@scam.example')).toBeInTheDocument();
    expect(within(high).getByText('EML')).toBeInTheDocument();
    expect(within(high).getByText('Globex · Backend Engineer · Rs 20 LPA')).toBeInTheDocument();
    expect(screen.getByTestId('count')).toHaveTextContent('Showing 1–2 of 2');
    expect(String(callsTo(fetchMock, 'GET', '/emails?')[0]?.[0])).toMatch(/\/emails\?limit=20&offset=0$/);
  });

  it('shows a friendly empty state', async () => {
    await openInbox({ '/emails?': () => jsonResponse(list([])) });
    expect(await screen.findByTestId('empty')).toHaveTextContent('No emails yet');
  });

  it('filters by band and by source with the right query string, resetting to the first page', async () => {
    const fetchMock = await openInbox();
    await waitFor(() => expect(rows()).toHaveLength(2));

    const band = screen.getByRole('group', { name: 'Risk band' });
    const source = screen.getByRole('group', { name: 'Source' });
    expect(within(band).getAllByRole('button').map((b) => b.textContent)).toEqual(['ALL', 'HIGH', 'REVIEW', 'LOW']);
    expect(within(source).getAllByRole('button').map((b) => b.textContent)).toEqual(['ALL', 'GMAIL', 'EML', 'PASTE']);
    expect(within(band).getByRole('button', { name: 'ALL' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(band).getByRole('button', { name: 'HIGH' }));
    await waitFor(() => expect(callsTo(fetchMock, 'GET', '/emails?').map(([u]) => String(u))).toContainEqual(expect.stringMatching(/band=HIGH/)));
    expect(within(band).getByRole('button', { name: 'HIGH' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(source).getByRole('button', { name: 'GMAIL' }));
    await waitFor(() => expect(callsTo(fetchMock, 'GET', '/emails?').map(([u]) => String(u))).toContainEqual(expect.stringMatching(/band=HIGH&source=GMAIL/)));

    fireEvent.click(within(band).getByRole('button', { name: 'ALL' }));
    await waitFor(() => {
      const last = String(callsTo(fetchMock, 'GET', '/emails?').at(-1)?.[0]);
      expect(last).toMatch(/source=GMAIL/);
      expect(last).not.toMatch(/band=/);
    });
  });

  it('tells the user when filters match nothing', async () => {
    let empty = false;
    await openInbox({ '/emails?': (p) => jsonResponse(empty || p.includes('band=') ? list([]) : list(ITEMS)) });
    await waitFor(() => expect(rows()).toHaveLength(2));
    empty = true;
    fireEvent.click(within(screen.getByRole('group', { name: 'Risk band' })).getByRole('button', { name: 'REVIEW' }));
    expect(await screen.findByTestId('empty')).toHaveTextContent('No emails match these filters');
  });

  it('pages with Previous / Next using offsets', async () => {
    const page = (offset: number) => list([listItem({ emailId: `p${offset}`, subject: `Page ${offset / 20 + 1} mail` })], { total: 45, offset });
    const fetchMock = await openInbox({ '/emails?': (p) => jsonResponse(page(Number(/offset=(\d+)/.exec(p)?.[1] ?? 0))) });
    expect(await screen.findByText('Page 1 mail')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Page 2 mail')).toBeInTheDocument();
    expect(String(callsTo(fetchMock, 'GET', '/emails?').at(-1)?.[0])).toMatch(/offset=20/);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
  });

  it('opens the full report when a row is clicked, and returns with Back', async () => {
    const fetchMock = await openInbox({ '/emails/e_high/report': () => jsonResponse(highReport({ emailId: 'e_high', parsedFields: { ...highReport().parsedFields, roleTitle: 'Backend Engineer', compensation: 'Rs 20 LPA' } })) });
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: /Open report: Pay security deposit now/ }));
    expect(await screen.findByTestId('band')).toHaveTextContent('HIGH');
    expect(callsTo(fetchMock, 'GET', '/emails/e_high/report')).toHaveLength(1);
    expect(screen.getByText('Backend Engineer')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '← Back to inbox' }));
    expect(await screen.findByRole('region', { name: 'Inbox dashboard' })).toBeInTheDocument();
  });

  describe('Sync Gmail Now', () => {
    it('queues a sync (202) and shows inline feedback', async () => {
      const fetchMock = await openInbox({ 'POST /emails/sync': () => jsonResponse({ status: 'queued', jobId: 'j1' }, 202) });
      fireEvent.click(screen.getByRole('button', { name: 'Sync Gmail Now' }));
      expect(await screen.findByText(/Sync queued/)).toBeInTheDocument();
      expect(callsTo(fetchMock, 'POST', '/emails/sync')).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Sync Gmail Now' })).toBeEnabled();
    });

    it('reports an already-queued sync', async () => {
      await openInbox({ 'POST /emails/sync': () => jsonResponse({ status: 'already_queued', jobId: null }, 202) });
      fireEvent.click(screen.getByRole('button', { name: 'Sync Gmail Now' }));
      expect(await screen.findByText(/already queued/)).toBeInTheDocument();
    });

    it('prompts to connect Gmail on 400', async () => {
      await openInbox({ 'POST /emails/sync': () => jsonResponse({ message: 'Gmail is not connected.' }, 400) }, me({ gmailConnected: false }));
      fireEvent.click(screen.getByRole('button', { name: 'Sync Gmail Now' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(/Gmail is not connected/);
      expect(within(alert).getByRole('button', { name: 'Connect Gmail (Read-Only)' })).toBeInTheDocument();
    });

    it('prompts for consent on 403 and can accept it inline', async () => {
      const fetchMock = await openInbox({
        'POST /emails/sync': () => jsonResponse({ message: 'Consent is required' }, 403),
        'POST /auth/consent': () => jsonResponse(me()),
      });
      fireEvent.click(screen.getByRole('button', { name: 'Sync Gmail Now' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(/consent/i);
      fireEvent.click(within(alert).getByRole('button', { name: 'Accept consent' }));
      await waitFor(() => expect(callsTo(fetchMock, 'POST', '/auth/consent')).toHaveLength(1));
    });

    it('shows other failures as errors', async () => {
      await openInbox({ 'POST /emails/sync': () => jsonResponse({ message: 'boom' }, 500) });
      fireEvent.click(screen.getByRole('button', { name: 'Sync Gmail Now' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/HTTP 500/);
    });
  });

  describe('Delete', () => {
    it('asks for confirmation, cancel keeps the email, confirm calls DELETE and removes the row', async () => {
      let items = [...ITEMS];
      const fetchMock = await openInbox({
        '/emails?': () => jsonResponse(list(items)),
        'DELETE /emails/e_high': () => {
          items = items.filter((i) => i.emailId !== 'e_high');
          return jsonResponse({ deleted: true, emailId: 'e_high' });
        },
      });
      await waitFor(() => expect(rows()).toHaveLength(2));

      fireEvent.click(screen.getByRole('button', { name: 'Delete Pay security deposit now' }));
      expect(screen.getByText('Delete this email and its report?')).toBeInTheDocument();
      expect(callsTo(fetchMock, 'DELETE', '/emails/')).toHaveLength(0); // nothing is deleted before confirming

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText('Delete this email and its report?')).not.toBeInTheDocument();
      expect(rows()).toHaveLength(2);

      fireEvent.click(screen.getByRole('button', { name: 'Delete Pay security deposit now' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(screen.queryByText('Pay security deposit now')).not.toBeInTheDocument();
      expect(callsTo(fetchMock, 'DELETE', '/emails/e_high')).toHaveLength(1);
    });

    it('clears a ?report= deep link that points at the deleted email', async () => {
      window.history.replaceState({}, '', '/?report=e_low');
      let items = [...ITEMS];
      await openInbox({
        '/emails/e_low/report': () => jsonResponse(highReport({ emailId: 'e_low' })),
        '/emails?': () => jsonResponse(list(items)),
        'DELETE /emails/e_low': () => {
          items = items.filter((i) => i.emailId !== 'e_low');
          return jsonResponse({ deleted: true, emailId: 'e_low' });
        },
      });
      await waitFor(() => expect(rows()).toHaveLength(2));
      fireEvent.click(screen.getByRole('button', { name: 'Delete Interview invitation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(window.location.search).toBe('');
    });

    it('treats 404 as already deleted and refreshes the list', async () => {
      let items = [...ITEMS];
      await openInbox({
        '/emails?': () => jsonResponse(list(items)),
        'DELETE /emails/e_low': () => {
          items = items.filter((i) => i.emailId !== 'e_low');
          return jsonResponse({ message: 'gone' }, 404);
        },
      });
      await waitFor(() => expect(rows()).toHaveLength(2));
      fireEvent.click(screen.getByRole('button', { name: 'Delete Interview invitation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows an error and keeps the row when deletion fails', async () => {
      await openInbox({ 'DELETE /emails/e_low': () => jsonResponse({ message: 'boom' }, 500) });
      await waitFor(() => expect(rows()).toHaveLength(2));
      fireEvent.click(screen.getByRole('button', { name: 'Delete Interview invitation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/HTTP 500/);
      expect(rows()).toHaveLength(2);
    });
  });
});
