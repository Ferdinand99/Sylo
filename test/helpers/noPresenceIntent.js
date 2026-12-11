// Import before anything that loads src/config.js: the bot then runs without the Presence intent
// (INTENT_GUILD_PRESENCES=false), so the live role is blocked and "Online members" cannot be counted.
process.env.INTENT_GUILD_PRESENCES = 'false';
