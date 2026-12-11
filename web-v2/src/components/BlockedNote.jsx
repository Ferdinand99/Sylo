import { useOperator } from '../useOperator.js';

// The privileged intents as the Discord Developer Portal names their switches (Bot → Privileged Gateway Intents).
const INTENT_LABELS = {
  GuildPresences: 'Presence Intent',
  GuildMembers: 'Server Members Intent',
  MessageContent: 'Message Content Intent',
};

/** "Presence Intent", "Presence Intent and Server Members Intent", ... in the Developer Portal's words. */
export function intentList(intents = []) {
  const names = intents.map((i) => INTENT_LABELS[i] ?? i);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
}

/**
 * Why a module can't run: the bot lacks a gateway permission ("intent") that only whoever runs this
 * Sylo can switch on. Admins get a plain sentence; the bot owner also gets the permission names and
 * where to read how.
 */
export default function BlockedNote({ intents }) {
  const operator = useOperator();
  return operator ? (
    <>
      Needs the {intentList(intents)}. Switch {intents.length > 1 ? 'them' : 'it'} on for the bot in the
      Discord Developer Portal, then restart Sylo (see docs/self-hosting.md).
    </>
  ) : (
    <>Sylo can't run this module yet. The bot owner has to allow a permission for it first.</>
  );
}
