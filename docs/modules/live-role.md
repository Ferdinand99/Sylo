# Live role

Gives members a role while they stream, and takes it off when they stop. Discord shows a
member as **Streaming** when they go live on Twitch or YouTube with that account connected to
Discord; that status is what Sylo looks at. Optionally Sylo posts "**Name** is live" with the
link to the stream in a channel. Beta, Discord only.

**Dashboard:** `/v2/guilds/<id>/m/live-role`.

## Needs

- **Manage Roles**, with Sylo's highest role above the live role.
- **Send Messages** in the announcement channel, if you use one.
- The **Presence** intent: switch on **Presence Intent** on the Discord Developer Portal and set
  `INTENT_GUILD_PRESENCES=true` (it is off by default). Without it the module is shown as blocked.
- Optional: the **Server Members** intent. With it, Sylo also finds a live role left on a member
  who is offline when it starts (otherwise that member loses it the next time they come online).

## Settings

- **Live role** — the role to give while a member streams. Use a role only for this (for example
  a new role called "Live now"): Sylo takes it off everyone who is not streaming. The dashboard
  refuses a role that other members already have. Turn on "Display role members separately"
  on the role in Discord to show who is live at the top of the member list.
- **Only for members with** — optional. Only members who already have this role get the live
  role (for example a "Streamer" role you hand out yourself).
- **Post when someone goes live** — optional, off by default. A channel where Sylo posts
  "🔴 **Name** is live: title" and the stream link when it gives the role. At most one post
  per member every 30 minutes, and nobody is pinged.

## Commands

| Command | |
|---|---|
| `/live optout` | Never get the live role in this server. Sylo takes it off you at once. |
| `/live optin` | Get the live role again while you stream (the default). |

## What Sylo stores

Nothing about what members stream. Their status, activities and stream links are only looked
at as Discord sends them; the role itself is the record of who is live. The only stored data is
the list of members who opted out (server and member id). `/live optin` and `/forget` delete a
member's opt-out, and removing Sylo from the server deletes them all.

## Notes

- Sylo checks the role shortly after it starts, when a server comes back after a Discord
  outage, every 30 minutes, and after the settings are saved. In between, a stream that starts
  or ends changes the role right away.
- Switching the module off, or picking another role, takes the old role off everyone who has it.
- A member who gets or loses the required role while streaming is updated at the next check.
- Role changes are spaced out (at most 100 per check and server), so a big server can take a
  few checks after the module is switched on.
- If Sylo cannot manage the role (no Manage Roles, or the role is above Sylo's), it skips the
  change, logs it at most once an hour, and the dashboard shows a warning on the module.
- Fluxer does not send bots any presence, so the module is not offered on Fluxer servers.
