import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LoginScreen } from './LoginScreen';

describe('LoginScreen', () => {
  it('"Connect Gmail (Read-Only)" navigates the browser to GET /auth/google on the API', () => {
    const navigate = vi.fn();
    render(<LoginScreen onSignedIn={() => {}} navigate={navigate} />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect Gmail (Read-Only)' }));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0]?.[0]).toMatch(/^https?:\/\/[^/]+\/auth\/google$/);
  });

  it('describes the access as read-only', () => {
    render(<LoginScreen onSignedIn={() => {}} />);
    expect(screen.getByText(/read-only/i, { selector: 'strong' })).toBeInTheDocument();
  });
});
