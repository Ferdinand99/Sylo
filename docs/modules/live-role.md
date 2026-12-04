# Live role

Gives members a role while they stream, and takes it off when they stop. Discord shows a
member as **Streaming** when they go live on Twitch or YouTube with that account connected to
Discord; that status is what Sylo looks at. Optionally Sylo posts "**Name** is live" with the
link to the stream in a channel. Beta, Discord only.

**Dashboard:** `/v2/guilds/<id>/m/live-role`.

## Needs

- **Manage Roles**. Sylo creates the live role itself at the bottom of the role list, so it can
  always give it.
- **Send Messages** in the announcement channel, if you use one.
- The **Presence** and **Server Members** intents: switch on **Presence Intent** and **Server
  Members Intent** on the Discord Developer Portal, and set `INTENT_GUILD_PRESENCES=true` (it is off
  by default; `INTENT_GUILD_MEMBERS` is on by default). Without both the module is shown as blocked,
  cannot be switched on, and Sylo does not touch the role at all.

## Settings

- **Live role** — press **Create live role**. Sylo makes a role called "🔴 Live" at the bottom of
  the role list (just above @everyone, so it raises nobody's rank), with no permissions, not
  mentionable and shown separately in the member list, and uses it from then on. An existing
  role cannot be picked: Sylo takes the live role off everyone who is not streaming, so it only
  ever uses a role it made. You need a role above it to set it up (the usual dashboard rule).
  **Create a new live role** replaces it: the old role is deleted when nobody has it, no channel
  has an override for it and no other module's settings use it; otherwise it is kept, taken off
  everyone, and the page tells you to delete it. You can rename or recolour the role in Discord.
- **Anyone who streams gets the role, so it must not carry power.** Before every add Sylo checks
  that the role has no powerful permission (Administrator, Manage Roles, Manage Server, Manage
  Channels, Manage Webhooks, Kick, Ban, Timeout Members, Manage Messages, Mention Everyone), no
  channel override that allows one, and that it ranks below every role with one (roles without
  these permissions do not matter). If not, it gives the role to nobody, pauses the module, and
  takes the role off the members who have it (if more than 25 have it, it leaves them and asks
  you to remove the role's permissions first); the overview and the page say what to fix. Any
  channel override on the role is open to everyone who goes live, so keep the role without them.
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

- Sylo checks the role shortly after it starts, every 30 minutes, after the settings are saved
  and when a server comes back after a Discord outage. Each check loads the member list (at most
  every 25 minutes per server), so a member who is offline is found too. In between, a stream that
  starts or ends changes the role right away. Servers are checked one at a time.
- **Safety stop:** a check that would take the role from more than 25 members at once changes
  nothing and pauses the module. The overview and the module page say so. Check who has the role
  (someone may have handed it out by hand), then save the settings to resume. Switching the module
  off takes the role off everyone. If the member list cannot be loaded, a check takes the role off
  nobody.
- If the live role is deleted, the module pauses until you create a new one; the overview says so.
- Switching the module off, or creating a new live role, takes the old role off everyone who has
  it. A config import or an undo that does the same does the same clean-up.
- A member who gets or loses the required role while streaming is updated at the next check.
- Role changes are spaced out (at most 100 per check and server), so a big server can take a
  few checks after the module is switched on.
- If Sylo cannot manage the role (no Manage Roles, or the role was moved above Sylo's), it skips
  the change, logs it at most once an hour, and the dashboard shows a warning on the module.
- Fluxer does not send bots any presence, so the module is not offered on Fluxer servers, and the
  server mirror does not copy it.
