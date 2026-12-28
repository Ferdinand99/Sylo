import { useEffect, useState } from 'react';
import { getAccount } from './api.js';

// Whether the signed-in person runs this Sylo (OWNER_IDS), read once from /account. Used to show
// setup details (environment variable names) only to the bot owner. Unknown or failing counts as
// "not the owner". On a Sylo without logins (open mode) everyone is the operator, and what must never
// be open to anyone (the Servers page) asks useOpenMode as well.
let cached = null;
// One request shared by every component that mounts before the answer is in.
let pending = null;

export function resetOperatorCache() {
  cached = null;
  pending = null;
}

function loadOperator() {
  pending ??= Promise.resolve()
    .then(() => getAccount())
    .then((account) => ({
      operator: Boolean(account?.open || account?.operator),
      open: Boolean(account?.open),
    }))
    // Not signed in, or the call failed: the plain wording is the safe default, and it is
    // remembered so the page doesn't ask again for every hint it shows.
    .catch(() => ({ operator: false, open: false }))
    .then((value) => {
      cached = value;
      return value;
    });
  return pending;
}

function useViewer() {
  const [viewer, setViewer] = useState(cached);

  useEffect(() => {
    if (cached !== null) return undefined;
    let live = true;
    loadOperator().then((value) => {
      if (live) setViewer(value);
    });
    return () => {
      live = false;
    };
  }, []);

  return viewer;
}

export function useOperator() {
  return useViewer()?.operator ?? false;
}

/** Whether the dashboard has no login at all (false until the answer is in). */
export function useOpenMode() {
  return useViewer()?.open ?? false;
}
