// The icon of a form's panel button: reading what staff chose (a Unicode emoji, an emoji of the server, the
// default or none), checking that a server emoji exists and can be used, and drawing it on the panel, also
// as reactions where the panel has no buttons (Fluxer: there every choice needs an emoji, so "none" and a
// server emoji fall back to the default icon).
import './helpers/tmpDb.js';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { planComponents } from '../src/platform/components.js';
import {
  DEFAULT_BUTTON_EMOJI,
  normaliseButtonEmoji,
  normaliseForm,
  parseButtonEmoji,
} from '../src/modules/lib/applicationsForm.js';
import { buttonEmojiProblem, panelEmojiOf, panelPayload, publishError } from '../src/modules/applications.js';
import { CH, dropFakeClient, fakeAppsGuild, runtime } from './helpers/fakeApps.js';
import { QUESTIONS } from './helpers/appsSetup.js';

const HEDGE = '300000000000000001';
const GONE = '300000000000000002';
const SLEEPY = '300000000000000003';
const LOCKED = '300000000000000004';
const OPEN_ROLE = '300000000000000099';

let env;
beforeEach(() => {
  env = fakeAppsGuild();
  const emoji = (id, name, extra = {}) => ({
    id,
    name,
    available: true,
    roles: { cache: new Map() },
    ...extra,
  });
  env.guild.emojis = {
    cache: new Map([
      [HEDGE, emoji(HEDGE, 'hedge')],
      [SLEEPY, emoji(SLEEPY, 'sleepy', { available: false })],
      [LOCKED, emoji(LOCKED, 'locked', { roles: { cache: new Map([[OPEN_ROLE, {}]]) } })],
    ]),
  };
  env.guild.members.me.roles.cache = new Map();
});
afterEach(() => {
  dropFakeClient();
  runtime.clients.fluxer = null;
});

const form = (id, buttonEmoji, over = {}) => ({
  ...normaliseForm({
    name: `Form ${id}`,
    enabled: true,
    pendingChannelId: CH.pending,
    questions: QUESTIONS,
    buttonEmoji,
    ...over,
  }),
  id,
});
const buttons = (payload) => payload.components[0].toJSON().components;

test('a button icon is read as the default, none, one Unicode emoji or a server emoji; anything else is refused', () => {
  assert.deepEqual(parseButtonEmoji(''), { kind: 'default' });
  assert.deepEqual(parseButtonEmoji(undefined), { kind: 'default' });
  assert.deepEqual(parseButtonEmoji('none'), { kind: 'none' });
  assert.deepEqual(parseButtonEmoji(' None '), { kind: 'none' });
  for (const one of ['🎮', '⚠️', '👍🏽', '🇳🇴', '👨‍👩‍👧', '1️⃣', '❤️']) {
    assert.deepEqual(parseButtonEmoji(one), { kind: 'unicode', value: one }, one);
  }
  assert.deepEqual(parseButtonEmoji(`<:hedge:${HEDGE}>`), {
    kind: 'custom',
    value: `<:hedge:${HEDGE}>`,
    id: HEDGE,
    name: 'hedge',
    animated: false,
  });
  assert.equal(parseButtonEmoji(`<a:spin:${HEDGE}>`).animated, true);
  for (const bad of [
    'hello',
    '🎮🎮',
    'a🎮',
    ':hedge:',
    '<:hedge:12>',
    '<:bad name:300000000000000001>',
    '1',
  ]) {
    assert.equal(parseButtonEmoji(bad), null, bad);
  }
});

test('a form keeps its icon as text: empty for the default, and a value that is not an icon is dropped', () => {
  assert.equal(normaliseButtonEmoji('🎮'), '🎮');
  assert.equal(normaliseButtonEmoji('NONE'), 'none');
  assert.equal(normaliseButtonEmoji('not an emoji'), '');
  assert.equal(
    normaliseForm({ name: 'x', buttonEmoji: `<:hedge:${HEDGE}>` }).buttonEmoji,
    `<:hedge:${HEDGE}>`
  );
  assert.equal(
    normaliseForm({ name: 'x' }).buttonEmoji,
    '',
    'a form from before the setting has the default'
  );
});

test('a server emoji must exist in the server, be available and not be limited to roles Sylo lacks', () => {
  assert.equal(buttonEmojiProblem(env.guild, ''), null);
  assert.equal(buttonEmojiProblem(env.guild, 'none'), null);
  assert.equal(buttonEmojiProblem(env.guild, '🎮'), null);
  assert.equal(buttonEmojiProblem(env.guild, `<:hedge:${HEDGE}>`), null);
  assert.match(buttonEmojiProblem(env.guild, 'hello'), /one emoji/);
  assert.match(buttonEmojiProblem(env.guild, `<:gone:${GONE}>`), /not one of this server's emojis/);
  assert.match(buttonEmojiProblem(env.guild, `<:sleepy:${SLEEPY}>`), /cannot be used right now/);
  assert.match(buttonEmojiProblem(env.guild, `<:locked:${LOCKED}>`), /limited to roles Sylo does not have/);
  env.guild.members.me.roles.cache.set(OPEN_ROLE, {});
  assert.equal(buttonEmojiProblem(env.guild, `<:locked:${LOCKED}>`), null, 'Sylo has one of the roles');
});

test('on Fluxer the panel is reactions, so a server emoji is refused there', () => {
  runtime.clients.fluxer = env.client;
  assert.match(buttonEmojiProblem(env.guild, `<:hedge:${HEDGE}>`), /Fluxer/);
  assert.equal(buttonEmojiProblem(env.guild, '🎮'), null);
  assert.equal(buttonEmojiProblem(env.guild, 'none'), null);
});

test('only emoji from the Unicode list are taken; a symbol without its variation selector is stored with it', () => {
  const selector = String.fromCodePoint(0xfe0f);
  assert.deepEqual(parseButtonEmoji('⚠'), { kind: 'unicode', value: `⚠${selector}` });
  assert.equal(normaliseButtonEmoji('❤'), `❤${selector}`);
  // A reserved pictograph (no emoji yet) and a plain symbol that is no emoji are refused when the form is saved,
  // not by Discord when the panel is published.
  assert.equal(parseButtonEmoji(String.fromCodePoint(0x1fc00)), null);
  assert.equal(parseButtonEmoji('©'.repeat(2)), null);
  assert.equal(parseButtonEmoji('→'), null);
  assert.match(buttonEmojiProblem(env.guild, String.fromCodePoint(0x1fc00)), /one emoji/);
});

test('a skin-tone modifier on its own is a colour swatch, not an icon', () => {
  assert.equal(parseButtonEmoji(String.fromCodePoint(0x1f3fd)), null);
  assert.deepEqual(parseButtonEmoji('👍🏽'), { kind: 'unicode', value: '👍🏽' }, 'on an emoji it is fine');
});

test('when Discord refuses an icon at publish (too new for Discord), the form is named, by its button or menu option', () => {
  const open = [form(1, '🎮'), form(2, '🫩'), form(3, ''), form(4, '🫆'), form(5, ''), form(6, '')];
  const refusal = (path) =>
    Object.assign(new Error(`Invalid Form Body\n${path}[BUTTON_COMPONENT_INVALID_EMOJI]: Invalid emoji`), {
      code: 50035,
    });
  assert.match(
    publishError(refusal('components[0].components[1].emoji.name'), open),
    /Discord did not accept the icon of the form "Form 2"/
  );
  assert.match(
    publishError(refusal('components[0].components[0].options[3].emoji.name'), open),
    /icon of the form "Form 4"/,
    'in the menu, by its option (the path also starts with the first component)'
  );
  assert.match(publishError(refusal('components[0].components[0].options[0].emoji.id'), open), /"Form 1"/);
  assert.match(publishError(new Error('Invalid emoji'), open), /icon of one of the forms on this panel/);
  assert.equal(publishError(new Error('Missing Access'), open), 'Missing Access', 'other errors as they are');
});

test('a server emoji is drawn with the name and the animation the server has for it, not what the text says', () => {
  env.guild.emojis.cache.set(HEDGE, {
    id: HEDGE,
    name: 'hedge_spin',
    animated: true,
    available: true,
    roles: { cache: new Map() },
  });
  const { payload } = panelPayload([form(1, `<:hedge:${HEDGE}>`)], '', { guild: env.guild });
  assert.deepEqual(buttons(payload)[0].emoji, { id: HEDGE, name: 'hedge_spin', animated: true });
});

test('the panel buttons show each form’s icon: the default, none, a Unicode emoji or a server emoji', () => {
  const { payload } = panelPayload(
    [form(1, ''), form(2, 'none'), form(3, '🎮'), form(4, `<:hedge:${HEDGE}>`), form(5, `<:gone:${GONE}>`)],
    'Apply!',
    { guild: env.guild }
  );
  const shown = buttons(payload).map((b) => b.emoji ?? null);
  assert.deepEqual(shown[0], { name: DEFAULT_BUTTON_EMOJI }, 'the default icon, as before');
  assert.equal(shown[1], null, 'none: a button with only its label');
  assert.deepEqual(shown[2], { name: '🎮' });
  assert.deepEqual(shown[3], { id: HEDGE, name: 'hedge', animated: false });
  assert.deepEqual(
    shown[4],
    { name: DEFAULT_BUTTON_EMOJI },
    'an emoji deleted since falls back to the default'
  );
});

test('in the menu (more than five forms) only a chosen icon is shown', () => {
  const forms = [
    form(1, ''),
    form(2, 'none'),
    form(3, '🎮'),
    form(4, `<:hedge:${HEDGE}>`),
    form(5, ''),
    form(6, ''),
  ];
  const { payload } = panelPayload(forms, '', { guild: env.guild });
  const options = payload.components[0].toJSON().components[0].options;
  assert.deepEqual(
    options.map((o) => o.emoji ?? null),
    [null, null, { name: '🎮' }, { id: HEDGE, name: 'hedge', animated: false }, null, null]
  );
});

test('on Fluxer every choice needs a reaction: none and a server emoji fall back to the default icon', () => {
  runtime.clients.fluxer = env.client;
  assert.deepEqual(panelEmojiOf(form(1, 'none'), env.guild, { reactions: true }), {
    name: DEFAULT_BUTTON_EMOJI,
  });
  const { payload } = panelPayload([form(1, 'none'), form(2, '🎮'), form(3, `<:hedge:${HEDGE}>`)], '', {
    guild: env.guild,
  });
  assert.deepEqual(
    buttons(payload).map((b) => b.emoji),
    [{ name: DEFAULT_BUTTON_EMOJI }, { name: '🎮' }, { name: DEFAULT_BUTTON_EMOJI }]
  );
  const plan = planComponents(payload.components);
  assert.deepEqual(
    plan.actions.map((a) => [a.emoji, a.customId]),
    [
      [DEFAULT_BUTTON_EMOJI, 'appp:f:1'],
      ['🎮', 'appp:f:2'],
      ['1️⃣', 'appp:f:3'],
    ],
    'two forms with the default: the second gets the next free number, as before'
  );
});
