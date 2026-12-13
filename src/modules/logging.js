// Server logging module: posts member / message / role / channel events to a
// configured log channel. config shape:
//   { channel: "<id>", attachDeletedImages: false, events: { memberJoin, memberLeave,
//     memberBan, memberUnban, memberTimeout, nickChange, roleChange, messageDelete,
//     messageEdit, messageBulkDelete, roleCreateDelete, channelCreateDelete } }
import { EmbedBuilder, AuditLogEvent } from 'discord.js';
import { on } from './dispatch.js';
import { sendToChannel } from './lib/send.js';
import { log as appLog } from '../lib/log.js';
import {
  summariseMessage,
  deletedMessageFields,
  attachmentChanges,
  attachmentChangeFields,
  truncate,
  UNKNOWN_CONTENT,
} from './lib/messageContent.js';
import { fetchImageCopies } from './lib/deletedImages.js';

const COLORS = { add: 0x3fb950, remove: 0xf85149, edit: 0xd29922, info: 0x4aa3df };

/** Every toggle a guild can flip, with a label for the settings panel. */
export const LOG_EVENTS = [
  ['memberJoin', 'Member joined'],
  ['memberLeave', 'Member left'],
  ['memberBan', 'Member banned'],
  ['memberUnban', 'Member unbanned'],
  ['memberTimeout', 'Member timed out / untimed'],
  ['nickChange', 'Nickname changed'],
  ['roleChange', "Member's roles changed"],
  ['messageDelete', 'Message deleted'],
  ['messageEdit', 'Message edited'],
  ['messageBulkDelete', 'Messages bulk-deleted'],
  ['roleCreateDelete', 'Role created / deleted'],
  ['channelCreateDelete', 'Channel created / deleted'],
];

const want = (config, key) => Boolean(config?.channel) && config?.events?.[key];

/**
 * The settings as stored. `attachDeletedImages` keeps its saved value when the input does not mention it
 * (an older client, an old export, an undo of a change from before the option existed).
 * @param {any} input
 * @param {any} [prev]  what is stored now
 */
export function normaliseLoggingConfig(input, prev) {
  const isId = (v) => /^\d{17,20}$/.test(v ?? '');
  const attach =
    input?.attachDeletedImages === undefined ? prev?.attachDeletedImages : input.attachDeletedImages;
  return {
    channel: isId(input?.channel) ? input.channel : '',
    attachDeletedImages: Boolean(attach),
    events: Object.fromEntries(LOG_EVENTS.map(([key]) => [key, Boolean(input?.events?.[key])])),
  };
}

function log(guildId, config, embed, extra = {}) {
  return sendToChannel(guildId, config.channel, { embeds: [embed.setTimestamp(Date.now())], ...extra });
}

function base(color, title) {
  return new EmbedBuilder().setColor(color).setTitle(title);
}

// --- member events -------------------------------------------------------

on('logging', 'guildMemberAdd', (member, config, guildId) => {
  if (!want(config, 'memberJoin')) return;
  const created = Math.floor(member.user.createdTimestamp / 1000);
  return log(
    guildId,
    config,
    base(COLORS.add, 'Member joined')
      .setThumbnail(member.user.displayAvatarURL())
      .setDescription(`${member} · ${member.user.tag} (\`${member.id}\`)`)
      .addFields(
        { name: 'Account created', value: `<t:${created}:R>`, inline: true },
        { name: 'Member count', value: String(member.guild.memberCount), inline: true }
      )
  );
});

on('logging', 'guildMemberRemove', (member, config, guildId) => {
  if (!want(config, 'memberLeave')) return;
  const roles = member.roles?.cache
    ? [...member.roles.cache.filter((r) => r.id !== guildId).values()].map((r) => r.name).join(', ')
    : '';
  return log(
    guildId,
    config,
    base(COLORS.remove, 'Member left')
      .setThumbnail(member.user.displayAvatarURL())
      .setDescription(`${member.user.tag} (\`${member.id}\`)`)
      .addFields({ name: 'Roles', value: truncate(roles || '*none*', 1024) })
  );
});

on('logging', 'guildBanAdd', async (ban, config, guildId) => {
  if (!want(config, 'memberBan')) return;
  let reason = ban.reason;
  if (!reason) {
    const entry = await ban.guild
      .fetchAuditLogs({ type: AuditLogEvent.MemberBanAdd, limit: 1 })
      .then((l) => l.entries.first())
      .catch(() => null);
    if (entry?.target?.id === ban.user.id) reason = entry.reason;
  }
  return log(
    guildId,
    config,
    base(COLORS.remove, 'Member banned')
      .setDescription(`${ban.user.tag} (\`${ban.user.id}\`)`)
      .addFields({ name: 'Reason', value: reason || '*none*' })
  );
});

on('logging', 'guildBanRemove', (ban, config, guildId) => {
  if (!want(config, 'memberUnban')) return;
  return log(
    guildId,
    config,
    base(COLORS.add, 'Member unbanned').setDescription(`${ban.user.tag} (\`${ban.user.id}\`)`)
  );
});

on('logging', 'guildMemberUpdate', ({ old: o, new: n }, config, guildId) => {
  const embeds = [];

  if (want(config, 'nickChange') && o.nickname !== n.nickname) {
    embeds.push(
      base(COLORS.edit, 'Nickname changed')
        .setDescription(`${n} (\`${n.id}\`)`)
        .addFields(
          { name: 'Before', value: o.nickname || '*none*', inline: true },
          { name: 'After', value: n.nickname || '*none*', inline: true }
        )
    );
  }

  if (want(config, 'memberTimeout')) {
    const wasTimedOut = o.communicationDisabledUntilTimestamp > Date.now();
    const isTimedOut = n.communicationDisabledUntilTimestamp > Date.now();
    if (!wasTimedOut && isTimedOut) {
      embeds.push(
        base(COLORS.remove, 'Member timed out')
          .setDescription(`${n} (\`${n.id}\`)`)
          .addFields({
            name: 'Until',
            value: `<t:${Math.floor(n.communicationDisabledUntilTimestamp / 1000)}:F>`,
          })
      );
    } else if (wasTimedOut && !isTimedOut) {
      embeds.push(base(COLORS.add, 'Timeout removed').setDescription(`${n} (\`${n.id}\`)`));
    }
  }

  if (want(config, 'roleChange') && o.roles?.cache && n.roles?.cache) {
    const added = [...n.roles.cache.filter((r) => !o.roles.cache.has(r.id)).values()];
    const removed = [...o.roles.cache.filter((r) => !n.roles.cache.has(r.id)).values()];
    if (added.length || removed.length) {
      const e = base(COLORS.info, "Member's roles changed").setDescription(`${n} (\`${n.id}\`)`);
      if (added.length) e.addFields({ name: 'Added', value: added.map((r) => `${r}`).join(' ') });
      if (removed.length) e.addFields({ name: 'Removed', value: removed.map((r) => r.name).join(', ') });
      embeds.push(e);
    }
  }

  return Promise.all(embeds.map((e) => log(guildId, config, e)));
});

// --- message events ----------------------------------------------------

/**
 * Post the log entry for a deleted message: its text, and what it carried besides (attachments, stickers,
 * embeds). With the "attach a copy of deleted images" option on, the images are fetched first (a download
 * cap and a time limit apply) and go along as files; whatever cannot be had is named in the entry.
 * @param {any} message
 * @param {any} config
 * @param {string} guildId
 * @param {{ download?: Function, limits?: object }} [copyOpts]  for tests
 */
export async function logDeletedMessage(message, config, guildId, copyOpts) {
  const summary = summariseMessage(message);
  const build = (notes) => {
    const embed = base(COLORS.remove, 'Message deleted')
      .setDescription(`In ${message.channel} by ${message.author ? message.author.tag : 'unknown'}`)
      .addFields(...deletedMessageFields(summary));
    if (notes.length) embed.addFields({ name: 'Image copies', value: truncate(notes.join('\n')) });
    return embed;
  };

  const notes = [];
  let files = [];
  if (config.attachDeletedImages && summary.attachments.some((a) => a.kind === 'image')) {
    try {
      const copies = await fetchImageCopies(summary.attachments, copyOpts);
      files = copies.files;
      if (files.length)
        notes.push(`Attached below: ${files.length} ${files.length === 1 ? 'image' : 'images'}.`);
      for (const s of copies.skipped)
        notes.push(`Not attached: \`${s.name.replace(/`/g, "'")}\` (${s.reason})`);
    } catch (err) {
      appLog.warn('logging', 'copying deleted images failed:', err);
      notes.push('Not attached: the copy could not be made.');
    }
  }

  const sent = await log(guildId, config, build(notes), files.length ? { files } : {});
  // No permission to attach files here: the entry is still worth more without them.
  if (!sent && files.length) {
    return log(
      guildId,
      config,
      build([
        ...notes.filter((n) => !n.startsWith('Attached')),
        'Not attached: Sylo cannot attach files in the log channel.',
      ])
    );
  }
  return sent;
}

on('logging', 'messageDelete', (message, config, guildId) => {
  if (!want(config, 'messageDelete') || message.author?.bot) return;
  // The copies take a moment to download: the entry is posted when they are in, but nothing else waits for it.
  if (config.attachDeletedImages) {
    void logDeletedMessage(message, config, guildId).catch((err) =>
      appLog.error('module:logging', 'messageDelete entry failed:', err)
    );
    return;
  }
  return logDeletedMessage(message, config, guildId);
});

on('logging', 'messageUpdate', ({ old: o, new: n }, config, guildId) => {
  if (!want(config, 'messageEdit') || n.author?.bot) return;
  // `o` is the message as it was before the edit: null (Fluxer) or a partial (discord.js) when Sylo never had it.
  const before = typeof o?.content === 'string' ? o.content : null;
  const after = typeof n.content === 'string' ? n.content : null;
  const textChanged = before !== after;
  const fields = [];
  if (textChanged) {
    fields.push(
      { name: 'Before', value: before === null ? UNKNOWN_CONTENT : truncate(before) },
      { name: 'After', value: after === null ? UNKNOWN_CONTENT : truncate(after) }
    );
  }
  fields.push(...attachmentChangeFields(attachmentChanges(o, n)));
  if (!fields.length) return;
  return log(
    guildId,
    config,
    base(COLORS.edit, 'Message edited')
      .setDescription(`In ${n.channel} by ${n.author?.tag} · [jump](${n.url})`)
      .addFields(...fields)
  );
});

on('logging', 'messageDeleteBulk', ({ messages, channel }, config, guildId) => {
  if (!want(config, 'messageBulkDelete')) return;
  return log(
    guildId,
    config,
    base(COLORS.remove, 'Messages bulk-deleted').setDescription(
      `${messages.size} messages deleted in ${channel}`
    )
  );
});

// --- role / channel events -------------------------------------------

on('logging', 'roleCreate', (role, config, guildId) => {
  if (!want(config, 'roleCreateDelete')) return;
  return log(guildId, config, base(COLORS.add, 'Role created').setDescription(`${role} (\`${role.id}\`)`));
});
on('logging', 'roleDelete', (role, config, guildId) => {
  if (!want(config, 'roleCreateDelete')) return;
  return log(
    guildId,
    config,
    base(COLORS.remove, 'Role deleted').setDescription(`**${role.name}** (\`${role.id}\`)`)
  );
});

on('logging', 'channelCreate', (channel, config, guildId) => {
  if (!want(config, 'channelCreateDelete')) return;
  return log(
    guildId,
    config,
    base(COLORS.add, 'Channel created').setDescription(`${channel} (\`${channel.id}\`)`)
  );
});
on('logging', 'channelDelete', (channel, config, guildId) => {
  if (!want(config, 'channelCreateDelete')) return;
  return log(
    guildId,
    config,
    base(COLORS.remove, 'Channel deleted').setDescription(`**#${channel.name}** (\`${channel.id}\`)`)
  );
});
