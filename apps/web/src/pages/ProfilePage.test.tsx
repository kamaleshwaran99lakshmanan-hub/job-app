import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { jsonResponse, me, profile } from '../test/fixtures';
import { callsTo, route } from '../test/route';
import { checkResumeFile } from './ProfilePage';

const RESUME = { id: 'rv1', label: 'Backend', filename: 'asha.pdf', storageKey: 'k', uploadedAt: '2026-12-01T00:00:00.000Z', textPreview: '' };

async function openProfile(handlers: Parameters<typeof route>[0] = {}) {
  const fetchMock = route({ '/auth/me': () => jsonResponse(me()), '/profile': () => jsonResponse(profile()), ...handlers });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Profile & Extension' }));
  await screen.findByRole('region', { name: 'Job preferences' }).catch(() => undefined);
  await screen.findByText('Job preferences');
  return fetchMock;
}
const pdf = (name = 'cv.pdf', size = 100, type = 'application/pdf') => {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

describe('ProfilePage', () => {
  it('saves roles, locations and snake_case saved answers with PUT /profile', async () => {
    const fetchMock = await openProfile({ 'PUT /profile': (_p, init) => jsonResponse({ ...profile(), ...JSON.parse(String(init?.body)) }) });
    const roles = screen.getByLabelText('Target roles');
    fireEvent.change(roles, { target: { value: 'Backend Engineer, SRE' } });
    fireEvent.keyDown(roles, { key: 'Enter' });
    fireEvent.change(screen.getByLabelText('Preferred locations'), { target: { value: 'Bengaluru' } });
    fireEvent.keyDown(screen.getByLabelText('Preferred locations'), { key: ',' });
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Asha K' } });
    fireEvent.change(screen.getByLabelText('Notice period'), { target: { value: '30 days' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Add custom answer' }));
    fireEvent.change(screen.getByLabelText('Custom question 1'), { target: { value: 'Visa status' } });
    fireEvent.change(screen.getByLabelText('Custom answer 1'), { target: { value: 'Citizen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
    expect(JSON.parse(String((callsTo(fetchMock, 'PUT', '/profile')[0]?.[1] as RequestInit).body))).toEqual({
      targetRoles: ['Backend Engineer', 'SRE'],
      locations: ['Bengaluru'],
      savedAnswers: { full_name: 'Asha K', notice_period: '30 days', 'Visa status': 'Citizen' },
    });
  });

  it('rejects invalid custom labels without calling the API', async () => {
    const fetchMock = await openProfile();
    fireEvent.click(screen.getByRole('button', { name: '+ Add custom answer' }));
    fireEvent.change(screen.getByLabelText('Custom question 1'), { target: { value: '???' } });
    fireEvent.change(screen.getByLabelText('Custom answer 1'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText(/is not a valid label/)).toBeInTheDocument();
    expect(callsTo(fetchMock, 'PUT', '/profile')).toHaveLength(0);
  });

  it('guards resume uploads by type and 5 MB size, then uploads a valid PDF', async () => {
    expect(checkResumeFile(pdf('cv.docx', 10, 'application/msword'))).toMatch(/Only PDF/);
    expect(checkResumeFile(pdf('cv.pdf', 5 * 1024 * 1024 + 1))).toMatch(/larger than 5 MB/);
    expect(checkResumeFile(pdf('cv.pdf', 5 * 1024 * 1024))).toBeNull();

    let resumes: typeof RESUME[] = [];
    const fetchMock = await openProfile({
      'POST /profile/resumes': () => {
        resumes = [RESUME];
        return jsonResponse(RESUME, 201);
      },
      '/profile': () => jsonResponse(profile({ resumeVersions: resumes })),
    });
    const input = screen.getByLabelText('Upload a PDF resume');
    fireEvent.change(input, { target: { files: [pdf('cv.pdf', 6 * 1024 * 1024)] } });
    expect(await screen.findByText(/larger than 5 MB/)).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [pdf('cv.txt', 10, 'text/plain')] } });
    expect(await screen.findByText(/Only PDF/)).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', '/profile/resumes')).toHaveLength(0);
    fireEvent.change(input, { target: { files: [pdf('asha.pdf', 1000)] } });
    const row = await screen.findByTestId('resume-row');
    expect(within(row).getByText('asha.pdf')).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', '/profile/resumes')).toHaveLength(1);
  });

  it('deletes a resume version', async () => {
    let resumes = [RESUME];
    const fetchMock = await openProfile({
      'DELETE /profile/resumes/rv1': () => {
        resumes = [];
        return jsonResponse({ deleted: true, versionId: 'rv1' });
      },
      '/profile': () => jsonResponse(profile({ resumeVersions: resumes })),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete asha.pdf' }));
    expect(await screen.findByTestId('no-resumes')).toBeInTheDocument();
    expect(callsTo(fetchMock, 'DELETE', '/profile/resumes/rv1')).toHaveLength(1);
  });

  it('generates an extension token, masks it, reveals it and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openProfile({ 'POST /auth/extension-token': () => jsonResponse({ token: 'tok_secret_123', scope: 'extension', expiresAt: '2026-12-14T00:00:00.000Z' }) });
    expect(screen.getByText(/chrome:\/\/extensions/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Generate extension token' }));
    const value = await screen.findByTestId('token-value');
    expect(value).not.toHaveTextContent('tok_secret_123');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(value).toHaveTextContent('tok_secret_123');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('tok_secret_123'));
    expect(await screen.findByRole('button', { name: 'Copied ✓' })).toBeInTheDocument();
  });
});
