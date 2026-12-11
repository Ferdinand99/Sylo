// Import before oauthApp.js: the login helper deletes DASHBOARD_URL unless this variable says to keep one. Web
// tickets need a public address (the link in the panel and in the DM to the member).
process.env.SYLO_TEST_DASHBOARD_URL = 'http://sylo.example.test';
// http, not https: a secure session cookie would not come back over the plain-http test server.
