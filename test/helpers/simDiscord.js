// A simulated Discord for end-to-end tests. It does not replace the fake servers of the other helpers
// (liveWorld.js, fakeApps.js, oauthApp.js ...); it puts a gateway and a recorder around them:
//
//   - The gateway: the fake client becomes an event emitter and Sylo's REAL wiring is attached to it, the same
//     `loadEvents` (src/bot/index.js) the bot runs at start: the module listeners (moduleEvents.js), the single
//     interaction listener, the DM listener and the rest, together with the real slash commands (`loadCommands`).
//     `sim.emit(Events.PresenceUpdate, old, new)` is a gateway event; `sim.slash()` and `sim.press()` are people
//     using a command or a button; `sim.dmMessage()` is somebody writing to the bot.
//   - The recorder: every call the bot makes to the platform is written, in order, to `sim.rest`
//     ({ op: 'role.add' | 'role.remove' | 'message.send' | 'dm.send' | 'thread.create' | 'thread.member.add' ... }).
//     Worlds that already record (liveWorld's `rest` option) write into the same list; `sim.watchGuild()` wraps the
//     methods of any other fake server (channels, members, threads) so the same list holds their calls.
//
// Import after the test's database helper (simDb.js / tmpDb.js).
import { EventEmitter } from 'node:events';
import { after, before } from 'node:test';
import { ChannelType, Collection, Events, MessageFlags } from 'discord.js';
import { loadEvents } from '../../src/bot/index.js';
import { loadCommands } from '../../src/bot/loadCommands.js';
import { runtime } from '../../src/runtime.js';
import { fakeChannel } from './fakeIntro.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Plain text of what the bot sent: the content, embeds (title, description, fields) and button labels. */
export function textOf(payload) {
  if (typeof payload === 'string') return payload;
  const parts = [payload?.content ?? ''];
  for (const embed of payload?.embeds ?? []) {
    const e = embed?.toJSON ? embed.toJSON() : embed;
    parts.push(e?.title ?? '', e?.description ?? '');
    for (const f of e?.fields ?? []) parts.push(f.name ?? '', f.value ?? '');
  }
  for (const row of payload?.components ?? []) {
    const r = row?.toJSON ? row.toJSON() : row;
    for (const c of r?.components ?? []) parts.push(c.label ?? '');
  }
  return parts.filter(Boolean).join('\n');
}

/** The buttons and menus of a payload as plain objects (their `custom_id`, `label`, `emoji`, `style` ...). */
export function componentsOf(payload) {
  return (payload?.components ?? []).flatMap((row) => {
    const r = row?.toJSON ? row.toJSON() : row;
    return r?.components ?? [];
  });
}

/** Options of a slash command as discord.js hands them to a command. */
function slashOptions({ sub = null, group = null, options = {} }) {
  const val = (name) => (name in options ? options[name] : null);
  return {
    getSubcommand: (required = true) => {
      if (!sub && required) throw new Error('No subcommand');
      return sub;
    },
    getSubcommandGroup: () => group,
    getString: val,
    getInteger: val,
    getNumber: val,
    getBoolean: val,
    getUser: val,
    getMember: val,
    getRole: val,
    getChannel: val,
    getAttachment: val,
    getFocused: () => '',
    get: (name) => (name in options ? { name, value: options[name] } : null),
  };
}

export class SimDiscord {
  /** @param {object} client  the world's fake client (liveWorld().client, fakeAppsGuild().client ...) */
  constructor(client, { rest = [] } = {}) {
    this.client = client;
    /** Every call the bot made to the platform, in order. */
    this.rest = rest;
    /** What the bot answered to interactions: { id, kind: 'reply' | 'editReply' | 'followUp' | 'update' | 'defer', payload }. */
    this.replies = [];
    /** Every gateway event that was emitted: [name, ...args]. */
    this.events = [];
    this._inflight = new Set();
    this._activity = 0;
    this._interactionSeq = 0;
    this._messageSeq = 0;
    this._booted = false;
  }

  /**
   * Attach the real event listeners and commands to the client. Call it once per client; `loadEvents` is what the
   * bot itself runs at start. A new SimDiscord on a new client is a restart of the bot.
   */
  async boot() {
    if (this._booted) return this;
    const emitter = new EventEmitter();
    emitter.setMaxListeners(0);
    const track =
      (fn) =>
      (...args) => {
        this._activity += 1;
        const result = fn(...args);
        if (result && typeof result.then === 'function') {
          const p = result.finally(() => this._inflight.delete(p));
          this._inflight.add(p);
        }
        return result;
      };
    const client = this.client;
    client.on = (name, fn) => emitter.on(name, track(fn));
    client.once = (name, fn) => emitter.once(name, track(fn));
    client.off = (name, fn) => emitter.off(name, fn);
    client.emit = (name, ...args) => emitter.emit(name, ...args);
    client.commands = await loadCommands();
    client.contextMenus = new Collection();
    client.isReady ??= () => true;
    await loadEvents(client);
    this._booted = true;
    return this;
  }

  /**
   * Wait until what the emitted event started has finished: listeners that returned a promise are awaited, then it
   * waits for a quiet moment (no new call to the platform, no new event) so work that nobody awaits (a handler that
   * only reads the database, a queued pass) is done too. `quiet` is how long nothing must happen.
   */
  async settle({ quiet = 40 } = {}) {
    let last = -1;
    for (let i = 0; i < 200; i += 1) {
      while (this._inflight.size) await Promise.allSettled([...this._inflight]);
      await sleep(quiet);
      const now = this._activity + this.rest.length + this.replies.length;
      if (now === last && this._inflight.size === 0) return;
      last = now;
    }
    throw new Error('the simulated bot never went quiet');
  }

  /**
   * Wait until `ready()` is true (polled with real timers, so it works while the clock is faked). For work that
   * nothing awaits, like a scheduled tick: wait for its effect instead of a quiet moment.
   */
  async waitFor(ready, { what = 'the bot to do it', timeout = 10_000 } = {}) {
    for (let waited = 0; waited < timeout; waited += 20) {
      if (ready()) return;
      await sleep(20);
    }
    if (!ready()) throw new Error(`gave up waiting for ${what}`);
  }

  /** Emit a gateway event and wait until the bot is done with it. */
  async emit(name, ...args) {
    this.events.push([name, ...args]);
    this._activity += 1;
    this.client.emit(name, ...args);
    await this.settle();
  }

  /**
   * A presence update as the gateway sends it: the member's presence in the cache changes (`world.setPresence`),
   * and the listener gets the old and the new one.
   * @param {object} world  a liveWorld()
   */
  async presence(world, member, { activities = [], status = 'online' } = {}) {
    const old = world.guild.presences.cache.get(member.id) ?? null;
    const next = world.setPresence(member, { activities, status });
    await this.emit(Events.PresenceUpdate, old, next);
    return next;
  }

  // -- calls to the platform -------------------------------------------------------------------------------------

  /** Write a call to `rest`. */
  record(op, data = {}) {
    this.rest.push({ op, ...data });
  }

  /** The recorded calls, optionally only these operations. */
  calls(...ops) {
    return ops.length ? this.rest.filter((r) => ops.includes(r.op)) : [...this.rest];
  }

  /** Forget what was recorded so far (a new step of a scenario). */
  clear() {
    this.rest.length = 0;
    this.replies.length = 0;
  }

  /** Wrap `obj[name]` so every call is written to `rest` (`describe` turns the arguments into the record). */
  tap(obj, name, op, describe = (...args) => ({ args })) {
    const original = obj?.[name];
    if (typeof original !== 'function' || original._simTapped) return;
    const wrapped = (...args) => {
      this.record(op, describe(...args));
      return original.apply(obj, args);
    };
    wrapped._simTapped = true;
    obj[name] = wrapped;
  }

  /** Record what a user is sent in a DM. */
  watchUser(user) {
    this.tap(user, 'send', 'dm.send', (payload) => ({ userId: user.id, payload }));
    return user;
  }

  /** Record a thread's calls (it is made by `channel.threads.create`, see watchChannel). */
  watchThread(thread) {
    this.tap(thread, 'send', 'thread.send', (payload) => ({ threadId: thread.id, payload }));
    this.tap(thread, 'edit', 'thread.edit', (patch) => ({ threadId: thread.id, patch }));
    this.tap(thread, 'setArchived', 'thread.archive', (value) => ({ threadId: thread.id, value }));
    this.tap(thread, 'delete', 'thread.delete', () => ({ threadId: thread.id }));
    if (thread.members) {
      this.tap(thread.members, 'add', 'thread.member.add', (userId) => ({ threadId: thread.id, userId }));
      this.tap(thread.members, 'remove', 'thread.member.remove', (userId) => ({
        threadId: thread.id,
        userId,
      }));
    }
    return thread;
  }

  /** Record a channel's posts, message edits and deletes, and the threads it opens. */
  watchChannel(channel) {
    this.tap(channel, 'send', 'message.send', (payload) => ({ channelId: channel.id, payload }));
    this.tap(channel, 'setName', 'channel.rename', (to) => ({
      channelId: channel.id,
      from: channel.name,
      to,
    }));
    if (channel.messages) {
      this.tap(channel.messages, 'edit', 'message.edit', (id, payload) => ({
        channelId: channel.id,
        id,
        payload,
      }));
      this.tap(channel.messages, 'delete', 'message.delete', (id) => ({ channelId: channel.id, id }));
    }
    if (channel.threads?.create && !channel.threads.create._simTapped) {
      const create = channel.threads.create.bind(channel.threads);
      const wrapped = async (opts) => {
        this.record('thread.create', { channelId: channel.id, opts });
        const thread = await create(opts);
        this.watchThread(thread);
        return thread;
      };
      wrapped._simTapped = true;
      channel.threads.create = wrapped;
    }
    return channel;
  }

  /** Record a member's role changes and DMs. */
  watchMember(member) {
    if (member.roles) {
      this.tap(member.roles, 'add', 'role.add', (role, reason) => ({
        userId: member.id,
        roleId: role?.id ?? role,
        reason,
      }));
      this.tap(member.roles, 'remove', 'role.remove', (role, reason) => ({
        userId: member.id,
        roleId: role?.id ?? role,
        reason,
      }));
    }
    if (member.user) this.watchUser(member.user);
    return member;
  }

  /** Record everything in a fake server's caches (call it again after adding channels or members). */
  watchGuild(guild) {
    for (const channel of guild.channels?.cache?.values?.() ?? []) this.watchChannel(channel);
    for (const member of guild.members?.cache?.values?.() ?? []) this.watchMember(member);
    return guild;
  }

  /**
   * A text channel that behaves like Discord's for what the bot does there: it keeps its messages (edit, delete,
   * fetch, pin), a message can start a thread (`message.startThread`), the channel can open private threads
   * (`channel.threads.create`), and a thread keeps who is in it. `channel.deny` lists the permissions the
   * members lack there (Sylo has all of them); every call is recorded.
   * @returns {object} the channel, also put in `guild.channels.cache`
   */
  addTextChannel(guild, id, name, { deny = [] } = {}) {
    const channel = fakeChannel(id, name);
    channel.type = ChannelType.GuildText;
    channel.guild = guild;
    channel.deny = [...deny];
    channel.permissionsFor = (who) => ({
      has: (perm) => who === guild.members?.me || !channel.deny.includes(perm),
    });
    const send = channel.send;
    channel.send = async (payload) => {
      const message = await send(payload);
      message.startThread = async (opts) => {
        const thread = this._thread(guild, channel, opts);
        this.record('thread.create', { channelId: channel.id, opts, from: 'message', threadId: thread.id });
        return thread;
      };
      return message;
    };
    channel.threads = {
      made: [],
      create: async (opts) => {
        if (channel.createFails) throw channel.createFails;
        const thread = this._thread(guild, channel, opts);
        return thread;
      },
    };
    guild.channels.cache.set(id, channel);
    this.watchChannel(channel);
    return channel;
  }

  /** A thread: who is in it, its messages, locked and archived. */
  _thread(guild, parent, opts) {
    this._threadSeq = (this._threadSeq ?? 0) + 1;
    const thread = {
      id: `2${String(parent.id).slice(1, 9)}${String(this._threadSeq).padStart(9, '0')}`,
      name: opts?.name,
      opts,
      parentId: parent.id,
      isThread: () => true,
      archived: false,
      locked: false,
      sent: [],
      members: {
        ids: new Set(),
        add: async (userId) => {
          thread.members.ids.add(userId);
        },
        remove: async (userId) => {
          thread.members.ids.delete(userId);
        },
      },
      send: async (payload) => {
        if (thread.locked && thread.archived) throw new Error('Thread is locked');
        thread.sent.push(payload);
        return { id: `${thread.id}-m${thread.sent.length}` };
      },
      edit: async (patch) => {
        if (patch.locked !== undefined) thread.locked = patch.locked;
        if (patch.archived !== undefined) thread.archived = patch.archived;
      },
      setArchived: async (value) => {
        thread.archived = value;
      },
      delete: async () => {
        thread.deleted = true;
        guild.channels.cache.delete(thread.id);
      },
    };
    guild.channels.cache.set(thread.id, thread);
    parent.threads.made.push(thread);
    this.watchThread(thread);
    return thread;
  }

  // -- people --------------------------------------------------------------------------------------------------

  _interaction(base, extra) {
    this._interactionSeq += 1;
    const id = `sim-i-${this._interactionSeq}`;
    const sim = this;
    const state = { replied: false, deferred: false };
    const write = (kind, payload) => {
      sim.replies.push({ id, kind, payload });
      return payload;
    };
    const guild = base.guild ?? null;
    const interaction = {
      id,
      client: this.client,
      guild,
      guildId: guild?.id ?? null,
      channelId: base.channelId ?? base.channel?.id ?? null,
      channel: base.channel ?? null,
      user: base.user ?? base.member?.user,
      member: base.member ?? null,
      memberPermissions: base.permissions ?? base.member?.permissions ?? { has: () => false },
      inGuild: () => Boolean(guild),
      isRepliable: () => true,
      isChatInputCommand: () => false,
      isMessageComponent: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isAutocomplete: () => false,
      isMessageContextMenuCommand: () => false,
      isModalSubmit: () => false,
      get replied() {
        return state.replied;
      },
      get deferred() {
        return state.deferred;
      },
      async reply(payload) {
        state.replied = true;
        write('reply', payload);
        return { id: `sim-reply-${id}` };
      },
      async deferReply(payload) {
        state.deferred = true;
        write('defer', payload ?? {});
      },
      async deferUpdate() {
        state.deferred = true;
        write('defer', {});
      },
      async editReply(payload) {
        state.replied = true;
        write('editReply', payload);
        return { id: `sim-reply-${id}` };
      },
      async followUp(payload) {
        state.replied = true;
        write('followUp', payload);
        return { id: `sim-follow-${id}` };
      },
      async update(payload) {
        state.replied = true;
        write('update', payload);
      },
      async deleteReply() {},
      ...extra,
    };
    return interaction;
  }

  /**
   * Somebody runs a slash command; the bot's own interaction listener and the real command handle it.
   * @param {string} name
   * @param {{ guild?: object, member?: object, user?: object, channel?: object, sub?: string, group?: string,
   *   options?: object, permissions?: object }} opts
   * @returns {Promise<{ interaction: object, replies: object[], text: string, ephemeral: boolean }>}
   */
  async slash(name, { sub = null, group = null, options = {}, ...base }) {
    this._checkLikeDiscord(name, sub, group, options);
    const interaction = this._interaction(base, {
      commandName: name,
      options: slashOptions({ sub, group, options }),
      isChatInputCommand: () => true,
    });
    const from = this.replies.length;
    await this.emit(Events.InteractionCreate, interaction);
    return this._answer(interaction, from);
  }

  /**
   * What Discord itself refuses before a command ever reaches the bot: an unknown command, a missing required option
   * and a text beyond the option's length. A test that sends one of these is wrong, so it throws.
   */
  _checkLikeDiscord(name, sub, group, options) {
    const command = this.client.commands?.get(name);
    if (!command) throw new Error(`Discord has no command /${name} registered`);
    let declared = command.data.toJSON().options ?? [];
    for (const step of [group, sub].filter(Boolean)) {
      const found = declared.find((o) => o.name === step);
      if (!found) throw new Error(`/${name} has no ${step}`);
      declared = found.options ?? [];
    }
    for (const option of declared) {
      const value = options[option.name];
      if (option.required && (value === undefined || value === null)) {
        throw new Error(`Discord requires the option "${option.name}" of /${name}`);
      }
      if (typeof value === 'string') {
        if (option.max_length !== undefined && value.length > option.max_length) {
          throw new Error(
            `Discord refuses "${option.name}" of /${name}: ${value.length} characters, max_length is ${option.max_length}`
          );
        }
        if (option.min_length !== undefined && value.length < option.min_length) {
          throw new Error(`Discord refuses "${option.name}" of /${name}: min_length is ${option.min_length}`);
        }
      }
    }
  }

  /** Somebody presses a button, or picks from a menu (`values`), on one of the bot's messages. */
  async press(customId, { values = [], message = null, ...base } = {}) {
    const menu = values.length > 0;
    const interaction = this._interaction(base, {
      customId,
      values,
      message: message ?? { id: 'sim-message', edit: async () => {} },
      isMessageComponent: () => true,
      isButton: () => !menu,
      isStringSelectMenu: () => menu,
    });
    const from = this.replies.length;
    await this.emit(Events.InteractionCreate, interaction);
    return this._answer(interaction, from);
  }

  _answer(interaction, from) {
    const mine = this.replies.slice(from).filter((r) => r.id === interaction.id);
    const shown = mine.filter((r) => r.kind !== 'defer');
    const first = mine.find((r) => r.kind === 'reply' || r.kind === 'defer');
    const flags = first?.payload?.flags;
    return {
      interaction,
      replies: shown,
      text: shown.map((r) => textOf(r.payload)).join('\n'),
      ephemeral: flags === MessageFlags.Ephemeral || Boolean(flags & MessageFlags.Ephemeral),
    };
  }

  /**
   * Somebody writes to the bot in a DM. `user.send` must be recorded (watchUser) to see the answers.
   * @returns {Promise<object>} the message that was emitted
   */
  async dmMessage(user, content) {
    this._messageSeq += 1;
    const sim = this;
    const channel = {
      id: `sim-dm-${user.id}`,
      type: 1,
      isDMBased: () => true,
      isTextBased: () => true,
      send: async (payload) => {
        sim.record('dm.send', { userId: user.id, payload });
        return { id: `sim-dm-msg-${sim._messageSeq}`, channel, edit: async () => {} };
      },
    };
    const message = {
      id: `sim-m-${this._messageSeq}`,
      author: user,
      content,
      guild: null,
      guildId: null,
      channel,
      client: this.client,
      partial: false,
      attachments: new Collection(),
      createdTimestamp: Date.now(),
      reply: (payload) => channel.send(payload),
    };
    await this.emit(Events.MessageCreate, message);
    return message;
  }

  /** The bot process stops: the client is no longer registered (a new SimDiscord is the restarted bot). */
  shutdown() {
    for (const platform of ['discord', 'fluxer']) {
      if (runtime.clients[platform] === this.client) runtime.clients[platform] = null;
    }
  }
}

/** Boot a simulated Discord around a fake client. */
export async function simDiscord(client, opts) {
  return new SimDiscord(client, opts).boot();
}

/**
 * Call once at the top of a test file. The bot's pauses between role changes use timers that do not keep a process
 * alive (a real bot has its gateway connection), so a test that waits for one would end with "the event loop has
 * already resolved". This keeps the process alive for the length of the file.
 */
export function keepAlive() {
  let timer = null;
  before(() => {
    timer = setInterval(() => {}, 1000);
  });
  after(() => clearInterval(timer));
}

/**
 * Ids for one test file: a server id and a way to make member, channel and role ids that no other file uses. A
 * Postgres database is shared by every test file of a run, so two files must never meet in the same server.
 */
export function simIds() {
  const base = BigInt(process.pid) * 1_000_000n + BigInt(Math.floor(Math.random() * 1_000_000));
  return {
    guild: String(900000000000000000n + base),
    snowflake: (n) => String(300000000000000000n + (base % 1_000_000n) * 1000n + BigInt(n)),
  };
}
