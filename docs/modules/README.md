# Modules

Every Sylo feature is a **module** — toggled and configured per server from the
dashboard (`/v2/guilds/<id>/m/<module>`), like MEE6 or Dyno plugins. Modules are
**off by default** unless noted; enable them on the module's page.

Each page below lists what the module does, the Discord permissions and gateway
intents it needs, its settings, and any slash commands.

On [Fluxer](../fluxer.md) every module works per server in the same way. Commands there
run from chat (`!command`) instead of `/command`, and buttons show as reactions. The
page [What works differently](../fluxer.md#what-works-differently) lists the few
platform gaps (native AutoMod rules, threads, moving members between voice, presence).

| Module | What it does | Default | Privileged intents |
|---|---|---|---|
| [Moderation](moderation.md) | Warnings, warning auto-actions, mod-log, ban/lock tools | **on** | — |
| [Auto-moderation](automod.md) | Filter invites, links, spam, caps, banned words | off | Message Content |
| [Honeypot](honeypot.md) | Trap channels and messages that kick, time out or ban whoever posts or reacts there (beta) | off | — |
| [Server logging](logging.md) | Send member/message/role/channel events to log channels | off | Server Members + Message Content |
| [Verification](verification.md) | Gate new members behind a button or captcha | off | Server Members |
| [Ban appeals](appeals.md) | DM banned members an appeal form; staff decide from the dashboard | off | — |
| [Tickets](tickets.md) | Members DM the bot; staff reply from the dashboard | off | — |
| [Welcome & leave](welcome.md) | Greet joiners, or members who get a role (with an optional image), and announce leavers | off | Server Members |
| [Welcome channel](welcome-channel.md) | One rich pinned message for a read-only welcome channel | off | — |
| [Birthdays](birthdays.md) | Members save a birthday; Sylo greets them and can grant a role | off | — |
| [Reaction roles & autoroles](roles.md) | Self-assign roles from a message; roles automatically on join | off | Server Members |
| [Leveling](leveling.md) | XP and levels from activity, role rewards, leaderboard | off | Server Members |
| [Invite tracker](invite-tracker.md) | Track who invited each member; inviter leaderboard | off | Server Members |
| [Counting](counting.md) | Members count upward one number at a time | off | Message Content |
| [Starboard](starboard.md) | Re-post well-reacted messages into a highlights channel | off | Message Content |
| [Autoresponder](autoresponder.md) | Auto-reply when a message matches a trigger | off | Message Content |
| [Auto-react](auto-react.md) | Auto-react to messages from chosen users/roles, optionally change a role too | off | — |
| [Auto threads](auto-threads.md) | Open a thread for every new post in chosen channels, named from a template (beta, Discord only) | off | Message Content |
| [Custom commands](custom-commands.md) | Build `/slash` commands from an action list | off | — |
| [Reminders](reminders.md) | Post a message to a channel once or on a schedule | off | — |
| [Sticky messages](sticky.md) | Keep a message pinned to the bottom of a channel | off | — |
| [Polls](polls.md) | Reaction polls that auto-close on a timer or vote cap | off | — |
| [Giveaways](giveaways.md) | Prize giveaways with an Enter button; auto-drawn winners | off | — |
| [Events](events.md) | Events with Join / Maybe / Leave sign-ups, a participant role, reminders and optional event pages, public or for signed-in members (beta) | off | — |
| [Temporary roles](temp-roles.md) | Give a role for a set time with `/temprole`; Sylo takes it back and logs it (beta) | off | — |
| [Live role](live-role.md) | A role while a member streams, and an optional "is live" post with the link; members can opt out (beta, Discord only) | off | Presence + Server Members |
| [Suggestions](suggestions.md) | Member suggestions with 👍 / 👎 voting, staff decisions and a log channel (beta) | off | — |
| [Quote board](quote-board.md) | Save memorable messages (message menu or `/quote save`), show them with `/quote`, optional public page (beta) | off | — |
| [Introductions](introductions.md) | Members answer a few questions in DM and Sylo posts a membership card in the introductions channel (beta) | off | Server Members |
| [Applications](applications.md) | Forms members fill in, in DM or on the web, for staff to accept or deny, with requirements, roles and messages (beta) | off | Server Members |
| [Bridge](bridge.md) | Share one conversation between a Discord channel and a Fluxer channel: a one-time code both servers agree on, webhooks, replies, files, edits and deletes, no pings across (beta) | off | Message Content |
| [Economy](economy.md) | A currency members earn by chatting and in voice, keep in cash or a bank, pay each other and compete for; optional robbing; staff tools (beta) | off | Message Content |
| [AFK](afk.md) | Members mark themselves away; Sylo replies to mentions | off | — |
| [Temporary voice channels](temp-voice.md) | Join-to-create voice hubs controlled with `/voice-*` | off | — |
| [Server statistics](server-stats.md) | Voice channels named with live member/role/boost/online counts | off | Server Members (+ Presence for online members) |
| [Server insights](insights.md) | Daily activity charts — messages, joins/leaves, top channels | off | — |
| [Twitch alerts](twitch-alerts.md) | Announce when a Twitch streamer goes live | off | — |
| [YouTube alerts](youtube-alerts.md) | Announce a channel's new uploads and going live | off | — |
| [Kick alerts](kick-alerts.md) | Announce when a Kick.com streamer goes live | off | — |
| [RSS alerts](rss.md) | Post new items from followed RSS / Atom feeds | off | — |
| [App Store Connect](apple-connect.md) | Owner-only alerts for your Apple apps: review state, builds, reviews, TestFlight, certificate expiry (beta) | off | — |
| [Free games](free-games.md) | Announce games free to claim on the Epic Games Store | off | — |
| [Game stats](game-stats.md) | Battlefield-series player lookups via `/stats` | off | — |
| [Channel cleanup](channel-cleanup.md) | Auto-delete old messages from a channel on a weekly schedule | off | — |
| [GitHub alerts](github.md) | Post a repo's pushes, releases, issues and pull requests to a channel | off | — |

See also [self-hosting.md](../self-hosting.md) for the privileged-intent env
vars and the bot's permission set.
