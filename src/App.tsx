import { lazy, Suspense, type ComponentType } from "react";
import { BrowserRouter, Outlet, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./lib/authContext";
import { WeekProvider } from "./lib/weekContext";
import { GamesProvider } from "./lib/gamesContext";
import { UsernameGate } from "./components/UsernameGate";
import { AppShell } from "./components/AppShell";
import { ErrorState } from "./components/ErrorState";
import { PicksPage } from "./pages/PicksPage";

function PageLoadError() {
  return <ErrorState message="The page couldn’t load." onRetry={() => window.location.reload()} />;
}

function lazyPage(load: () => Promise<{ default: ComponentType }>) {
  // Keep the score ticker and navigation available if a page chunk fails to download.
  return lazy(() => load().catch(() => ({ default: PageLoadError })));
}

const HistoryPage = lazyPage(() => import("./pages/HistoryPage").then((m) => ({ default: m.HistoryPage })));
const LeaderboardPage = lazyPage(() => import("./pages/LeaderboardPage").then((m) => ({ default: m.LeaderboardPage })));
const StatsPage = lazyPage(() => import("./pages/StatsPage").then((m) => ({ default: m.StatsPage })));
const HowToPlayPage = lazyPage(() => import("./pages/HowToPlayPage").then((m) => ({ default: m.HowToPlayPage })));
const AdminPage = lazyPage(() => import("./pages/AdminPage").then((m) => ({ default: m.AdminPage })));

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <WeekProvider>
          <GamesProvider>
            <UsernameGate>
              <Routes>
                {/* AppShell is a layout route so the sidebar / ticker don't remount per page. */}
                <Route element={<AppShell />}>
                  <Route path="/" element={<PicksPage />} />
                  <Route element={
                    <Suspense fallback={<p role="status" className="text-muted">Loading…</p>}>
                      <Outlet />
                    </Suspense>
                  }>
                    <Route path="/history" element={<HistoryPage />} />
                    <Route path="/history/:username" element={<HistoryPage />} />
                    <Route path="/leaderboard" element={<LeaderboardPage />} />
                    <Route path="/stats" element={<StatsPage />} />
                    <Route path="/stats/:username" element={<StatsPage />} />
                    <Route path="/how-to-play" element={<HowToPlayPage />} />
                    <Route path="/admin" element={<AdminPage />} />
                  </Route>
                  <Route path="*" element={<PicksPage />} />
                </Route>
              </Routes>
            </UsernameGate>
          </GamesProvider>
        </WeekProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
