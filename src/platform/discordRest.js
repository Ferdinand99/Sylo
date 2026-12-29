import { DefaultRestOptions } from 'discord.js';

// discord.js builds a Node FormData. Once Sylo loads undici 8, its dispatcher rejects that form
// when discord.js passes it straight to undici.request. Node fetch encodes it before dispatch.
export const discordRest = {
  makeRequest(url, init) {
    if (init.body instanceof FormData) return fetch(url, { ...init, redirect: 'manual' });
    return DefaultRestOptions.makeRequest(url, init);
  },
};
