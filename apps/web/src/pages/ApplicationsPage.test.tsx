import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { application, jsonResponse, me, profile } from '../test/fixtures';
import { callsTo, route } from '../test/route';

const RV = { id: 'rv1', label: 'Backend', filename: 'asha.pdf', storageKey: 'k', uploadedAt: '2026-12-01T00:00:00.000Z', textPreview: '' };
const RV2 = { ...RV, id: 'rv2', filename: 'asha-v2.pdf' };

async function openApps(items = [application(), application({ id: 'a2', status: 'OPENED', job: { id: 'j2', title: 'SRE', location: 'Pune', url: 'https://x.example/2', isActive: true } }), application({ id: 'a3', status: 'SUBMITTED', submittedAt: '2026-12-06T12:00:00.000Z', job: { id: 'j3', title: 'Data Eng', location: 'Remote', url: 'https://x.example/3', isActive: true } })], handlers: Parameters<typeof route>[0] = {}) {
  const fetchMock = route({
    '/auth/me': () => jsonResponse(me()),
    '/profile': () => jsonResponse(profile({ resumeVersions: [RV, RV2] })),
    '/applications': () => jsonResponse({ items, total: items.length, limit: 200, offset: 0 }),
    ...handlers,
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Applications' }));
  await screen.findAllByTestId('application-row');
  return fetchMock;
}
const titles = () => screen.queryAllByTestId('application-row').map((r) => within(r).getByRole('heading').textContent);

describe('ApplicationsPage', () => {
  it('filters by status tabs', async () => {
    await openApps();
    expect(titles()).toEqual(['Backend Engineer', 'SRE', 'Data Eng']);
    fireEvent.click(screen.getByRole('button', { name: 'Opened' }));
    expect(titles()).toEqual(['SRE']);
    fireEvent.click(screen.getByRole('button', { name: 'Prefilled' }));
    expect(titles()).toEqual(['Backend Engineer']);
    fireEvent.click(screen.getByRole('button', { name: 'Submitted' }));
    expect(titles()).toEqual(['Data Eng']);
  });

  it('shows resume filename, timestamps and an expandable answers preview; no confirm on SUBMITTED', async () => {
    await openApps();
    const [first, , third] = screen.getAllByTestId('application-row') as HTMLElement[];
    await waitFor(() => expect(first).toHaveTextContent('Resume: asha.pdf'));
    expect(third).toHaveTextContent('submitted');
    expect(within(third as HTMLElement).queryByRole('button', { name: 'Confirm Submitted' })).not.toBeInTheDocument();
    expect(within(first as HTMLElement).queryByText('Asha K')).not.toBeInTheDocument();
    fireEvent.click(within(first as HTMLElement).getByRole('button', { name: 'Answers (1)' }));
    expect(within(first as HTMLElement).getByText('Asha K')).toBeInTheDocument();
  });

  it('confirms a submission with the edited resume and notes, then updates the row', async () => {
    const fetchMock = await openApps(undefined, {
      'POST /applications/a1/confirm': (_p, init) => {
        const body = JSON.parse(String(init?.body));
        return jsonResponse(application({ status: 'SUBMITTED', resumeVersion: body.resumeVersion, answers: body.answers, submittedAt: '2026-12-07T09:00:00.000Z' }));
      },
    });
    const row = screen.getAllByTestId('application-row')[0] as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Confirm Submitted' }));
    fireEvent.change(within(row).getByLabelText('Resume version submitted'), { target: { value: 'rv2' } });
    fireEvent.change(within(row).getByLabelText('Notes (optional)'), { target: { value: 'Referral from Sam' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Yes, I submitted it' }));
    expect(await screen.findByText(/Marked "Backend Engineer" at Acme as submitted/)).toBeInTheDocument();
    const call = callsTo(fetchMock, 'POST', '/applications/a1/confirm')[0];
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({ resumeVersion: 'rv2', answers: { full_name: 'Asha K', notes: 'Referral from Sam' } });
    await waitFor(() => expect(within(screen.getAllByTestId('application-row')[0] as HTMLElement).queryByRole('button', { name: 'Confirm Submitted' })).not.toBeInTheDocument());
    expect(screen.getAllByTestId('application-row')[0]).toHaveTextContent('asha-v2.pdf');
  });

  it('keeps the panel open and shows the error when confirm fails', async () => {
    await openApps(undefined, { 'POST /applications/a1/confirm': () => jsonResponse({ message: 'nope' }, 404) });
    const row = screen.getAllByTestId('application-row')[0] as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Confirm Submitted' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Yes, I submitted it' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('nope');
    expect(within(row).getByRole('button', { name: 'Yes, I submitted it' })).toBeEnabled();
  });
});
