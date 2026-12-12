import { useEffect, useState } from 'react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router-dom';
import NotFound from './NotFound.jsx';

// Shown in place of a page that threw while rendering. A page loads as its own
// file on first visit, so after a deploy an open tab can ask for a file that no
// longer exists — that case gets a reload button instead of an error text.
const STALE_CHUNK =
  /dynamically imported module|Importing a module script failed|error loading dynamically imported/i;
const MODULE_URL = /https?:\/\/[^\s'"]+/;

/**
 * Why a page file would not load. The browser's message names the file but not the reason, and a
 * file that is gone (a new version was deployed) reads the same as one the server refused for a
 * moment ("too many requests"). Ask the server about the file: 404 means it is gone, 429 means the
 * client was throttled. Returns `null` when the message names no file of ours, so the caller keeps
 * the default wording.
 */
export async function chunkProblem(message, fetchFn = (...args) => fetch(...args)) {
  const url = MODULE_URL.exec(message)?.[0];
  if (!url) return null;
  try {
    if (new URL(url).origin !== window.location.origin) return null;
    const res = await fetchFn(url, { method: 'HEAD', cache: 'no-store' });
    if (res.status === 429) return 'busy';
    if (res.status === 404) return 'updated';
    return 'failed';
  } catch {
    return 'failed';
  }
}

const STALE_TEXT = {
  updated: 'Sylo has been updated since this page was opened. Reload to get the new version.',
  busy: 'Sylo is receiving a lot of requests from this browser right now. Wait a minute, then reload.',
  failed: 'This page could not be loaded. Check your connection, then reload.',
};

export default function RouteError() {
  const error = useRouteError();
  const message = error instanceof Error ? error.message : String(error?.statusText ?? error ?? '');
  const stale = STALE_CHUNK.test(message);
  // undefined while the server is asked, null when it cannot be told apart.
  const [problem, setProblem] = useState(undefined);
  useEffect(() => {
    if (!stale) return undefined;
    let live = true;
    chunkProblem(message).then((p) => live && setProblem(p ?? 'updated'));
    return () => {
      live = false;
    };
  }, [stale, message]);

  // An address the router has no page for (reached only if App.jsx's catch-all did not take it):
  // not a crash, so no error wording and no Reload.
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound />;

  return (
    <div className="v2-state v2-route-error" role="alert">
      <p>
        {stale
          ? problem
            ? STALE_TEXT[problem]
            : 'This page could not be loaded.'
          : 'Something went wrong on this page.'}
      </p>
      {!stale && message ? <p className="v2-field-hint v2-break">{message}</p> : null}
      <p className="v2-route-error-actions">
        <button type="button" className="v2-btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
        <Link className="v2-btn-ghost" to="/">
          Back to your servers
        </Link>
      </p>
    </div>
  );
}
