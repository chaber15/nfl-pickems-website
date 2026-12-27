import { useEffect, useRef, useState } from "react";
import type { GameData } from "@shared/types";
import {
  clockEstimateLimit,
  formatLiveClockLabel,
  formatSecondsAsClock,
  parseClockToSeconds,
} from "@shared/liveClock";
import { useGames } from "../../lib/gamesContext";

type ClockReading = {
  gameId: string;
  period: number | null;
  at: number;
  seconds: number;
};

/** Only interpolate between fresh observations. A repeated clock is evidence of a stoppage. */
export function useEstimatedClock(game: GameData): string | null {
  const { stale, updatedAt } = useGames();
  const gameId = game.id;
  const period = game.period ?? null;
  const seconds = parseClockToSeconds(game.displayClock);
  const live = game.status === "in_progress";
  const limit = stale ? 0 : clockEstimateLimit(game);
  const previous = useRef<(ClockReading & { startedAt: number; repeated: boolean }) | null>(null);
  const [estimate, setEstimate] = useState<(ClockReading & { estimatedSeconds: number }) | null>(null);

  useEffect(() => {
    if (!live || stale || seconds == null) {
      setEstimate(null);
      return;
    }

    const reading = { gameId, period, at: updatedAt, seconds };
    const last = previous.current;
    const sameReading = last?.gameId === gameId && last.period === period && last.seconds === seconds;
    const sameObservation = sameReading && last.at === updatedAt;
    const repeated = sameReading && (last.repeated || !sameObservation);
    const startedAt = sameObservation ? last.startedAt : performance.now();
    previous.current = { ...reading, startedAt, repeated };

    if (!limit || repeated) {
      setEstimate(null);
      return;
    }

    const tick = () => {
      const elapsed = Math.floor((performance.now() - startedAt) / 1000);
      setEstimate(elapsed === 0 ? null : { ...reading, estimatedSeconds: seconds - Math.min(elapsed, limit) });
      return elapsed < limit;
    };
    if (!tick()) return;
    const id = window.setInterval(() => {
      if (!tick()) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [gameId, period, seconds, live, stale, updatedAt, limit]);

  if (!live) return null;
  return formatLiveClockLabel(limit && estimate?.gameId === gameId && estimate.period === period &&
    estimate.at === updatedAt && estimate.seconds === seconds
    ? { ...game, displayClock: formatSecondsAsClock(estimate.estimatedSeconds) }
    : game);
}
