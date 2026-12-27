import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from "react";
import {
  BALLOT_SCORING_OPTIONS,
  BALLOT_STANDINGS_OPTIONS,
  type BallotAnswers,
  type BallotResponse,
} from "@shared/playoffBallot";
import { apiBallot, apiSaveBallot, errorMessage } from "../lib/api";
import { useAuth } from "../lib/authContext";
import { ErrorState } from "./ErrorState";
import { CaretRight } from "./icons";

const STANDINGS_QUESTION = "How should the playoffs count?";
const SCORING_QUESTION = "How should playoff games be scored?";
const BUTTON = "min-h-11 rounded-xl border-2 px-4 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60";
const SECONDARY_BUTTON = `${BUTTON} border-border bg-card`;

type BallotOption<T extends string> = { value: T; label: string; description: string };

function BallotQuestion<T extends string>({
  question,
  options,
  selected,
  saving,
  onSelect,
  legendRef,
}: {
  question: string;
  options: readonly BallotOption<T>[];
  selected?: T;
  saving: boolean;
  onSelect: (value: T) => void;
  legendRef?: Ref<HTMLLegendElement>;
}) {
  const groupId = useId();
  return (
    <fieldset disabled={saving} className="min-w-0">
      <legend ref={legendRef} tabIndex={legendRef ? -1 : undefined} className="mb-2 font-semibold">
        {question}
      </legend>
      <div className="space-y-2">
        {options.map((option) => {
          const id = `${groupId}-${option.value}`;
          return (
            <label
              key={option.value}
              className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border-2 border-border p-3 text-sm has-checked:border-accent has-checked:bg-card-elevated"
            >
              <input
                type="radio"
                name={groupId}
                value={option.value}
                checked={selected === option.value}
                onChange={() => onSelect(option.value)}
                aria-labelledby={`${id}-label`}
                aria-describedby={`${id}-description`}
                required
                className="mt-0.5 size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
              <span className="min-w-0">
                <span id={`${id}-label`} className="block font-semibold">{option.label}</span>
                <span id={`${id}-description`} className="mt-1 block text-muted">{option.description}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function QuestionResults<T extends string>({
  question,
  options,
  selected,
  counts,
}: {
  question: string;
  options: readonly BallotOption<T>[];
  selected: T;
  counts: Record<T, number>;
}) {
  return (
    <div className="min-w-0">
      <h5 className="font-semibold">{question}</h5>
      <ul className="mt-1 divide-y divide-border text-sm">
        {options.map(({ value, label }) => (
          <li key={value} className="flex justify-between gap-3 py-1.5">
            <span>
              {label}
              {selected === value && <span className="ml-2 text-xs font-semibold text-muted">Your vote</span>}
            </span>
            <span className="shrink-0 font-mono text-muted">
              {counts[value]} <span className="sr-only">{counts[value] === 1 ? "vote" : "votes"}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BallotCard() {
  const [ballot, setBallot] = useState<BallotResponse | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<Partial<BallotAnswers> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const summary = useRef<HTMLElement>(null);
  const formLegend = useRef<HTMLLegendElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const savedAnswers = ballot?.answers;
  const showForm = ballot !== null && (savedAnswers === null || draft !== null);

  useEffect(() => {
    const controller = new AbortController();
    apiBallot(controller.signal).then(
      (response) => {
        if (controller.signal.aborted) return;
        setBallot(response);
        setExpanded(response.answers === null);
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(err, "Couldn't load the ballot."));
      },
    );
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    const target = !expanded ? summary.current : showForm ? formLegend.current : resultsHeading.current;
    target?.focus();
  }, [expanded, showForm]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft?.standings || !draft.scoring || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const response = await apiSaveBallot({ standings: draft.standings, scoring: draft.scoring });
      moveFocus.current = true;
      setBallot(response);
      setDraft(null);
      setExpanded(false);
    } catch (err) {
      setSaveError(errorMessage(err, "Couldn't save your vote. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <details
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
      className="group space-y-4 rounded-2xl border-2 border-border bg-card px-4 open:pb-4 shadow-[var(--shadow-card)]"
    >
      <summary ref={summary} className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 py-3 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block font-display text-2xl">Playoff scoring ballot</span>
          <span className="block text-sm font-semibold text-accent group-open:hidden">
            {draft ? "Continue voting" : savedAnswers ? "Vote saved · View results" : "Vote on two questions"}
          </span>
        </span>
        <CaretRight size={20} className="shrink-0 text-accent group-open:rotate-90" />
      </summary>
      <p className="text-sm text-muted">Picks are still against the spread no matter which system wins.</p>
      {loadError && (
        <ErrorState
          title="Couldn't load the ballot"
          message={loadError}
          onRetry={() => {
            setLoadError(null);
            setAttempt((n) => n + 1);
          }}
        />
      )}
      {!ballot && !loadError && <p role="status" className="text-sm text-muted">Loading ballot…</p>}
      {showForm && (
        <form onSubmit={(event) => void save(event)} className="space-y-4">
          <p className="text-sm">Choose one answer for each question.</p>
          <div className="grid gap-4 md:grid-cols-2">
            <BallotQuestion
              question={STANDINGS_QUESTION}
              options={BALLOT_STANDINGS_OPTIONS}
              selected={draft?.standings}
              onSelect={(standings) => setDraft((current) => ({ ...current, standings }))}
              saving={saving}
              legendRef={formLegend}
            />
            <BallotQuestion
              question={SCORING_QUESTION}
              options={BALLOT_SCORING_OPTIONS}
              selected={draft?.scoring}
              onSelect={(scoring) => setDraft((current) => ({ ...current, scoring }))}
              saving={saving}
            />
          </div>
          {saveError && <ErrorState title="Couldn't save your vote" message={saveError} />}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={saving} className={`${BUTTON} border-transparent bg-[var(--accent-fill)] text-[var(--on-fill)]`}>
              {saving ? "Saving vote…" : savedAnswers ? "Save changes" : "Submit vote"}
            </button>
            {savedAnswers && (
              <button
                type="button"
                disabled={saving}
                className={SECONDARY_BUTTON}
                onClick={() => {
                  moveFocus.current = true;
                  setDraft(null);
                  setSaveError(null);
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {ballot && savedAnswers && !showForm && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 ref={resultsHeading} tabIndex={-1} className="font-semibold">Your vote is saved</h4>
              <p className="text-sm text-muted">{ballot.totalVotes} {ballot.totalVotes === 1 ? "ballot" : "ballots"} cast</p>
            </div>
            <button
              type="button"
              className={SECONDARY_BUTTON}
              onClick={() => {
                moveFocus.current = true;
                setDraft(savedAnswers);
              }}
            >
              Edit vote
            </button>
          </div>
          <div className="grid gap-3 rounded-xl border border-border bg-card-elevated p-3 sm:grid-cols-2 sm:gap-5">
            <QuestionResults question={STANDINGS_QUESTION} options={BALLOT_STANDINGS_OPTIONS} selected={savedAnswers.standings} counts={ballot.counts.standings} />
            <QuestionResults question={SCORING_QUESTION} options={BALLOT_SCORING_OPTIONS} selected={savedAnswers.scoring} counts={ballot.counts.scoring} />
          </div>
        </div>
      )}
    </details>
  );
}

export function PlayoffBallot() {
  const { user, username } = useAuth();
  return username ? <BallotCard key={user?.id ?? username} /> : null;
}
