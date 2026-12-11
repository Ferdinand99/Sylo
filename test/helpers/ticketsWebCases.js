// The cases of the web ticket logic (src/modules/ticketsWeb.js and the changes in src/modules/tickets.js), written once
// and run on SQLite (ticketsWeb.test.js) and on Postgres (ticketsWeb.postgres.test.js).
//
// Each case gets the modules (imported by the caller after its own database setup), a server id no other case uses
// and the test context (for mocked time). `env()` builds a fake server with a notification channel, members that can
// be DMed, staff with and without the ticket role, and the tickets module switched on with web tickets.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeRes } from './fakeSse.js';
import { makePicture } from './collectibleFixtures.js';

export const M1 = '810000000000000001';
export const M2 = '810000000000000002';
export const NOVA = '820000000000000001';
export const BOLT = '820000000000000002';
export const OUTSIDER = '820000000000000003';
const STAFF_ROLE = '830000000000000001';
const CHANNEL = '840000000000000001';

/**
 * @param {string} prefix  makes the server ids unique per run (a Postgres database outlives a run)
 * @returns {Array<{ name: string, guild: string, run: (m: object, g: string, t: object) => Promise<void> }>}
 */
export function webCases(prefix) {
  let n = 0;
  const cases = [];
  const add = (name, run) => {
    n += 1;
    // A snowflake-shaped server id, unique per case and run.
    const guild = `85${String(Date.now()).slice(-9)}${String(n).padStart(3, '0')}${prefix === 'sqlite' ? '1' : '2'}`;
    cases.push({ name, run, guild });
  };

  // ---------------------------------------------------------------------------------------------------- the world

  /**
   * A fake server and its client. Everything the code sends comes back in `world`: posts in the notification channel,
   * DMs by user id, the push calls.
   */
  async function env(m, G, { web = {}, cfg = {}, moduleOn = true, with: base } = {}) {
    const { runtime, setGuildModule, normaliseTicketsConfig, hub, web: ticketsWeb } = m;
    // A second server in the same world (`with`) shares the client, the members and what was sent.
    if (!base) {
      ticketsWeb._resetLimits();
      hub._resetHub();
    }
    const world = base?.world ?? { posts: [], dms: [], pushes: [], dmFails: new Set() };
    const members = base?.members ?? new Map();
    const makeMember = (id, { roles = [], name = `name-${id.slice(-3)}` } = {}) => {
      const member = {
        id,
        displayName: name,
        user: { id, username: name, tag: `${name}#0001`, globalName: null },
        roles: { cache: { has: (r) => roles.includes(r) } },
        displayAvatarURL: () => `https://cdn.example/avatars/${id}.png`,
      };
      members.set(id, member);
      return member;
    };
    const client = base?.client ?? {
      user: { id: '860000000000000001' },
      guilds: { cache: new Map() },
      users: {
        fetch: async (id) => ({
          id,
          tag: `user-${id.slice(-3)}#0001`,
          send: async (payload) => {
            if (world.dmFails.has(id)) throw new Error('Cannot send messages to this user');
            world.dms.push({ userId: id, payload });
          },
        }),
      },
    };
    const channel = {
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async (payload) => {
        world.posts.push(payload);
        return { id: `post-${world.posts.length}` };
      },
    };
    const guild = {
      id: G,
      name: 'Pixel Harbor',
      client,
      channels: { cache: new Map([[CHANNEL, channel]]), fetch: async () => null },
      members: {
        me: { permissions: { has: () => true } },
        cache: members,
        fetch: async (id) => members.get(id) ?? null,
      },
    };
    client.guilds.cache.set(G, guild);
    runtime.client = client;
    const staff = base?.staff ?? {
      nova: makeMember(NOVA, { roles: [STAFF_ROLE], name: 'Nova' }),
      bolt: makeMember(BOLT, { roles: [STAFF_ROLE], name: 'Bolt' }),
      outsider: makeMember(OUTSIDER, { name: 'Outsider' }),
    };
    const m1 = base?.m1 ?? makeMember(M1, { name: 'Ada' });
    const m2 = base?.m2 ?? makeMember(M2, { name: 'Bea' });
    await setGuildModule(G, 'tickets', {
      enabled: moduleOn,
      config: normaliseTicketsConfig({
        notifyChannel: CHANNEL,
        staffRoles: [STAFF_ROLE],
        ...cfg,
        web: {
          enabled: true,
          categories: [
            { name: 'Report', emoji: '🚨', description: 'Report a problem', prompt: 'What happened?' },
            { name: 'Help', emoji: '❓' },
          ],
          dmOnReply: true,
          showStaffNames: true,
          maxOpenPerMember: 3,
          ...web,
        },
      }),
    });
    ticketsWeb._hooks.notifyActivity = (activity) => {
      world.pushes.push(activity);
      return Promise.resolve({ sent: 0, recipients: [] });
    };
    const settings = await ticketsWeb.webSettings(G);
    const cat = (name) => settings.web.categories.find((c) => c.name === name)?.id;
    return {
      world,
      guild,
      client,
      members,
      staff,
      m1,
      m2,
      makeMember,
      cat,
      report: cat('Report'),
      help: cat('Help'),
      settings,
    };
  }

  /** Open a stream of the member (all their web tickets in the server) and one of the inbox. */
  const streams = (m, G, { memberId = M1, level = 'edit' } = {}) => {
    const member = fakeRes();
    const staff = fakeRes();
    m.hub.subscribe(m.hub.memberTopic(G, memberId), member, { owner: `m-${memberId}` });
    m.hub.subscribe(m.hub.staffTopic(G), staff, { owner: 'staff-1', level });
    return { member, staff };
  };
  const names = (res) => res.events().map((e) => e.event);

  const text = (n) => 'x'.repeat(n);

  /** A real picture, checked and re-encoded the way the route does it. */
  const picture = async (m, format = 'png') =>
    m.processTicketImage(await makePicture(40, 30, format), { owner: 'g' });

  const filesOf = (m, G) => {
    const dir = join(m.root, G);
    return existsSync(dir) ? readdirSync(dir) : [];
  };

  const open = async (m, w, member = w.m1, content = 'my first message', categoryId = w.report) => {
    const r = await m.web.startWebTicket({ guild: w.guild, member, categoryId, content });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };

  // ---------------------------------------------------------------------------------------------------- settings

  add('settings: at most 10 categories, 5 panels, 1 to 10 open tickets, and the text limits', async (m) => {
    const { normaliseWebConfig, WEB_LIMITS } = m.web;
    assert.deepEqual(WEB_LIMITS['web.categories'], { maxItems: 10 });
    assert.deepEqual(WEB_LIMITS['web.categories[].name'], { maxLength: 40 });
    assert.deepEqual(WEB_LIMITS['web.categories[].description'], { maxLength: 100 });
    assert.deepEqual(WEB_LIMITS['web.categories[].prompt'], { maxLength: 200 });
    assert.deepEqual(WEB_LIMITS['web.panels'], { maxItems: 5 });
    assert.deepEqual(WEB_LIMITS['web.panels[].text'], { maxLength: 2000 });
    assert.deepEqual(WEB_LIMITS['web.panels[].buttonLabel'], { maxLength: 40 });
    assert.deepEqual(WEB_LIMITS['web.maxOpenPerMember'], { min: 1, max: 10 });

    const many = Array.from({ length: 14 }, (_, i) => ({ name: `Category ${i}` }));
    assert.equal(normaliseWebConfig({ categories: many }).categories.length, 10);
    const panels = Array.from({ length: 8 }, (_, i) => ({ channelId: `84000000000000010${i}` }));
    assert.equal(normaliseWebConfig({ panels }).panels.length, 5);
    for (const [given, expected] of [
      [0, 1],
      [-4, 1],
      [1, 1],
      [10, 10],
      [11, 10],
      [999, 10],
      [4.9, 4],
      ['7', 7],
      ['abc', 3],
      [undefined, 3],
      [null, 3],
    ]) {
      assert.equal(normaliseWebConfig({ maxOpenPerMember: given }).maxOpenPerMember, expected, String(given));
    }
    const out = normaliseWebConfig({
      categories: [
        { name: 'n'.repeat(60), description: 'd'.repeat(150), prompt: 'p'.repeat(300), emoji: '🚨' },
      ],
      panels: [
        {
          channelId: '840000000000000100',
          text: 't'.repeat(2500),
          buttonLabel: 'b'.repeat(60),
          messageId: '840000000000000200',
        },
      ],
    });
    assert.equal(out.categories[0].name.length, 40);
    assert.equal(out.categories[0].description.length, 100);
    assert.equal(out.categories[0].prompt.length, 200);
    assert.equal(out.panels[0].text.length, 2000);
    assert.equal(out.panels[0].buttonLabel.length, 40);
    assert.equal(out.panels[0].messageId, '840000000000000200');
    // a limit never cuts through the middle of an emoji
    const cut = normaliseWebConfig({ categories: [{ name: '😀'.repeat(50) }] }).categories[0].name;
    assert.equal([...cut].length, 40);
    assert.ok(!/[\ud800-\udbff]$/.test(cut), 'no half emoji at the end');
  });

  add(
    'settings: a category without a name and a panel without a channel are dropped, and the rest is cleaned',
    async (m) => {
      const { normaliseWebConfig } = m.web;
      const out = normaliseWebConfig({
        categories: [
          { name: '   ' },
          { name: 'Real' },
          null,
          'text',
          5,
          { description: 'no name' },
          { name: ' Trim me ' },
        ],
        panels: [
          { channelId: 'abc' },
          { channelId: '840000000000000100', messageId: 'nope' },
          null,
          { text: 'no channel' },
        ],
        enabled: 'yes',
        dmOnReply: 0,
        showStaffNames: '',
      });
      assert.deepEqual(
        out.categories.map((c) => c.name),
        ['Real', 'Trim me']
      );
      assert.equal(out.panels.length, 1);
      assert.equal(out.panels[0].messageId, '');
      assert.equal(out.enabled, true);
      assert.equal(out.dmOnReply, false);
      assert.equal(out.showStaffNames, false);
      for (const junk of [undefined, null, 'x', 5, [], [1, 2], true]) {
        assert.deepEqual(normaliseWebConfig(junk), {
          enabled: false,
          categories: [],
          dmOnReply: true,
          showStaffNames: true,
          maxOpenPerMember: 3,
          panels: [],
        });
      }
    }
  );

  add(
    'settings: emoji go through parseEmoji from roles.js: custom, unicode, shortcodes of the server, and nothing else',
    async (m) => {
      const { normaliseWebConfig, cleanEmoji } = m.web;
      const guild = {
        emojis: {
          cache: { find: (fn) => [{ id: '99', name: 'party', toString: () => '<:party:99>' }].find(fn) },
        },
      };
      const one = (emoji, g) =>
        normaliseWebConfig({ categories: [{ name: 'A', emoji }] }, g).categories[0].emoji;
      assert.equal(one('🚨'), '🚨');
      assert.equal(one('<:party:123456>'), '<:party:123456>');
      assert.equal(one('<a:wave:123456>'), '<a:wave:123456>');
      assert.equal(one(':party:', guild), '<:party:99>', 'a shortcode is resolved against the server');
      assert.equal(one(':party:'), '', 'and dropped without a server to resolve it');
      assert.equal(one(':nothing:', guild), '');
      assert.equal(one('1\uFE0F\u20E3'), '1\uFE0F\u20E3', 'a keycap');
      assert.equal(one('🇳🇴'), '🇳🇴', 'a flag');
      assert.equal(one('hello'), '', 'text is not an emoji');
      assert.equal(one('<script>'), '');
      assert.equal(one('🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨🚨'), '', 'too long');
      assert.equal(one(undefined), '');
      assert.equal(one(42), '');
      assert.equal(cleanEmoji(null), '');
    }
  );

  add(
    'settings: ids are kept, a row without one gets one, they are unique, and normalising twice changes nothing',
    async (m) => {
      const { normaliseWebConfig } = m.web;
      const once = normaliseWebConfig({
        categories: [
          { name: 'A' },
          { name: 'B', id: '12' },
          { name: 'C', id: '12' },
          { name: 'D', id: 'drop table' },
        ],
        panels: [{ channelId: '840000000000000100' }, { channelId: '840000000000000101', id: '77' }],
      });
      const catIds = once.categories.map((c) => c.id);
      assert.equal(new Set(catIds).size, 4);
      assert.ok(catIds.every((id) => /^\d{1,15}$/.test(id)));
      assert.equal(once.categories[1].id, '12', 'a good id is kept');
      assert.equal(once.panels[1].id, '77');
      assert.deepEqual(normaliseWebConfig(once), once, 'idempotent');
    }
  );

  add(
    'settings: the tickets config takes dmEnabled and web, and a config saved before web tickets reads as DM on, web off',
    async (m) => {
      const { normaliseTicketsConfig } = m;
      const old = normaliseTicketsConfig({ greeting: 'Hi', staffRoles: [STAFF_ROLE] });
      assert.equal(old.dmEnabled, true);
      assert.equal(old.web.enabled, false);
      assert.deepEqual(old.web.categories, []);
      assert.equal(old.greeting, 'Hi');
      assert.equal(normaliseTicketsConfig({ dmEnabled: false }).dmEnabled, false);
      assert.equal(normaliseTicketsConfig({ dmEnabled: 0 }).dmEnabled, false);
      assert.equal(normaliseTicketsConfig({ dmEnabled: true }).dmEnabled, true);
      const saved = normaliseTicketsConfig({ web: { enabled: true, categories: [{ name: 'Report' }] } });
      assert.deepEqual(normaliseTicketsConfig(saved), saved, 'saving what was saved changes nothing');
      assert.deepEqual(normaliseTicketsConfig(undefined).web, normaliseTicketsConfig({}).web);
    }
  );

  add('settings: webSettings is on only when the module and web tickets are both on', async (m, G) => {
    const w = await env(m, G);
    assert.equal(w.settings.on, true);
    const off = await env(m, `${G}0`, { web: { enabled: false } });
    assert.equal(off.settings.on, false);
    assert.equal(off.settings.moduleOn, true);
    const moduleOff = await env(m, `${G}1`, { moduleOn: false });
    assert.equal(moduleOff.settings.on, false);
    assert.equal((await m.web.webSettings(`${G}9`)).on, false, 'a server that never saved it');
  });

  // ---------------------------------------------------------------------------------------------------- a member starts a conversation

  add(
    'start: a ticket with its first message, waiting on staff, with the category as it was named',
    async (m, G) => {
      const w = await env(m, G);
      const { member, staff } = streams(m, G);
      const r = await m.web.startWebTicket({
        guild: w.guild,
        member: w.m1,
        categoryId: w.report,
        content: '  hello staff  ',
      });
      assert.equal(r.ok, true);
      assert.equal(r.ticket.source, 'web');
      assert.equal(r.ticket.user_id, M1);
      assert.equal(r.ticket.status, 'open');
      assert.equal(r.ticket.waiting_on, 'staff');
      assert.equal(r.ticket.category_id, w.report);
      assert.equal(r.ticket.category_label, '🚨 Report');
      const msgs = await m.tk.memberTicketMessages(G, M1, r.ticket.id);
      assert.deepEqual(
        msgs.map((x) => [x.author_kind, x.author_id, x.content]),
        [['user', M1, 'hello staff']]
      );
      assert.equal(r.message.id, msgs[0].id);
      // the live streams hear "created" and "message", with ids only
      assert.deepEqual(staff.events(), [
        { event: 'message', data: { ticketId: r.ticket.id, id: msgs[0].id } },
        { event: 'ticket', data: { ticketId: r.ticket.id, change: 'created' } },
      ]);
      assert.deepEqual(names(member), ['message', 'ticket']);
      // the staff devices and the notification channel
      await m.web.flushBackground();
      assert.equal(w.world.pushes.length, 1);
      assert.deepEqual(w.world.pushes[0].ticketId, r.ticket.id);
      assert.equal(w.world.pushes[0].isNew, true);
      assert.equal(w.world.pushes[0].content, 'hello staff');
      assert.equal(w.world.pushes[0].member, 'Ada#0001');
      assert.equal(w.world.posts.length, 1);
      assert.match(
        w.world.posts[0].content,
        new RegExp(
          `^🎫 New web ticket #${r.ticket.id} \\(🚨 Report\\) from \\*\\*Ada#0001\\*\\* \\(\`${M1}\``
        )
      );
      assert.deepEqual(w.world.posts[0].allowedMentions, { parse: [] });
      assert.equal(w.world.dms.length, 0, 'the member is not DMed about their own message');
    }
  );

  add('start: the alert embeds the message only when the server chose that', async (m, G) => {
    const plain = await env(m, G);
    await open(m, plain, plain.m1, 'a secret question');
    await m.web.flushBackground();
    assert.equal(plain.world.posts[0].embeds, undefined);
    const shown = await env(m, `${G}0`, { cfg: { showMessageInAlert: true } });
    await open(m, shown, shown.m1, 'a secret question');
    await m.web.flushBackground();
    assert.equal(shown.world.posts[0].embeds[0].data.description, 'a secret question');
  });

  add('start: refusals, and none of them writes anything', async (m, G) => {
    const w = await env(m, G);
    const none = async () => (await m.tk.memberTickets(G, M1)).length;
    const refuse = async (input, reason, status) => {
      const r = await m.web.startWebTicket({
        guild: w.guild,
        member: w.m1,
        categoryId: w.report,
        content: 'hi',
        ...input,
      });
      assert.equal(r.ok, false);
      assert.equal(r.reason, reason, JSON.stringify(r));
      assert.equal(r.status, status);
      assert.equal(typeof r.error, 'string');
    };
    await refuse({ categoryId: 'nope' }, 'category', 400);
    await refuse({ categoryId: undefined }, 'category', 400);
    await refuse({ categoryId: { id: w.report } }, 'category', 400);
    await refuse({ content: '' }, 'empty', 400);
    await refuse({ content: '   \n\t ' }, 'empty', 400);
    await refuse({ content: undefined }, 'empty', 400);
    await refuse({ content: text(4001) }, 'too_long', 400);
    assert.equal(await none(), 0, 'nothing was written by any of them');
    // the limit is by characters, and 4000 of them are fine
    const ok = await m.web.startWebTicket({
      guild: w.guild,
      member: w.m1,
      categoryId: w.report,
      content: text(4000),
    });
    assert.equal(ok.ok, true);
    const emoji = await m.web.startWebTicket({
      guild: w.guild,
      member: w.m1,
      categoryId: w.report,
      content: '😀'.repeat(4000),
    });
    assert.equal(emoji.ok, true, '4000 emoji are 4000 characters');
    const tooMany = await m.web.startWebTicket({
      guild: w.guild,
      member: w.m1,
      categoryId: w.report,
      content: '😀'.repeat(4001),
    });
    assert.equal(tooMany.reason, 'too_long');
    // a NUL byte (Postgres refuses it) is dropped, not stored and not an error
    const nul = await m.web.startWebTicket({
      guild: w.guild,
      member: w.m2,
      categoryId: w.report,
      content: 'a\u0000b',
    });
    assert.equal(nul.ok, true);
    assert.equal((await m.tk.memberTicketMessages(G, M2, nul.ticket.id))[0].content, 'ab');
    // web tickets off
    const off = await env(m, `${G}0`, { web: { enabled: false }, with: w });
    const r = await m.web.startWebTicket({
      guild: off.guild,
      member: off.m1,
      categoryId: w.report,
      content: 'hi',
    });
    assert.deepEqual([r.ok, r.reason, r.status], [false, 'disabled', 404]);
    assert.equal((await m.tk.memberTickets(`${G}0`, M1)).length, 0);
    const moduleOff = await env(m, `${G}1`, { moduleOn: false, with: w });
    assert.equal(
      (
        await m.web.startWebTicket({
          guild: moduleOff.guild,
          member: moduleOff.m1,
          categoryId: w.report,
          content: 'hi',
        })
      ).reason,
      'disabled'
    );
  });

  add(
    'start: the limits are checked before the ticket is created, the open limit is the one inside createWebTicket',
    async (m, G) => {
      const w = await env(m, G, { web: { maxOpenPerMember: 10 } });
      const start = () =>
        m.web.startWebTicket({ guild: w.guild, member: w.m1, categoryId: w.report, content: 'hi' });
      // 3 new tickets an hour
      for (let i = 0; i < 3; i++) assert.equal((await start()).ok, true);
      const fourth = await start();
      assert.deepEqual([fourth.ok, fourth.reason, fourth.status], [false, 'rate', 429]);
      assert.ok(fourth.retryAfterSec >= 1);
      assert.equal((await m.tk.memberTickets(G, M1)).length, 3, 'no ticket was made for the refused one');
      // another member in the same server, and the same member elsewhere, are not held back
      assert.equal(
        (await m.web.startWebTicket({ guild: w.guild, member: w.m2, categoryId: w.report, content: 'hi' }))
          .ok,
        true
      );

      // the open-ticket limit (a different refusal: 409), and it runs in createWebTicket (no separate count)
      const lim = await env(m, `${G}0`, { web: { maxOpenPerMember: 2 } });
      const startLim = () =>
        m.web.startWebTicket({ guild: lim.guild, member: lim.m1, categoryId: lim.report, content: 'hi' });
      assert.equal((await startLim()).ok, true);
      assert.equal((await startLim()).ok, true);
      const third = await startLim();
      assert.deepEqual([third.ok, third.reason, third.status, third.max], [false, 'limit', 409, 2]);
      assert.equal((await m.tk.memberTickets(`${G}0`, M1)).length, 2);
      // solving one makes room (the limit counts open tickets)
      const [newest] = await m.tk.memberTickets(`${G}0`, M1);
      await m.tk.closeTicket(newest.id, NOVA);
      const next = await startLim();
      assert.equal(
        next.reason,
        'rate',
        'the hourly limit of 3 is reached before the open limit is looked at'
      );
    }
  );

  add('start: parallel starts never go past the open limit', async (m, G) => {
    const w = await env(m, G, { web: { maxOpenPerMember: 2 } });
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        m.web.startWebTicket({ guild: w.guild, member: w.m1, categoryId: w.report, content: 'hi' })
      )
    );
    assert.equal(results.filter((r) => r.ok).length, 2);
    assert.equal((await m.tk.memberTickets(G, M1)).length, 2);
  });

  add(
    'start: an image is stored as a new file with a row tied to the message, and an image alone is a message',
    async (m, G) => {
      const w = await env(m, G);
      const image = await picture(m, 'jpeg');
      const r = await m.web.startWebTicket({
        guild: w.guild,
        member: w.m1,
        categoryId: w.help,
        content: '',
        image,
      });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.match(r.fileId, /^[0-9a-f]{32}$/);
      const rows = await m.tw.memberTicketFiles(G, M1, r.ticket.id);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, r.fileId);
      assert.equal(rows[0].message_id, r.message.id);
      assert.equal(rows[0].mime, 'image/webp');
      assert.equal(rows[0].uploader_kind, 'user');
      assert.equal(rows[0].uploader_id, M1);
      assert.equal(rows[0].bytes, image.buf.length);
      assert.deepEqual([rows[0].width, rows[0].height], [40, 30]);
      const bytes = await m.files.readFile(G, r.fileId);
      assert.ok(bytes.equals(image.buf));
      assert.deepEqual(filesOf(m, G), [`${r.fileId}.webp`]);
      assert.equal((await m.tk.memberTicketMessages(G, M1, r.ticket.id))[0].content, '');
      await m.web.flushBackground();
      assert.equal(w.world.pushes[0].content, 'Sent an image', 'an image without text says so');
      // text and image together
      const both = await m.web.startWebTicket({
        guild: w.guild,
        member: w.m2,
        categoryId: w.help,
        content: 'see this',
        image,
      });
      assert.equal(both.ok, true);
      await m.web.flushBackground();
      assert.equal(w.world.pushes[1].content, 'see this');
    }
  );

  add(
    'start: an image that cannot be written, or whose row is refused, leaves no file behind and no half message',
    async (m, G, t) => {
      const w = await env(m, G);
      const image = await picture(m);
      // the row is refused (the ticket is gone): the file written first is deleted again
      const realAdd = m.web._hooks.addFileRow;
      m.web._hooks.addFileRow = async () => null;
      try {
        const r = await m.web.startWebTicket({
          guild: w.guild,
          member: w.m1,
          categoryId: w.help,
          content: 'x',
          image,
        });
        assert.deepEqual([r.ok, r.reason, r.status], [false, 'gone', 404]);
      } finally {
        m.web._hooks.addFileRow = realAdd;
      }
      assert.deepEqual(filesOf(m, G), [], 'the file is deleted when addFileRow gives null');
      // the disk refuses the file: 503, and nothing is written at all
      const realRoot = m.files.fileRoot();
      m.files._setRootForTests(join(m.root, 'not-a-folder.txt'));
      writeFileSync(join(m.root, 'not-a-folder.txt'), 'a file where the folder should be');
      try {
        const before = (await m.tk.memberTickets(G, M2)).length;
        const r = await m.web.startWebTicket({
          guild: w.guild,
          member: w.m2,
          categoryId: w.help,
          content: 'x',
          image,
        });
        assert.deepEqual([r.ok, r.reason, r.status], [false, 'storage', 503]);
        assert.equal((await m.tk.memberTickets(G, M2)).length, before, 'no ticket without the image');
      } finally {
        m.files._setRootForTests(realRoot);
      }
      void t;
    }
  );

  // ---------------------------------------------------------------------------------------------------- a member writes

  add(
    'member message: waiting_on goes to staff, other members and servers cannot write in the ticket, a solved ticket is closed to writing',
    async (m, G) => {
      const w = await env(m, G);
      const { member, staff } = streams(m, G);
      const t = (await open(m, w)).ticket;
      await m.tk.setWaitingOn(t.id, 'member');
      member.chunks.length = 0;
      staff.chunks.length = 0;
      const own = await m.tk.getMemberTicket(G, M1, t.id);
      const r = await m.web.addMemberMessage({ ticket: own, member: w.m1, content: 'one more thing' });
      assert.equal(r.ok, true);
      assert.equal(
        (await m.tk.getTicket(t.id)).waiting_on,
        'staff',
        'a message from the member puts the ball with staff'
      );
      assert.deepEqual(
        (await m.tk.memberTicketMessages(G, M1, t.id)).map((x) => x.content),
        ['my first message', 'one more thing']
      );
      assert.deepEqual(names(staff), ['message', 'ticket']);
      assert.deepEqual(member.events()[0], { event: 'message', data: { ticketId: t.id, id: r.message.id } });
      await m.web.flushBackground();
      assert.equal(w.world.pushes.at(-1).isNew, false);
      assert.match(
        w.world.posts.at(-1).content,
        new RegExp(`^💬 New reply on web ticket #${t.id} from \\*\\*Ada#0001\\*\\*`)
      );

      // somebody else's ticket, a ticket of another server, a DM ticket, a made-up row: all "gone", nothing written
      const theirs = (await open(m, w, w.m2, 'bea here')).ticket;
      const dm = await m.tk.createTicket(G, M1);
      const other = await env(m, `${G}0`, { with: w });
      const elsewhere = (await open(m, other, other.m1, 'elsewhere')).ticket;
      for (const [ticket, who, why] of [
        [theirs, w.m1, 'another member\u2019s ticket'],
        [own, w.m2, 'the ticket of M1, written as M2'],
        [dm, w.m1, 'a DM ticket'],
        [{ ...own, guild_id: `${G}0` }, w.m1, 'the right ticket with a wrong server on the object'],
        [{ ...own, id: elsewhere.id }, w.m1, 'a ticket id of another server'],
        [{ id: 999_999_999, guild_id: G }, w.m1, 'no such ticket'],
        [undefined, w.m1, 'nothing'],
      ]) {
        const bad = await m.web.addMemberMessage({ ticket, member: who, content: 'hello?' });
        assert.deepEqual([bad.ok, bad.reason, bad.status], [false, 'gone', 404], why);
      }
      assert.equal((await m.tk.memberTicketMessages(G, M2, theirs.id)).length, 1);
      assert.equal((await m.tk.ticketMessages(dm.id)).length, 0);
      assert.equal(
        (await m.tk.ticketMessages(elsewhere.id)).length,
        1,
        'the ticket of the other server is untouched'
      );

      // solved: read-only
      await m.tk.closeTicket(t.id, NOVA);
      const closed = await m.web.addMemberMessage({ ticket: own, member: w.m1, content: 'too late' });
      assert.deepEqual([closed.ok, closed.reason, closed.status], [false, 'closed', 409]);
      assert.equal((await m.tk.memberTicketMessages(G, M1, t.id)).length, 2);
    }
  );

  add(
    'member message: the text rules are the start rules, and the limits are 20 a minute and 10 images in ten minutes',
    async (m, G, t) => {
      const w = await env(m, G, { web: { maxOpenPerMember: 10 } });
      const ticket = (await open(m, w)).ticket;
      const own = () => m.tk.getMemberTicket(G, M1, ticket.id);
      const say = async (content, image) =>
        m.web.addMemberMessage({ ticket: await own(), member: w.m1, content, image });
      assert.equal((await say('')).reason, 'empty');
      assert.equal((await say(text(4001))).reason, 'too_long');
      assert.equal((await say(text(4000))).ok, true);
      // 1 (start) + 1 so far = 2 messages counted; 18 more fit in this minute
      for (let i = 0; i < 18; i++) assert.equal((await say(`m${i}`)).ok, true, `message ${i}`);
      const flood = await say('one too many');
      assert.deepEqual([flood.ok, flood.reason, flood.status], [false, 'rate', 429]);
      assert.ok(flood.retryAfterSec >= 1 && flood.retryAfterSec <= 60);
      const stored = (await m.tk.memberTicketMessages(G, M1, ticket.id)).length;
      assert.equal(stored, 20, 'twenty messages in all, the refused one was not stored');
      // another member is not held back
      const theirs = (await open(m, w, w.m2)).ticket;
      assert.equal((await m.web.addMemberMessage({ ticket: theirs, member: w.m2, content: 'hi' })).ok, true);

      // a minute later it works again (mocked time)
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      t.mock.timers.tick(61_000);
      assert.equal((await say('after a minute')).ok, true);
      t.mock.timers.reset();
    }
  );

  add('member message: ten images in ten minutes, and a peek that does not count', async (m, G, t) => {
    const w = await env(m, G, { web: { maxOpenPerMember: 10 } });
    const ticket = (await open(m, w)).ticket;
    const image = await picture(m);
    const send = async () =>
      m.web.addMemberMessage({
        ticket: await m.tk.getMemberTicket(G, M1, ticket.id),
        member: w.m1,
        content: '',
        image,
      });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    for (let i = 0; i < 10; i++) {
      assert.equal(m.web.memberMayUploadImage(G, M1), true, `before image ${i}`);
      assert.equal((await send()).ok, true, `image ${i}`);
      t.mock.timers.tick(10_000); // spread out so only the image limit is in play
    }
    assert.equal(m.web.memberMayUploadImage(G, M1), false, 'asked before the route decodes anything');
    assert.equal(m.web.memberMayUploadImage(G, M1), false, 'asking does not count');
    const eleventh = await send();
    assert.deepEqual([eleventh.ok, eleventh.reason, eleventh.status], [false, 'rate', 429]);
    assert.equal((await m.tw.memberTicketFiles(G, M1, ticket.id)).length, 10);
    assert.equal(filesOf(m, G).length, 10, 'the refused image was never written');
    assert.equal(m.web.memberMayUploadImage(G, M2), true, 'another member can');
    t.mock.timers.tick(10 * 60_000);
    assert.equal(m.web.memberMayUploadImage(G, M1), true, 'ten minutes later');
    t.mock.timers.reset();
  });

  add(
    'member message: an image row that is refused removes the file, a message with an image has its row',
    async (m, G) => {
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      const image = await picture(m);
      const own = await m.tk.getMemberTicket(G, M1, ticket.id);
      const r = await m.web.addMemberMessage({ ticket: own, member: w.m1, content: 'look', image });
      assert.equal(r.ok, true);
      assert.equal((await m.tw.memberTicketFiles(G, M1, ticket.id))[0].message_id, r.message.id);
      assert.equal(filesOf(m, G).length, 1);
      const realAdd = m.web._hooks.addFileRow;
      m.web._hooks.addFileRow = async () => null;
      try {
        const bad = await m.web.addMemberMessage({ ticket: own, member: w.m1, content: 'again', image });
        assert.equal(bad.reason, 'gone');
      } finally {
        m.web._hooks.addFileRow = realAdd;
      }
      assert.equal(filesOf(m, G).length, 1, 'the second file was deleted');
    }
  );

  add(
    'typing: a member\u2019s own ticket only, to staff with Inbox, at most once in 3 seconds',
    async (m, G, t) => {
      const w = await env(m, G);
      const { staff } = streams(m, G, { level: 'inbox' });
      const view = fakeRes();
      m.hub.subscribe(m.hub.staffTopic(G), view, { owner: 'v', level: 'view' });
      const ticket = (await open(m, w)).ticket;
      const own = await m.tk.getMemberTicket(G, M1, ticket.id);
      staff.chunks.length = 0;
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      assert.deepEqual(await m.web.memberTyping({ ticket: own, member: w.m1 }), { ok: true, sent: true });
      assert.deepEqual(staff.events(), [
        // the name staff see everywhere in the inbox (not the tag "Ada#0001")
        { event: 'typing', data: { ticketId: ticket.id, side: 'member', name: 'Ada', staffId: '' } },
      ]);
      assert.equal(
        view.events().filter((e) => e.event === 'typing').length,
        0,
        'View never sees "is typing"'
      );
      assert.deepEqual(await m.web.memberTyping({ ticket: own, member: w.m1 }), { ok: true, sent: false });
      t.mock.timers.tick(3001);
      assert.equal((await m.web.memberTyping({ ticket: own, member: w.m1 })).sent, true);
      const stranger = await m.web.memberTyping({ ticket: own, member: w.m2 });
      assert.deepEqual([stranger.ok, stranger.reason], [false, 'gone']);
      t.mock.timers.reset();
    }
  );

  // ---------------------------------------------------------------------------------------------------- staff

  add(
    'staff reply: visible to the member, waiting on the member, "joined" once, no DM with the text',
    async (m, G) => {
      const w = await env(m, G);
      const { member, staff } = streams(m, G);
      const ticket = (await open(m, w)).ticket;
      member.chunks.length = 0;
      staff.chunks.length = 0;
      const r = await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'On it, Ada.' });
      assert.equal(r.ok, true, JSON.stringify(r));
      const row = await m.tk.getTicket(ticket.id);
      assert.equal(row.waiting_on, 'member');
      assert.ok(row.last_staff_at > 0);
      const msgs = await m.tk.memberTicketMessages(G, M1, ticket.id);
      assert.deepEqual(
        msgs.map((x) => [x.author_kind, x.content]),
        [
          ['user', 'my first message'],
          ['system', 'joined'],
          ['staff', 'On it, Ada.'],
        ]
      );
      assert.equal(msgs[1].author_id, NOVA);
      // the second reply does not announce again, and a second staff member announces themselves
      await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'Any news?' });
      await m.web.addStaffWebReply({ guildId: G, ticket, staffId: BOLT, content: 'Bolt here.' });
      const kinds = (await m.tk.memberTicketMessages(G, M1, ticket.id)).map(
        (x) => `${x.author_kind}:${x.author_id === NOVA ? 'nova' : x.author_id === BOLT ? 'bolt' : 'ada'}`
      );
      assert.deepEqual(kinds, [
        'user:ada',
        'system:nova',
        'staff:nova',
        'staff:nova',
        'system:bolt',
        'staff:bolt',
      ]);
      // events: the member hears every new message and the state, ids only
      const heard = member.events();
      assert.ok(heard.filter((e) => e.event === 'message').length >= 5);
      assert.ok(heard.some((e) => e.event === 'ticket' && e.data.waitingOn === 'member'));
      assert.ok(names(staff).includes('ticket'));
      // the member's page is open here, so no DM went out at all; and none ever carries the text
      for (const dm of w.world.dms) assert.equal(JSON.stringify(dm.payload).includes('On it, Ada'), false);
    }
  );

  add(
    'staff reply: a solved ticket, a DM ticket and a ticket of another server are refused',
    async (m, G) => {
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      const dm = await m.tk.createTicket(G, M2);
      const other = await env(m, `${G}0`, { with: w });
      const elsewhere = (await open(m, other, other.m1, 'elsewhere')).ticket;
      assert.equal(
        (await m.web.addStaffWebReply({ guildId: G, ticket: dm, staffId: NOVA, content: 'hi' })).reason,
        'not_web'
      );
      assert.equal(
        (
          await m.web.addStaffWebReply({
            guildId: G,
            ticket: { id: 999_999_999, guild_id: G },
            staffId: NOVA,
            content: 'hi',
          })
        ).reason,
        'gone'
      );
      // a ticket object whose server does not match the ticket's real server
      assert.equal(
        (
          await m.web.addStaffWebReply({
            guildId: G,
            ticket: { ...elsewhere, guild_id: G },
            staffId: NOVA,
            content: 'hi',
          })
        ).reason,
        'gone'
      );
      assert.equal(
        (await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: '' })).reason,
        'empty'
      );
      assert.equal(
        (await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: text(4001) })).reason,
        'too_long'
      );
      assert.equal(
        (await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: text(4000) })).ok,
        true
      );
      await m.tk.closeTicket(ticket.id, NOVA);
      const closed = await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'late' });
      assert.deepEqual([closed.reason, closed.status], ['closed', 409]);
      assert.equal((await m.tk.ticketMessages(dm.id)).length, 0);
      assert.equal((await m.tk.ticketMessages(elsewhere.id)).length, 1);
    }
  );

  add(
    'staff reply: collision gives 409 with what came in, "force" sends anyway, without seenUpTo there is no check',
    async (m, G) => {
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      const first = (await m.tk.ticketMessages(ticket.id)).at(-1).id;
      // Nova replies; Bolt wrote his answer having seen only the member's first message
      assert.equal(
        (
          await m.web.addStaffWebReply({
            guildId: G,
            ticket,
            staffId: NOVA,
            content: 'Nova: try restarting',
            seenUpTo: first,
          })
        ).ok,
        true
      );
      const clash = await m.web.addStaffWebReply({
        guildId: G,
        ticket,
        staffId: BOLT,
        content: 'Bolt: try restarting',
        seenUpTo: first,
      });
      assert.equal(clash.ok, false);
      assert.equal(clash.conflict, true);
      assert.equal(clash.status, 409);
      assert.equal(clash.reason, 'conflict');
      assert.ok(
        clash.messages.some((x) => x.content === 'Nova: try restarting'),
        'the new messages come with it'
      );
      assert.ok(clash.messages.every((x) => x.id > first));
      assert.equal(
        (await m.tk.ticketMessages(ticket.id)).some((x) => x.content === 'Bolt: try restarting'),
        false
      );
      assert.equal(
        (await m.tk.ticketMessages(ticket.id)).some((x) => x.author_id === BOLT && x.content === 'joined'),
        false,
        'a refused reply leaves no "joined" line behind'
      );
      // seen up to the newest message: fine
      const latest = (await m.tk.ticketMessages(ticket.id)).at(-1).id;
      assert.equal(
        (
          await m.web.addStaffWebReply({
            guildId: G,
            ticket,
            staffId: BOLT,
            content: 'Bolt: ok',
            seenUpTo: latest,
          })
        ).ok,
        true
      );
      // force
      const forced = await m.web.addStaffWebReply({
        guildId: G,
        ticket,
        staffId: BOLT,
        content: 'Bolt: sending anyway',
        seenUpTo: first,
        force: true,
      });
      assert.equal(forced.ok, true);
      // no seenUpTo: a client that does not track messages
      assert.equal(
        (await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'no check' })).ok,
        true
      );
      // a member message after seenUpTo is not a collision
      const own = await m.tk.getMemberTicket(G, M1, ticket.id);
      await m.web.addMemberMessage({ ticket: own, member: w.m1, content: 'thanks' });
      const seen = (await m.tk.ticketMessages(ticket.id)).filter((x) => x.author_kind !== 'user').at(-1).id;
      assert.equal(
        (
          await m.web.addStaffWebReply({
            guildId: G,
            ticket,
            staffId: BOLT,
            content: 'welcome',
            seenUpTo: seen,
          })
        ).ok,
        true
      );
      // garbage seenUpTo is read as "has seen nothing": the safe side
      const garbage = await m.web.addStaffWebReply({
        guildId: G,
        ticket,
        staffId: BOLT,
        content: 'garbage',
        seenUpTo: 'abc',
      });
      assert.equal(garbage.conflict, true);
      const huge = await m.web.addStaffWebReply({
        guildId: G,
        ticket,
        staffId: BOLT,
        content: 'huge',
        seenUpTo: 2 ** 40,
      });
      assert.equal(huge.ok, true, 'a number past every message has seen everything');
    }
  );

  add('staff reply: two staff answering at the same moment, one wins and the other is told', async (m, G) => {
    const w = await env(m, G);
    const ticket = (await open(m, w)).ticket;
    const seen = (await m.tk.ticketMessages(ticket.id)).at(-1).id;
    const results = await Promise.all([
      m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'Nova', seenUpTo: seen }),
      m.web.addStaffWebReply({ guildId: G, ticket, staffId: BOLT, content: 'Bolt', seenUpTo: seen }),
      m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'Nova again', seenUpTo: seen }),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results.map((r) => r.reason ?? 'ok')));
    assert.equal(results.filter((r) => r.conflict).length, 2);
    const staffMessages = (await m.tk.ticketMessages(ticket.id)).filter((x) => x.author_kind === 'staff');
    assert.equal(staffMessages.length, 1);
  });

  add('staff reply: an image is stored, tied to the message and uploaded as staff', async (m, G) => {
    const w = await env(m, G);
    const ticket = (await open(m, w)).ticket;
    const image = await picture(m, 'png');
    const r = await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: '', image });
    assert.equal(r.ok, true);
    const rows = await m.tw.filesFor(ticket.id, G);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].uploader_kind, 'staff');
    assert.equal(rows[0].uploader_id, NOVA);
    assert.equal(rows[0].message_id, r.message.id);
    assert.equal((await m.tw.memberTicketFiles(G, M1, ticket.id)).length, 1, 'the member sees it');
    assert.equal((await m.tw.memberTicketFiles(G, M2, ticket.id)).length, 0, 'nobody else does');
    const realAdd = m.web._hooks.addFileRow;
    m.web._hooks.addFileRow = async () => null;
    try {
      assert.equal(
        (await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'x', image })).reason,
        'gone'
      );
    } finally {
      m.web._hooks.addFileRow = realAdd;
    }
    assert.equal(filesOf(m, G).length, 1);
    // a collision is found before anything is written: no file for the reply that was not sent
    const clash = await m.web.addStaffWebReply({
      guildId: G,
      ticket,
      staffId: BOLT,
      content: 'late',
      image,
      seenUpTo: 0,
    });
    assert.equal(clash.conflict, true);
    assert.equal(filesOf(m, G).length, 1);
  });

  add('notes: stored apart, announced to Inbox and up only, never to the member, limits', async (m, G, t) => {
    const w = await env(m, G);
    const { member, staff } = streams(m, G, { level: 'inbox' });
    const view = fakeRes();
    m.hub.subscribe(m.hub.staffTopic(G), view, { owner: 'v', level: 'view' });
    const ticket = (await open(m, w)).ticket;
    member.chunks.length = 0;
    staff.chunks.length = 0;
    const r = await m.web.addStaffNote({
      guildId: G,
      ticket,
      staffId: NOVA,
      content: 'INTERNAL: check the logs',
    });
    assert.equal(r.ok, true);
    assert.equal(r.note.content, 'INTERNAL: check the logs');
    assert.deepEqual(staff.events(), [{ event: 'note', data: { ticketId: ticket.id, id: r.note.id } }]);
    assert.equal(
      view.events().some((e) => e.event === 'note'),
      false,
      'View does not hear about notes'
    );
    assert.deepEqual(member.events(), [], 'the member\u2019s stream hears nothing');
    assert.equal(member.text().includes('INTERNAL'), false);
    assert.equal(
      (await m.tk.memberTicketMessages(G, M1, ticket.id)).some((x) => x.content.includes('INTERNAL')),
      false
    );
    assert.equal(
      (await m.tk.ticketMessages(ticket.id)).some((x) => x.content.includes('INTERNAL')),
      false,
      'not in the messages at all'
    );
    assert.equal((await m.tw.notesFor(ticket.id, G)).length, 1);
    // text rules
    assert.equal(
      (await m.web.addStaffNote({ guildId: G, ticket, staffId: NOVA, content: '  ' })).reason,
      'empty'
    );
    assert.equal(
      (await m.web.addStaffNote({ guildId: G, ticket, staffId: NOVA, content: text(2001) })).reason,
      'note_too_long'
    );
    assert.equal(
      (await m.web.addStaffNote({ guildId: G, ticket, staffId: NOVA, content: text(2000) })).ok,
      true
    );
    assert.equal(
      (
        await m.web.addStaffNote({
          guildId: G,
          ticket: { id: 999_999_999, guild_id: G },
          staffId: NOVA,
          content: 'x',
        })
      ).reason,
      'gone'
    );
    assert.equal(
      (await m.web.addStaffNote({ guildId: `${G}0`, ticket, staffId: NOVA, content: 'x' })).reason,
      'gone'
    );
    // 30 a minute per person
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    for (let i = 0; i < 28; i++)
      assert.equal(
        (await m.web.addStaffNote({ guildId: G, ticket, staffId: NOVA, content: `n${i}` })).ok,
        true
      );
    const flood = await m.web.addStaffNote({ guildId: G, ticket, staffId: NOVA, content: 'one too many' });
    assert.deepEqual([flood.ok, flood.reason, flood.status], [false, 'rate', 429]);
    assert.equal(
      (await m.web.addStaffNote({ guildId: G, ticket, staffId: BOLT, content: 'someone else' })).ok,
      true
    );
    t.mock.timers.tick(61_000);
    assert.equal(
      (await m.web.addStaffNote({ guildId: G, ticket, staffId: NOVA, content: 'a minute later' })).ok,
      true
    );
    t.mock.timers.reset();
  });

  add('notes: they can be added to a DM ticket too, and never end up in a transcript', async (m, G) => {
    const w = await env(m, G);
    const dm = await m.tk.createTicket(G, M1);
    await m.tk.addTicketMessage(dm.id, { authorId: M1, authorKind: 'user', content: 'hello bot' });
    assert.equal(
      (await m.web.addStaffNote({ guildId: G, ticket: dm, staffId: NOVA, content: 'INTERNAL dm note' })).ok,
      true
    );
    const web = (await open(m, w)).ticket;
    await m.web.addStaffNote({ guildId: G, ticket: web, staffId: NOVA, content: 'INTERNAL web note' });
    await m.web.addStaffWebReply({ guildId: G, ticket: web, staffId: NOVA, content: 'public reply' });
    for (const ticket of [dm, web]) {
      const { text: plain } = await m.tickets.buildTextTranscript(ticket);
      const { html } = await m.tickets.buildTranscript(ticket);
      assert.equal(plain.includes('INTERNAL'), false);
      assert.equal(html.includes('INTERNAL'), false);
    }
    const { text: plain } = await m.tickets.buildTextTranscript(web);
    assert.match(plain, /Staff joined the conversation/, 'the code is written as a sentence in a transcript');
    assert.equal(plain.includes('\n    joined\n'), false);
  });

  add(
    'a message of 4000 characters without a space is kept whole in the transcript, and the page wraps it',
    async (m, G) => {
      const w = await env(m, G);
      const long = 'a'.repeat(4000);
      const ticket = (await open(m, w, w.m1, long)).ticket;
      assert.equal(
        (await m.tk.memberTicketMessages(G, M1, ticket.id))[0].content,
        long,
        'stored whole, not cut'
      );
      const { html } = await m.tickets.buildTranscript(ticket);
      assert.ok(html.includes(long), 'the transcript has all of it');
      assert.match(html, /word-break:break-word/, 'and the page breaks the line instead of cutting the text');
      const { text: plain } = await m.tickets.buildTextTranscript(ticket);
      assert.ok(plain.includes(long));
    }
  );

  add(
    'assign: compare and set, yourself or a member with a staff role, and "joined" for the member',
    async (m, G) => {
      const w = await env(m, G);
      const { member, staff } = streams(m, G);
      const ticket = (await open(m, w)).ticket;
      member.chunks.length = 0;
      staff.chunks.length = 0;
      const call = (o) => m.web.assignTicket({ guild: w.guild, ticket, actorId: NOVA, expected: null, ...o });

      const first = await call({ assigneeId: NOVA });
      assert.equal(first.ok, true);
      assert.equal(first.ticket.assignee_id, NOVA);
      assert.ok(staff.events().some((e) => e.event === 'ticket' && e.data.change === 'assigned'));
      const joined = (await m.tk.memberTicketMessages(G, M1, ticket.id)).filter(
        (x) => x.author_kind === 'system'
      );
      assert.deepEqual(
        joined.map((x) => [x.author_id, x.content]),
        [[NOVA, 'joined']]
      );
      assert.ok(
        member.events().some((e) => e.event === 'message'),
        'the member hears that Nova joined'
      );

      // somebody else got there first: 409, with who has it now, and nothing changed
      const late = await call({ assigneeId: BOLT, actorId: BOLT, expected: null });
      assert.deepEqual([late.ok, late.reason, late.status, late.current], [false, 'assignee', 409, NOVA]);
      assert.equal((await m.tk.getTicket(ticket.id)).assignee_id, NOVA);
      // with the right expectation it works, to a member who has the staff role
      const move = await call({ assigneeId: BOLT, actorId: NOVA, expected: NOVA });
      assert.equal(move.ok, true);
      assert.equal(move.ticket.assignee_id, BOLT);
      // not to someone without the role, and not to garbage
      for (const bad of [
        OUTSIDER,
        '123abc',
        "1'; DROP TABLE tickets;--",
        M1,
        '99999999999999999999999999999',
      ]) {
        const r = await call({ assigneeId: bad, expected: BOLT });
        assert.deepEqual([r.ok, r.reason, r.status], [false, 'not_staff', 400], bad);
      }
      // yourself, even without the role (Manage Server holders are not always in the staff roles)
      const self = await m.web.assignTicket({
        guild: w.guild,
        ticket,
        actorId: OUTSIDER,
        assigneeId: OUTSIDER,
        expected: BOLT,
      });
      assert.equal(self.ok, true);
      // unassign
      const none = await call({ assigneeId: null, expected: OUTSIDER });
      assert.equal(none.ok, true);
      assert.equal(none.ticket.assignee_id, null);
      // a ticket of another server, or one that is gone
      const other = await env(m, `${G}0`, { with: w });
      const elsewhere = (await open(m, other, other.m1, 'elsewhere')).ticket;
      const wrong = await m.web.assignTicket({
        guild: w.guild,
        ticket: elsewhere,
        actorId: NOVA,
        assigneeId: NOVA,
        expected: null,
      });
      assert.equal(wrong.reason, 'gone');
      assert.equal((await m.tk.getTicket(elsewhere.id)).assignee_id, null);
      // "joined" once per person: Nova was announced already
      const again = await call({ assigneeId: NOVA, expected: null });
      assert.equal(again.ok, true);
      assert.equal(
        (await m.tk.memberTicketMessages(G, M1, ticket.id)).filter(
          (x) => x.author_id === NOVA && x.content === 'joined'
        ).length,
        1
      );
    }
  );

  add('assign: a DM ticket can be assigned too, and the member is told nothing', async (m, G) => {
    const w = await env(m, G);
    const dm = await m.tk.createTicket(G, M1);
    const r = await m.web.assignTicket({
      guild: w.guild,
      ticket: dm,
      actorId: NOVA,
      assigneeId: NOVA,
      expected: null,
    });
    assert.equal(r.ok, true);
    assert.equal((await m.tk.ticketMessages(dm.id)).length, 0, 'no joined line in a DM ticket');
  });

  add(
    'status: open, waiting and solved, a solved web ticket opens again and a DM ticket does not',
    async (m, G) => {
      const w = await env(m, G);
      const { member, staff } = streams(m, G);
      const ticket = (await open(m, w)).ticket;
      member.chunks.length = 0;
      staff.chunks.length = 0;
      const set = (status, extra = {}) =>
        m.web.setTicketStatus({ guildId: G, ticket, staffId: NOVA, status, ...extra });

      const waiting = await set('waiting');
      assert.equal(waiting.ok, true);
      assert.equal(waiting.ticket.waiting_on, 'member');
      assert.equal(waiting.ticket.status, 'open');
      assert.ok(
        member
          .events()
          .some((e) => e.event === 'ticket' && e.data.waitingOn === 'member' && e.data.status === 'open')
      );
      assert.ok(staff.events().some((e) => e.event === 'ticket' && e.data.change === 'status'));
      // the member writes: back to open on its own
      await m.web.addMemberMessage({
        ticket: await m.tk.getMemberTicket(G, M1, ticket.id),
        member: w.m1,
        content: 'here',
      });
      assert.equal((await m.tk.getTicket(ticket.id)).waiting_on, 'staff');
      assert.equal((await set('waiting')).ticket.waiting_on, 'member');
      assert.equal((await set('open')).ticket.waiting_on, 'staff', 'open means waiting on staff');

      const solved = await set('solved', { content: 'All done. Thanks!' });
      assert.equal(solved.ok, true);
      assert.equal(solved.ticket.status, 'closed');
      assert.ok(solved.ticket.closed_at);
      assert.equal(solved.ticket.closed_by, NOVA);
      const msgs = await m.tk.memberTicketMessages(G, M1, ticket.id);
      assert.deepEqual(
        msgs.slice(-3).map((x) => [x.author_kind, x.content]),
        [
          ['system', 'joined'],
          ['staff', 'All done. Thanks!'],
          ['system', 'Ticket closed by staff.'],
        ]
      );
      assert.ok(member.events().some((e) => e.event === 'ticket' && e.data.status === 'closed'));
      await m.web.flushBackground();
      // the member is not DMed a transcript, or the closing text (a link at most, see notifyMemberOfReply)
      for (const dm of w.world.dms) {
        assert.equal(JSON.stringify(dm.payload).includes('All done'), false);
        assert.equal(dm.payload.files, undefined);
      }
      // solving twice does nothing more
      const count = (await m.tk.ticketMessages(ticket.id)).length;
      assert.equal((await set('solved')).ok, true);
      assert.equal((await m.tk.ticketMessages(ticket.id)).length, count);
      // waiting on a solved ticket is refused; open opens it again
      assert.deepEqual([(await set('waiting')).reason, (await set('waiting')).status], ['closed', 409]);
      const reopened = await set('open');
      assert.equal(reopened.ok, true);
      assert.equal(reopened.ticket.status, 'open');
      assert.equal(reopened.ticket.closed_at, null);
      assert.equal(reopened.ticket.waiting_on, 'staff');
      assert.equal((await m.tk.memberTicketMessages(G, M1, ticket.id)).at(-1).content, 'reopened');
      assert.equal((await set('whatever')).reason, 'bad_status');
      assert.equal((await set(undefined)).reason, 'bad_status');
      assert.equal(
        (
          await m.web.setTicketStatus({
            guildId: G,
            ticket: { id: 999_999_999, guild_id: G },
            staffId: NOVA,
            status: 'open',
          })
        ).reason,
        'gone'
      );
    }
  );

  add(
    'status: a closed DM ticket is not opened again, and a DM ticket takes waiting and solved like any other',
    async (m, G) => {
      const w = await env(m, G);
      const dm = await m.tk.createTicket(G, M1);
      const set = (status, content) =>
        m.web.setTicketStatus({ guildId: G, ticket: dm, staffId: NOVA, status, content });
      assert.equal((await set('waiting')).ticket.waiting_on, 'member');
      assert.equal((await set('open')).ticket.waiting_on, 'staff');
      const solved = await set('solved', 'Bye');
      assert.equal(solved.ticket.status, 'closed');
      const again = await set('open');
      assert.deepEqual([again.ok, again.reason, again.status], [false, 'dm_closed', 409]);
      assert.equal((await m.tk.getTicket(dm.id)).status, 'closed');
      // the DM close path still DMs the member with the closing text and a transcript
      const dms = w.world.dms.filter((d) => d.userId === M1);
      assert.equal(dms.length, 1);
      assert.equal(dms[0].payload.embeds[0].data.description, 'Bye');
      assert.equal(dms[0].payload.files.length, 1);
    }
  );

  add(
    'solving with a closing message keeps the message when the "joined" line stays locked',
    async (m, G) => {
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      const original = m.web._hooks.addJoinedLine;
      let tried = 0;
      m.web._hooks.addJoinedLine = async () => {
        tried += 1;
        throw new m.tk.TicketBusyError();
      };
      try {
        const solved = await m.web.setTicketStatus({
          guildId: G,
          ticket,
          staffId: NOVA,
          status: 'solved',
          content: 'The last word',
        });
        assert.equal(solved.ok, true);
        assert.equal(solved.ticket.status, 'closed');
        assert.ok(tried >= 2, 'it was tried again');
        const msgs = await m.tk.memberTicketMessages(G, M1, ticket.id);
        assert.ok(
          msgs.some((x) => x.author_kind === 'staff' && x.content === 'The last word'),
          'the closing message'
        );
        assert.equal(msgs.at(-1).content, 'Ticket closed by staff.');
        assert.ok(!msgs.some((x) => x.content === 'joined'), 'only the joined line was left out');
      } finally {
        m.web._hooks.addJoinedLine = original;
      }
    }
  );

  add('category: a web ticket can be moved to a category that exists, a DM ticket cannot', async (m, G) => {
    const w = await env(m, G);
    const { staff } = streams(m, G);
    const ticket = (await open(m, w)).ticket;
    staff.chunks.length = 0;
    const moved = await m.web.setTicketCategory({ guildId: G, ticket, categoryId: w.help });
    assert.equal(moved.ok, true);
    assert.equal(moved.ticket.category_id, w.help);
    assert.equal(moved.ticket.category_label, '❓ Help');
    assert.deepEqual(staff.events(), [
      { event: 'ticket', data: { ticketId: ticket.id, change: 'category' } },
    ]);
    assert.equal(
      (await m.web.setTicketCategory({ guildId: G, ticket, categoryId: 'nope' })).reason,
      'category'
    );
    assert.equal(
      (await m.web.setTicketCategory({ guildId: G, ticket, categoryId: undefined })).reason,
      'category'
    );
    const dm = await m.tk.createTicket(G, M2);
    assert.equal(
      (await m.web.setTicketCategory({ guildId: G, ticket: dm, categoryId: w.help })).reason,
      'not_web'
    );
    assert.equal(
      (await m.web.setTicketCategory({ guildId: `${G}0`, ticket, categoryId: w.help })).reason,
      'gone'
    );
    assert.equal((await m.tk.getTicket(ticket.id)).category_id, w.help, 'a refused move changes nothing');
  });

  add(
    'staff typing: the member sees a name, or "Staff" with names off, other staff see who',
    async (m, G, t) => {
      const w = await env(m, G);
      const { member, staff } = streams(m, G, { level: 'inbox' });
      const ticket = (await open(m, w)).ticket;
      member.chunks.length = 0;
      staff.chunks.length = 0;
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      assert.deepEqual(await m.web.staffTyping({ guild: w.guild, ticket, staffId: NOVA }), {
        ok: true,
        sent: true,
      });
      assert.deepEqual(member.events(), [{ event: 'typing', data: { ticketId: ticket.id, name: 'Nova' } }]);
      assert.deepEqual(staff.events(), [
        { event: 'typing', data: { ticketId: ticket.id, side: 'staff', name: 'Nova', staffId: NOVA } },
      ]);
      assert.equal(
        (await m.web.staffTyping({ guild: w.guild, ticket, staffId: NOVA })).sent,
        false,
        'once in 3 seconds'
      );
      assert.equal(
        (await m.web.staffTyping({ guild: w.guild, ticket, staffId: BOLT })).sent,
        true,
        'per person'
      );
      t.mock.timers.reset();
      // names off
      const off = await env(m, `${G}0`, { web: { showStaffNames: false }, with: w });
      const s = streams(m, `${G}0`);
      const t2 = (await open(m, off, off.m1)).ticket;
      s.member.chunks.length = 0;
      await m.web.staffTyping({ guild: off.guild, ticket: t2, staffId: NOVA });
      assert.deepEqual(s.member.events(), [{ event: 'typing', data: { ticketId: t2.id, name: 'Staff' } }]);
      assert.equal(s.member.text().includes('Nova'), false);
      // a DM ticket: staff hear it, nobody else
      const dm = await m.tk.createTicket(`${G}0`, M2);
      s.staff.chunks.length = 0;
      s.member.chunks.length = 0;
      await m.web.staffTyping({ guild: off.guild, ticket: dm, staffId: BOLT });
      assert.deepEqual(names(s.member), []);
      assert.deepEqual(names(s.staff), ['typing']);
    }
  );

  add('staffDisplay: names and avatars when on, "Staff" and no id when off', async (m, G) => {
    const w = await env(m, G);
    const on = await m.web.staffDisplay(w.guild, [NOVA, BOLT, NOVA, '999999999999999999'], true);
    assert.deepEqual(on.get(NOVA), { name: 'Nova', avatar: `https://cdn.example/avatars/${NOVA}.png` });
    assert.equal(on.get(BOLT).name, 'Bolt');
    assert.deepEqual(on.get('999999999999999999'), { name: 'Staff', avatar: null }, 'someone who left');
    assert.equal(on.size, 3);
    const off = await m.web.staffDisplay(w.guild, [NOVA, BOLT], false);
    assert.deepEqual(
      [...off.values()],
      [
        { name: 'Staff', avatar: null },
        { name: 'Staff', avatar: null },
      ]
    );
    assert.equal(JSON.stringify([...off.values()]).includes('Nova'), false);
    assert.equal((await m.web.staffDisplay(w.guild, [], true)).size, 0);
    const many = Array.from({ length: 40 }, (_, i) => `83000000000000${String(i).padStart(4, '0')}`);
    assert.equal((await m.web.staffDisplay(w.guild, many, true)).size, 25, 'at most 25 are looked up');
    assert.equal(m.web.systemMessageText('joined', 'Nova'), 'Nova joined the conversation');
    assert.equal(m.web.systemMessageText('joined'), 'Staff joined the conversation');
    assert.equal(m.web.systemMessageText('reopened'), 'The conversation was reopened');
    assert.equal(m.web.systemMessageText('Ticket closed by staff.'), 'Ticket closed by staff.');
  });

  // ---------------------------------------------------------------------------------------------------- telling the member

  add(
    'DM to the member: no text, a link, off when the server says so, not while the page is open, once in 15 minutes',
    async (m, G, t) => {
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const link = new RegExp(`https://sylo\\.example\\.test/support/[0-9a-f]{32}/t/${ticket.id}$`);

      assert.equal(await m.web.notifyMemberOfReply(ticket, 'reply'), true);
      assert.equal(w.world.dms.length, 1);
      assert.equal(w.world.dms[0].userId, M1);
      const sent = w.world.dms[0].payload;
      assert.match(
        sent.content,
        new RegExp(`^\\*\\*Pixel Harbor\\*\\* staff replied to your ticket #${ticket.id}: `)
      );
      assert.match(sent.content, link);
      assert.deepEqual(sent.allowedMentions, { parse: [] });
      assert.equal(sent.content.includes('Nova'), false);

      // once per ticket every 15 minutes
      assert.equal(await m.web.notifyMemberOfReply(ticket, 'reply'), false);
      assert.equal(await m.web.notifyMemberOfReply(ticket, 'reply'), false);
      t.mock.timers.tick(14 * 60_000);
      assert.equal(await m.web.notifyMemberOfReply(ticket, 'reply'), false);
      t.mock.timers.tick(61_000);
      assert.equal(await m.web.notifyMemberOfReply(ticket, 'solved'), true);
      assert.match(
        w.world.dms[1].payload.content,
        new RegExp(`staff marked your ticket #${ticket.id} as solved: `)
      );
      assert.equal(w.world.dms.length, 2);

      // another ticket has its own window
      const second = (await open(m, w, w.m1, 'second', w.help)).ticket;
      assert.equal(await m.web.notifyMemberOfReply(second, 'reply'), true);

      // the page is open: no DM
      const third = (await open(m, w, w.m2, 'bea')).ticket;
      const res = fakeRes();
      m.hub.subscribe(m.hub.memberTopic(G, M2), res, { owner: 'bea' });
      assert.equal(await m.web.notifyMemberOfReply(third, 'reply'), false);
      res.emit('close');
      assert.equal(await m.web.notifyMemberOfReply(third, 'reply'), true, 'closed page: the DM goes');
      t.mock.timers.reset();
    }
  );

  add(
    'DM to the member: off with the setting, a failing DM is ignored, a DM ticket never gets one',
    async (m, G) => {
      const off = await env(m, G, { web: { dmOnReply: false } });
      const t1 = (await open(m, off)).ticket;
      assert.equal(await m.web.notifyMemberOfReply(t1, 'reply'), false);
      assert.equal(off.world.dms.length, 0);

      const w = await env(m, `${G}0`, { with: off });
      const t2 = (await open(m, w)).ticket;
      w.world.dmFails.add(M1);
      assert.equal(await m.web.notifyMemberOfReply(t2, 'reply'), false, 'ignored, not thrown');
      const dm = await m.tk.createTicket(`${G}0`, M2);
      assert.equal(await m.web.notifyMemberOfReply(dm, 'reply'), false);
      assert.equal(await m.web.notifyMemberOfReply(undefined, 'reply'), false);
      // a staff reply triggers it in the background, and a failing DM does not fail the reply
      const t3 = (await open(m, w, w.m2, 'hi')).ticket;
      const reply = await m.web.addStaffWebReply({
        guildId: `${G}0`,
        ticket: t3,
        staffId: NOVA,
        content: 'on it',
      });
      assert.equal(reply.ok, true);
      await m.web.flushBackground();
      assert.equal(w.world.dms.filter((d) => d.userId === M2).length, 1, 'the staff reply sent the DM');
      assert.equal(w.world.dms.find((d) => d.userId === M2).payload.content.includes('on it'), false);
    }
  );

  // ---------------------------------------------------------------------------------------------------- the hub never gets content

  add('no stream ever hears a message or a note text, whoever listens', async (m, G) => {
    const w = await env(m, G);
    const { member, staff } = streams(m, G, { level: 'edit' });
    const stranger = fakeRes();
    m.hub.subscribe(m.hub.memberTopic(G, M2), stranger, { owner: 'bea' });
    const image = await picture(m);
    const r = await m.web.startWebTicket({
      guild: w.guild,
      member: w.m1,
      categoryId: w.report,
      content: 'SECRET-OPENING',
      image,
    });
    const ticket = r.ticket;
    await m.web.addMemberMessage({
      ticket: await m.tk.getMemberTicket(G, M1, ticket.id),
      member: w.m1,
      content: 'SECRET-FOLLOWUP',
    });
    await m.web.addStaffNote({ guildId: G, ticket, staffId: NOVA, content: 'SECRET-NOTE' });
    await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'SECRET-REPLY' });
    await m.web.assignTicket({ guild: w.guild, ticket, actorId: NOVA, assigneeId: BOLT, expected: null });
    await m.web.setTicketStatus({
      guildId: G,
      ticket,
      staffId: NOVA,
      status: 'solved',
      content: 'SECRET-CLOSING',
    });
    await m.web.staffTyping({ guild: w.guild, ticket, staffId: BOLT });
    for (const res of [member, staff, stranger]) assert.equal(res.text().includes('SECRET'), false);
    assert.equal(stranger.events().length, 0, 'another member hears nothing at all');
    assert.ok(member.events().length > 5 && staff.events().length > 5);
    for (const e of [...member.events(), ...staff.events()]) {
      assert.deepEqual(
        Object.keys(e.data).filter(
          (k) =>
            ![
              'ticketId',
              'id',
              'change',
              'status',
              'waitingOn',
              'name',
              'side',
              'reason',
              'staffId',
            ].includes(k)
        ),
        [],
        `${e.event} carries only ids and states`
      );
    }
  });

  // ---------------------------------------------------------------------------------------------------- the DM path

  add('a DM to the bot never lands in a web ticket', async (m, G) => {
    const w = await env(m, G);
    const web = (await open(m, w)).ticket;
    const before = (await m.tk.ticketMessages(web.id)).length;
    const user = { id: M1, tag: 'Ada#0001', send: async () => {} };
    const dm = await m.tickets.ingestUserDM(w.guild, user, { content: 'a DM', attachments: [] });
    assert.notEqual(dm.id, web.id);
    assert.equal(dm.source, 'dm');
    assert.equal((await m.tk.ticketMessages(web.id)).length, before, 'the web ticket is untouched');
    assert.deepEqual(
      (await m.tk.ticketMessages(dm.id)).map((x) => x.content),
      ['a DM']
    );
    const again = await m.tickets.ingestUserDM(w.guild, user, { content: 'second DM', attachments: [] });
    assert.equal(again.id, dm.id, 'the DM ticket is the one that continues');
    assert.equal((await m.tk.getTicket(web.id)).waiting_on, 'staff');
  });

  add(
    'a DM sets waiting_on and tells the inbox; a staff reply by DM sets waiting_on to the member; close tells the inbox',
    async (m, G) => {
      const w = await env(m, G);
      const { staff } = streams(m, G);
      const user = { id: M1, tag: 'Ada#0001', send: async () => {} };
      const first = await m.tickets.ingestUserDM(w.guild, user, { content: 'hello', attachments: [] });
      assert.equal(first.waiting_on, 'staff');
      const firstMsg = (await m.tk.ticketMessages(first.id)).at(-1);
      assert.deepEqual(staff.events(), [
        { event: 'message', data: { ticketId: first.id, id: firstMsg.id } },
        { event: 'ticket', data: { ticketId: first.id, change: 'created' } },
      ]);
      staff.chunks.length = 0;
      // staff reply by DM (the user fetch finds a user that can be sent to)
      const reply = await m.tickets.relayStaffReply(first, NOVA, 'we are looking');
      assert.equal(reply.delivered, true);
      assert.equal((await m.tk.getTicket(first.id)).waiting_on, 'member');
      assert.deepEqual(names(staff), ['message', 'ticket']);
      assert.equal(
        w.world.dms.at(-1).payload.embeds[0].data.description,
        'we are looking',
        'a DM ticket still sends the text as a DM'
      );
      // the member writes again: back to staff, a reply (not a new ticket)
      staff.chunks.length = 0;
      await m.tickets.ingestUserDM(w.guild, user, { content: 'thanks', attachments: [] });
      assert.equal((await m.tk.getTicket(first.id)).waiting_on, 'staff');
      assert.deepEqual(staff.events().at(-1).data.change, 'message');
      // close
      staff.chunks.length = 0;
      await m.tickets.closeTicketWithNotice(await m.tk.getTicket(first.id), NOVA, 'all done');
      assert.equal((await m.tk.getTicket(first.id)).status, 'closed');
      assert.deepEqual(staff.events().at(-1), {
        event: 'ticket',
        data: { ticketId: first.id, change: 'status' },
      });
    }
  );

  add(
    'relayStaffReply and closeTicketWithNotice on a web ticket go to the web path: no DM with the text',
    async (m, G) => {
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      const reply = await m.tickets.relayStaffReply(ticket, NOVA, 'old-style reply');
      assert.equal(reply.delivered, true);
      assert.equal(
        (await m.tk.memberTicketMessages(G, M1, ticket.id)).some((x) => x.content === 'old-style reply'),
        true
      );
      assert.equal((await m.tk.getTicket(ticket.id)).waiting_on, 'member');
      await m.tickets.closeTicketWithNotice(await m.tk.getTicket(ticket.id), NOVA, 'closing text');
      assert.equal((await m.tk.getTicket(ticket.id)).status, 'closed');
      await m.web.flushBackground();
      for (const dm of w.world.dms) {
        const body = JSON.stringify(dm.payload);
        assert.equal(body.includes('old-style reply') || body.includes('closing text'), false);
        assert.equal(dm.payload.files, undefined, 'no transcript is attached for a web ticket');
      }
      // a closed web ticket: relayStaffReply says it was not delivered, and writes nothing
      const count = (await m.tk.ticketMessages(ticket.id)).length;
      assert.equal(
        (await m.tickets.relayStaffReply(await m.tk.getTicket(ticket.id), NOVA, 'late')).delivered,
        false
      );
      assert.equal((await m.tk.ticketMessages(ticket.id)).length, count);
    }
  );

  // ---------------------------------------------------------------------------------------------------- review round 1

  add(
    'staff core functions work in the server of the call only: a ticket of another server is "gone", whatever the object says',
    async (m, G) => {
      const w = await env(m, G);
      const other = await env(m, `${G}0`, { with: w });
      const ticket = (await open(m, w)).ticket;
      const foreign = (await open(m, other, other.m1, 'elsewhere')).ticket;
      const before = (await m.tk.ticketMessages(foreign.id)).length;
      const forged = { ...foreign, guild_id: G }; // an object that claims to be in this server
      for (const ticketArg of [foreign, forged, { id: foreign.id }]) {
        const label = JSON.stringify(Object.keys(ticketArg));
        const call = { guildId: G, ticket: ticketArg, staffId: NOVA };
        assert.equal(
          (await m.web.addStaffWebReply({ ...call, content: 'x' })).reason,
          'gone',
          `reply ${label}`
        );
        assert.equal((await m.web.addStaffNote({ ...call, content: 'x' })).reason, 'gone', `note ${label}`);
        assert.equal(
          (await m.web.setTicketStatus({ ...call, status: 'solved' })).reason,
          'gone',
          `status ${label}`
        );
        assert.equal(
          (await m.web.setTicketCategory({ ...call, categoryId: w.help })).reason,
          'gone',
          `category ${label}`
        );
        assert.equal(
          (
            await m.web.assignTicket({
              guild: w.guild,
              ticket: ticketArg,
              actorId: NOVA,
              assigneeId: NOVA,
              expected: null,
            })
          ).reason,
          'gone',
          `assign ${label}`
        );
        assert.equal(
          (await m.web.staffTyping({ guild: w.guild, ticket: ticketArg, staffId: NOVA })).reason,
          'gone',
          `typing ${label}`
        );
      }
      const after = await m.tk.getTicket(foreign.id);
      assert.equal((await m.tk.ticketMessages(foreign.id)).length, before, 'nothing was written');
      assert.equal(after.status, 'open');
      assert.equal(after.assignee_id, null);
      assert.equal((await m.tw.notesFor(foreign.id, `${G}0`)).length, 0);
      // the same calls in the right server work
      assert.equal(
        (await m.web.addStaffNote({ guildId: `${G}0`, ticket: foreign, staffId: NOVA, content: 'ok' })).ok,
        true
      );
      // the server of the call is required, and is a string
      for (const guildId of [undefined, null, '', 42]) {
        await assert.rejects(
          () => m.web.addStaffNote({ guildId, ticket, staffId: NOVA, content: 'x' }),
          TypeError,
          String(guildId)
        );
        await assert.rejects(
          () => m.web.addStaffWebReply({ guildId, ticket, staffId: NOVA, content: 'x' }),
          TypeError
        );
        await assert.rejects(
          () => m.web.setTicketStatus({ guildId, ticket, staffId: NOVA, status: 'open' }),
          TypeError
        );
        await assert.rejects(
          () => m.web.setTicketCategory({ guildId, ticket, categoryId: w.help }),
          TypeError
        );
      }
    }
  );

  add(
    '"joined": two first replies from one person write one line, and a reply that loses the collision writes none',
    async (m, G) => {
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      const joined = async (who) =>
        (await m.tk.ticketMessages(ticket.id)).filter(
          (x) => x.author_kind === 'system' && x.content === 'joined' && x.author_id === who
        );
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: `r${i}` })
        )
      );
      assert.equal(results.filter((r) => r.ok).length, 6);
      assert.equal((await joined(NOVA)).length, 1, 'one "joined" line for six first replies');
      // a loser leaves no line
      const seen = (await m.tk.ticketMessages(ticket.id)).at(-1).id;
      await m.web.addStaffWebReply({ guildId: G, ticket, staffId: NOVA, content: 'wins', seenUpTo: seen });
      const lost = await m.web.addStaffWebReply({
        guildId: G,
        ticket,
        staffId: BOLT,
        content: 'loses',
        seenUpTo: seen,
      });
      assert.equal(lost.conflict, true);
      assert.equal((await joined(BOLT)).length, 0);
      // events: the member heard exactly the lines that were written
      const { member } = streams(m, G);
      await m.web.addStaffWebReply({ guildId: G, ticket, staffId: BOLT, content: 'now bolt' });
      const joinedIds = (await joined(BOLT)).map((x) => x.id);
      assert.equal(joinedIds.length, 1);
      assert.ok(member.events().some((e) => e.event === 'message' && e.data.id === joinedIds[0]));
    }
  );

  add(
    'a member message cannot land in a ticket that was just closed, and closing twice writes one closing line',
    async (m, G) => {
      const w = await env(m, G, { web: { maxOpenPerMember: 10 } });
      const { staff } = streams(m, G);
      for (let round = 0; round < 10; round++) {
        const t = (await open(m, w, w.makeMember(`81000000000009${String(round).padStart(4, '0')}`), 'hi'))
          .ticket;
        const member = w.members.get(t.user_id);
        const own = await m.tk.getMemberTicket(G, member.id, t.id);
        const [, ...posts] = await Promise.all([
          m.tickets.closeTicketWithNotice(own, NOVA, 'done'),
          ...Array.from({ length: 4 }, (_, i) =>
            m.web.addMemberMessage({ ticket: own, member, content: `m${i}` })
          ),
        ]);
        assert.equal((await m.tk.getTicket(t.id)).status, 'closed');
        const late = await m.web.addMemberMessage({ ticket: own, member, content: 'late' });
        assert.deepEqual([late.ok, late.reason], [false, 'closed']);
        for (const p of posts)
          assert.ok(p.ok || p.reason === 'closed' || p.reason === 'rate', JSON.stringify(p));
        const lines = (await m.tk.ticketMessages(t.id)).filter(
          (x) => x.content === 'Ticket closed by staff.'
        );
        assert.equal(lines.length, 1, `round ${round}`);
      }
      // two closes at once
      const t = (await open(m, w, w.m2, 'bea')).ticket;
      staff.chunks.length = 0;
      await Promise.all(
        Array.from({ length: 4 }, () =>
          m.web.setTicketStatus({
            guildId: G,
            ticket: t,
            staffId: NOVA,
            status: 'solved',
            content: 'closing',
          })
        )
      );
      const msgs = await m.tk.ticketMessages(t.id);
      assert.equal(msgs.filter((x) => x.content === 'Ticket closed by staff.').length, 1);
      assert.equal(
        msgs.filter((x) => x.author_kind === 'staff' && x.content === 'closing').length,
        1,
        'one closing message'
      );
      assert.equal(
        staff.events().filter((e) => e.event === 'ticket' && e.data.change === 'status').length,
        1,
        'one event'
      );
    }
  );

  add('closing a DM ticket twice sends one transcript and writes one closing line', async (m, G) => {
    const w = await env(m, G);
    const dm = await m.tk.createTicket(G, M1);
    await m.tk.addTicketMessage(dm.id, { authorId: M1, authorKind: 'user', content: 'hello' });
    await Promise.all(Array.from({ length: 3 }, () => m.tickets.closeTicketWithNotice(dm, NOVA, 'bye')));
    assert.equal(
      (await m.tk.ticketMessages(dm.id)).filter((x) => x.content === 'Ticket closed by staff.').length,
      1
    );
    assert.equal((await m.tk.ticketMessages(dm.id)).filter((x) => x.content === 'bye').length, 1);
    assert.equal(w.world.dms.filter((d) => d.userId === M1).length, 1);
  });

  add('typing does nothing when web tickets are switched off', async (m, G) => {
    const w = await env(m, G);
    const { staff } = streams(m, G, { level: 'inbox' });
    const ticket = (await open(m, w)).ticket;
    const own = await m.tk.getMemberTicket(G, M1, ticket.id);
    await m.setGuildModule(G, 'tickets', {
      enabled: true,
      config: m.normaliseTicketsConfig({
        notifyChannel: CHANNEL,
        staffRoles: [STAFF_ROLE],
        web: { enabled: false },
      }),
    });
    staff.chunks.length = 0;
    assert.deepEqual(await m.web.memberTyping({ ticket: own, member: w.m1 }), { ok: true, sent: false });
    assert.deepEqual(staff.events(), []);
  });

  add('the notification line escapes the member’s tag', async (m, G) => {
    const w = await env(m, G);
    const evil = w.makeMember('810000000000000777', { name: '**bold** _it_ @everyone' });
    await open(m, w, evil, 'hello');
    await m.web.flushBackground();
    const line = w.world.posts[0].content;
    assert.ok(line.includes('\\*\\*bold\\*\\* \\_it\\_ @everyone#0001'), line);
    assert.equal(line.includes('**bold**'), false);
    assert.deepEqual(w.world.posts[0].allowedMentions, { parse: [] });
  });

  add('/forget closes the member’s open streams and leaves other people’s alone', async (m, G) => {
    const w = await env(m, G);
    const mine = fakeRes();
    const bea = fakeRes();
    const staff = fakeRes();
    m.hub.subscribe(m.hub.memberTopic(G, M1), mine, { owner: 'a' });
    m.hub.subscribe(m.hub.memberTopic(G, M2), bea, { owner: 'b' });
    m.hub.subscribe(m.hub.staffTopic(G), staff, { owner: 'c', level: 'edit' });
    await open(m, w);
    mine.chunks.length = 0;
    await m.purge.forgetUser(G, M1);
    assert.deepEqual(mine.events(), [{ event: 'bye', data: { reason: 'forgotten' } }]);
    assert.equal(mine.writableEnded, true);
    assert.equal(bea.writableEnded, false);
    assert.equal(staff.writableEnded, false);
    assert.equal((await m.tk.memberTickets(G, M1)).length, 0, 'and the tickets are gone');
  });

  add(
    'a write that waits too long for a lock is answered "busy", with nothing written (Postgres)',
    async (m, G) => {
      // SQLite has one connection and no lock to wait for: this is the Postgres behaviour.
      if (!process.env.DATABASE_URL) return;
      const { transaction } = await import('../../src/db/driver.js');
      const w = await env(m, G);
      const ticket = (await open(m, w)).ticket;
      const own = await m.tk.getMemberTicket(G, M1, ticket.id);
      const before = (await m.tk.ticketMessages(ticket.id)).length;
      const old = m.tk.lockSettings.timeoutMs;
      m.tk.lockSettings.timeoutMs = 150;
      /** Hold a lock for 600 ms in a transaction of its own while `write` runs. */
      const whileHeld = async (key, write) => {
        let acquired;
        const got = new Promise((resolve) => (acquired = resolve));
        const holder = transaction(function* (tx) {
          yield tx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', key);
          acquired();
          yield tx.get('SELECT pg_sleep(?)', 0.6);
        });
        await got;
        const started = Date.now();
        const result = await write();
        const waited = Date.now() - started;
        await holder;
        return { result, waited };
      };
      try {
        const msg = await whileHeld(m.tk.ticketLockKey(ticket.id), () =>
          m.web.addMemberMessage({ ticket: own, member: w.m1, content: 'while it is locked' })
        );
        assert.equal(msg.result.ok, false);
        assert.deepEqual([msg.result.reason, msg.result.status], ['busy', 503]);
        assert.ok(msg.waited < 450, `gave up after ${msg.waited} ms, not after the hold`);
        const reply = await whileHeld(m.tk.ticketLockKey(ticket.id), () =>
          m.web.addStaffWebReply({ guildId: G, ticket: own, staffId: NOVA, content: 'also locked' })
        );
        assert.deepEqual([reply.result.reason, reply.result.status], ['busy', 503]);
        // The member's own limit lock (a new conversation) is bounded the same way, and the image of a refused write is gone.
        const start = await whileHeld(`web-ticket:${G}:${M2}`, async () =>
          m.web.startWebTicket({
            guild: w.guild,
            member: w.m2,
            categoryId: w.report,
            content: 'a first message',
            image: await picture(m),
          })
        );
        assert.deepEqual([start.result.reason, start.result.status], ['busy', 503]);
        assert.deepEqual(filesOf(m, G), [], 'no file is left behind');
        assert.equal((await m.tk.memberTickets(G, M2)).length, 0);
        assert.equal((await m.tk.ticketMessages(ticket.id)).length, before, 'nothing was written');
        // And when the lock is free again, the same writes go through.
        assert.equal((await m.web.addMemberMessage({ ticket: own, member: w.m1, content: 'now' })).ok, true);
      } finally {
        m.tk.lockSettings.timeoutMs = old;
      }
    }
  );

  return cases;
}
