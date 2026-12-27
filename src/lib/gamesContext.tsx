import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { GameData } from "@shared/types";
import { applyGameScores, preserveFallbackScores, type GamesResponse } from "@shared/gameScores";
import { closeToHalfEnd } from "@shared/liveClock";
import { sortGamesLiveFirstThenChronological } from "@shared/gameOrder";
import { apiGames, apiGameScores, errorMessage } from "./api";
import { readScores, saveScores } from "./scoreCache";
import { useAuth } from "./authContext";
import { useOnline, usePageVisible, useTabReturn } from "./visibility";
import { useWeek } from "./weekContext";
import { isPostponed } from "./gameStatus";

/** Usual score refresh rate while a game is live and the tab is visible. */
const LIVE_REFRESH_MS = 15_000;
/** Returning to the tab only refetches if the data is at least this old. */
const STALE_ON_RETURN_MS = 10_000;
/** A kicked-off game still marked "scheduled" is treated as live-ish for this long (ESPN lag). */
const LIVE_GRACE_MS = 6 * 60 * 60 * 1000;

export const weekKeyOf = (seasonType: number, week: number) => `${seasonType}-${week}`;

interface GamesState {
  /** Week these games belong to (`seasonType-week`); null before the first load. */
  key: string | null;
  games: GameData[];
  error: string | null;
  loadedAt: number;
  updatedAt: number;
  snapshotAt: number;
  slateVersion: string | null;
  scoresOnly: boolean;
  stale: boolean;
}

interface GamesContextValue {
  /** Key of the currently selected week. Compare with `state.key` before trusting `games`. */
  currentKey: string;
  key: string | null;
  games: GameData[];
  /** True until this week's first answer (success or error) arrives. */
  loading: boolean;
  /** A request for this week is in flight (initial, retry, or live refresh). */
  refreshing: boolean;
  error: string | null;
  updatedAt: number;
  scoresOnly: boolean;
  stale: boolean;
  refresh: () => Promise<void>;
  /** Overwrite fields of one loaded game (e.g. the server reports a newer favorite after a save). */
  patchGame: (gameId: string, patch: Partial<GameData>) => void;
  /** Changes at each kickoff so lock state is re-evaluated. */
  clockTick: number;
}

const GamesContext = createContext<GamesContextValue | null>(null);

/** Any game that is live, or has kicked off but ESPN hasn't flipped to live/final yet. */
export function hasLiveGames(games: GameData[], now = Date.now()): boolean {
  return games.some((g) => {
    if (g.status === "in_progress") return true;
    if (g.status !== "scheduled" || isPostponed(g)) return false;
    const kick = new Date(g.kickoffAt).getTime();
    return kick <= now && now - kick < LIVE_GRACE_MS;
  });
}

/**
 * Games for the selected week, shared by the Picks page and the score ticker.
 * Load the full slate on week changes and refresh scores while the tab is visible.
 */
export function GamesProvider({ children }: { children: ReactNode }) {
  const { username, loading, sessionError } = useAuth();
  const { seasonType, week, ready } = useWeek();
  const visible = usePageVisible();
  const online = useOnline();
  const currentKey = weekKeyOf(seasonType, week);
  const cached = useMemo(() => readScores(seasonType, week), [seasonType, week]);
  const [answer, setAnswer] = useState<GamesState | null>(null);
  const lastAnswer = useRef<GamesState | null>(null);
  const publish = useCallback((next: GamesState) => {
    lastAnswer.current = next;
    setAnswer(next);
  }, []);
  const initial = useMemo<GamesState>(() => ({
    key: cached ? currentKey : null,
    games: cached?.games ?? [],
    loadedAt: 0,
    updatedAt: cached?.updatedAt ?? 0,
    snapshotAt: cached?.snapshotAt ?? 0,
    slateVersion: null,
    scoresOnly: true,
    stale: true,
    error: null,
  }), [cached, currentKey]);
  const state = answer?.key === currentKey ? answer : initial;
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const selected = useRef<string | null>(null);
  const enabled = ready && Boolean(username || loading || sessionError);

  const load = useCallback(async (forceFull = false) => {
    if (selected.current !== currentKey || (active.current && !forceFull)) return;
    active.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setRequestKey(currentKey);
    const current = () => lastAnswer.current?.key === currentKey ? lastAnswer.current : initial;
    let resync = forceFull;
    try {
      const base = current();
      let res: GamesResponse | undefined;
      if (!forceFull && base.slateVersion) {
        const scores = await apiGameScores(seasonType, week, signal);
        if (signal.aborted) return;
        if (scores?.seasonType === seasonType && scores.week === week) {
          if (Number.isFinite(scores.snapshotAt) && scores.snapshotAt < base.snapshotAt) return;
          const games = applyGameScores(current().games, base.slateVersion, scores);
          if (games) res = { ...scores, games };
        }
        resync = !res;
      }
      if (!res) {
        // Resyncs bypass the CDN's full slate. On startup, check the cached reply against the last saved scores.
        const fresh = resync || base.loadedAt > 0;
        res = await apiGames(seasonType, week, signal, fresh);
        if (!fresh && !signal.aborted && res?.snapshotAt && res.snapshotAt < current().snapshotAt) {
          res = await apiGames(seasonType, week, signal, true);
        }
      }
      if (signal.aborted) return;
      const previous = current();
      if (!res || !Array.isArray(res.games) || (res.source !== "db" && res.source !== "espn")) {
        throw new Error("The scoreboard returned invalid games.");
      }
      if ((res.seasonType !== undefined && res.seasonType !== seasonType) ||
          (res.week !== undefined && res.week !== week) ||
          res.games.some((g) => g?.seasonType !== seasonType || g.weekNumber !== week)) {
        throw new Error("The scoreboard returned a different week.");
      }
      const ids = new Set(res.games.map((g) => g.id));
      if (ids.size !== res.games.length || res.games.some((g) => typeof g.id !== "string" || !g.id)) {
        throw new Error("The scoreboard returned invalid game IDs.");
      }
      if (!ids.size && previous.games.length) throw new Error("The scoreboard returned no games.");
      if (res.source === "espn" && previous.games.some((game) => !ids.has(game.id))) {
        throw new Error("The fallback scoreboard returned an incomplete slate.");
      }
      const snapshotAt = typeof res.snapshotAt === "number" && Number.isFinite(res.snapshotAt) ? res.snapshotAt : 0;
      if (snapshotAt && snapshotAt < previous.snapshotAt) throw new Error("The scoreboard returned an older snapshot.");
      const scoresOnly = res.source === "espn";
      const reconciled = scoresOnly || (res.stale && !previous.scoresOnly)
        ? preserveFallbackScores(previous.games, res.games)
        : res.games;
      const games = sortGamesLiveFirstThenChronological(reconciled);
      const updatedAt = res.updatedAt ?? Date.now();
      saveScores({ seasonType, week, games, updatedAt, snapshotAt });
      publish({
        key: currentKey, games, updatedAt, loadedAt: Date.now(), error: null,
        snapshotAt, slateVersion: res.slateVersion ?? null, scoresOnly,
        stale: Boolean(res.stale) || reconciled.some((game, i) => game !== res.games[i]),
      });
    } catch (err) {
      if (signal.aborted) return;
      const previous = current();
      publish({ ...previous, slateVersion: resync ? null : previous.slateVersion,
        key: currentKey, stale: true, error: errorMessage(err, "Couldn't load games") });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setRequestKey(null);
      }
    }
  }, [currentKey, seasonType, week, initial, publish]);

  const refresh = useCallback(() => load(true), [load]);

  useEffect(() => {
    selected.current = enabled ? currentKey : null;
    void load();
    return () => {
      selected.current = null;
      active.current?.abort();
      active.current = null;
      setRequestKey(null);
    };
  }, [currentKey, enabled, load]);

  // Re-render consumers at each kickoff (picks lock, live refresh may start) — one timer to
  // the next kickoff instead of a per-second interval.
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    let next = Infinity;
    for (const g of state.games) {
      const t = new Date(g.kickoffAt).getTime();
      if (t > now && t < next) next = t;
    }
    if (!Number.isFinite(next)) return;
    // Cap long waits (setTimeout overflows past ~24 days; tabs also sleep).
    const delay = Math.min(next - now + 250, 6 * 60 * 60 * 1000);
    const id = window.setTimeout(() => setClockTick((t) => t + 1), delay);
    return () => window.clearTimeout(id);
  }, [state.games, clockTick]);

  // clockTick is read so `live` re-evaluates after a kickoff passes.
  const live = clockTick >= 0 && state.key === currentKey && hasLiveGames(state.games);

  const retry = Boolean(state.error || state.stale || state.scoresOnly);
  const interval = live && !state.error ? (state.games.some(closeToHalfEnd) ? 5000 : LIVE_REFRESH_MS) : retry ? 30_000 : 60_000;
  const upcoming = state.games.some((g) => g.status === "scheduled" && !isPostponed(g) && Date.parse(g.kickoffAt) > Date.now());
  const poll = live || retry || upcoming;
  useEffect(() => {
    if (!enabled || !visible || !online || !poll) return;
    // A failed initial request has no games to drive polling. Retry it too.
    const id = window.setInterval(() => void load(), interval);
    return () => window.clearInterval(id);
  }, [enabled, visible, online, load, poll, interval]);

  useTabReturn(() => {
    setClockTick((t) => t + 1);
    const allFinal = state.games.length > 0 && state.games.every((g) => g.status === "final");
    if (online && (retry || (!allFinal && Date.now() - state.loadedAt >= Math.min(interval, STALE_ON_RETURN_MS)))) {
      void load();
    }
  }, enabled);

  const patchGame = useCallback((gameId: string, patch: Partial<GameData>) => {
    const previous = lastAnswer.current;
    if (selected.current !== currentKey || previous?.key !== currentKey) return;
    publish({ ...previous, games: previous.games.map((g) => (g.id === gameId ? { ...g, ...patch } : g)) });
  }, [currentKey, publish]);

  const value = useMemo<GamesContextValue>(
    () => ({
      currentKey,
      key: state.key,
      games: state.games,
      loading: state.key !== currentKey,
      refreshing: requestKey === currentKey,
      error: state.error,
      updatedAt: state.updatedAt,
      stale: state.stale || !online,
      scoresOnly: state.scoresOnly,
      refresh,
      patchGame,
      clockTick,
    }),
    [currentKey, state, requestKey, refresh, patchGame, clockTick, online],
  );

  return <GamesContext.Provider value={value}>{children}</GamesContext.Provider>;
}

export function useGames() {
  const ctx = useContext(GamesContext);
  if (!ctx) throw new Error("useGames must be used within GamesProvider");
  return ctx;
}
