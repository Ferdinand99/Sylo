# Server statistics

Keeps voice-channel names updated with live counts — total members, humans, bots,
a role's member count, the boost count, or the members who are online. MEE6-style "stat channels".

**Dashboard:** `/v2/guilds/<id>/m/server-stats`.

## Needs

- **Manage Channels** (to rename), **Connect** on the stat channels (so they
  render), and ideally lock them so members can't join.
- **Server Members** intent (`INTENT_GUILD_MEMBERS`) for accurate member counts.
- **Presence** intent (`INTENT_GUILD_PRESENCES=true`, off by default) for **Online members**.

## Settings

- **Refresh interval** — minutes between updates (Discord rate-limits channel
  renames hard; keep it generous — 10+ minutes).
- **Channels** — each maps a voice channel to a metric and a name template
  (e.g. `Members: {count}`).

## Notes

- Discord allows roughly two renames per channel per 10 minutes; the module
  spaces updates accordingly.
- **Online members** counts the members whose status is online, idle or do not disturb, from
  the presences Discord sends Sylo; it is worked out at each refresh and nothing about anyone's
  status is stored. Without the Presence intent, and on Fluxer (which sends bots no presence),
  the channel is left as it is and the overview says why. Fluxer servers are not offered it.
