// Import before anything that loads src/config.js: gives the instance a public address and both dashboard logins, so
// code that checks "can web tickets work here" (and builds links to the dashboard) sees a normal hosted instance. A test
// of the module functions needs this without starting the whole web app (helpers/oauthApp.js does the same for those).
process.env.DISCORD_TOKEN = 'dtoken.test';
process.env.DISCORD_CLIENT_ID = '123456789012345678';
process.env.DISCORD_CLIENT_SECRET = 'discord-secret';
process.env.FLUXER_TOKEN = 'ftoken.test';
process.env.FLUXER_CLIENT_ID = '223456789012345678';
process.env.FLUXER_CLIENT_SECRET = 'fluxer-secret';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.DASHBOARD_URL = 'https://sylo.example.test';
