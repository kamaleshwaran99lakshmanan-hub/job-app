import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { company, jsonResponse, me } from '../test/fixtures';
import { callsTo, route } from '../test/route';

async function openCompanies(handlers: Parameters<typeof route>[0] = {}) {
  const fetchMock = route({ '/auth/me': () => jsonResponse(me()), ...handlers });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Companies' }));
  await screen.findByRole('region', { name: 'Target companies' });
  return fetchMock;
}
const bodyOf = (call: unknown[] | undefined) => JSON.parse(String((call?.[1] as RequestInit).body));

describe('CompaniesPage', () => {
  it('lists companies with verified domain, ATS, slug and active job count', async () => {
    await openCompanies({ '/companies': () => jsonResponse({ items: [company()] }) });
    const row = await screen.findByTestId('company-row');
    expect(within(row).getByText('Acme')).toBeInTheDocument();
    expect(within(row).getByText('✓ acme.com')).toBeInTheDocument();
    expect(within(row).getByText('GREENHOUSE')).toBeInTheDocument();
    expect(within(row).getByText('acme')).toBeInTheDocument();
    expect(row).toHaveTextContent('3 active jobs');
  });

  it('validates the domain and shows the slug hint for the chosen ATS', async () => {
    const fetchMock = await openCompanies({ '/companies': () => jsonResponse({ items: [] }) });
    expect(await screen.findByTestId('empty')).toBeInTheDocument();
    expect(screen.getByTestId('slug-hint')).toHaveTextContent('boards.greenhouse.io/<slug>');
    fireEvent.change(screen.getByLabelText('Applicant tracking system'), { target: { value: 'LEVER' } });
    expect(screen.getByTestId('slug-hint')).toHaveTextContent('jobs.lever.co/<slug>');
    fireEvent.change(screen.getByLabelText('Applicant tracking system'), { target: { value: 'WORKDAY' } });
    expect(screen.queryByTestId('slug-hint')).not.toBeInTheDocument();
    expect(screen.getByTestId('no-scrape')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme' } });
    fireEvent.change(screen.getByLabelText('Official domain'), { target: { value: 'not a domain' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add company' }));
    expect(await screen.findByText(/does not look like a domain/)).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', '/companies')).toHaveLength(0);
  });

  it('adds a company, then reloads the list', async () => {
    let items = [] as ReturnType<typeof company>[];
    const fetchMock = await openCompanies({
      'POST /companies': () => {
        items = [company({ id: 'c2', name: 'Globex', officialDomain: 'globex.com', atsBoardSlug: 'globex' })];
        return jsonResponse(items[0], 201);
      },
      '/companies': () => jsonResponse({ items }),
    });
    await screen.findByTestId('empty');
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: ' Globex ' } });
    fireEvent.change(screen.getByLabelText('Official domain'), { target: { value: 'globex.com' } });
    fireEvent.change(screen.getByLabelText(/Board slug/), { target: { value: 'globex' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add company' }));
    expect(await screen.findByText('Added Globex (globex.com).')).toBeInTheDocument();
    expect(bodyOf(callsTo(fetchMock, 'POST', '/companies')[0])).toEqual({ name: 'Globex', officialDomain: 'globex.com', atsType: 'GREENHOUSE', atsBoardSlug: 'globex' });
    expect(await screen.findByTestId('company-row')).toHaveTextContent('Globex');
  });

  it('requires a slug for scrapable ATS types', async () => {
    const fetchMock = await openCompanies({ '/companies': () => jsonResponse({ items: [] }) });
    await screen.findByTestId('empty');
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme' } });
    fireEvent.change(screen.getByLabelText('Official domain'), { target: { value: 'acme.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add company' }));
    expect(await screen.findByText(/Enter the board slug/)).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', '/companies')).toHaveLength(0);
  });

  it('queues a scrape and shows the server error for a failed add', async () => {
    const fetchMock = await openCompanies({
      'POST /companies/c1/scrape': () => jsonResponse({ status: 'queued', jobId: 'q1' }, 202),
      'POST /companies': () => jsonResponse({ message: 'Company already tracked' }, 400),
      '/companies': () => jsonResponse({ items: [company()] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Scrape Acme now' }));
    expect(await screen.findByText(/Scrape queued for Acme/)).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', '/companies/c1/scrape')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme' } });
    fireEvent.change(screen.getByLabelText('Official domain'), { target: { value: 'acme.com' } });
    fireEvent.change(screen.getByLabelText(/Board slug/), { target: { value: 'acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add company' }));
    expect(await screen.findByText('Company already tracked')).toBeInTheDocument();
  });

  it('removes a company only after confirmation', async () => {
    let items = [company()];
    const fetchMock = await openCompanies({
      'DELETE /companies/c1': () => {
        items = [];
        return jsonResponse({ unlinked: true, companyId: 'c1' });
      },
      '/companies': () => jsonResponse({ items }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Acme' }));
    expect(callsTo(fetchMock, 'DELETE', '/companies/c1')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
    await waitFor(() => expect(callsTo(fetchMock, 'DELETE', '/companies/c1')).toHaveLength(1));
    expect(await screen.findByTestId('empty')).toBeInTheDocument();
  });
});
