import { render, screen } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RouteError, { chunkProblem } from '../components/RouteError.jsx';

const url = `${window.location.origin}/v2/assets/Suggestions-abc.js`;
const message = `Failed to fetch dynamically imported module: ${url}`;
const respond = (status) => vi.fn().mockResolvedValue({ status });

describe('chunkProblem', () => {
  it('tells a throttled file (429) from a file that is gone (404)', async () => {
    expect(await chunkProblem(message, respond(429))).toBe('busy');
    expect(await chunkProblem(message, respond(404))).toBe('updated');
    expect(await chunkProblem(message, respond(200))).toBe('failed');
  });

  it('asks only about files of our own origin, with a HEAD request', async () => {
    const fetchFn = respond(404);
    await chunkProblem(message, fetchFn);
    expect(fetchFn).toHaveBeenCalledWith(url, { method: 'HEAD', cache: 'no-store' });
    const foreign = vi.fn();
    expect(
      await chunkProblem('Failed to fetch dynamically imported module: https://evil.example/a.js', foreign)
    ).toBe(null);
    expect(foreign).not.toHaveBeenCalled();
  });

  it('gives no answer when the message names no file, and "failed" when the server is out of reach', async () => {
    expect(await chunkProblem('Importing a module script failed.', respond(404))).toBe(null);
    expect(await chunkProblem(message, vi.fn().mockRejectedValue(new Error('offline')))).toBe('failed');
  });
});

describe('RouteError for a page file that would not load', () => {
  afterEach(() => vi.unstubAllGlobals());

  function show(status) {
    vi.stubGlobal('fetch', respond(status));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = createMemoryRouter(
      [
        {
          path: '/',
          loader: () => {
            throw new Error(message);
          },
          element: <p>never</p>,
          errorElement: <RouteError />,
        },
      ],
      { initialEntries: ['/'] }
    );
    render(<RouterProvider router={router} />);
    return spy;
  }

  it('does not say Sylo was updated when the server throttled the file', async () => {
    const spy = show(429);
    expect(await screen.findByText(/receiving a lot of requests/)).toBeTruthy();
    expect(screen.queryByText(/has been updated/)).toBeNull();
    spy.mockRestore();
  });

  it('says Sylo was updated when the file is gone', async () => {
    const spy = show(404);
    expect(await screen.findByText(/Sylo has been updated/)).toBeTruthy();
    spy.mockRestore();
  });
});
