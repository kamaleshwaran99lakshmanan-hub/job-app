import { describe, expect, it } from 'vitest';
import { buildValues } from './fields';

const profile = (savedAnswers: Record<string, string>) => ({ email: 'a@b.co', savedAnswers, resume: null });

describe('buildValues key normalisation', () => {
  it('reads snake_case keys written by the web profile editor', () => {
    expect(buildValues(profile({ full_name: 'Asha K', linkedin_url: 'https://l/x', current_location: 'Pune', expected_ctc: '30 LPA' }))).toMatchObject({
      full_name: 'Asha K', first_name: 'Asha', last_name: 'K', linkedin: 'https://l/x', location: 'Pune', expected_ctc: '30 LPA',
    });
  });

  it('also accepts camelCase keys', () => {
    expect(buildValues(profile({ fullName: 'Asha K', githubUrl: 'https://g/x', portfolioUrl: 'https://p/x', noticePeriod: '30 days', currentLocation: 'Pune' }))).toMatchObject({
      full_name: 'Asha K', github: 'https://g/x', portfolio: 'https://p/x', notice_period: '30 days', location: 'Pune',
    });
  });
});
