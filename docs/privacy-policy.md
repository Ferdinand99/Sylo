# Privacy Policy — Sylo

**Effective date:** 2 September 2026
**Last updated:** 27 December 2026

This Privacy Policy explains what data the **Sylo** Discord application and its
test instance **Sylo - Test** (the "Bot"), the Sylo web dashboard (the
"Dashboard") and the websites **sylobot.com** and **docs.sylobot.com** (the
"Website") collect and how it is used. The instances covered by this policy
are operated by **Ferdinand99** (<https://github.com/Ferdinand99>) (the
"Operator"), who is the data controller for them. Sylo is open-source (MIT);
self-hosted instances are run by their own operators — see section 10.

The Operator does **not** sell your data, does **not** show advertising, and does
**not** use third-party analytics or tracking. The Website counts visits without
cookies on a statistics service the Operator runs (section 3a).

## 1. Message content

Sylo **does** use the Discord *Message Content* privileged intent (it is enabled
by default). Several optional modules need to read messages in real time to
function:

- **Auto-moderation** — scans new and edited messages against the filters a
  server enables (links, invites, spam, caps, banned words, …) and acts on a
  match. The message is not stored.
- **Counting** — reads the number posted in the counting channel.
- **Autoresponder** — matches messages against the server's trigger phrases.
- **Starboard** — copies a highly-reacted message into a highlights channel.
- **Server logging** — mirrors message edits/deletions to a log channel: the text,
  and the type, name and size of the attachments, stickers and embeds. Optionally
  (off by default, per server) Sylo downloads the images of a deleted message and
  re-posts them in the log channel; it keeps no copy of its own. On Fluxer, in
  servers that use logging for deleted or edited messages, Sylo remembers in memory
  only which files, stickers and embeds recent messages carried, until the message
  is deleted or the list is full, so that a deletion can be logged.
- **Leveling** — counts that a message was sent (not its text) to award XP.
- **Bridge (beta)** — in a channel that a server linked to a channel on the other
  platform (Discord or Fluxer), copies each new and edited message to the linked
  channel (see section 2, "Fluxer bridge and server mirror").

Sylo does **not** keep a copy of message content (the Bridge keeps a few short pieces of text for 30 days, see section 2), **with one exception:**
**modmail ticket transcripts**. When the Tickets module is enabled, the full
text and attachment links of the conversation between a member and staff are
stored so staff can read the thread from the Dashboard (see section 2).

## 1a. Presence (online status and activities)

Sylo uses the Discord *Presence* privileged intent (the instances covered by this
policy have it enabled). With it, Discord tells Sylo whether a member is online, idle, on do not disturb or offline,
and what they are doing (for example streaming, with a link to the stream). Two
optional features use it:

- **Live role** — while a member streams, Sylo gives them a role it created for this
  purpose (at the bottom of the role list, with no permissions), and takes it off when
  they stop. If the server wants, Sylo also posts in a channel that the member is live,
  with the stream title and link.
- **Server statistics: Online members** — a channel name shows how many members are
  not offline.

Presence is processed in real time, as Discord sends it, and is **never stored**:
Sylo does not write anyone's status, activities or stream links to its database or
logs. The role is the only record of who is live (Discord's own audit log shows the
role change, with the reason "Live role: streaming" or "Live role: not streaming").
To keep one member from being announced twice within 30 minutes, Sylo remembers in
memory only, until it restarts, that the member was announced. The only data kept is
the list of members who opted out of the live role (server ID and user ID). To opt out, run
`/live optout` in the server: Sylo takes the role off you and never gives it to you
there again. `/live optin` removes the opt-out, and so does `/forget`.

## 2. Data the Bot stores

Everything is kept in one SQL database, in one of two forms: a local **SQLite**
file (the default, and what most self-hosted instances use) or a **PostgreSQL**
database (an option that the operator of an instance switches on; the hosted
Sylo runs on PostgreSQL). Both hold the same tables and the same data, so
everything in this policy, including deletion, retention and backups
(section 7), applies to both. What exists depends on which modules a server
enables.

### Server configuration *(no personal data)*

Mod-log channel, default embed colour, dashboard-admin ("bot master") roles,
per-module settings and per-command permission overrides, saved embed messages
and scheduled/recurring posts you compose, autoresponder trigger/response pairs,
starboard settings, the Twitch logins and YouTube channels a server watches, and
the public-leaderboard vanity slug.

### Moderation & safety records

- **Infractions / case log** — for each moderation action (warn, note, timeout,
  kick, ban, unban): the affected member ID, moderator ID (or "dashboard"), the
  action, a reason, a timestamp and a per-server case number. `/case delete`
  marks a case inactive but keeps the row for audit.
- **Ban appeals** — the banned member's ID and tag, the ban reason, the member's
  free-text answers to the server's appeal questions, and the staff decision and
  reason.
- **Config audit log** — the display name of whoever changed a setting from the
  Dashboard, what changed, and when. The text of a few entries names a member by
  ID (for example a currency adjustment or a bonus). For a saved module or
  server setting an entry also keeps the settings that changed, with their value
  before and after, so the Dashboard can show the difference and undo the
  change; one copy is at most about 32 KB and the copies of a server together
  about 5 MB, the oldest going first. Secrets (API keys, tokens, passwords,
  webhook links and links that carry a key or password) are masked before
  anything is stored and never kept in clear. A setting can name a member (for
  example who an auto-reaction applies to). `/mydata` lists which entries name
  you (not their saved values, which are the server's settings), and `/forget`
  takes your ID out of those copies and out of the text of entries.

### Member activity

- **Leveling** — per-member XP, level, message count, voice minutes and
  last-active time, plus per-week and per-month XP rows for the periodic
  leaderboards.
- **Invite tracking** — per-member invite tallies and a record of who invited
  each joiner (an attribution graph), plus any personal invite code Sylo minted
  for a member.
- **Counting** — the ID of whoever counted last.
- **AFK** — a member's away status, away message and previous nickname.
- **Birthdays** — the day and month (and optionally year) a member registers.
- **Giveaways** — the host, the entrants (with whether an entry fee was refunded), the drawn winners, and the currency prizes paid to members.
- **Events** — the host and, for each event, who pressed Join or Maybe. A server can switch on a page for each event that shows its title, time, place, description, image, capacity and how many pressed Join or Maybe, but no names, no host and no ids. For an event in a channel everyone can read, anyone with the link can open the page. For an event in a private channel, only a person who signs in with the Dashboard login (Discord or Fluxer, the platform the event was posted on), is a member of that server and can see that channel can open it: Sylo checks this against the platform's data on every request and keeps only a plain yes or no, in memory, for a few seconds, and shows a signed-in person who may not open the page the same "not found" page as for a wrong address. A visitor who is not signed in sees a plain sign-in page that shows nothing about the event. An event in an age-restricted channel has no page for anyone. These pages are not cached by browsers or search engines, and nothing about the check is stored beyond the ordinary Dashboard login described in section 3 (a first sign-in creates a dashboard account and a session, which you can delete as described in section 7). The address of each event's page is a random code stored with the event. A visitor's browser contacts only Sylo: Sylo fetches the server icon and the event image from Discord's image servers itself and keeps a copy in memory only, for about ten minutes (a sweep removes expired copies every minute) and hands it out only to a visitor who passes the checks, and the pages carry no visit-count script when they are not found or ask for a sign-in.
- **Public page look** — a server's accent colour and background choice for its public member pages, and the background picture: one the server's staff upload (Sylo keeps a re-encoded copy without metadata) and/or a copy of the server's invite background from Discord or Fluxer, which Sylo downloads itself and re-checks against the platform at most once a day (when a page that uses it is opened), downloading it again only when it changed. A visitor's browser loads these from Sylo only. A picture a server removes is deleted at once; copies that browsers or shared caches already hold are kept for up to a day (the style sheet, which holds only a colour and an address, up to a year). Both go when the server's data is deleted.
- **Suggestions** — the text of each suggestion, who wrote it (unless they erase it), the staff member who decided it, and each member's 👍 / 👎 vote.
- **Temporary roles** — which member holds which temporary role, when it ends, the reason, and the staff member who set it.
- **Introductions** — the answers a member gave in the DM questionnaire (up to eight short texts, with @everyone, @here and role mentions removed), the channel and message ids of their card, and when it was made and last changed. The card itself is a public message in the server's introductions channel: it shows the member's avatar, name, answers, the roles they have from the server's role groups, and when they joined.
- **Applications** — the forms a server made, and what a member submitted to them: the answers (text, chosen options, yes or no; up to 25 per form, with @everyone, @here and role mentions removed from text), a copy of the questions as they were asked, whether it came from the DM questionnaire or the web form, its status (pending, accepted, denied or withdrawn), the staff member who decided it and the reason they gave, role changes that are waiting for a retry, which messages to the member could not be delivered, a short history of what happened, and the ids of its posts. A submission is also posted as a message in a channel the server chose (and, if the server wants, copied or moved to another channel and discussed in a staff thread), where it shows the answers to the staff who can see that channel. If the form has a discussion thread with the applicant (Discord only), Sylo opens a private thread for the application in a channel the server chose, adds the applicant and the staff who review it, and keeps the id of that thread with the application; what is written in the thread stays on Discord, Sylo does not store it. A member's unfinished web form is kept in their own browser (localStorage) only; Sylo never receives it. After a denial Sylo keeps a small record (the form and member ids and the time the cooldown ends) so the cooldown cannot be skipped. Dashboard staff can download the answers of a form as a CSV or JSON file; that download is written to the audit log (who, which form and how many), not its content. Answers are never written to Sylo's logs.
- **Economy** — a member's cash and bank balance, daily streak and the times of their last daily, work, robbery and chat payout; and a ledger of every change to their balance (the kind of change, the amount, the balances afterwards, who the other member or staff member was, a staff reason, and when). The ledger keeps the last 180 days. After `/forget`, one small anti-abuse record stays for 7 days: the member id, the times of their last daily, work and rob (its existence also shows the starting balance was given), deleted by an hourly clean-up once the 7 days are over. In the same way a record of the giveaway currency prizes paid to a member (only the giveaway and member ids; the amount and time are removed) stays after `/forget` until the giveaway is removed with the server, so a prize cannot be paid twice. The shop adds an inventory: the items a member bought or was given (the name, kind and price at the time, whether it is active, revoked, refunded or expired, how much time a temporary role purchase added, when it was made and, for a custom item, who marked it fulfilled and a note from staff). `/forget` takes off the roles the shop gave you before it deletes these records (if Sylo cannot, it tells you, and a temporary role keeps its record until it ends). A server can switch on a public leaderboard page that shows the richest members' display names, avatars and total balances (not the cash, and no ids).
- **Quote board** — the text of each saved message (up to 2000 characters), its author's id and display name as they were when it was saved, the channel and message ids, the message date, how many attachments it had (the files are not kept), and who saved it. A server can switch on a public page that shows the text, display name and date of the quotes saved from channels everyone can read, without ids.
- **Polls** — the poll creator. Votes are Discord reactions and are not stored;
  the row is deleted when the poll ends.
- **Temporary voice channels** — the owner of a spawned channel and its
  per-channel ban list. The row is deleted when the channel empties.

### Conversation content

- **Modmail ticket transcripts** — the text and attachment URLs of ticket
  messages, from both the member and staff (see section 1).

### Fluxer bridge and server mirror

Sylo can run on Discord and on Fluxer. Two beta features join the two platforms.
Both are off until the **owner** of a server sets them up, and a link or a mirror
needs the owner of **both** servers to agree.

**Bridge.** A bridge links one Discord channel to one Fluxer channel so that
members on both sides can talk to each other. Sylo makes a webhook in each
channel and relays messages through it. For each link Sylo stores:

- the server and channel IDs on both sides, whether the link is active, paused or
  stopped (and the reason), and the options each server chose (bot messages,
  join notices, whether files are uploaded or sent as links);
- the display name of the person who asked for the link and of the person who
  accepted it (for a link made by the server mirror, the names of the two owners
  who agreed to the mirror), and the user ID of each server's owner when the link
  was made, so that the link pauses if a server changes owner;
- the ID of the webhook Sylo made in each channel and its token, stored sealed
  (encrypted) and never shown in the Dashboard;
- while a link is being made, the **link code**, only as a hash, with the server
  and channel it belongs to. It works once and for 15 minutes, and a daily clean-up
  deletes it after that.

To edit or delete a copy when the original changes, Sylo keeps a **message map**
for 30 days. For each relayed message it holds the ID of the original and of the
copy, the ID of the webhook that posted it, a hash of the text (not the text) and
a few short pieces of text that the copy starts and ends with: for a reply, the
display name of the member who was answered and up to 100 characters of that
message, and, at the end, the names and links of stickers and of files that were
sent as links and the question and answers of a poll (each of these two parts at
most 900 characters). A daily clean-up deletes rows older than 30 days, and an
edit or delete of an older message is not followed.

What a message carries to the other platform is **not stored** by Sylo, apart from
the map above: the text of the message with mentions made harmless, the sender's
display name and avatar, rich embeds, stickers, polls (as text) and files. Sylo
downloads each file itself (up to 8 MB), holds it in memory only until the copy is
sent, and uploads it to the other channel; a larger file crosses as a link. When a
server turns join notices on, a line with the name of a member who joined is posted
on the other side. Bot messages cross only if the server chose that, and webhook
messages and system messages (joins, pins, boosts) never do. The copy is an
ordinary message in the linked channel, visible to everyone who can read it there,
and the other platform keeps it under its own rules (section 6). Deleting a copy
does not delete the original; deleting an original deletes its copy, as long as the
message is still in the map.

**Server mirror.** A mirror copies the structure of a Discord server to a Fluxer
server that its owner made, and keeps the copy in step with later changes on
Discord (one way, from Discord to Fluxer). It also links the copied text channels
through the bridge. Sylo sends this to Fluxer: the server's name, icon and banner;
roles (name, colour, order and permissions); categories and channels (name, topic,
order, slowmode, age restriction and the permission overwrites for roles); and
custom emoji and stickers (the images, which Sylo downloads from Discord and
uploads). It does **not** copy members, the roles members hold, messages or message
history, or permission overwrites that name one member. Sylo's own module settings
are copied into the Fluxer server's settings in Sylo's database, not sent to
Fluxer; they can hold text that the server's staff wrote (for example a welcome
message), and the IDs of people in them are cleared. For each mirror Sylo stores:

- a pair record with the IDs of the Discord server and the Fluxer server, its
  state, the copy options, the last error, the display name of the person who
  asked for the mirror and of the person who agreed on each side, the user ID of
  each owner who agreed, and the one-time code that asks the other server, only
  as a hash (it works once, for 15 minutes);
- an ID map from each copied channel, role, emoji and sticker to its copy on
  Fluxer, with the item's name;
- the queue of work (what is copied or changed next, with the item's name and the
  result). Finished jobs for later changes are deleted after 7 days; the results
  of the latest copy stay until the mirror is removed.

### Web tickets

A server can let its members open a ticket on a web page instead of by direct
message (Tickets module, "Web tickets"). A conversation there is stored in the
same place as a modmail ticket, next to the modmail tickets of that server, and
staff answer from the same inbox. Everything that is said about modmail
tickets above and in section 7 holds for web tickets too; this section adds
what is different.

- **What is stored.** The ticket (the member's ID, the server, the category the
  member chose, as the name it had then, its status, which side it waits for,
  who it is assigned to, when it was made and last changed, and when the member
  last opened it); every message in it, with its author (the member, a staff
  member or the system), its time and its text (up to 4000 characters); the **pictures** a member or
  staff member sent (see below); and the **internal notes** staff wrote about
  the ticket (up to 2000 characters each, with the author's ID and the time).
  Staff's saved replies (a title and a text the server's staff wrote, and who
  made it) are server settings, not part of a conversation. Each server also
  has one random 128-bit code that is the secret part of the address of its
  ticket page; it stands for nothing else, and an admin can replace it at any
  time, which makes the old address stop working at once.
- **Where.** The text, the notes and the picture records (the ticket, the
  message, who sent it, its type, size and dimensions, and when) are in the
  database. The pictures themselves are files in Sylo's data folder
  (`ticket-files`), named by a random code and kept in a folder per server. The
  files are **not** in the database snapshots (section 7): after a restore a
  picture can be gone, and its place on the page then says that it is no longer
  available.
- **Pictures.** PNG, JPEG and WebP pictures are decoded and stored again as a
  new WebP picture (at most 2560 pixels on the long side, at most 8 MB when
  sent), so the camera and location data (EXIF) and anything hidden behind a
  picture is not kept. A GIF is checked and rebuilt from its pictures, without
  comments or extra data. Nothing else is accepted.
- **Who sees it.** The member sees their own conversations on the ticket page,
  with the staff member's name and picture if the server shows them, and
  otherwise only "Staff". Staff of the server with access to tickets (Manage
  Server, the server's Inbox access, or a ticket staff role) see every
  conversation, the member's name, how long they have been on the server and
  how many earlier tickets they had, and the pictures. A person with only View
  access to the dashboard sees that a ticket exists, who it is with and when it
  moved, but not what was written. **Internal notes can be read only by staff
  with access to tickets**: they are never shown to the member, never put in a
  transcript or a DM, and never sent to the Sylo app. A picture can be opened
  only by the member who owns the ticket and by staff with access to tickets,
  never by anyone else with its address.
- **Sign-in.** To open the page a member signs in with the platform their server
  is on (Discord or Fluxer), as in section 3: Sylo receives their name, picture
  and the list of servers they are in, and checks on every request that they are
  a member of the server. The address of the page, before anyone signs in, shows
  only the server's name, icon and look (the accent colour and background the
  server chose for its public pages) and a sign-in button; it shows nothing
  about any ticket. The ticket pages and their data are sent so that shared
  caches and search engines do not keep them (and a visitor's own browser does
  not keep a ticket page), they load no visit-count or error-report script, and
  the secret part of their address is removed from Sylo's own request logs and
  error reports. The one thing a visitor's own browser may keep for up to an
  hour is the server's look (the style sheet and background of the sign-in page,
  fetched at an address that contains the secret part of the link); it holds
  nothing about any ticket.
- **Live updates and notifications.** While a ticket page is open, Sylo tells it
  in memory that something changed (ticket and message numbers, a status, who is
  typing), never the text of a message or a note. When staff reply and the
  member has no ticket page open, and the server has this switched on, Sylo may
  send the member a direct message with the server's name, the ticket number and
  a link, without the text of the reply (at most one every 15 minutes for a
  ticket). Staff are notified as for modmail tickets: in the server's
  notification channel (the text of the first message only if the server chose
  that) and in the Sylo app (section 3); a picture without text is shown as
  "Sent an image".
- **Keeping and deleting.** Like modmail tickets: until the member is erased
  with `/forget` or by an admin, until the server's "delete closed tickets after
  N days" limit removes a closed ticket (the ticket, its messages, its notes,
  its picture records and its picture files go together), or until Sylo is
  removed from the server (the server's rows and its picture folder are
  deleted). A daily clean-up also removes picture files that no record knows
  about (older than an hour). `/forget` deletes the member's web tickets and
  everything in them, including the internal notes about those tickets and the
  pictures. For a staff member `/forget` removes their ID from the notes they
  wrote, from the "assigned to" of tickets, from saved replies they made, from
  pictures they sent in other people's tickets, and from their replies and the
  "joined the conversation" lines in those tickets (the messages stay, with no
  author); the text stays, because it belongs to the member's conversation or to
  the server.
- **`/mydata`.** The member's tickets and messages are listed as modmail tickets
  are, with the type (DM or web); their pictures are listed with their records
  but without the picture; and the internal notes staff wrote about their
  tickets are listed by **number and dates only, never their text**.

### Notifier bookkeeping *(no personal data)*

"Have we already announced this" markers for free-game offers, Twitch / Kick
streams, YouTube videos/livestreams and RSS/social feed items, and the message
IDs of alert and starboard posts.

### Game-stat cache

The game title, player name and platform you look up with `/stats`, and the
statistics returned by the upstream provider, with a timestamp. Entries expire
automatically (default: 5 minutes).

## 3. Data the Dashboard processes

The Dashboard can run with or without login.

- **Open mode (no login):** the Dashboard collects no personal data of its own
  beyond ordinary server request logs (section 5). It sets no cookies.
- **Dashboard login enabled:** when you choose "Log in with Discord" or "Log in
  with Fluxer", the Operator receives, via that platform's OAuth2 (`identify` and
  `guilds` scopes), your user ID, username, avatar, and the list of servers you
  are in together with your permission level in each. This is used only to show
  your name in the Dashboard, to check that you administer a given server, and, when
  you open the page of an event in a private channel (see Events in section 2), to
  check that you are a member of that server and can see that channel. You do not have
  to administer anything for that: a first sign-in from an event page creates the same
  dashboard account as any other sign-in, with an empty list of administered servers.
  The Dashboard keeps a **dashboard account** in its database: for each platform
  you signed in with, your user ID, username, avatar, the IDs of the servers you
  administer (not every server you are in), and when that list was last
  refreshed. Connecting a second platform adds it to the same account. Each
  login also creates a **session record** in the database (a random session ID,
  the account it belongs to, when it was created and when it expires). Your
  browser holds **one signed session cookie** (`httpOnly`, `SameSite=Lax`) with
  that session ID and short-lived sign-in state (a CSRF token, the login's
  `state` value, the page to return to, the server you last viewed, and an app
  sign-in in progress). No analytics or tracking cookies are used. The access
  token obtained during login is used once to read the above and is not stored.
- **Sylo app sign-in:** if you sign in to the Sylo app, you use the same login
  in a browser window, and the Dashboard then stores one record per signed-in
  device in its database: the account it belongs to, the device name the app
  sends (for example "iPhone"), when the sign-in was created and last used, and
  when it expires. The access token the app uses is stored **only as a hash**,
  never in readable form. During sign-in, a one-time code (also stored only as a
  hash) is valid for 60 seconds. Your account page lists your signed-in devices
  and lets you revoke them.
- **Sylo app notifications:** if you turn on notifications in the app, the
  device's record also holds its Apple push token (or, on a self-hosted
  instance, a relay token that stands for it; or, with Postal Pigeon, a handle
  that stands for it), whether it is a development or production build, and
  the servers you muted. When a member writes in a ticket on a server whose
  tickets you may see, the notification (the server's name, the member's name
  and the first 180 characters of the message) is sent to Apple, which delivers
  it to your device. With Postal Pigeon the notification sent to Apple has no
  text in it: the text stays on the instance for up to two hours, and the app
  fetches it from there when the notification arrives.
- **Error reports and visit counts (the hosted Sylo):** the Dashboard's pages
  send errors that happen in your browser to Keen Kestrel, which the Operator
  runs (section 3a). A report holds the error and where in the Dashboard's code
  it happened, the page's address (which can contain a server or channel ID),
  the Dashboard addresses and page elements used just before it, your browser
  and operating system, and the Dashboard version. It holds no name, user ID,
  IP address or cookie. Page views are counted the same way as on the Website
  (section 3a). Self-hosted instances send none of this unless their operator
  sets it up.

## 3a. Visits to the Website

The Website counts visits with **Keen Kestrel**, an open-source statistics
service the Operator runs on its own server (`kestrel.hedgerow.tools`); no third
party receives this data. It sets no cookies and stores nothing on your device.
For each page view it keeps:

- the page (host and path; the query string is dropped except `utm_*` campaign
  tags);
- the referring site's domain, if any;
- the browser, operating system and device type (names only, read from the user
  agent, which itself is not kept) and a screen-size range;
- the time;
- a visitor ID: a hash of a random daily value, your IP address and your user
  agent. The daily value is kept only in memory and replaced every day, so the
  ID cannot be turned back into an address and the same browser gets an
  unrelated ID the next day.

IP addresses and user agents are not stored. If your browser sends
**Global Privacy Control**, nothing is recorded.

## 4. Legal basis for processing

Where the Operator processes personal data of people in the EEA or the UK, it
relies on **legitimate interests** (Article 6(1)(f) GDPR / UK GDPR) as the legal
basis, as set out below. In every case the processing is limited to Discord IDs
and feature-specific counters or records; message content is not stored except
for modmail transcripts (section 1).

| Purpose | Legitimate interest relied on |
| --- | --- |
| Running the modules a server enables (leveling, AFK, birthdays, counting, invite tracking, temporary voice channels, giveaways, polls, starboard, server statistics/insights) | Operating the features a server's administrators have turned on and its members choose to use |
| Moderation & safety records (infractions/case log, ban appeals, auto-moderation, config audit log) | The interest of the server and its members in keeping the community safe and keeping an auditable record of moderation decisions |
| Modmail ticket transcripts | Handling, and being able to review, the contact/support requests a member starts |
| Fluxer bridge and server mirror (links, message map, ID map and queue) | Doing what the owners of both servers asked for: relaying messages between two linked channels, editing or deleting a copy when its original changes, and keeping a mirrored server in step |
| Dashboard login (Discord or Fluxer OAuth2 identity, the servers you administer, session records) | Authenticating server administrators, and members who open the page of an event in a private channel; taken only when you choose "Log in with Discord" or "Log in with Fluxer" |
| Sylo app sign-in (device name, sign-in times, hashed token) | Keeping you signed in on a device you chose to sign in on, and letting you see and revoke those devices |
| Sylo app notifications (push token, relay token or Pigeon handle, muted servers, notification text) | Telling staff about new ticket messages, which they turned on in the app |
| Operational logs | Security, abuse prevention and debugging |
| Website visit statistics (section 3a) | Knowing how the Website is found and used, without cookies and without keeping IP addresses |
| Dashboard error reports and visit counts (section 3) | Finding and fixing faults in the Dashboard, and knowing which parts are used |
| Game-stat cache | Serving `/stats` responses quickly without repeatedly querying the upstream provider |

The Operator has weighed these interests against your rights: only identifiers
and minimal per-feature data are processed, nothing is sold or profiled, you can
get a copy of your data at any time with `/mydata` and erase it with `/forget`
(section 7). You can also **object** to processing based on legitimate interests,
and request **access**, **correction** or **erasure**, by contacting the Operator
(section 9). On an objection or erasure request the data is deleted, except the
minimum a server needs to keep to enforce an active ban or defend a moderation
decision.

Self-hosted instances must determine their own legal basis (section 10).

## 5. Logs

The service writes operational logs (startup messages, errors, and the fact that
a command or dashboard action occurred, which may include Discord IDs). These
are used for debugging and abuse prevention and are kept only as long as
operationally useful.

On the hosted Sylo, every error the service logs is also sent as an error
report to Keen Kestrel, which the Operator runs (section 3a): the error, where
in Sylo's code it happened, the log message (which may include a Discord ID)
and the Sylo version. Secrets such as tokens are removed first. Self-hosted
instances send none of this unless their operator sets it up.

## 6. Third parties

- **Discord** — the Bot and Dashboard operate on Discord's platform; your use is
  also governed by [Discord's Privacy Policy](https://discord.com/privacy).
- **Fluxer** — Sylo also operates on Fluxer's platform (Dashboard login and
  servers), and your use there is governed by Fluxer's own terms and privacy
  policy. With the Bridge and the server mirror, what is described in section 2
  (messages with the sender's display name and avatar, files, join notices; server
  structure, names, images) is sent to Fluxer when it is the other end, and to
  Discord when Discord is.
- **Game-stats providers** — when you request player statistics, the player name
  and platform you supply are sent to the relevant public API
  (`api.gametools.network` for Battlefield, Jagex Hiscores for RuneScape) to
  retrieve the stats. Only data you explicitly put in a `/stats` command is sent.
- **Cloudflare Turnstile** — if a server enables captcha verification, the
  verification page loads Turnstile from Cloudflare and sends the challenge
  response to Cloudflare for validation. No account data is shared.
- **Off-site backup destination** — if the Operator has configured off-site
  backups (section 7), the encrypted-in-transit database snapshot is sent to that
  destination (a WebDAV server and/or a Discord webhook), which the Operator
  controls.
- **Apple Push Notification service** — if you turn on notifications in the Sylo
  app, your device's push token is sent to Apple to deliver them, under
  [Apple's Privacy Policy](https://www.apple.com/legal/privacy/). Through the
  older relay and direct ways the notification's text (server name, member name,
  message preview) goes to Apple too; through Postal Pigeon it does not.
- **Postal Pigeon (Hedgerow's push relay)** — if the instance uses Postal Pigeon
  (`PIGEON_URL`) and you turn on notifications in the Sylo app, the app gives
  Pigeon your device's push token and receives a handle for it. Pigeon sees the
  device's push token, the handle, which instance asked it to send, when, and the
  network address of each request while it is handled. It sees **no notification
  text**: the instance only gives it the handle, a random reference and an opaque
  key (a keyed hash of the device and the ticket, which Pigeon cannot trace back
  to a server or a ticket) that makes notifications for one ticket replace each
  other on your phone. Pigeon passes the push to Apple. Pigeon is run by the Hedgerow project
  ([Postal Pigeon](https://github.com/Ferdinand99/Postal-Pigeon)); it keeps the
  device's push token sealed and forgets it when the app removes the device, when
  Apple reports it gone, or after 90 days without use.
- **The hosted Sylo as a notification relay** — a self-hosted instance cannot
  talk to Apple for the Sylo app itself, so it sends each notification through
  the hosted Sylo (`app.sylobot.com`), which passes it on to Apple and keeps no
  copy of its text. The relay stores only the device's push token, a hashed
  relay token, which instance registered it and when it was last used. An
  Operator can turn this off (`PUSH_RELAY_URL` empty), which turns off
  notifications for that instance.

No other third parties receive your data.

## 7. Retention and deletion

- **`/mydata`** — any member can run `/mydata` in a server to receive, by direct
  message, a JSON file of everything Sylo has stored about their Discord account
  in that server (the same scope as `/forget`, below). Nothing is deleted. Rate
  limited to one export per member per server every few minutes.
- **`/forget`** — any member can run `/forget confirm:True` in a server to delete
  the data Sylo keys to their Discord account **in that server**: leveling XP
  (including period rows), ticket history (the whole conversation, staff replies
  included), ban appeals, invite records, AFK status, birthday, giveaway
  entries, event sign-ups, suggestion votes and temporary-role records (a suggestion you wrote stays on the server's board, without your name; a temporary role you hold stays on you, but Sylo no longer takes it back). It does **not** remove messages already posted to channels, a
  completed giveaway's winner list, or the display name recorded in that server's
  config audit log (your ID is taken out of the settings and the text that log
  kept). **Safety records are kept**: moderation cases (warnings,
  notes, timeouts, kicks, bans), an active temporary ban, honeypot catches and a
  counting penalty. They protect the server and its members (section 4), so a
  member cannot erase their own record; the server's staff can remove a case, and
  you can ask the Operator (section 9). `/mydata` includes them.
- **Admin-assisted erasure** — a server's administrators can look up and delete a
  specific member's data from the Dashboard's **Member data** page (same scope as
  `/forget`). When they do, Sylo sends that member a direct message confirming
  what was removed.
- **Removing the Bot from a server** immediately stops processing and
  **automatically deletes every stored row for that server** (all of section 2).
  For the bridge and the server mirror this includes every link and every mirror
  the server is part of, on either side, with their message maps, ID maps and
  queues; the server at the other end is told. Copies already posted on the other
  platform stay there.
- **Bridge and server mirror** records are not tied to a member, so `/mydata` and
  `/forget` do not list or remove them. The message map holds no member ID, and
  its rows are deleted after 30 days. The display names of the people who made a
  link or a mirror stay until the link is unlinked or the mirror is removed (an
  owner can do either on the Dashboard), or until the Bot is removed; you can
  ask the Operator to remove yours (section 9).
- **Game-stat cache** entries expire automatically and hold only public game
  data.
- **Ephemeral rows** — ended polls and emptied temporary-voice-channel records —
  are deleted automatically.
- **Dashboard sessions** are deleted when you log out, and expire after 7 days;
  expired session records are removed automatically a few times a day.
- **Dashboard account:** a platform you connected is removed from your account
  when you disconnect it on the account page (the last one cannot be
  disconnected). **Delete account** on the account page (or in the Sylo app)
  deletes the whole account at once: its sign-ins, every web session and app
  device, dashboard preferences and roadmap votes; your roadmap suggestions stay,
  without your name. Data kept per server is removed with `/forget` there.
- **Sylo app sign-ins** are deleted when you sign out in the app, revoke the
  device under **Signed-in devices** on the Dashboard's account page, or
  disconnect a sign-in (Discord or Fluxer) from your account, which removes all
  of the account's app sign-ins. A sign-in not used for 90 days expires and is
  deleted automatically. One-time sign-in codes are deleted when used; an unused
  one stops working after 60 seconds and is deleted automatically.
- **Notification settings** (push token, relay token or Pigeon handle, muted
  servers) are part of the app sign-in and go with it; turning notifications off
  in the app removes the token at once, and signing out or revoking the device
  removes it with the sign-in. The text kept for Postal Pigeon notifications is
  deleted after two hours, and with the sign-in. Relay registrations at the hosted Sylo are removed when the app turns
  notifications off, when Apple reports the device gone, or after 90 days
  without use (after a sign-out the instance no longer has the relay token, so
  that registration can't be used and simply expires).

For any request the above does not cover, contact the Operator (section 9).

### Retention schedule

| Data | Retained for | Deleted when |
| --- | --- | --- |
| Server configuration & module settings | As long as the Bot is in the server | Bot removed from the server; or the setting is changed or cleared |
| Blocked servers (server ID and name, the platform, and who blocked it and when) | Until the Operator unblocks the server | The Operator unblocks it. It is kept when the Bot leaves the server, so that the Bot can leave again if it is added back |
| Operator audit log (bot-wide changes made from the dashboard, including the name and ID of a server that was left, blocked or unblocked, and who did it) | The newest 500 entries | Pushed out by newer entries. It is kept when the Bot leaves the server |
| Infractions / moderation case log | Indefinitely, as a moderation record | Staff remove the case; Bot removed. Not by `/forget` or admin-assisted erasure (a safety record). Inactive cases (`/case delete`, expired temp-bans) are kept for audit unless the server sets a "delete inactive cases after N days" limit |
| Ban appeals | Indefinitely | `/forget`; admin-assisted erasure; Bot removed |
| Config audit log (including the saved before and after of settings) | The newest 500 entries per server | Bot removed from the server. `/forget` does not remove the entries, which record a display name, but takes the member's ID out of their saved settings and out of their text |
| Leveling XP, level, message/voice counters | Until erased | `/forget`; admin-assisted erasure; Bot removed; leaderboard reset by an admin |
| Weekly / monthly leveling period rows | ~10 weeks / ~6 months | Automatic pruning, or any of the leveling triggers above |
| Invite tracking (tallies + attribution graph) | Until erased | `/forget`; admin-assisted erasure; Bot removed |
| AFK status | Until the member returns or is erased | Member sends a message; `/forget`; Bot removed |
| Live role opt-out (server and user ID) | Until the member opts back in | `/live optin`; `/forget`; admin-assisted erasure; Bot removed. Presence itself is never stored |
| Birthdays | Until removed | Member or admin removes it; `/forget`; Bot removed |
| Giveaway entries and currency prizes paid | Until the giveaway ends, then until erased | `/forget` (entries only — a finished giveaway's winner list is kept; of a paid prize only the giveaway and member ids stay, so it cannot be paid twice); Bot removed |
| Event sign-ups (Join / Maybe) | Until the member leaves the event or is erased | The member presses Leave; `/forget`; Bot removed (`/forget` also removes you as the host of events you made; the title of a finished event is a server record and stays until the Bot is removed) |
| Suggestions and votes | The suggestion until staff delete it; a vote until the member takes it back | `/forget` (votes are deleted; your suggestions stay without your id; staff decisions lose the staff id); staff delete a suggestion on the dashboard; Bot removed |
| Temporary role records | Until the role's end time, or until staff remove it | The record is deleted when the role is taken back; `/forget` (the record is deleted, the role itself stays, except a role bought in the Economy shop: that role is taken off you first, and if Sylo cannot, its record stays until it ends); Bot removed |
| Introductions (answers and card) | Until the member or staff remove them, or the member leaves the server (when the server keeps that switch on, which is the default) | `/intro remove` (yours; staff with Manage Messages can remove anyone's); the card message deleted in the channel (the answers stay so the member can post it again); `/forget` (answers and card are deleted); the member leaves the server; Bot removed |
| Applications (answers, posts, the ids of their staff and discussion threads, and decisions) | A pending application until it is decided, withdrawn or deleted; a decided or withdrawn one for the number of days the server sets (180 by default, at least 7), then it is deleted together with its post and its threads (the discussion thread with the applicant is locked when the application is decided, and deleted with it); the record of a cooldown after a denial until the cooldown ends | `/forget` (your applications, their posts and their threads, including the discussion thread with you, are deleted; if a post cannot be deleted, the answers are erased and only the ids stay until it can be; where you decided an application as staff, your name is removed; a cooldown after a denial stays until it ends, so it cannot be skipped); staff delete an application on the dashboard; the member leaves the server (when the form is set to deny applications of members who left); Bot removed |
| Economy account, ledger and shop inventory | The account until the member is erased or staff reset it (a reset puts the balances back to a new start); each ledger row for 180 days; an inventory row until the member is erased or the Bot is removed (revoking or refunding an item changes its status but keeps the row) | `/forget` (your account and your ledger rows are deleted; where you are named on another member's row as the other side of a payment or robbery, or as the staff member who made a change, your id is removed and the row stays; a 7-day record of your cooldown times is kept, so `/forget` cannot reset them); staff reset a member or the whole economy on the dashboard; Bot removed |
| Quote board quotes | Until a member or staff remove the quote, or the server removes the module's data | `/quote remove` (author, the member who saved it, or staff); `/forget` (quotes you wrote are deleted; quotes you only saved lose your id); staff remove a quote on the dashboard; Bot removed |
| Poll creator record | Until the poll ends | Poll ends (row deleted automatically) |
| Temporary voice channel owner + ban list | Until the channel empties | Channel empties (row deleted automatically); Bot removed |
| Modmail ticket transcripts | Until erased, or the server's "delete closed tickets after N days" limit (off by default) | `/forget`; admin-assisted erasure; Bot removed; a closed ticket ageing past the server's limit |
| Bridge links (IDs, options, names of the people who made the link, owner IDs, sealed webhook tokens) | As long as the link exists | An owner unlinks it; the Bot is removed from either server |
| Bridge link code (hash) | 15 minutes | Used, cancelled, or expired and deleted by the daily clean-up |
| Bridge message map (message IDs, hash, short reply quote and file, sticker and poll text) | 30 days | Daily clean-up; the link is unlinked; Bot removed from either server |
| Server mirror pair, ID map and queue | Until the mirror is removed (finished jobs for later changes, 7 days) | An owner removes the mirror; Bot removed from either server |
| Web tickets (messages, internal staff notes, picture records and the picture files) | Until erased, or the server's "delete closed tickets after N days" limit (off by default) | `/forget` (the member's tickets with everything in them; for staff, their ID is removed from notes, assignments, saved replies and pictures, and the text stays); admin-assisted erasure; Bot removed (the rows and the server's picture folder); a closed ticket ageing past the server's limit (its notes, picture records and files go with it); picture files that no record knows about, after an hour. The files are not in database snapshots |
| The secret code in the address of a server's ticket page | Until an admin replaces it, or the Bot is removed | "New link" in the Tickets settings (the old address stops working at once); Bot removed |
| Notifier bookkeeping *(no personal data)* | Rolling | Automatic pruning; Bot removed |
| Game-stat cache | 5 minutes (configurable) for answers; lookups are deleted after 30 days | TTL expiry; daily sweep |
| Dashboard account (per platform: user ID, username, avatar, servers you administer) | Until removed | Disconnecting that platform, or **Delete account**, on the account page or in the Sylo app; on request to the Operator |
| Dashboard session (session record + browser cookie) | 7 days | Logout or expiry (expired records are removed automatically) |
| Sylo app sign-in (device record, hashed token) | 90 days from the last use | Sign out in the app; revoke on the account page; a sign-in disconnected from the account; 90 days without use |
| One-time app sign-in code (hashed) | 60 seconds | Used, or expired and deleted automatically |
| Text of a notification sent through Postal Pigeon | 2 hours | Expires and is deleted automatically; signing out or turning notifications off |
| Notification relay registration (push token, hashed relay token, instance) | 90 days from the last use | Notifications turned off in the app; Apple reports the device gone; 90 days without use |
| Website visit statistics (section 3a) | Page views 30 days; hourly and daily totals 400 days | Deleted automatically |
| Dashboard and bot error reports | 30 days; a grouped error's summary until 90 days after it last happened | Deleted automatically |
| Operational logs | As long as operationally useful | Rotated or discarded by the Operator |

**Backups.** The database is snapshotted automatically for recovery (a copy of
the SQLite file, or a dump of the PostgreSQL database); the newest few snapshots
are kept (7 by default) and older ones are overwritten. If the
Operator has enabled off-site backup, a copy of each snapshot is also sent to a
WebDAV server and/or a Discord webhook the Operator controls. A snapshot taken
before an erasure still contains the removed rows until it rotates out.

## 8. Security

Data is stored on the Operator's self-hosted infrastructure. The database file is
not publicly exposed (neither the SQLite file nor the PostgreSQL server), and
automatic snapshots are kept for recovery. The
Dashboard is run behind authentication or on a trusted network. No method of
storage or transmission is completely secure, and the Operator cannot guarantee
absolute security.

## 9. Contact

Privacy questions or requests to access, correct, erase or object to processing
of your data: open an issue at <https://github.com/Ferdinand99/Sylo/issues>, or
contact the Operator privately via their GitHub profile if the request contains
sensitive information. For suspected security vulnerabilities, please use
GitHub's private vulnerability reporting on the repository rather than a public
issue.

## 10. Self-hosted instances

Anyone may run their own copy of Sylo. If you operate a self-hosted instance,
**you** are the data controller for it, you must determine your own legal basis
for the data it stores, and this policy does not apply to your users — publish
your own. Sylo gives you the same tools: `/forget` for per-member erasure and
automatic full deletion of a server's data when the Bot is removed from it.
Consider your own legal obligations for the data your instance stores.

## 11. Changes

This policy may be updated; the "Last updated" date will change and the revised
version will be published at the same URL.

- **3 December 2026** — corrected the description of storage: Sylo uses a local
  SQLite file or, as the hosted Sylo does, a PostgreSQL database (sections 2, 7
  and 8). Added the Fluxer bridge and the server mirror: what they store, what they
  send to the other platform, Fluxer as a recipient (sections 1, 2, 4 and 6), and
  when it is deleted (section 7).
- **29 November 2026** — added presence (section 1a): the Live role module and the
  "Online members" server statistic use the Discord Presence intent; presence is
  processed in real time and never stored, and the only data kept is the list of
  members who opted out of the live role, which `/live optin`, `/forget` and the
  removal of the Bot delete (section 7, retention schedule).
- **2 November 2026** — event pages for events in private channels: the Dashboard login
  is now also used to check that a member may open such a page (sections 2, 3 and 4), so
  ordinary members, not only server administrators, can have a dashboard account and a
  session; the check reads the member's data from the platform and keeps only a plain
  yes or no for a few seconds; and the description of the event pages was extended
  (section 2).
- **17 October 2026** — added Sylo app notifications: what is stored for them
  (section 3), Apple and the hosted relay as recipients (section 6), and when
  they are deleted (section 7).
- **17 October 2026** — added the Sylo app sign-in: what it stores about each
  signed-in device (section 3), its legal basis (section 4), and when it is
  deleted (section 7). Corrected the Dashboard login description: since Sylo 4.0
  it covers Fluxer as well as Discord, and the dashboard account and session
  records are stored in the database (the cookie holds only a session ID and
  short-lived sign-in state); added both to the retention schedule.
- **4 September 2026** — added a legal-basis section (section 4) and a retention
  schedule (section 7); documented off-site backup retention; refreshed the data
  inventory (case log, voice XP, birthdays, RSS/social notifier markers); added
  the `/mydata` self-service export (section 7); noted the optional per-server
  auto-deletion of old closed tickets and inactive cases.
- **2 September 2026** — corrected the message-content section and expanded the
  data inventory to match the current feature set.
