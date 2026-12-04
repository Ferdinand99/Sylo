// Import before helpers/oauthApp.js: the test app then runs with a public dashboard address (oauthApp.js removes
// DASHBOARD_URL unless a test file asks for one this way).
process.env.SYLO_TEST_DASHBOARD_URL = 'http://sylo.example.test';
