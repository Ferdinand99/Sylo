# Self-hosting Sylo

Everything needed to run your own instance: install, configuration, a reverse
proxy, upgrades and rollback, and a troubleshooting table. For what each feature
does, see [`docs/modules/`](modules/README.md).

Sylo is a single Node 22 process — the Discord bot and the web dashboard in one.
No build step. All state is one SQLite file under a mounted data directory by
default — that's the right choice for nearly everyone; see
[docs/postgres.md](postgres.md) if you're running at hosted scale and want
the optional Postgres backend instead.

- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Discord application setup](#discord-application-setup)
- [Running on Fluxer](fluxer.md) (separate page)
- [Dashboard authentication](#dashboard-authentication)
- [Servers your bot is in](#servers-your-bot-is-in)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [Docker](#docker)
- [Unraid](#unraid)
- [Backups](#backups)
- [Upgrades and rollback](#upgrades-and-rollback)
- [SQLite on a network mount](#sqlite-on-a-network-mount)
- [Troubleshooting](#troubleshooting)

---

## Quick start

```bash
git clone https://github.com/Ferdinand99/Sylo.git
cd Sylo
npm install
cp .env.example .env        # fill in DISCORD_TOKEN and DISCORD_CLIENT_ID
npm start
```

Or with Docker:

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f sylo
```

The dashboard is then on `http://<host>:${WEB_PORT:-3000}` and the database
persists in `./data`.

For fast iteration set `DISCORD_DEV_GUILD_IDS` to a test server's id — commands
register to it instantly instead of taking up to ~1 hour globally. `npm run
register` re-syncs commands without a restart.

---

## Environment variables

Only `DISCORD_TOKEN` and `DISCORD_CLIENT_ID` are required, unless you run on
[Fluxer](fluxer.md) only: then `FLUXER_TOKEN` and `FLUXER_CLIENT_ID` replace them.
At least one platform must be configured.

| Variable                  | Default                         | Description |
|---------------------------|---------------------------------|-------------|
| `DISCORD_TOKEN`           | —                               | Bot token (**required**) |
| `DISCORD_CLIENT_ID`       | —                               | Application (client) id (**required**) |
| `DISCORD_DEV_GUILD_IDS`   | —                               | Register commands instantly to one or more servers (comma/space-separated) instead of globally. Old name `DISCORD_GUILD_ID` still works (warns). |
| `DISCORD_SHARD_COUNT`     | `auto`                          | Internal gateway shards for this one process. `auto` follows Discord's recommendation and stays at 1 below ~2,500 servers; pin an integer to override. Multi-process sharding is not supported. |
| `FLUXER_TOKEN`            | —                               | Optional: bot token for [Fluxer](fluxer.md). Setting it runs Sylo on Fluxer too (experimental) |
| `FLUXER_CLIENT_ID`        | —                               | Fluxer application id (**required** with `FLUXER_TOKEN`) |
| `FLUXER_WEB_URL`          | hosted Fluxer                   | Web app origin of a self-hosted Fluxer instance, e.g. `https://chat.example.com` |
| `COMMAND_PREFIX`          | `!`                             | Default chat prefix for commands on Fluxer, which has no slash commands (1–5 characters); each server can set its own in Settings |
| `APPLE_KEY_ID`            | —                               | Optional: App Store Connect API key id for the owner-only [App Store Connect module](modules/apple-connect.md) |
| `APPLE_ISSUER_ID`         | —                               | Issuer id of a team API key (leave unset for an individual key) |
| `APPLE_PRIVATE_KEY`       | —                               | The key's `.p8` file: PEM text, PEM on one line with literal `\n`, or base64 |
| `APPLE_VENDOR_NUMBER`     | —                               | Optional vendor number for a planned daily downloads digest |
| `TRUST_PROXY`             | one private hop with `DASHBOARD_URL` | Which proxies may set `X-Forwarded-For`: `false`, a hop count, or addresses/subnets. See [Behind a reverse proxy](#behind-a-reverse-proxy) |
| `BRIDGE_MAX_LINKS`        | `100`                           | The most bridged channels one server can have, links by hand and links made by a [server mirror](mirror.md) together (1 to 500; Sylo does not start with another value). Each link uses a webhook in each of its two channels |
| `ALLOW_PRIVATE_URLS`      | `false`                         | Let server admins use feed and image URLs on private, loopback or link-local addresses (your own network). Off by default: those URLs are fetched by the server |
| `PUSH_RELAY_URL`          | `https://app.sylobot.com`       | Where this instance sends [Sylo app notifications](mobile-app.md#notifications); empty turns them off |
| `APNS_KEY_ID`             | —                               | Only for the instance that talks to Apple itself (the hosted Sylo): APNs auth key id |
| `APNS_TEAM_ID`            | —                               | The Apple developer team id that owns the key |
| `APNS_PRIVATE_KEY`        | —                               | The APNs key's `.p8` file: PEM text, PEM on one line with literal `\n`, or base64 |
| `APNS_TOPIC`              | `net.opland.sylo`               | The app's bundle id |
| `FLUXER_CLIENT_SECRET`    | —                               | Adds "Log in with Fluxer" to the dashboard |
| `FLUXER_OWNER_IDS`        | —                               | Your Fluxer user id(s); the Fluxer counterpart of `OWNER_IDS` |
| `WEB_PORT`                | `3000`                          | Dashboard HTTP port |
| `DISCORD_CLIENT_SECRET`   | —                               | Set to require "Log in with Discord" on the dashboard |
| `SESSION_SECRET`          | generated, kept in `<data>/session-secret` | Signs the session cookie and the verify/appeal links. Optional: Sylo makes one and keeps it next to the database, so logins survive restarts. Set it only to use your own value; when set, it wins over the file |
| `CSP_REPORT_ONLY`         | `0`                             | `1` reports the dashboard's Content-Security-Policy instead of enforcing it. A way back if a custom setup trips the policy; see [Upgrading to 5.0](#upgrading-to-50) |
| `OWNER_IDS`               | —                               | Your Discord user id(s), comma/space-separated. Gates `/health` to just these accounts when `DISCORD_CLIENT_SECRET` is set — everyone else is blocked, not just non-admins |
| `DEV_LOG_CHANNEL_ID`      | —                               | A channel id Sylo posts its own errors to — a "dev-log", separate from any per-guild logging/modlog channel. Optional: errors and warnings are stored either way, and the [Sylo app](mobile-app.md#health-and-the-dev-log-operators) shows them and can notify operators |
| `DASHBOARD_URL`           | derived                         | Public dashboard URL; needed behind a reverse proxy and for verification-captcha / ban-appeal links |
| `TURNSTILE_SITE_KEY`      | —                               | Cloudflare Turnstile site key — enables the Verification captcha mode |
| `TURNSTILE_SECRET_KEY`    | —                               | Cloudflare Turnstile secret key (pair with the site key) |
| `DASHBOARD_ERROR_DSN`     | —                               | Optional: send the dashboard's browser errors to your own Sentry or [Keen Kestrel](https://github.com/Ferdinand99/Keen-Kestrel), with this DSN. Unset (default): nothing is sent anywhere. If you set it, your privacy policy should say so |
| `DASHBOARD_VISIT_STATS`   | `false`                         | With a Keen Kestrel `DASHBOARD_ERROR_DSN`: also count dashboard page views with its `k.js` (no cookies, no stored IP addresses) |
| `BOT_ERROR_DSN`           | —                               | Optional: send the bot's errors (everything it logs as an error) to your own Sentry or Keen Kestrel. Unset (default): nothing is sent |
| `ERROR_ENVIRONMENT`       | `production`                    | The environment name on the bot's and the dashboard's error reports |
| `ITAD_API_KEY`            | —                               | IsThereAnyDeal key — adds non-Epic stores to the Free games module |
| `INTENT_GUILD_MEMBERS`    | `true`                          | Request the Server Members privileged intent |
| `INTENT_MESSAGE_CONTENT`  | `true`                          | Request the Message Content privileged intent |
| `INTENT_GUILD_PRESENCES`  | `false`                         | Request the Presence privileged intent (switch it on in the Developer Portal first) |
| `GAMETOOLS_API_BASE`      | `https://api.gametools.network` | Stats API base URL |
| `STATS_CACHE_TTL_MINUTES` | `5`                             | How long stats lookups are cached |
| `DATABASE_PATH`           | `./data/sylo.db`                | SQLite file path |
| `DATABASE_URL`            | —                               | Optional: a `postgres://` URL to use Postgres instead of SQLite. Hosted-scale deployments only — see [docs/postgres.md](postgres.md), and use a [role with few rights](postgres.md#least-privilege-database-role), not a superuser. Unset (default) means nothing about the setup below changes. |
| `BACKUP_INTERVAL_HOURS`   | `24`                            | Scheduled DB snapshot interval; `0` disables it (pre-migration + manual still run) |
| `BACKUP_RETENTION`        | `14`                            | How many DB snapshots to keep in `<data>/backups` |
| `BACKUP_DIR`              | `<db dir>/backups`              | Where DB snapshots are written |
| `UPDATE_CHECK`            | `on`                            | The [update notice](#update-notice-and-update-now) for operators: Sylo looks up its newest GitHub release (at most every 6 hours). `off` turns it off and nothing is requested |
| `WISE_WREN_URL`           | —                               | Optional: address of your [Wise Wren](https://github.com/Ferdinand99/Wise-Wren), to update Sylo from the dashboard. Needs the next two as well. `https`, or `http` on your own network |
| `WISE_WREN_TOKEN`         | —                               | A Wise Wren **target token** for Sylo's target (Wise Wren: Settings → Target tokens): it can read and approve only that target. A secret: never shown in the dashboard, never logged |
| `WISE_WREN_TARGET_ID`     | —                               | The id of Sylo's target in Wise Wren (the number in the target page's address) |
| `WISE_WREN_ALLOW_OPEN_MODE` | `false`                       | Only matters when the dashboard has no login (open mode): then **Update now** is refused, because anyone who can reach the dashboard could use it. `true` allows it anyway |
| `LOG_LEVEL`               | `info`                          | `debug` / `info` / `warn` / `error` |
| `LOG_FORMAT`              | `text`                          | `text` or `json` (`LOG_JSON=1` = json) |
| `NODE_ENV`                | `development`                   | Set to `production` in deployment |

### Privileged intents

Server Members and Message Content default **on**, Presence defaults **off**. Several modules need them:

| Intent | Env var | Modules that need it |
|---|---|---|
| Server Members | `INTENT_GUILD_MEMBERS` | logging, roles, verification, welcome, leveling, server-stats, invite-tracker, live-role |
| Message Content | `INTENT_MESSAGE_CONTENT` | logging, autoresponder, counting, automod, starboard; the Quote board's `/quote save <message link>` (its "Save quote" menu works without) |
| Presence | `INTENT_GUILD_PRESENCES` | live-role (with Server Members); the **Online members** counter of server-stats. Processed as it arrives, never stored |

Enable them on the Discord Developer Portal (**Bot → Privileged Gateway
Intents**). If you don't want those modules, set the env var to `false` and Sylo
starts without requesting that intent. Presence is the other way round: turn on
**Presence Intent** in the portal, then set `INTENT_GUILD_PRESENCES=true`. A verified bot (100+ servers) needs
Discord's approval for Message Content.

---

## Discord application setup

1. <https://discord.com/developers/applications> → **New Application**.
2. **Bot** tab → **Reset Token** → copy into `DISCORD_TOKEN`. Enable the
   privileged intents you need (see above).
3. **General Information** → copy **Application ID** into `DISCORD_CLIENT_ID`.
4. **OAuth2 → URL Generator** → scopes `bot` + `applications.commands`. Bot
   permissions:
   - **Send Messages**, **Embed Links** — always
   - **Attach Files** — welcome images, rank cards, leaderboard cards
   - **Kick Members**, **Ban Members**, **Moderate Members**, **Manage Messages** — moderation
   - **Manage Channels** — `/lock`, `/lockdown`, `/slowmode`, temporary voice
   - **Manage Roles** — reaction roles, autoroles, verification, leveling rewards, birthday role
   - **Move Members** — temporary voice channels
   - **Manage Server** — invite tracker (reads the invite list) and the automod
     push to native Discord AutoMod (creates/edits `Sylo:`-named rules)

   Open the generated URL to invite the bot. Tickets need no extra
   permission — just leave the bot able to receive DMs.
5. Drag **Sylo's role above the roles it should manage** in *Server Settings →
   Roles*. The bot can never kick/ban/timeout someone whose highest role sits
   above its own, or edit a role above its own.

---

## Dashboard authentication

> Running on Fluxer too? The login steps for it (client secret, redirect URL,
> `FLUXER_OWNER_IDS`, linking both accounts) are in [fluxer.md](fluxer.md#dashboard-login).

By default the dashboard runs **open** (no login) — only safe on `localhost` or a
trusted LAN. Even in open mode a same-origin check blocks cross-site form posts.

To require a login:

1. Developer Portal → your app → **OAuth2** → copy the **Client Secret** into
   `DISCORD_CLIENT_SECRET`.
2. Same page → **Redirects** → add `<DASHBOARD_URL>/auth/discord/callback`
   (e.g. `http://192.168.1.10:3000/auth/discord/callback`, or the public HTTPS
   URL behind a proxy).
3. Nothing to do for `SESSION_SECRET`: Sylo generates one and keeps it in
   `<data>/session-secret` (back it up with the data folder). Set `SESSION_SECRET`
   yourself only if you want to choose the value.
4. Set `OWNER_IDS` to your own Discord user id — without it, `/health` (status,
   error log, database backup/restore) is reachable by no one, not even you.

With `DISCORD_CLIENT_SECRET` set, every page except the `/health` JSON and the
`/metrics` scrape endpoint requires "Log in with Discord". Per-server pages
require **Manage Server** (or Administrator / owner) in that server, or one of the
roles set under *Dashboard access* on that server's *Settings* page: **Edit**
(the bot-master roles: everything), **Inbox** (tickets, ban appeals, applications
and suggestions, and reading the rest) or **View** (the pages and settings, read
only, without what the inboxes contain). A person with Inbox access gets a focused
dashboard: the server opens on the first inbox that is switched on, and the sidebar lists only the moderation
tools (the inboxes that are switched on: Tickets, Appeals, Applications,
Suggestions; and the Moderation hub and Member data); a "Show everything" switch at the top of the sidebar brings back the full, still
locked, navigation and is remembered in that browser. View and Edit see the full
dashboard. Only the owner or someone with Manage
Server can change the Edit roles; anyone with Edit can change the Inbox and View
roles and save the rest of that page. With `INTENT_GUILD_MEMBERS=false` Sylo
fetches a member from Discord before their role decides access (on every change,
and at most once a minute for reading), because the bot is not told when roles
change.

`/health` (JSON) and `/metrics` stay unauthenticated so a monitor or Prometheus
can reach them — keep them on your LAN, or restrict them at the reverse proxy if
the dashboard is public.

For an uptime monitor, check `$.status` is `ok` and `$.errorsLastHour` is `0` in the
`/health` JSON. `errorCount` counts every error since the last restart, so one old
error would keep such a monitor down. App Store Connect server errors on Apple's side
are retried once and logged as warnings, not errors.

Point Prometheus at `<host>:<WEB_PORT>/metrics` and import
`docs/grafana-dashboard.json` for a ready-made overview (gateway health, guild
count, HTTP and command rates, DB size, module adoption).

### Off-site backups

Every local snapshot can also be shipped, gzipped, to a remote target — set any
of `BACKUP_WEBDAV_URL` (+ `BACKUP_WEBDAV_USER` / `BACKUP_WEBDAV_PASS`, e.g. a
Nextcloud folder) or `BACKUP_WEBHOOK_URL` (a Discord webhook; attachments over
~8 MiB are skipped). Uploads are best-effort and logged; they never hold up the
local backup. The Health page shows which targets are active.

An off-site copy is the whole database (webhook secrets, ticket text, push
tokens). Set `BACKUP_ENCRYPTION_KEY` to a long passphrase and each copy leaves
encrypted (AES-256-GCM, `<name>.db.gz.enc`). Keep the passphrase somewhere other
than the server: without it the copies cannot be read. To restore one, decrypt it
first, then restore the `.db` file as usual:

```bash
BACKUP_ENCRYPTION_KEY='your passphrase' node scripts/decrypt-backup.js sylo-2026-10-17.db.gz.enc
```

With `BACKUP_WEBDAV_USER` set, `BACKUP_WEBDAV_URL` must be `https://` (or an
address on your own network, such as a container name or a `192.168.x.x`
address): Basic auth over plain http sends the password in clear text.

---

## Web tickets

[Web tickets](modules/tickets.md#web-tickets) (a member chats with staff on a page, from a link in a
channel) need a few things from the instance. The Tickets settings page checks each one and says what is
missing; web tickets cannot be switched on until it is there.

- **`DASHBOARD_URL`.** The link in a panel, and in the DM that tells a member about a reply, is
  `<DASHBOARD_URL>/support/<code>`. Without `DASHBOARD_URL` that link cannot be made: the page refuses
  to switch web tickets on or to publish a panel, and a DM to the bot (with DM tickets off) cannot be
  answered with a link. Set it to the public address of the dashboard, as for the login redirects.
- **Dashboard sign-in** (not open mode). Members sign in to chat, so an instance without a login has no
  members to know; the page is not available there. A **Fluxer** server also needs `FLUXER_CLIENT_SECRET` (the
  Fluxer sign-in), a Discord server needs the Discord one.
- **Where the pictures live.** Pictures sent in tickets are files in `ticket-files/`, **inside the data
  folder** (the folder of `DATABASE_PATH`, `/app/data` in the image), also when the database is PostgreSQL.
  **The data folder must be a mounted volume** (the `./data:/app/data` of `docker-compose.yml`): without
  one the pictures are lost whenever the container is replaced, and the settings page warns when it sees
  that. Mount it **before** Sylo starts (with an encrypted volume: unlock it first), or pictures written
  in the meantime go to the folder underneath the mount and are hidden once it is mounted.
- **Pictures are not in the database backup** (the snapshots, the `pg_dump`, the off-site copies and the
  config export): back up `ticket-files/` with the rest of the data folder. After a restore from a
  backup that has no pictures, a ticket's picture place says "Image no longer available"; nothing else is
  lost. A daily clean-up removes picture files that no database record knows about, so a restore of an
  older database also tidies the folder.
- **One process.** The live updates (the connections that tell a page "something changed") and the
  limits on messages, new tickets and pictures are kept **in the memory of the one Sylo process**: that is how
  Sylo runs (one process per database). With a second process on the same database (for example behind a
  load balancer) a page connected to one would not hear changes made through the other (it falls back to
  asking every 6 seconds), and each process counts the limits on its own. A restart closes the
  connections, and the pages connect again by themselves.
- **Limits in memory.** At most 1000 live connections in all, 5 per account (2 for member pages and 3 for the
  staff inbox: an older tab of the same person is told to ask by itself instead), 2 picture uploads being read
  at once (the rest are told to try again), and 3 new tickets an hour, 20 messages a minute and 10 pictures per 10
  minutes for each member and server.

---

## Servers your bot is in

The operators (the accounts in `OWNER_IDS` / `FLUXER_OWNER_IDS`) have a **Servers** page in the
dashboard. It needs a [dashboard login](#dashboard-authentication): without one there is no telling who
is asking, so the page is switched off.

- **What it shows.** Each server the bot is in, on Discord and Fluxer: name, icon, platform, id, member
  count, when the bot was added, and whether you manage it yourself. It never shows messages, member
  lists, settings, or who owns the server or added the bot.
- **Leave.** You type the server's exact name, and the bot leaves. Everything Sylo stored for that server
  is deleted, and that cannot be undone (an older database backup still holds it).
- **Block this server** (a checkbox, off by default). If the bot is added to a blocked server again, it
  leaves right away and stores nothing. Sylo keeps the server's id and name, who made the block and when,
  until you unblock it on the same page, which is the only place blocks are made and removed.
- **What is still recorded.** The operators' audit log keeps the name and id of a server that was left,
  blocked or unblocked (its newest 500 entries).
- **Restoring a backup.** Restoring an older SQLite backup also restores the blocks of that time. On
  Postgres, restoring a backup from before 5.5 leaves the current blocks in place.

To stop others from adding your bot at all, open your application in the Discord Developer Portal, set
**Installation → Install Link** to **None**, and then turn **Bot → Public Bot** off.

---

## Behind a reverse proxy

Set `DASHBOARD_URL` to the public URL and proxy to `127.0.0.1:${WEB_PORT}`. Sylo
then trusts one proxy hop (`X-Forwarded-*`), which it needs for correct client
IPs (rate limiting) and OAuth redirects. Make sure the OAuth **redirect** in the
Developer Portal matches `<DASHBOARD_URL>/auth/discord/callback`.

Exactly one hop: with two proxies in a row (for example Cloudflare in front of
nginx), every request looks like it comes from the inner proxy, so all clients
share one rate-limit bucket. Put only one HTTP proxy in front of Sylo.

The proxy must connect from this machine or the local network (a loopback or
private address, such as another container). `X-Forwarded-For` from any other
address is ignored, so a client that reaches Sylo's port directly cannot choose
its own IP. For another setup, set `TRUST_PROXY`: `false`, a hop count, or the
proxy's addresses or subnets (comma-separated, as Express takes them).

### Set `TRUST_PROXY` explicitly

The default (one hop, from a private or loopback peer) is a convenience, and it
has a limit you should know about. A "private peer" includes the Docker bridge.
If you publish Sylo's port straight from Docker (`-p 3000:3000`) with no reverse
proxy in front, every outside client reaches Sylo from the bridge gateway (an
`172.x` address), which counts as a trusted proxy. Any client can then send its
own `X-Forwarded-For` header and pick the address Sylo rate limits it under, so
the per-client limits on sign-in, OAuth, the mobile app token exchange and the
push relay can be walked around. Nothing else about authentication changes: a
session or app token is still needed for the dashboard.

Sylo logs a warning at startup when it runs with this default and a public
`https` `DASHBOARD_URL`. To close the gap, do one of these:

- Set `TRUST_PROXY` to your proxy's address or subnet, for example
  `TRUST_PROXY=172.18.0.5` or `TRUST_PROXY=loopback`, so only that peer is
  believed. A hop count (`TRUST_PROXY=1`) is also explicit, but it trusts whatever
  connects, so it only fits when Sylo is reachable through the proxy alone.
- Publish the port on the loopback address only when the proxy runs on the same
  host: `ports: ["127.0.0.1:3000:3000"]` in `docker-compose.yml`.
- With no proxy at all, set `TRUST_PROXY=false`. Sylo then uses the connection's
  own address and ignores `X-Forwarded-For`.

The shipped default is not changed, because installs with a reverse proxy in a
neighbouring container rely on it.

Without a login (open mode), the dashboard only answers on local names and
addresses (`localhost`, an IP address, a name without dots, `.local`, `.lan`,
`.home.arpa`, `.internal`) and on the host in `DASHBOARD_URL`. That blocks other
websites from reaching it through DNS rebinding.

**Caddy**

```caddy
sylo.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

**nginx**

```nginx
server {
    listen 443 ssl;
    server_name sylo.example.com;
    # ssl_certificate ... ;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```env
DASHBOARD_URL=https://sylo.example.com
```

---

## Docker

The bundled `docker-compose.yml` builds from source, mounts `./data`, and sets a
restart policy (needed so a dashboard **Restore** can restart the container).

```bash
cp .env.example .env
docker compose up -d --build
```

### Prebuilt images

CI publishes multi-arch (`linux/amd64` + `linux/arm64`) images to two registries:

| Tag | Registry | What it is |
| --- | --- | --- |
| `iwgamin/sylo:latest`, `:X.Y.Z`, `:X.Y` | [Docker Hub](https://hub.docker.com/r/iwgamin/sylo) · [GHCR](https://github.com/Ferdinand99/Sylo/pkgs/container/sylo) | Stable releases. What the Unraid template pulls. |
| `ghcr.io/ferdinand99/sylo:main`, `:sha-<short>` | GHCR only | Rolling build of `main` — every push. |

```bash
docker run -d --name sylo -p 3000:3000 --env-file .env \
  -v "$PWD/data:/app/data" --restart unless-stopped iwgamin/sylo:latest
```

If `better-sqlite3` ever fails to build on Alpine for your platform, change the
two `FROM node:22-alpine` lines in the `Dockerfile` to `node:22-slim`.

---

## Unraid

Sylo is in the Unraid **Community Applications** store — search "Sylo". The
template's source of truth is
[Ferdinand99/unraid-templates](https://github.com/Ferdinand99/unraid-templates)
(`templates/sylo.xml`) — edits there propagate to existing installs
automatically via `<TemplateURL>`, so no re-submission is needed for config
changes. If Community Applications hasn't picked up that repository yet, add
`https://github.com/Ferdinand99/unraid-templates` under Docker → Template
repositories to install the current template directly.

Manual container setup (Docker tab → Add Container):

| Field | Value |
|---|---|
| Repository | `docker.io/iwgamin/sylo:latest` |
| Network | `bridge` |
| Port | Container `3000` → Host `3000` |
| Path | Container `/app/data` → a real local path (see the caveat below) |
| Variable | `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `NODE_ENV=production` |

The image starts as root only long enough to fix ownership of the data
directory, then runs as an unprivileged user (`sylo`, uid 100). A fresh
root-owned folder works out of the box. If you still see `SQLITE_CANTOPEN`, run
once: `chown -R 100:101 <data path>`.

---

## SQLite on a network mount

**Put the data directory on a real local disk**, not a network share.
`better-sqlite3` uses WAL mode, which needs working file locks and `mmap`. SMB,
NFS, Unraid's `/mnt/user` (shfs / FUSE) and some Docker-Desktop bind mounts don't
provide them reliably, and you get `SQLITE_IOERR`, `database is locked`, or
silent corruption.

- **Unraid:** use a cache-pool path such as `/mnt/cache/appdata/sylo`, or a
  disk-share path like `/mnt/disk1/appdata/sylo` — not `/mnt/user/...`.
- **NAS / remote:** run Sylo on the box that owns the disk, or use a local
  volume.

---

## Backups

All state is one SQLite file (`data/sylo.db` + `-wal` / `-shm` sidecars) —
this section assumes that default setup. Running with `DATABASE_URL` set
instead? See [docs/postgres.md](postgres.md#backups-and-restore-on-postgres)
— the same buttons and flow, `pg_dump`/`pg_restore` under the hood.

**Automatic snapshots** are written to `data/backups/`: one before any schema
migration, one shortly after start, and one every `BACKUP_INTERVAL_HOURS`
(default 24), keeping the newest `BACKUP_RETENTION` (default 14). Set
`BACKUP_INTERVAL_HOURS=0` to keep only the pre-migration and manual ones.

**From the dashboard Health page** you can create a snapshot now, import a `.db`
from another machine (validated: SQLite header, `integrity_check`, schema no
newer than this build), download any snapshot, and **Restore** — which takes a
`prerestore` snapshot, swaps the file, and exits so the container restarts on the
restored data (needs a restart policy).

**Manual restore:** stop the container, copy a snapshot over `data/sylo.db`
(delete the `-wal` / `-shm` sidecars first), start again. Migrations only ever
move the schema forward; Sylo runs a `quick_check` on boot and logs corruption.

Per-server module config can also be exported as JSON from **General → Backup**.

**Ticket pictures are not in the database.** Pictures sent in [web tickets](modules/tickets.md#web-tickets) are
files in `ticket-files/` in the data folder, and neither a snapshot, a `pg_dump` nor an off-site copy holds them:
back that folder up with the rest of the data folder (see [Web tickets](#web-tickets)).

---

## Upgrades and rollback

**Upgrade (prebuilt image):**

```bash
docker compose pull        # or: docker pull iwgamin/sylo:latest
docker compose up -d
```

**Upgrade (from source):**

```bash
git pull
npm install
npm run build:v2   # the dashboard (web-v2/dist); without it /v2 shows only a short note
# restart the process / container
```

On start, Sylo applies any new schema migrations inside a transaction, taking a
`sylo-premigrate-vN-*.db` snapshot first.

**Rollback:** pull the previous image tag (`iwgamin/sylo:3.4.1`), or `git
checkout` the previous tag, then restore the matching `sylo-premigrate-*` (or a
dated) snapshot from `data/backups/` over `data/sylo.db`. A newer database can't
be opened by an older build — the schema check refuses it — so always roll the
database back together with the code.

### Update notice and "Update now"

The people who run the instance (the operators, `OWNER_IDS` / `FLUXER_OWNER_IDS`) see a small
**Update available** note in the dashboard's top bar when a newer Sylo release is out. It opens the
**Updates** section of the Health page: the new version, its release notes, and the command to copy,
`docker compose pull && docker compose up -d`. Server admins who are not operators see none of this,
and the Sylo app shows the same to operators (see [mobile-app.md](mobile-app.md#update-notice-operators)).

- **How it checks.** Sylo asks `api.github.com` for its latest release, anonymously, when an operator
  opens the dashboard, and keeps the answer for 6 hours. Nothing about your instance is sent (GitHub sees your server's address, as for any request). A failed
  check is quiet (one log line) and never delays startup. To turn it off completely, set
  `UPDATE_CHECK=off`; Sylo then makes no request, and the Health page says the check is off.
- **Updating without the command line.** Sylo itself never gets access to the Docker socket (that would
  be root on the host). If you run [Wise Wren](https://github.com/Ferdinand99/Wise-Wren), it can do the
  update, and the dashboard gets an **Update now** button:

  1. In Wise Wren, make sure Sylo shows up as a target and that the agent's `[updates]` allow list
     includes it.
  2. In Wise Wren, make a **target token** (Settings → Target tokens) for that target. It can read and
     approve that one target and nothing else, so a leaked token cannot update anything else. Use the
     token's `ww_…` value below.
  3. Set `WISE_WREN_URL`, `WISE_WREN_TOKEN` and `WISE_WREN_TARGET_ID` (all three) and restart Sylo.

  Sylo then shows what Wise Wren sees for the target. **Update now** (operators only, after a
  confirmation) approves that exact version in Wise Wren, which stops Sylo, takes a snapshot, starts the
  new version and rolls back if it does not come up healthy. The Health page follows the run and
  reconnects by itself when Sylo restarts. Sylo remembers the run it approved (in its database), so
  **Update now** stays off while that run is going, also after the restart. If Wise Wren refuses (the
  version changed, a run is already going, the target only notifies), you see Wise Wren's own words.
  The token stays on the server: it is never sent to the browser or the app, and never logged. Sylo only
  calls three Wise Wren routes, all for the one target: `GET /api/v1/targets/<id>`,
  `POST /api/v1/targets/<id>/approve` and `GET /api/v1/runs/<id>`. Without these settings only the notice
  and the command are shown.
- **Open mode.** When the dashboard has no login (no `DISCORD_CLIENT_SECRET` or `FLUXER_CLIENT_SECRET`),
  everyone who can reach it counts as an operator. **Update now** is refused there (the notice, the
  command and what Wise Wren sees are still shown, and Sylo logs a warning at start), because it spends
  Sylo's Wise Wren token on behalf of whoever sent the request. Set up a login, or set
  `WISE_WREN_ALLOW_OPEN_MODE=true` if you accept that on a network you trust.

### Upgrading to 5.4

- **Tickets: the upgrade is one way.** Web tickets let a member have a DM ticket and web tickets open at the same
  time, and the database changes to allow that. After 5.4 has run, going back to 5.3 on the same database fails
  as soon as a member has a DM ticket and a web ticket open (5.3 expects one open ticket per member; on
  PostgreSQL it will not start, on SQLite it would send DMs into web tickets). **To go back, restore the
  database backup from before the upgrade.** On SQLite, Sylo takes a `sylo-premigrate-vN-*` snapshot before
  it migrates. That snapshot is SQLite only: **on PostgreSQL, make your own `pg_dump` before you upgrade**, since
  Sylo takes no backup there. Pictures sent in web tickets stay in `ticket-files/` and are not part of either
  backup.
- **New: web tickets, off by default.** Nothing changes until an admin switches them on under **Tickets**. See
  [Web tickets](#web-tickets): they need `DASHBOARD_URL`, a dashboard sign-in, and the data folder as a mounted volume.
- **New: the Presence intent, off by default.** The new Live role module and the **Online
  members** server statistic need it. An upgrade changes nothing until you turn it on: switch on
  **Presence Intent** on the Discord Developer Portal (**Bot → Privileged Gateway Intents**), then
  set `INTENT_GUILD_PRESENCES=true` and restart. Set the flag only after the portal toggle, or
  Discord refuses the login with "Used disallowed intents". A verified bot (100+ servers) needs
  Discord's approval for it. Until then the dashboard shows the Live role as blocked and says why
  an "Online members" channel is not updated.
- **No database steps.** The new table for live role opt-outs is created on start, with the
  usual pre-migration snapshot.

### Upgrading to 5.0

Sylo 5.0 removes the classic dashboard. There are no database steps: just upgrade as
described above.

- **The classic dashboard is gone.** The React dashboard (V2) is the only one. The `/?classic=1`
  switch, the "Back to classic dashboard" link and the old server-rendered pages no longer exist.
  The public pages (login, verify, appeal, leaderboard, quotes) look like the dashboard now.
- **Reminders keep their pings.** A server that already has reminders keeps pinging `@everyone`, `@here` and roles as before; new servers start with pings off and the owner or Manage Server can change it on the Reminders page.
- **Old bookmarks and Discord links still work.** Old addresses such as `/guilds/<id>/…`,
  `/account`, `/settings`, `/stats` and `/commands` redirect to the matching page in the dashboard.
- **From source, run `npm run build:v2`** after `npm install`. The Docker image already contains the
  build. Without it `/v2` shows only a short plain-text note.
- **The session secret now lives in a file.** If `SESSION_SECRET` is not set, Sylo creates
  `<data>/session-secret` on first start (next to the database, for example `data/session-secret`)
  and keeps using it, so logins survive restarts. Back it up with the data folder; if it is lost,
  everyone just has to log in again. A `SESSION_SECRET` in the environment still wins over the file.
  **The `data/` folder must be a volume** (a Docker volume or bind mount, for example
  `./data:/app/data`), also when you use Postgres: if it lives only inside the container, the secret
  is lost whenever the container is replaced and everyone is logged out. On Linux, Sylo logs a
  warning at start-up when it can see that a Postgres install keeps the secret in a folder that is not
  a mounted volume; setting `SESSION_SECRET` is the other way out.
- **A strict Content-Security-Policy and HSTS are on.** The dashboard now sends an enforcing
  `Content-Security-Policy` (scripts, styles and connections from Sylo itself, plus the error-reporting
  host and Cloudflare Turnstile where you configured them), and `Strict-Transport-Security` when
  `DASHBOARD_URL` is https. Normally you notice nothing. If a custom setup breaks (for example a proxy
  that injects its own scripts into the page), set
  `CSP_REPORT_ONLY=1` and restart: the browser then only logs violations to its console instead of
  blocking them. Use it to find what is being blocked, not as a permanent setting; the policy is
  there to protect the logged-in admin session.
- **YouTube alerts use push when Sylo has a public address.** With `DASHBOARD_URL` set to a public
  `https` address (not an IP address, `localhost` or a LAN name), Sylo subscribes to YouTube's WebSub
  hub and announces new videos within seconds. YouTube must be able to reach
  `<DASHBOARD_URL>/webhooks/youtube/<channel id>`, so the reverse proxy has to forward it and keep the
  `Host` header. Otherwise Sylo polls every few minutes, as before. Nothing to configure either way.
  Sylo only accepts the hub's verification request for a subscription it asked for itself in the last
  10 minutes, and never keeps a lease longer than the 5 days it asked for.
- **Five command names are now built in: `suggest`, `suggestion`, `quote`, `event` and
  `temprole`.** A built-in command always wins over a custom command of the same name. If a server
  made a custom command with one of these names in 4.10, Sylo no longer registers it after the
  upgrade, logs a warning (one per server and command), and the Custom commands page marks it
  "Rename needed". Rename the command there and it works again. This is checked against the commands
  Sylo actually has, so it also covers any built-in added later.
- **No database steps.** Migrations run on start as always, with the usual pre-migration snapshot.

### Upgrading to 4.10

- **The new dashboard is the default** for everyone, open mode included. `/` opens `/v2`, and old
  dashboard addresses (`/guilds/<id>/…`, `/account`, `/settings`, `/health` in a browser, `/stats`,
  `/commands`) open the matching page there. Bookmarks and links Sylo posted in Discord keep working.
- **The classic dashboard is retiring.** Opening `/?classic=1` (the home page, not another address)
  keeps a browser on it until `/v2` is opened again; with a login the choice is kept in the session
  cookie, without one in a small cookie of its own. It is removed in Sylo 5.0.
- **The command list and the roadmap are public** at `/v2/commands` and `/v2/roadmap`; voting and
  suggesting still need a login.
- **Monitoring is unchanged:** `GET /health` still answers JSON to monitors and the container health check.
- **From source:** run `npm run build:v2` after `npm install`; the Docker image already contains the build.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Used disallowed intents` on start | A privileged intent is requested but not enabled in the Developer Portal. Enable it in the portal, or set `INTENT_GUILD_MEMBERS=false` / `INTENT_MESSAGE_CONTENT=false` / `INTENT_GUILD_PRESENCES=false` (the default). |
| Slash commands don't appear | Global registration takes up to ~1 hour. Set `DISCORD_DEV_GUILD_IDS` for instant per-server registration, or wait. `npm run register` re-syncs. |
| "Log in with Discord" loops / `redirect_uri` mismatch | The Developer Portal **Redirect** must exactly equal `<DASHBOARD_URL>/auth/discord/callback`, scheme and port included. |
| `SQLITE_CANTOPEN` | The data directory isn't writable by uid 100. `chown -R 100:101 <data path>`. |
| `SQLITE_IOERR`, `database is locked`, corruption | The database is on a network share. Move it to a local disk — see [SQLite on a network mount](#sqlite-on-a-network-mount). |
| `better-sqlite3` fails to build | Switch the `Dockerfile` base images to `node:22-slim`, or install `python3 make g++` for a from-source build. |
| Moderation says it can't act on a member | Sylo's highest role must sit above the target's, and it needs the relevant permission (Ban/Kick/Moderate Members). |
| Welcome image / rank card missing | The bot lacks **Attach Files** in that channel, or `@napi-rs/canvas` didn't load on this platform (a warning is logged; the text message still sends). |
| Dashboard shows "open mode — no auth" | `DISCORD_CLIENT_SECRET` isn't set. That's expected for LAN use; set it to require a login. |
