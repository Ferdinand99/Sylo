import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ApplicationDetail from '../pages/ApplicationDetail.jsx';
import { OverviewProvider } from '../OverviewContext.jsx';

vi.mock('../api.js', () => ({
  ApiError: class ApiError extends Error {},
  getApplicationSubmission: vi.fn(),
  getApplicantHistory: vi.fn(),
  decideApplication: vi.fn(),
  deleteApplicationSubmission: vi.fn(),
  retryApplicationRoles: vi.fn(),
  getOverview: vi.fn(),
}));
vi.mock('../notify.js', () => ({ notify: vi.fn() }));
vi.mock('../access.jsx', () => ({
  useAccess: () => ({ can: () => true }),
  needsInbox: () => false,
  NeedsInbox: () => null,
}));
const api = await import('../api.js');

const GUILD = '123456789012345678';
const AT = Date.UTC(2030, 0, 5, 14, 2);

const submission = (over = {}) => ({
  id: 4,
  formName: 'Staff',
  userId: '800000000000000006',
  userName: 'Mira',
  status: 'pending',
  source: 'dm',
  createdAt: AT,
  decidedAt: null,
  decidedBy: null,
  reason: '',
  dmNote: '',
  rolesPending: [],
  cleared: false,
  answers: [{ id: 'q1', label: 'Why?', answer: 'Because' }],
  history: [{ at: AT, action: 'submitted' }],
  ...over,
});

describe('ApplicationDetail after a decision', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getOverview.mockResolvedValue({ attention: { waiting: { applications: 1 } } });
  });

  it('reads the member list and the sidebar counts again, and writes dates in English', async () => {
    api.getApplicationSubmission.mockResolvedValue({ submission: submission() });
    api.getApplicantHistory.mockResolvedValue({
      submissions: [submission(), submission({ id: 3, status: 'accepted', decidedAt: AT })],
    });
    api.decideApplication.mockResolvedValue({ submission: submission({ status: 'denied', decidedAt: AT }) });
    render(
      <MemoryRouter initialEntries={[`/guilds/${GUILD}/applications/4`]}>
        <OverviewProvider guildId={GUILD}>
          <Routes>
            <Route path="/guilds/:guildId/applications/:submissionId" element={<ApplicationDetail />} />
          </Routes>
        </OverviewProvider>
      </MemoryRouter>
    );
    await screen.findByRole('heading', { name: /Staff #4/ });
    await waitFor(() => expect(api.getApplicantHistory).toHaveBeenCalledTimes(1));
    expect(api.getOverview).toHaveBeenCalledTimes(1);
    // Every date is English, whatever the browser language is ("Sat 5 Jan, 14:02" style, never "lør. 5. jan.").
    expect(document.body.textContent).toMatch(/\b(Sat|Fri|Sun) \d{1,2} (Jan|Dec)\b/);

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(api.decideApplication).toHaveBeenCalled());
    await waitFor(() => expect(api.getApplicantHistory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.getOverview).toHaveBeenCalledTimes(2));
  });
});
