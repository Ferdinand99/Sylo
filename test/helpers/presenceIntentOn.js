// Import before anything that loads src/config.js: the bot then runs with the Presence intent
// (INTENT_GUILD_PRESENCES=true), which is off by default, as the hosted Sylo sets it.
process.env.INTENT_GUILD_PRESENCES = 'true';
