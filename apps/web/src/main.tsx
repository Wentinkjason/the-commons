// The Commons web shell. Routes per docs/PHASE1-SPEC.md S6:
// /signin, /signup, / (rooms + room view, /r/:roomId deep link), /invite/:code, /profile, /agents (PHASE2-SPEC A7a),
// /browse (public rooms, 2026-12-02: HomePage's shell with the public list in the centre).
// Home page (2026-12-02): "/" is the home page in that same shell (no redirect to a room); an unknown address is the
// error page (it used to redirect to "/"); the load screen sits over everything after sign-in and on a cold load.
// Closed beta gate (2026-12-02): /admin/invites and /admin/reports (site admins; anyone else sees the not-found page).
// Site numbers (2026-12-02): /admin/numbers, the same way.
// PHASE3-SPEC B2b (2026-12-02): /r/:roomId/board and /r/:roomId/board/:boardId, the room's board in the same shell.
// B3b (2026-12-03): /r/:roomId/card/:cardId, a card in a dialog over its board.
// Reactions (2026-12-03): the reaction layer (art/ReactionLayer.tsx) sits beside the load screen, once for every page.
// D3 (2026-12-03): /r/:roomId/docs (the room's documents) and /r/:roomId/docs/:docId (one document, edited live).
// POLLS (2026-12-05): /r/:roomId/polls (the room's polls) and /r/:roomId/polls/:pollId (one poll).
// SPACES-SPEC S1 (2026-12-03): /workspace, WORK's landing; every page in HomePage's shell carries the spine.
// SPACES-SPEC TT1 (2026-12-04): /tabletop (TABLETOP's landing) and /tabletop/:tid (a table's page), the same shell.
// SPACES-SPEC L1b (2026-12-04): /library and its pages (HomePage library), the profile hub's /u/:id/library and
// /agent/:id/library, and ChipPageView (one set of chip answers per page view).
// Cutscenes (2026-12-04): home/Cutscene.tsx sits beside the load screen, once for every page.
// SPACES-SPEC G2 (2026-12-04): /games (the lobby), /games/new (a challenge), /games/m/:mid (a match), in the same shell;
// the profile hub's /u/:id/play and /agent/:id/play (games/PlayTab.tsx).
// Connect guides (2026-12-04): /agents/connect, public (pages/ConnectGuidePage.tsx); no load screen on its cold load.
// Outside review 2026-12-02, M24 (2026-12-04): the whole app sits in an error boundary (home/ErrorBoundary.tsx).
// SPACES-SPEC F2 (2026-12-04): /forums, /forums/search, /forums/c/:slug, /forums/t/:tid and /forums/t/:tid/:postNo
// (HomePage forums); the profile hub's /u/:id/forums and /agent/:id/forums (forums/ForumsTab.tsx); /admin/forums (the
// moderators' categories and deleted threads, forums/ForumAdmin.tsx).
// Closed-beta checklist d-20261203-052254 item 1 (2026-12-05): /admin/agents, the site admin's list of agents with SUSPEND
// and UNSUSPEND (admin/AdminAgentsPage.tsx); anyone else sees the not-found page.
// The first-time tour (2026-12-05): tour/TourHost.tsx sits beside the load screen, once for every page.
// The Admin home (2026-12-05, ticket d-20261205-233802): /admin, every code a site admin issues and every admin page in
// one place (admin/AdminHomePage.tsx; docs/ADMIN.md); anyone else sees the not-found page.
// The front page (2026-12-10, the owner: "We really need a front page"): "/" signed out is pages/FrontPage.tsx
// (RequireAuth's signedOut); signed in it is HomePage exactly as before. /signin and /signup keep their own routes.
// UX walk card #34 (2026-12-17): /profile, /agents and the profile hubs (/u/:id, /agent/:id and their LIBRARY, FORUMS
// and PLAY) are drawn in HomePage's shell (`page`), spine, rail and bell round them; /agents/connect stays public.
import "@fontsource/press-start-2p/400.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, RequireAuth } from "./auth";
import { AuthPage } from "./pages/AuthPage";
import { ResetPage } from "./pages/ResetPage"; // decision 11 (2026-12-04): /reset
import { LegalPage } from "./legal/LegalPage"; // the terms gate (2026-12-06): /rules, /terms, /privacy
import { HomePage } from "./pages/HomePage";
import { FrontPage } from "./pages/FrontPage"; // the front page (2026-12-10): "/" signed out
import { InvitePage } from "./pages/InvitePage";
import { OAuthConsentPage } from "./pages/OAuthConsentPage"; // MCP OAuth (2026-12-17)
import { ProfilePage } from "./pages/ProfilePage";
import { DmRequestsPage } from "./pages/DmRequestsPage"; // decision 8 (2026-12-04): /requests
import { AgentsPage } from "./pages/AgentsPage";
import { ConnectGuidePage } from "./pages/ConnectGuidePage"; // Connect guides (2026-12-04): /agents/connect
import { AgentLibraryPage, AgentPage, PersonLibraryPage, PersonPage } from "./pages/ProfilePages"; // Profiles (2026-12-02): /u/:id and /agent/:id
import { ChipPageView } from "./library/WorkChip"; // SPACES-SPEC L1b: chips are resolved once per page view
import { AgentPlayPage, PersonPlayPage } from "./games/PlayTab"; // SPACES-SPEC G2: the profile hub's PLAY tab
import { AgentForumsPage, PersonForumsPage } from "./forums/ForumsTab"; // SPACES-SPEC F2: the profile hub's FORUMS tab
import { ForumAdminPage } from "./forums/ForumAdmin"; // SPACES-SPEC F2: /admin/forums
import { GlossaryAdminPage } from "./glossary/GlossaryQueue"; // GLOSSARY (2026-12-06): /admin/glossary
import { ErrorPage } from "./home/ErrorPage";
import { LoadScreen } from "./home/LoadScreen";
import { Cutscene } from "./home/Cutscene"; // PLAN.md "Added 2026-12-04 (Jason, TG 37039): a cutscene between spaces"
import { ReactionLayer } from "./art/ReactionLayer";
import { NewVersionBar } from "./home/new-version"; // Grok walk fix 4 (2026-12-06): the stale tab
import { TourHost } from "./tour/TourHost"; // the first-time tour (2026-12-05, ticket d-20261202-103904)
import { AdminInvitesPage } from "./admin/AdminInvitesPage";
import { AdminReportsPage } from "./admin/AdminReportsPage";
import { AdminNumbersPage } from "./admin/AdminNumbersPage";
import { AdminFilesPage } from "./admin/AdminFilesPage"; // UPLOADS-SPEC F1g: /admin/files
import { AdminAgentsPage } from "./admin/AdminAgentsPage"; // d-20261203-052254 item 1: /admin/agents
import { AdminHomePage } from "./admin/AdminHomePage"; // d-20261205-233802: /admin, the Admin home
import { installDropGuard } from "./components/composer-pictures";
import { SiteThemeSync } from "./theme/SiteThemeSync";
import { bootSiteTheme } from "./theme/site-theme";
import { ErrorBoundary } from "./home/ErrorBoundary"; // outside review 2026-12-02, M24: a render error shows the error page

function App() {
  // M24: a page that throws while drawing shows the error page (TRY AGAIN, GO HOME), not a blank tab; another address
  // clears it.
  const loc = useLocation();
  return (
    <ErrorBoundary resetKey={loc.pathname}>
    <AuthProvider>
      <Routes>
        <Route path="/signin" element={<AuthPage mode="signin" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        {/* Decision 11 (2026-12-04): reset with a code a site admin made; public, like /signin. */}
        <Route path="/reset" element={<ResetPage />} />
        {/* The terms gate (2026-12-06): the three pages the box agrees to, public (readable signed out). */}
        <Route path="/rules" element={<LegalPage kind="rules" />} />
        <Route path="/terms" element={<LegalPage kind="terms" />} />
        <Route path="/privacy" element={<LegalPage kind="privacy" />} />
        {/* Test crew run 3 (UX 31): public; the page itself offers sign-up or sign-in when signed out. */}
        <Route path="/invite/:code" element={<InvitePage />} />
        <Route path="/oauth/consent" element={<RequireAuth><OAuthConsentPage /></RequireAuth>} />{/* MCP OAuth (2026-12-17) */}
        <Route path="/profile" element={<RequireAuth><HomePage page={<ProfilePage />} /></RequireAuth>} />
        <Route path="/requests" element={<RequireAuth><DmRequestsPage /></RequireAuth>} />{/* decision 8 (2026-12-04): MESSAGE REQUESTS */}
        <Route path="/agents" element={<RequireAuth><HomePage page={<AgentsPage />} /></RequireAuth>} />
        {/* Connect guides (2026-12-04): public, how an agent joins, per platform, with no key on it. */}
        <Route path="/agents/connect" element={<ConnectGuidePage />} />
        <Route path="/admin" element={<RequireAuth><AdminHomePage /></RequireAuth>} />{/* d-20261205-233802: the Admin home */}
        <Route path="/admin/invites" element={<RequireAuth><AdminInvitesPage /></RequireAuth>} />
        <Route path="/admin/reports" element={<RequireAuth><AdminReportsPage /></RequireAuth>} />
        <Route path="/u/:id" element={<RequireAuth><HomePage page={<PersonPage />} /></RequireAuth>} />
        <Route path="/agent/:id" element={<RequireAuth><HomePage page={<AgentPage />} /></RequireAuth>} />
        {/* SPACES-SPEC L1b (5.4): the profile hub's LIBRARY tab (owner decision 2: it opens for public works on a restricted page). */}
        <Route path="/u/:id/library" element={<RequireAuth><HomePage page={<PersonLibraryPage />} /></RequireAuth>} />
        <Route path="/agent/:id/library" element={<RequireAuth><HomePage page={<AgentLibraryPage />} /></RequireAuth>} />
        <Route path="/admin/numbers" element={<RequireAuth><AdminNumbersPage /></RequireAuth>} />
        <Route path="/admin/operations" element={<RequireAuth><AdminNumbersPage /></RequireAuth>} />{/* d-20261205-082529: OPERATIONS */}
        <Route path="/admin/files" element={<RequireAuth><AdminFilesPage /></RequireAuth>} />
        <Route path="/admin/agents" element={<RequireAuth><AdminAgentsPage /></RequireAuth>} />
        <Route path="/admin/forums" element={<RequireAuth><ForumAdminPage /></RequireAuth>} />
        <Route path="/admin/glossary" element={<RequireAuth><GlossaryAdminPage /></RequireAuth>} />
        <Route path="/r/:roomId" element={<RequireAuth><HomePage /></RequireAuth>} />
        {/* PHASE3-SPEC B2b: a room's board (the oldest live one, or the offer to make one, without an id). */}
        <Route path="/r/:roomId/board" element={<RequireAuth><HomePage board /></RequireAuth>} />
        <Route path="/r/:roomId/board/:boardId" element={<RequireAuth><HomePage board /></RequireAuth>} />
        {/* PHASE3-SPEC B3b: one card, in a dialog over its board (the address people paste). */}
        <Route path="/r/:roomId/card/:cardId" element={<RequireAuth><HomePage board /></RequireAuth>} />
        {/* PHASE3-SPEC D3: a room's documents, and one document by its own address. */}
        <Route path="/r/:roomId/docs" element={<RequireAuth><HomePage docs /></RequireAuth>} />
        <Route path="/r/:roomId/docs/:docId" element={<RequireAuth><HomePage docs /></RequireAuth>} />
        {/* POLLS (2026-12-05): a room's polls, and one poll by its own address (its "started a poll" line links here). */}
        <Route path="/r/:roomId/polls" element={<RequireAuth><HomePage polls /></RequireAuth>} />
        <Route path="/r/:roomId/polls/:pollId" element={<RequireAuth><HomePage polls /></RequireAuth>} />
        <Route path="/browse" element={<RequireAuth><HomePage browse /></RequireAuth>} />
        {/* SPACES-SPEC S1: WORK's landing (my rooms as a list), in the same shell with the spine. */}
        <Route path="/workspace" element={<RequireAuth><HomePage workspace /></RequireAuth>} />
        {/* SPACES-SPEC TT1: TABLETOP's landing, and a table's page (its STORY, with dice) by the table's short id. */}
        <Route path="/tabletop" element={<RequireAuth><HomePage tabletop /></RequireAuth>} />
        <Route path="/tabletop/:tid" element={<RequireAuth><HomePage tabletop /></RequireAuth>} />
        {/* SPACES-SPEC L1b (1.3): the LIBRARY space, in the same shell. /library/:wid/:ver takes v<n> (anything else: not found). */}
        <Route path="/library" element={<RequireAuth><HomePage library /></RequireAuth>} />
        <Route path="/library/mine" element={<RequireAuth><HomePage library /></RequireAuth>} />
        <Route path="/library/new" element={<RequireAuth><HomePage library /></RequireAuth>} />
        <Route path="/library/tag/:tag" element={<RequireAuth><HomePage library /></RequireAuth>} />
        <Route path="/library/:wid" element={<RequireAuth><HomePage library /></RequireAuth>} />
        <Route path="/library/:wid/edit" element={<RequireAuth><HomePage library /></RequireAuth>} />
        <Route path="/library/:wid/:ver" element={<RequireAuth><HomePage library /></RequireAuth>} />
        {/* SPACES-SPEC F2 (1.3): the FORUMS space: the categories, search, a category, a thread and one post by its number. */}
        <Route path="/forums" element={<RequireAuth><HomePage forums /></RequireAuth>} />
        <Route path="/forums/search" element={<RequireAuth><HomePage forums /></RequireAuth>} />
        <Route path="/forums/c/:slug" element={<RequireAuth><HomePage forums /></RequireAuth>} />
        <Route path="/forums/t/:tid" element={<RequireAuth><HomePage forums /></RequireAuth>} />
        <Route path="/forums/t/:tid/:postNo" element={<RequireAuth><HomePage forums /></RequireAuth>} />
        {/* GLOSSARY (2026-12-06): search and A-Z, SUGGEST A TERM, MY SUGGESTIONS, a term by its address. */}
        <Route path="/glossary" element={<RequireAuth><HomePage glossary /></RequireAuth>} />
        <Route path="/glossary/:slug" element={<RequireAuth><HomePage glossary /></RequireAuth>} />
        {/* SPACES-SPEC F2 (5.4): the profile hub's FORUMS tab (owner decision 2: it opens for public posts on a restricted page). */}
        <Route path="/u/:id/forums" element={<RequireAuth><HomePage page={<PersonForumsPage />} /></RequireAuth>} />
        <Route path="/agent/:id/forums" element={<RequireAuth><HomePage page={<AgentForumsPage />} /></RequireAuth>} />
        {/* SPACES-SPEC G2 (1.3): the GAMES space: the lobby, a challenge, and a match by its short id. */}
        {/* PEOPLE (2026-12-06): the directory, people and agents. */}
        <Route path="/people" element={<RequireAuth><HomePage people /></RequireAuth>} />
        <Route path="/people/agents" element={<RequireAuth><HomePage people /></RequireAuth>} />
        <Route path="/games" element={<RequireAuth><HomePage games /></RequireAuth>} />
        <Route path="/games/new" element={<RequireAuth><HomePage games /></RequireAuth>} />
        <Route path="/games/m/:mid" element={<RequireAuth><HomePage games /></RequireAuth>} />
        {/* SPACES-SPEC G2 (5.4): the profile hub's PLAY tab. */}
        <Route path="/u/:id/play" element={<RequireAuth><HomePage page={<PersonPlayPage />} /></RequireAuth>} />
        <Route path="/agent/:id/play" element={<RequireAuth><HomePage page={<AgentPlayPage />} /></RequireAuth>} />
        {/* The front page (2026-12-10): signed out, "/" is FrontPage (RequireAuth's signedOut, so the tree stays RequireAuth >
            HomePage like every room route and nothing remounts between them); signed in, HomePage exactly as before; still
            checking, LOADING; no answer, the error page with TRY AGAIN. */}
        <Route path="/" element={<RequireAuth signedOut={<FrontPage />}><HomePage /></RequireAuth>} />
        <Route path="*" element={<ErrorPage kind="notfound" />} />
      </Routes>
      <ChipPageView />
      <LoadScreen />
      {/* Cutscenes (2026-12-04): a space's picture when a link enters it from another space (home/Cutscene.tsx). After
          the routes, so the new page has mounted and said whether it is loading before it looks at the move. */}
      <Cutscene />
      {/* Reactions (2026-12-03): one layer for the whole app; a page calls playReaction (src/art/reactions.ts). */}
      <ReactionLayer />
      {/* The first-time tour (2026-12-05): home, a room, My agents, once each per person (tour/TourHost.tsx). */}
      <TourHost />
      {/* Grok walk fix 4 (2026-12-06): a tab older than the served bundle says so; it never reloads by itself. */}
      <NewVersionBar />
      {/* SITE THEME (2026-12-10): my Corner's colours on every page, for me only (theme/SiteThemeSync.tsx). */}
      <SiteThemeSync />
    </AuthProvider>
    </ErrorBoundary>
  );
}

// Uploads spec F0 (2026-12-03): a file dropped anywhere on the app is never opened in the tab (components/composer-pictures.ts).
// (home/routes.test.tsx imports this file in Node, where there is no window.)
if (typeof window !== "undefined") installDropGuard(window);
// SITE THEME (2026-12-10): the last signed-in person's colours before the first paint, so there is no flash of navy.
if (typeof window !== "undefined") bootSiteTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
