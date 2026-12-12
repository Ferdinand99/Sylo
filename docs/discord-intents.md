# Sylo and Discord's privileged intents

This page shows how Sylo uses the three privileged gateway intents it has
enabled on Discord, with screenshots and links to the module documentation.
It is kept up to date as screenshots are added.

Sylo is free. Every module is off until a server's admins turn it on in the
dashboard, and members can remove their data with `/forget`. See the
[privacy policy](privacy-policy.md) for what is stored and for how long.

![Sylo dashboard overview](media/overview.webp)

![Sylo in use: a short demo](media/sylo-demo.gif)

## Server Members intent

Sylo uses member join, leave and update events and the member list for:

| Feature | What it does | Documentation |
| --- | --- | --- |
| Welcome and leave messages | Greets new members, says goodbye, greets members who get a role | [welcome](modules/welcome.md), [welcome channel](modules/welcome-channel.md) |
| Verification and auto-roles | Gives roles when someone joins or passes verification | [verification](modules/verification.md), [roles](modules/roles.md) |
| Temporary roles | Removes a role when it expires | [temp roles](modules/temp-roles.md) |
| Server logging | Logs joins, leaves, role and nickname changes for staff | [logging](modules/logging.md) |
| Invite tracking | Shows which invite a new member joined through | [invite tracker](modules/invite-tracker.md) |
| Server stats | Member count channels | [server stats](modules/server-stats.md) |
| Leveling and economy | Leaderboards that need accurate membership | [leveling](modules/leveling.md), [economy](modules/economy.md) |
| Applications | Denies a pending application when its member leaves (if the form says so), notes it in the discussion thread, and adds the reviewers' role members to that thread | [applications](modules/applications.md) |

![Setup wizard in the dashboard](media/setup-wizard.webp)

## Message Content intent

Sylo reads the text of normal messages only in servers that turn on these modules:

| Feature | What it does | Documentation |
| --- | --- | --- |
| Auto-moderation | Checks new and edited messages against the server's filters | [automod](modules/automod.md), [honeypot](modules/honeypot.md) |
| Server logging | Posts edited and deleted messages to the server's log channel | [logging](modules/logging.md) |
| Counting, auto-responder, starboard | Act on the text of a message | [counting](modules/counting.md), [autoresponder](modules/autoresponder.md), [starboard](modules/starboard.md) |
| Tickets (modmail) | Keeps the conversation between a member and staff. A web ticket is written on a web page, not read from a channel, so web tickets use no intent of their own | [tickets](modules/tickets.md) |
| Quote board | Keeps a message a member chooses to save | [quote board](modules/quote-board.md) |
| Discord ↔ Fluxer bridge (beta) | Relays messages between two linked channels; for 30 days Sylo keeps only message IDs, a hash and a few short pieces of text (a reply quote, sticker, file and poll text), see the [privacy policy](privacy-policy.md) | [bridge](modules/bridge.md) |

Message content is never sold, shared or used to train AI models.

## Guild Presences intent

Sylo uses presence updates for two features, added in Sylo 5.4:

- **Live role:** while a member is streaming (Discord's "Streaming" activity),
  Sylo gives them a role it created for this purpose and removes it when the
  stream ends. The role sits at the bottom of the role list and has no
  permissions. Admins can limit it to members with a chosen role and can have
  Sylo post when someone goes live. Members can opt out with `/live optout`.
  See [live role](modules/live-role.md).
- **Online members counter:** a server stats channel that shows how many
  members are online. See [server stats](modules/server-stats.md).

Presence data is processed when an update arrives and is never stored; only
the list of members who opted out is kept.

The screenshots below are from the Sylo 5.4 build with a demo server.
Screenshots from a live Discord server will be added when Sylo 5.4 is released.

![Live role settings in the dashboard](media/intents/live-role-dark.webp)

![The Live role module in the dashboard's module list](media/intents/modules-list-dark.webp)

![Server stats with the Online members counter](media/intents/server-stats-dark.webp)
