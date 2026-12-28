import {
  createBrowserRouter,
  createRoutesFromElements,
  RouterProvider,
  Route,
  Navigate,
  useParams,
} from 'react-router-dom';
import { lazy } from 'react';
import Shell from './components/Shell.jsx';
import MemberShell from './components/MemberShell.jsx';
import SupportShell from './components/SupportShell.jsx';
import RouteError from './components/RouteError.jsx';
import NotFound from './components/NotFound.jsx';
import GuildPicker from './pages/GuildPicker.jsx';
import GuildHome from './pages/GuildHome.jsx';
const Leaderboard = lazy(() => import('./pages/Leaderboard.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const Personalizer = lazy(() => import('./pages/Personalizer.jsx'));
const Account = lazy(() => import('./pages/Account.jsx'));
const Health = lazy(() => import('./pages/Health.jsx'));
const Stats = lazy(() => import('./pages/Stats.jsx'));
const Servers = lazy(() => import('./pages/Servers.jsx'));
const CommandList = lazy(() => import('./pages/CommandList.jsx'));
const Roadmap = lazy(() => import('./pages/Roadmap.jsx'));
const RoadmapAdmin = lazy(() => import('./pages/RoadmapAdmin.jsx'));
const ModulePage = lazy(() => import('./pages/ModulePage.jsx'));
const Messages = lazy(() => import('./pages/Messages.jsx'));
const MessageBuilder = lazy(() => import('./pages/MessageBuilder.jsx'));
const Insights = lazy(() => import('./pages/Insights.jsx'));
const AppealsReview = lazy(() => import('./pages/AppealsReview.jsx'));
const TicketsInbox = lazy(() => import('./pages/TicketsInbox.jsx'));
const InboxEmpty = lazy(() => import('./pages/TicketsInbox.jsx').then((m) => ({ default: m.InboxEmpty })));
const TicketView = lazy(() => import('./pages/TicketView.jsx'));
const ModerationHub = lazy(() => import('./pages/ModerationHub.jsx'));
const AuditLog = lazy(() => import('./pages/AuditLog.jsx'));
const Changelog = lazy(() => import('./pages/Changelog.jsx'));
const SetupWizard = lazy(() => import('./pages/SetupWizard.jsx'));
const Mirror = lazy(() => import('./pages/Mirror.jsx'));
const MemberData = lazy(() => import('./pages/MemberData.jsx'));
const Shop = lazy(() => import('./pages/Shop.jsx'));
const Apply = lazy(() => import('./pages/Apply.jsx'));
const ApplicationDetail = lazy(() => import('./pages/ApplicationDetail.jsx'));
const Support = lazy(() => import('./pages/Support.jsx'));
const SupportChat = lazy(() => import('./pages/SupportChat.jsx'));

// Old addresses for pages that are now tabs on the Moderation page.
function ToModerationTab({ tab }) {
  const { guildId } = useParams();
  return <Navigate to={`/guilds/${guildId}/moderation/${tab}`} replace />;
}

// A data router (not <BrowserRouter>) so pages can use useBlocker — the
// unsaved-changes guard in components/useUnsavedChangesGuard.js. Pages other
// than the picker and Overview load on first visit (Shell wraps the outlet in
// Suspense). RouteError catches a page that throws — or a page chunk that no
// longer exists after a deploy — inside the Shell, so the sidebar stays.
export const appRoutes = (
  <>
    {/* The web shop is for the members of a server, not only its admins: its own light layout. */}
    <Route path="shop/:guildId" element={<MemberShell />} errorElement={<RouteError />}>
      <Route index element={<Shop />} />
    </Route>
    {/* So is the web form of an application. */}
    <Route path="apply/:guildId/:formId" element={<MemberShell />} errorElement={<RouteError />}>
      <Route index element={<Apply />} />
    </Route>
    {/* And web tickets: the member's start page and chat, in a layout of their own (the server's look, no dashboard menu). */}
    <Route id="support" path="support/:token" element={<SupportShell />} errorElement={<RouteError />}>
      <Route id="support-home" index element={<Support />} />
      <Route id="support-chat" path="t/:ticketId" element={<SupportChat />} />
      <Route id="support-draft" path="new/:categoryId" element={<SupportChat />} />
    </Route>
    <Route element={<Shell />} errorElement={<RouteError />}>
      <Route errorElement={<RouteError />}>
        <Route index element={<GuildPicker />} />
        <Route path="guilds/:guildId" element={<GuildHome />} />
        <Route path="guilds/:guildId/leaderboard" element={<Leaderboard />} />
        <Route path="guilds/:guildId/settings" element={<Settings />} />
        <Route path="guilds/:guildId/audit" element={<AuditLog />} />
        <Route path="guilds/:guildId/setup" element={<SetupWizard />} />
        <Route path="guilds/:guildId/mirror" element={<Mirror />} />
        <Route path="guilds/:guildId/member-data" element={<MemberData />} />
        <Route path="guilds/:guildId/m/:moduleId" element={<ModulePage />} />
        <Route path="guilds/:guildId/applications/:submissionId" element={<ApplicationDetail />} />
        <Route path="guilds/:guildId/messages" element={<Messages />} />
        <Route path="guilds/:guildId/messages/:id" element={<MessageBuilder />} />
        <Route path="guilds/:guildId/insights" element={<Insights />} />
        <Route path="guilds/:guildId/commands" element={<ToModerationTab tab="commands" />} />
        <Route path="guilds/:guildId/m/automod" element={<ToModerationTab tab="automod" />} />
        <Route path="guilds/:guildId/m/moderation" element={<ToModerationTab tab="actions" />} />
        <Route path="guilds/:guildId/m/logging" element={<ToModerationTab tab="logging" />} />
        <Route path="guilds/:guildId/appeals" element={<AppealsReview />} />
        {/* The inbox is the layout: the list stays while the conversation beside it changes. */}
        <Route id="inbox" path="guilds/:guildId/tickets" element={<TicketsInbox />}>
          <Route id="inbox-empty" index element={<InboxEmpty />} />
          {/* Absolute: a relative path here would be joined to the parent's (guilds/:id/tickets/guilds/:id/...). */}
          <Route id="inbox-ticket" path="/guilds/:guildId/tickets/:ticketId" element={<TicketView />} />
        </Route>
        <Route path="guilds/:guildId/moderation/:tab?" element={<ModerationHub />} />
        <Route path="account" element={<Account />} />
        <Route path="settings" element={<Personalizer />} />
        <Route path="commands" element={<CommandList />} />
        <Route path="roadmap" element={<Roadmap />} />
        <Route path="changelog" element={<Changelog />} />
        <Route path="roadmap/admin" element={<RoadmapAdmin />} />
        <Route path="health" element={<Health />} />
        <Route path="stats" element={<Stats />} />
        <Route path="servers" element={<Servers />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Route>
  </>
);

/** The address prefix the dashboard is served under (src/web/server.js mounts it there). */
export const ROUTER_BASENAME = '/v2';
const router = createBrowserRouter(createRoutesFromElements(appRoutes), { basename: ROUTER_BASENAME });

export default function App() {
  return <RouterProvider router={router} />;
}
