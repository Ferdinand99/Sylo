// Loads every module implementation for its side-effect handler registration.
// Imported once from bot/events/moduleEvents.js.
import './logging.js';
import './welcome.js';
import './roles.js';
import './sticky.js';
import './counting.js';
import './automod.js';
import './honeypot.js';
import './customCommands.js';
import './scheduledMessages.js';
import './leveling.js';
import './autoresponder.js';
import './autoReact.js';
import './verification.js';
import './afk.js';
import './serverStats.js';
import './freeGames.js';
import './appeals.js';
import './tempVoice.js';
import './starboard.js';
import './inviteTracker.js';
import './polls.js';
import './twitchAlerts.js';
import './youtubeAlerts.js';
import './youtubeWebsub.js';
import './kickAlerts.js';
import './rss.js';
import './appleConnect.js';
import './insights.js';
import './giveaways.js';
import './events.js';
import './suggestions.js';
import './tempRoles.js';
import './autoThreads.js';
import './liveRole.js';
import './quoteBoard.js';
import './introductions.js';
import './applications.js';
import './bridge.js';
import './economy.js';
import './messageCreator.js'; // registers the role-button / role-select component handlers
import './moderation.js'; // no gateway handlers, but runs the temporary-ban expiry loop
import './birthdays.js'; // no gateway handlers, but runs the daily birthday sweep
import './channelCleanup.js'; // no gateway handlers, but runs the scheduled cleanup loop
