# Applications (beta)

Forms that members fill in, **in DM, on the web, or either**, for staff to accept or deny: staff
applications, member applications, event sign-ups, anything with questions and a decision. A
server can have up to **10 forms**; each has its own questions, requirements, channels, roles and
messages. The same flow works on Discord and Fluxer, and it uses no modals. It is free, like the
rest of Sylo.

**Dashboard:** `/v2/guilds/<id>/m/applications`.

## Needs

- **View Channel**, **Read Message History**, **Send Messages** and **Embed Links** in the channel for
  new applications (and in the accepted and denied channels, when a form has them). A staff thread
  also needs **Create Public Threads**. A [discussion thread with the applicant](#discussion-thread-with-the-applicant)
  needs **View Channel**, **Send Messages in Threads**, **Create Private Threads** and **Manage Threads** in its
  channel; the dashboard warns when one is missing.
- **Manage Roles**, and a Sylo role **above** every role a form gives or takes away, when the form
  changes roles. Sylo checks this before a member starts and again when they submit, and refuses
  up front instead of doing half the work.
- The **Server Members** intent (`INTENT_GUILD_MEMBERS`, on by default; see
  [privileged intents](../self-hosting.md#privileged-intents)). Without it Sylo does not see members
  leave, so a pending application cannot be denied automatically when its member leaves.
- Members must allow DMs from server members to answer in DM, and to get the messages from Sylo.
- For the web form, Sylo needs a public address (`DASHBOARD_URL`).

## Forms

Each form has:

- a **name** (60 characters) and a **description** (500), an **open** switch, and up to **25 questions**;
- a **fill mode**: **in DM or on the web** (the member chooses, the default for a new form), **DM only**,
  or **web only**. A DM-only form has no web form, and a web-only form is never asked in DM;
- a time to answer in DM (default 30 minutes);
- the **icon on its panel button**: the default (📋), an emoji you choose, or none (see [the panel](#the-panel-button-icon));
- the [requirements](#requirements), the channels, the [roles](#roles), four [messages](#messages-to-the-applicant)
  and what happens when a member leaves.

Questions have a label, an optional help text and a **required** switch (a required choice or role question needs at least one option; it cannot be saved without). The
types are:

| Type | The member |
|---|---|
| **Text** | writes a short answer (up to 1024 characters) or a long one (up to 4000), with a shortest and a longest length |
| **Choice** | picks one of up to 10 options, or several (with at least and at most) |
| **Role** | picks from up to 10 roles. The form can give the chosen roles **never**, **when the application is submitted** or **when it is accepted** |
| **Yes / no** | answers yes or no |

The dashboard has a reorderable list of questions and a **preview** of the form as a member sees it. A form
cannot be opened before it has a question and a channel for new applications.

## How a member applies

- **`/apply start [form]`** (Fluxer: `!apply start Staff`). With one open form the name is not needed; the
  form box suggests names as you type on Discord. Discord cannot run a command that has an option and
  subcommands at once, so withdrawing is `/apply withdraw [form]`.
- **A panel message**, which staff publish in a channel from the dashboard: one button for each of its forms,
  or a menu when there are more than 5. A server can have up to **10 panels** (see [Panels](#panels)). On
  Fluxer the buttons are reactions (at most 10).
- **The web form** at `/apply/<server>/<form>` (see below).

What happens next depends on the fill mode. In DM: **Check your DMs** (private on Discord, a short notice
that Sylo deletes on Fluxer) and the questions in DM. On the web: a link. On both: two choices, **Answer in
DMs** and **Open on the web** (on Fluxer, two reactions). On Fluxer the question "How do you want to apply?" turns into
the "Check your DMs" notice when you choose DMs, and Sylo deletes it after a short while, as for `!apply start`.

### Panels

A panel is a message with a button for each of its forms. Each panel has its own **channel**, an optional
**title** (shown in bold above the text), its **text** (the default text when empty), and its **forms**: every
open form (also forms made later), or only the forms you choose. That lets you sort applications, for
example staff jobs in one channel and event sign-ups in another. Each panel is **published, republished,
emptied** (its message removed, the panel kept) and **deleted** on its own; publishing again sends a new
message and deletes the old one by its id, also when the panel moved to another channel. A panel whose
chosen forms are all closed is not published, and no panel is published while the Applications module is off
(turn it on first: with it off the buttons would do nothing). If someone deletes a panel message by hand, the panel shows
as not published. A panel is deleted only once its message is gone, so a message is never left behind
without Sylo knowing it. Each panel says which channel its message is in; when you change the channel without
publishing again, it says the message is still in the old one until you republish.

Before 5.4 a server had one panel. On upgrade it becomes **panel 1**, with the same channel, message and text
and every open form, so nothing changes for members. A server that never set up a panel has none until you
add one. The dashboard and app clients from before 5.4 still publish and remove that first panel.

### The panel button icon

Each form chooses the icon of its button on the panel: the **default** 📋, **an emoji** (a standard emoji, or one of
the server's own emojis), or **no icon** (a button with only its name). Sylo checks a server emoji when the form is
saved: it must be one of this server's emojis, be available (an emoji above the server's boost level is not), and not be
limited to roles Sylo does not have. Only standard emojis from the Unicode emoji list are taken (one typed without its
emoji variation selector, like ⚠, is stored as ⚠️; a skin-tone swatch on its own is not an icon). The list comes
with the Node version Sylo runs on, so a brand-new emoji may be one Discord does not know yet: then publishing says
which form's icon Discord refused, on that panel, so you can pick another. If the emoji is deleted
later, the form shows a warning and the panel shows the default icon until you pick another. The form still saves
with that icon (only a new or changed icon is checked), so a client that cannot change it is never stuck. In the menu (more than 5 forms) an option shows only an icon the form chose.

**On Fluxer** the panel shows reactions, and a reaction always needs an emoji: there **no icon** shows the default 📋,
and a server emoji cannot be chosen (only standard emojis). Two choices with the same emoji get a number reaction for
the second, as before.

### In DM

Sylo asks the questions one at a time and uses the same engine as [Introductions](introductions.md). A
member can type `skip` (only for an optional question), `keep` (to keep the answer shown as "Current:" after
**Start over**) and `cancel`. A **choice or role question is asked as numbered options**; the member answers with the numbers
(`2`, or `1,3` when several are allowed). A yes/no question takes yes or no.
Answers that do not fit are asked again. A session ends after the form's time without an answer. At the
end Sylo shows a **preview** with **Submit** and **Start over**.

While a questionnaire runs, the member's DMs to Sylo are answers. They do **not** open a
[modmail ticket](tickets.md).

### On the web

The page is in the dashboard's look and works only for **signed-in members of that server**. Anyone else
(signed out is sent to the login first; signed in but not a member, a server or form that does not
exist, a form that is off, a DM-only form, the module off) gets the same "Nothing here" page. The
answers are checked on the server with exactly the same code as in DM, with CSRF protection and the same pace as
starting in DM: one submit per 30 seconds per person, so submit, withdraw and submit again does not post and ping the
staff channel again and again. Withdrawing has a limit too. A **draft is saved in the browser only** (never on the
server), for the signed-in person and the form, and is removed when the form is submitted or the person signs out. If staff change the form while it is open, the member is told and nothing is lost.

## Requirements

Checked when the member starts **and again when they submit**. Each failure gives a clear reason.

- **Required roles**: all of them, or any one.
- **Restricted roles**: turned away with any one of them, or with all of them.
- **Account age** and **time in the server** in days (optional). A time Sylo cannot find out counts as not met.
- **Cooldown after a denial** in hours (optional). It is kept when the member uses `/forget` or old
  applications are deleted, and ends by itself.
- **One pending application per form** and member. The database enforces it too.
- The form must be open and the module on.

## Submissions

A submission is stored with the questions **as they were asked** (so later edits never change old
answers), the answers, whether it came from DM or the web, who decided, the reason and when, and a short history.
It is posted as an embed in the form's channel. Long answers are split over several fields, and over more
embeds, inside Discord's limits; what does not fit is on the dashboard. The post has **Accept** and **Deny**
buttons (reactions on Fluxer). The roles you pick as **ping roles** are mentioned on a new application, and
nothing an applicant wrote can ping anyone.

- **Deciding.** A button decides at once, without a reason. To give a reason use
  **`/application accept <id> [reason]`**, **`/application deny <id> [reason]`**, or the dashboard.
  A decision is made **once**: a double click, or two staff pressing at the same moment, decide it once and
  the others are told it was already decided.
- **Who may decide.** Members with **Manage Server**, or one of the form's **manager roles**. Every way to decide
  checks this.
- **Accepted and denied channels.** When a form has them, the post is **moved** there (a new post is
  sent, then the old one deleted by its id) or **copied** (the original stays and shows the result), as you choose.
  If the old post cannot be deleted, nothing moves: the new post is taken back, the application stays on the old
  post (which shows the decision) and the dashboard says so, so a post with answers is never left behind without
  anything that points to it.
- **Staff thread.** Optionally a thread on each post (Discord only; Fluxer has no threads yet, so the dashboard
  turns the setting off there). It stays staff only:
  it is in the staff channel, which the applicant cannot see.
- **Discussion thread with the applicant.** Optionally a private thread for each application where staff and the
  applicant talk (Discord only; see [below](#discussion-thread-with-the-applicant)).
- **Withdraw.** The applicant can withdraw a pending application with `/apply withdraw [form]` or on the web
  page, **whatever state the form is in now** (closed, DM only, deleted, or the module off). The post stays, marked
  withdrawn, and the waiting role comes off.
- **A member who leaves** while pending: per form, keep the application, or deny it automatically with the
  reason "Left the server" (the applicant is not messaged).

## Discussion thread with the applicant

A thread in the staff channel cannot be opened to the applicant: a thread follows the access of its channel, so the
applicant could never see it, and the staff thread is for staff only. So a form can have a separate **discussion
thread with the applicant** (next to the staff thread setting, Discord only):

- You choose a **text channel where the applicant can answer in a thread**: members need **View Channel**, **Read
  Message History** and **Send Messages in Threads** there. You can deny them **Send Messages**, so nobody posts in
  the channel itself (for example `#application-chats`). The form shows a warning when @everyone (or the form's
  required roles) lack one of these. For each new application Sylo opens a **private thread** there, named after
  the form and the number, and adds the **applicant** and the members of the form's **roles that may decide** (not
  the ping roles, which may be wide "notify me" roles; never @everyone), at most 25 staff, one at a time, so
  Discord's rate limit is never hit in a burst. Members with **Manage Threads** see every private thread anyway. The
  applicant cannot invite anyone else.
- The thread is set up **after** the application is submitted and the applicant told, in the background, so making
  it never delays the confirmation or the waiting role. If the application is decided or withdrawn while the thread
  is being made, Sylo stops there: nobody more is added, no message with a mention is posted, and the thread is closed
  at once (someone already added before the decision stays in the closed thread). If it is deleted meanwhile (staff,
  `/forget`), the delete waits (at most 10 seconds) for the thread and removes it too; if it does not wait that long, the setup
  deletes its thread itself when it finds the application gone. No thread is left behind.
- If Sylo restarts while it is setting up a thread, it does not try again (a half-made thread could be doubled):
  the application gets a note on its post and in its history, so staff know to reach the applicant another way.
- The first message has **Remove applicant** and **Add applicant** buttons. Only staff (Manage Server or a role that
  may decide) can use them, and not on their own application (an applicant who is staff cannot take themself out of the
  thread, as they cannot decide on it either); staff can take the applicant out and keep talking among themselves, and
  bring them back. Each change is noted in the thread and in the application's history.
- **Accepted, denied or withdrawn:** Sylo writes the result in the thread, then **locks and archives** it. It stays
  readable for everyone in it; nobody writes in it any more and nobody is added. Staff can still remove the
  applicant.
- **The applicant leaves the server:** Discord takes them out of the thread, and Sylo notes it there. If the form
  denies the applications of members who leave, the thread is closed as for a denial.
- **Deleted with the application:** when staff delete the application, when the applicant uses `/forget`, and when
  the retention deletes a decided application, the thread is deleted too.
- **Nothing fails silently.** The dashboard shows a warning on the form (and on the permission check) when Sylo is
  missing a permission in that channel or the channel is gone. If a thread cannot be opened (no permission, the
  server has as many active threads as Discord allows, the applicant cannot be added, or cannot read or answer in the
  thread, which Sylo also says in the thread itself), or cannot be locked or reached when the application is
  decided (the person deciding is told too), the
  application still stands, the post shows the reason, the history notes it and it is logged.
- **On Fluxer** there are no threads, private or public, so the setting cannot be turned on there.

## Roles

All optional, per form: a **role while waiting** (given on submit and taken off on the decision), roles **taken
away on submit**, roles **given or taken away on accept**, roles **given or taken away on deny**, and the roles a
role question gives. A role question gives only what the form allows **when the application is decided**: a role that
staff took out of the question since, or a question set to give nothing, is skipped (and noted), also for an
application made before the change, and Sylo checks again that it can manage the role. The waiting role comes off
whenever a pending application ends, also when staff delete it, when `/forget` removes it or when its form was deleted.
If a role change fails, **the decision still stands**, the post shows a warning, and the
dashboard can **retry** the roles. Nothing is applied twice, and a change that failed earlier is replaced by
the decision (a waiting role that could not be given is not given after the application was decided).

To greet an applicant once they are accepted, set the [Welcome](welcome.md#welcome-on-a-role)
module to welcome **when a member gets a role** and pick the role the form gives on accept.

## Messages to the applicant

Four texts, sent by DM: when they **start** (before the first question), when they have **submitted**, when
**accepted** and when **denied**. They can use `{user}`, `{server}`, `{form}` and `{reason}`, all filled in one
pass. Leave one empty to send nothing. A DM that fails is noted on the application.

## The dashboard

- **Forms**: create, edit (with the preview), delete.
- **Applications**: a list filtered by form, status and member, a page for each application (answers, history, source,
  accept or deny with a reason, retry the roles, delete), and the history of one member.
- **Export**: one form, optionally one status, as **CSV or JSON**: the answers only, with the member id,
  status and date (no reviewer, reason or history). Every cell is quoted, and a cell that a spreadsheet would run as a formula (it starts with `=`, `+`, `-`, `@`, a tab or a
  line break, also after spaces or separators) gets a leading `'`. The download
  is for staff only and is written to the audit log (who, which form, how many; never the answers).
- **Panels and settings**: add panels, and publish, republish, empty or delete each one; and the retention.

## Privacy

Answers are personal data. They are never written to the logs.

- **`/forget`** deletes the member's applications **and their posts** (and staff threads and discussion threads). If a post cannot
  be deleted, the answers are erased anyway and only the ids are kept, so the post can be deleted later. Staff
  names on other people's applications are removed. The cooldown after a denial stays until it has run out,
  so `/forget` cannot be used to skip it.
- **`/mydata`** and the dashboard's member data include the member's applications.
- **Retention.** Accepted, denied and withdrawn applications are deleted, with their posts, after a number of
  days you set (default **180**, at least **7**). Pending applications are never deleted by this. A post that cannot be
  deleted costs its application the answers at once (only the ids stay), and Sylo tries again every day.
- Removing the server's data deletes the forms, panels, applications and cooldowns.
- An application keeps the id of its discussion thread (if it has one), so the thread can be closed on the decision
  and deleted with the application. What is written in the thread stays on Discord; Sylo does not store it.

## On Fluxer

There are no slash commands, private replies, modals, buttons or threads (so no staff thread and no discussion
thread with the applicant). Members use `!apply start <form>`;
choices and roles are numbered options of at most 10; the panel, the choice of DM or web, the preview's **Submit** and
**Start over**, and **Accept** and **Deny** are reactions; staff use `!application accept <id> <reason>` for a reason. See
[Fluxer](../fluxer.md).
