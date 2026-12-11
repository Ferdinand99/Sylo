// What stands in the way of web tickets, in words for the dashboard's settings page: the things an instance or a
// server has to have before the link in a panel can work. None of this is stored; it is read when the page loads or
// when someone tries to switch web tickets on or publish a panel.
//
//   - a public address for the dashboard (DASHBOARD_URL): the link in a panel and in a DM is built from it;
//   - dashboard sign-in: members sign in to chat, and open mode (no sign-in) has no members to know;
//   - a sign-in for the platform the server is on: a Fluxer server needs the instance's Fluxer sign-in.
//
// The same reasons are used to refuse a save that switches web tickets on, to refuse a panel, and (as warnings) to
// explain a page whose link will say "not found".
import { config } from '../../config.js';
import { platformOfGuild } from '../../platform/platformOf.js';
import { enabledProviders } from '../../web/lib/oauthProviders.js';

const PLATFORM_NAME = { discord: 'Discord', fluxer: 'Fluxer' };

/**
 * What the instance offers, as the checks below read it. A test passes its own.
 * @returns {{ dashboardUrl: string | null, authEnabled: boolean, platforms: string[] }}
 */
export const instanceFacts = () => ({
  dashboardUrl: config.dashboardUrl || null,
  authEnabled: Boolean(config.authEnabled),
  platforms: enabledProviders().map((p) => p.platform),
});

/**
 * The reasons web tickets cannot work for this server on this instance, in the order they matter. Empty when they can.
 * @param {object} guild
 * @param {ReturnType<typeof instanceFacts>} [facts]
 * @returns {Array<{ code: 'no_dashboard_url' | 'open_mode' | 'no_login', message: string }>}
 */
export function webBlockers(guild, facts = instanceFacts()) {
  const out = [];
  if (!facts.dashboardUrl) {
    out.push({
      code: 'no_dashboard_url',
      message:
        'This Sylo instance has no public dashboard address (DASHBOARD_URL is not set), so the link in a panel and in a DM cannot be made. The person who runs the instance has to set it first.',
    });
  }
  if (!facts.authEnabled) {
    out.push({
      code: 'open_mode',
      message:
        'This Sylo instance runs without dashboard sign-in (open mode). Web tickets need sign-in, because a member signs in to chat, so they are not available here.',
    });
  } else {
    const platform = platformOfGuild(guild);
    if (platform && !facts.platforms.includes(platform)) {
      const name = PLATFORM_NAME[platform] ?? platform;
      out.push({
        code: 'no_login',
        message: `This Sylo instance has no ${name} sign-in, so members of a ${name} server cannot sign in to the ticket page. The person who runs the instance has to set up ${name} sign-in first.`,
      });
    }
  }
  return out;
}

/** The first reason web tickets cannot work here, or null. */
export const webBlockReason = (guild, facts) => webBlockers(guild, facts)[0]?.message ?? null;
