const HALFTIME = /\bhalf[ -]?time\b/i;
const OVERTIME = /\b(?:OT|overtime)\b/i;

const STOPPAGE_DETAILS = [
  ["Timeout", /^(?:(?:team|official|tv|media|television) )?time[ -]?out(?: #\d+(?: by .+)?| by .+)?$/i],
  ["Injury timeout", /^injury(?: time[ -]?out(?: for .+)?| delay)?$/i],
  ["Two-minute warning", /^(?:two|2)[ -]minute warning$/i],
  ["Review", /^(?:(?:official )?(?:instant )?replay(?: review)?|official review|coach(?:['’]s)? challenge|(?:play )?under review|review(?: in progress)?)$/i],
  ["Delay", /^(?:(?:game |rain |weather |lightning )?delay(?:ed)?|suspend(?:ed)?)$/i],
  ["Incomplete pass", /^(?:incomplete pass|pass incompletion|pass incomplete)$/i],
  ["Scoring play", /^scoring play$/i],
  ["Out of bounds", /^out of bounds$/i],
] as const;

export function isPeriodBreak(detail: string | null | undefined): boolean {
  return HALFTIME.test(detail ?? "") || /\bend of\b/i.test(detail ?? "");
}

/** Classify explicit scoreboard statuses and the labels persisted for stopped clocks. */
export function clockStoppageFromDetail(detail: string | null | undefined): string | null {
  if (typeof detail !== "string") return null;
  const text = detail.trim().replace(/[.!]$/, "");
  return STOPPAGE_DETAILS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/** Format live game clock / period for the game card badge. */
export function formatLiveClockLabel(game: {
  statusDetail?: string | null;
  period?: number | null;
  displayClock?: string | null;
}): string {
  const detail = (game.statusDetail ?? "").trim();
  if (HALFTIME.test(detail)) return "Halftime";
  if (isPeriodBreak(detail)) return detail;

  const period = game.period;
  const clock = game.displayClock?.trim();
  const label = (period ?? 0) >= 5 || OVERTIME.test(detail)
    ? "OT"
    : Number.isInteger(period) && (period ?? 0) >= 1 ? `Q${period}` : "";
  if (label) {
    const stoppage = clockStoppageFromDetail(detail.replace(/^OT · /i, ""));
    const timeout = stoppage === "Timeout" || stoppage === "Injury timeout";
    return label + (clock ? ` ${clock}` : "") + (timeout ? ` · ${stoppage}` : "");
  }
  if (detail) return detail;
  if (clock) return clock;
  return "LIVE";
}

/** Parse mm:ss clock; return total seconds or null. */
export function parseClockToSeconds(clock: string | null | undefined): number | null {
  if (typeof clock !== "string") return null;
  const m = clock.trim().match(/^(\d+):(\d{2})$/);
  if (!m) return null;
  const seconds = Number(m[2]);
  const total = Number(m[1]) * 60 + seconds;
  return seconds < 60 && total <= 900 ? total : null;
}

export function formatSecondsAsClock(total: number): string {
  const s = Math.max(0, Math.floor(total));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${mm}:${ss.toString().padStart(2, "0")}`;
}

type Clock = {
  status: string;
  statusDetail?: string | null;
  period?: number | null;
  displayClock?: string | null;
};

/** Poll faster instead of guessing at the end of a half, and throughout overtime. */
export function closeToHalfEnd(game: Clock): boolean {
  if (game.status !== "in_progress" || isPeriodBreak(game.statusDetail)) return false;
  if ((game.period ?? 0) >= 5 || OVERTIME.test(game.statusDetail ?? "")) return true;
  const seconds = parseClockToSeconds(game.displayClock);
  return (game.period === 2 || game.period === 4) && seconds != null && seconds <= 120;
}

/** Bound interpolation to one poll. Never invent the two-minute warning or a period ending. */
export function clockEstimateLimit(game: Clock): number {
  if (game.status !== "in_progress" || !Number.isInteger(game.period) || (game.period ?? 0) < 1 || closeToHalfEnd(game)) return 0;
  if (isPeriodBreak(game.statusDetail) || clockStoppageFromDetail(game.statusDetail)) return 0;
  const seconds = parseClockToSeconds(game.displayClock);
  if (!seconds || seconds === 900) return 0;
  const floor = game.period === 2 || game.period === 4 ? 120 : 30;
  return Math.min(15, Math.max(0, seconds - floor));
}
