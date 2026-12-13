# Server logging

Sends server events to a log channel as embeds. Each event type is toggled
individually.

**Dashboard:** `/v2/guilds/<id>/m/logging` (also the **Audit logging** tab on the
Moderator page).

## Needs

- **View Audit Log** for accurate "who did it" attribution on bans, kicks and
  role changes.
- **Server Members** intent (`INTENT_GUILD_MEMBERS`) for join/leave/nick/role
  events; **Message Content** intent (`INTENT_MESSAGE_CONTENT`) for message
  delete/edit content.

## Settings

- **Log channel** — one channel for all enabled events.
- **Events** — member join, member leave, member ban, member unban, member
  timeout, nickname change, role change (per member), message delete, message
  edit, bulk message delete, role create/delete, channel create/delete.

- **Attach a copy of deleted images** — off by default. See below.

## What a deleted or edited message shows

- **Deleted message:** the text when there is some, then the attachments (type:
  image, video, audio or file; file name; size), stickers and embeds the message
  carried. A message with only a picture shows the picture's name and size
  instead of "none".
- **Not in Sylo's cache:** when the message was posted before Sylo started, or
  has dropped out of the cache, neither platform tells Sylo what it said. The
  entry then reads "Content unknown — the message wasn't in Sylo's cache"
  instead of pretending the message was empty.
- **Edited message:** *Before* and *After* show the text, and when the edit took
  attachments away or added some, *Attachments removed* and *Attachments added*
  list them. An edit that only changed attachments is logged too.
- On Fluxer, Sylo keeps a short in-memory list of which files, stickers and
  embeds recent messages carried (up to 2000 messages, never written to disk),
  because Fluxer's delete event does not include them.

## Attach a copy of deleted images

When this is on and a deleted message had images (PNG, JPEG, GIF, WebP, AVIF or
BMP), Sylo tries to download them and posts them with the log entry.

- Up to 4 images per message, 8 MB each and 8 MB together; other file types are
  only listed, never copied.
- The download has a time limit of a few seconds. If a picture is already gone
  from the platform's servers, is too large or cannot be fetched, the entry is
  posted without it and says which picture was not attached and why.
- Sylo needs **Attach Files** in the log channel; without it the entry is posted
  without the copies.
- **Privacy:** the copies are visible to everyone who can read the log channel.
  A deleted picture may be private, or something the author took back, so keep
  the log channel limited to moderators before turning this on. Sylo does not
  store the images itself; they live only in the log message.

## Notes

- Deleted-message logging can only show what the platform still had cached.
- This is separate from the **mod-log** (moderation actions Sylo itself takes),
  which is set under *General*.
