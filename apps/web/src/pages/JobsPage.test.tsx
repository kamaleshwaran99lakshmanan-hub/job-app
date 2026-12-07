import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { company, job, jsonResponse, me } from '../test/fixtures';
import { callsTo, route } from '../test/route';

async function openJobs(jobs = [job(), job({ id: 'j2', title: 'SRE', fitScore: 55, matchReason: 'Some infra overlap.', applicationStatus: 'OPENED' }), job({ id: 'j3', title: 'Intern', fitScore: null, matchReason: null })]) {
  const fetchMock = route({
    '/auth/me': () => jsonResponse(me()),
    '/companies': () => jsonResponse({ items: [company()] }),
    '/jobs': () => jsonResponse({ items: jobs, total: jobs.length, limit: 100, offset: 0 }),
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Jobs' }));
  await screen.findAllByTestId('job-card');
  return fetchMock;
}
const lastJobsUrl = (f: ReturnType<typeof route>) => String(callsTo(f, 'GET', '/jobs').at(-1)?.[0]);

describe('JobsPage', () => {
  it('renders cards with color-coded fit score, one-line reason, domain badge, status and safe link', async () => {
    await openJobs();
    const cards = screen.getAllByTestId('job-card');
    const first = cards[0] as HTMLElement;
    expect(within(first).getByText('Backend Engineer')).toBeInTheDocument();
    expect(within(first).getByTestId('fit-score')).toHaveTextContent('82');
    expect(within(first).getByTestId('fit-score')).toHaveClass('tone-high');
    expect(within(first).getByTestId('reason')).toHaveTextContent('Strong TypeScript and Node match.');
    expect(await within(first).findByText('✓ acme.com')).toBeInTheDocument();
    expect(within(first).getByText('Unapplied')).toBeInTheDocument();
    const link = within(first).getByRole('link', { name: /Open Official Application/ });
    expect(link).toHaveAttribute('href', 'https://boards.greenhouse.io/acme/jobs/1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(cards[1] as HTMLElement).getByTestId('fit-score')).toHaveClass('tone-mid');
    expect(within(cards[2] as HTMLElement).getByTestId('fit-score')).toHaveTextContent('—');
  });

  it('sends company, min fit score and status filters to GET /jobs', async () => {
    const fetchMock = await openJobs();
    expect(lastJobsUrl(fetchMock)).toMatch(/\/jobs\?limit=100$/);
    fireEvent.click(screen.getByRole('button', { name: '>= 75' }));
    await waitFor(() => expect(lastJobsUrl(fetchMock)).toContain('minFitScore=75'));
    fireEvent.click(screen.getByRole('button', { name: 'Opened' }));
    await waitFor(() => expect(lastJobsUrl(fetchMock)).toContain('status=OPENED'));
    fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'c1' } });
    await waitFor(() => expect(lastJobsUrl(fetchMock)).toContain('companyId=c1'));
    expect(screen.getByRole('button', { name: '>= 75' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Opened' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows an empty state', async () => {
    route({ '/auth/me': () => jsonResponse(me()), '/companies': () => jsonResponse({ items: [] }), '/jobs': () => jsonResponse({ items: [], total: 0, limit: 100, offset: 0 }) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Jobs' }));
    expect(await screen.findByTestId('empty')).toHaveTextContent('No jobs match');
  });
});
