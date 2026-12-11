# Tickets

Members open a ticket by **DMing the bot**, or (with **web tickets**) on a page that a
link in a channel opens. Staff read the conversation and reply from the dashboard, in one
inbox for both kinds. A reply to a DM ticket is delivered to the member as a DM from Sylo; a
reply to a web ticket appears on the member's page.

**Dashboard:** `/v2/guilds/<id>/tickets` (the inbox) and `/v2/guilds/<id>/tickets/<n>`
(conversation). The settings are under **Tickets** in the module list.

## Needs

- No extra Discord permissions and no privileged intents — just leave the bot
  able to receive DMs (Discord *Settings → Privacy* on the shared server).

## Settings

- **Enabled** — the module toggle is the on/off switch.
- **DM tickets** — on by default. Off: a DM to Sylo opens no new ticket (the member gets the
  link to the web ticket page when web tickets are on), and tickets that are already open go on.
- **Web tickets** — see [Web tickets](#web-tickets).
- **Staff roles** — who may view and reply to tickets on the dashboard (in
  addition to Manage Server / bot-master).
- **Open / close messages** — the DM text sent when a ticket opens and closes.
- **Log channel** — optional transcript summary when a ticket closes.
- **Include the opening message in the staff notification** — off by default;
  when on, the "new ticket" ping in the notification channel also embeds the
  member's first message (truncated past 1000 characters), so staff can see
  what it's about before opening it.
- **Delete closed tickets after** — days. A daily job removes closed tickets and
  every message in them once they are older than this. `0` (the default) keeps
  them forever; open tickets are never affected.

## How it works

A member's DM to the bot opens (or appends to) their one open ticket for that
server. Staff reply as **Staff** from the ticket page; the member sees Sylo's DM.
**Close ticket** sends a final reply (or the default closing notice if the box is
empty) and closes it. The member can open a new one by DMing again. The DM comes with a transcript of the conversation as a
text file; when the file cannot be sent, the DM is sent without it and does not say that a transcript is attached (Sylo logs
why the file failed).

To find the servers a member shares with the bot, Sylo first looks at the servers where the member
has an open ticket (from its own database, so this survives a restart): a follow-up message always
goes to the open ticket. Those servers are checked with a few requests per message (5, and 10 a
minute per member); a member who left such a server is remembered as gone for ten minutes. Then it
uses its member cache: a server whose full member list is cached (Server Members intent on)
answers without any request to Discord. For the other servers it asks Discord for the one member:
at most 8 servers per message, 16 requests a minute per member and 120 a minute for the whole bot
(the last 30 are kept for members who have used little), and it remembers "not a member" for three
minutes (a join clears it at once where Sylo sees the join). A server that refuses the lookup is
skipped for ten minutes. Without the Server Members intent a member is still found this way. If a
message could not check every server yet, Sylo never opens a new ticket from it: it asks the member
to send the message again a few seconds later, which continues with the servers not checked yet.

`/forget` removes the member's ticket history: every message in their tickets,
staff replies included. Replies already delivered by DM are not clawed back.

## Web tickets

A member taps the button of a **panel** (a message in a channel), signs in with the platform the
server is on (Discord or Fluxer), picks a **category** and chats with staff on a page that has the
server's look (see *Public pages* in [dashboard-v2](../dashboard-v2.md)). Staff answer from the
inbox, with a Web or DM badge on each ticket, an assignee, a status, internal notes and saved
replies. DM tickets work as before and can be switched off per server.

### Web ticket settings

- **Web tickets** — on or off. It can only be switched on when this Sylo can run it (the page says
  why not): the instance needs a public address (`DASHBOARD_URL`) and dashboard sign-in (not open
  mode), and a Fluxer server needs the instance's Fluxer sign-in. At least one category is needed.
- **Categories** — up to 10: an emoji, a name (40 characters), a description (100) and the
  question shown in the message box (200). The usual four (Report, Help, Appeal, Other) are
  offered the first time web tickets are switched on.
- **DM the member when staff reply** — a short message with a link and no text, at most one per
  ticket every 15 minutes, and none while the member has the page open. A member whose DMs are
  closed sees "New reply" on the page instead. This is the server's own choice.
- **Show staff names and pictures** — off: members see "Staff".
- **Open tickets per member** — 1 to 10 (3 by default).
- **The link** — `<dashboard address>/support/<code>`, with a random 128-bit code per server (it
  does not reveal the server). All panels use it. **New link** makes a new code: the old link
  stops working at once, members who have the page open are told that the link was replaced and to open the
  ticket panel again (or ask the staff for the new link), and every panel is edited
  to carry the new link (a panel that cannot be edited is reported on the page).
- **Panels** — up to 5, each in a channel with a text (2000 characters) and a button text (40).
  **Publish** posts it; **Update** edits the message in place (a new channel posts there and
  removes the old message); **Remove** deletes the message (Sylo may delete its own messages, so no
  extra permission is needed; a message or channel that is already gone is fine). If Sylo can no longer
  see the channel, the panel is still removed from the list, with a note that its message stays for you
  to delete. Sylo needs View Channel, Read Message History, Send Messages and Embed Links in the channel
  to publish. The page warns about a channel where something is missing. A panel is an embed ("Contact the
  staff" and your text) with one link button; on Fluxer, which has no buttons yet, it is a link
  under the text.

The panels are made, changed and removed only by those buttons. Saving the settings form (and
importing a file, undoing a change or running the setup wizard) never changes which message a
panel is, and a file from another server brings neither its panels nor its link.

### Status

One set of words for both kinds of ticket:

| Shown as | Meaning |
| --- | --- |
| Open | open, waiting on staff |
| Waiting on member | open, waiting on the member |
| Solved | closed |

A staff reply moves a ticket to *Waiting on member*; a message from the member moves it back to
*Open*. Staff can also set the status by hand. On a web ticket *Solved* can be undone (a new
conversation is started by the member, or staff reopen it); a solved DM ticket cannot be reopened.

### What members and staff can do

- Members: text up to 4000 characters, one picture per message (PNG, JPEG, WebP or GIF, 8 MB; the
  page scales a big photo down first). Limits: 20 messages a minute, 3 new tickets an hour and 10
  pictures in 10 minutes per member and server, and the open-tickets limit above.
- Staff: replies (4000 characters on a web ticket, 2000 on a DM ticket), **internal notes** (2000
  characters, yellow in the inbox, never shown to the member, never in a transcript or a DM and not
  in the Sylo app), assign (compare-and-set: if somebody else took it first, you are told who), status,
  category, and up to 50 **saved replies** (a title of 80 characters, a text of 2000).
  If another staff member replied while you were writing, your reply is not sent: you see their reply
  and can send yours anyway.
- Live updates: the pages hear that something changed over one connection per page (Server-Sent
  Events) and fetch the content from the normal endpoints; if the connection cannot be made they poll
  every 6 seconds. These connections and the limits above are kept **in the memory of the one Sylo
  process**; see [Self-hosting](../self-hosting.md).

### Pictures

Stored again as a new WebP (at most 2560 pixels on the long side; a GIF is checked and cleaned), so
camera and location data is not kept. The files are in Sylo's data folder under `ticket-files/` and
are **not** in the database backup: after a restore a picture can be gone, and the page says so.
The data folder has to be a mounted volume in Docker; the settings page warns when it is not.

### On Fluxer

Works the same. Members sign in with Fluxer (the page needs the instance to have Fluxer sign-in),
the panel's button is a link under the text, the DM to the member is sent the same way, and members
choose a category on the same page. See [Running Sylo on Fluxer](../fluxer.md).

### Data

Web tickets follow the same retention as DM tickets: **Delete closed tickets after** removes a closed web
ticket with its messages, internal notes, picture records and picture files; `/forget` removes the member's
web tickets with everything in them; removing the bot deletes all of it. `/mydata` lists the member's
tickets and pictures, and the **number and dates** of internal notes about them (not their text). The full
description is in the [privacy policy](../privacy-policy.md#web-tickets).

### Upgrading to 5.4

The change to tickets is **one way**: after Sylo 5.4 has run, going back to 5.3 on the same database fails
once a member has a DM ticket and a web ticket open (5.3 expects one open ticket per member). To go back,
restore the database backup made before the upgrade.
