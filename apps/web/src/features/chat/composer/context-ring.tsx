/**
 * How full the chat is, beside the model picker, from the chat's start: an
 * empty ring that fills toward the point where the app summarises it, amber
 * past 80%. A click shows what fills it (the agent's `context` action) and
 * Shorten now (its `compact`). A chat not measured yet (new, or from before
 * the ring) shows it empty and starts no agent to measure it.
 */
import type {
  ContextPart,
  SessionActionResult,
} from "@abacus-ai/contract/agent-types";
import type { FunnelStep } from "@abacus-ai/contract/funnel";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ringReading,
  setContextMeasure,
  useContextMeasure,
} from "#renderer/lib/context-measure";
import { showError, showInfo } from "#renderer/lib/toast";
import { useAppContext } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "#renderer/ui/popover";

import type { ThreadSession } from "../runtime/session";
import { useThreadStore } from "../store/selectors";

/** Each part's colour, mid-light so it reads on both themes. */
const COLOURS: Record<ContextPart["kind"], string> = {
  conversation: "oklch(0.62 0.13 250)",
  results: "oklch(0.66 0.11 185)",
  summary: "oklch(0.6 0.13 300)",
  memory: "oklch(0.74 0.13 75)",
  tools: "oklch(0.64 0.14 20)",
  app: "oklch(0.6 0 0)",
};

/** Bands already counted as shown, per chat, kept across restarts (latest 500). */
const SHOWN_KEY = "context-ring-shown";
const shownBands = (): string[] => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((k) => typeof k === "string") : [];
  } catch {
    return [];
  }
};
/** True the first time a chat reaches a band. */
const firstShown = (key: string): boolean => {
  const seen = shownBands();
  if (seen.includes(key)) return false;
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify([...seen, key].slice(-500)));
  } catch {
    // No storage: count it anyway.
  }
  return true;
};

type Measure = Extract<SessionActionResult, { ok: true }>;

/** Chats measured since a run ended, per model (`sessionId:endedAt:model`), this run of the app. */
const triedAfter = new Set<string>();
/** Summaries already measured after (`sessionId:summarisedAt`), this run of the app. */
const seenSummaries = new Set<string>();

/** The ring itself: a faint track, and the filled part (amber from 80%). */
const RingIcon = ({ shown }: { shown: number }) => {
  const r = 6;
  const length = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden>
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        strokeWidth="2"
        className="stroke-muted-foreground/25"
      />
      {shown > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${(length * shown) / 100} ${length}`}
          className={
            shown >= 80
              ? "stroke-[var(--chat-status-attention)]"
              : "stroke-muted-foreground"
          }
        />
      ) : null}
    </svg>
  );
};

/** A chat not started yet: its ring, empty. Nothing to open or measure. */
export const EmptyContextRing = () => {
  const { t, i18n } = useTranslation();
  const label = t("chat.context.full", {
    percent: new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language, {
      style: "percent",
    }).format(0),
  });
  return (
    <span
      role="img"
      data-slot="context-ring"
      aria-label={label}
      title={label}
      className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center"
    >
      <RingIcon shown={0} />
    </span>
  );
};

export const ContextRing = ({
  session,
  target,
  busy,
}: {
  session: ThreadSession;
  target: { workspaceId: string; sessionId: string };
  busy: boolean;
}) => {
  const { t, i18n } = useTranslation();
  // Numbers and shares as the app's language writes them ("160.000", "%74").
  const language = i18n.resolvedLanguage ?? i18n.language;
  const count = new Intl.NumberFormat(language);
  const percentOf = new Intl.NumberFormat(language, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  const { transport } = useAppContext();
  const outcomes = useThreadStore(session, (state) => state.runs.outcomes);
  /** The model the agent runs now, from its own state (null: not running). */
  const live = useThreadStore(session, (state) => state.agent?.model || null);
  /** When the agent last summarised the chat, from its own state. */
  const summarisedAt = useThreadStore(
    session,
    (state) => state.agent?.summarisedAt ?? null
  );
  const [open, setOpen] = useState(false);
  /** How often it was opened: a measure counts only for the opening it was taken for. */
  const [opens, setOpens] = useState(0);
  const [taken, setTaken] = useState<{
    at: number;
    measure: Measure | null;
  } | null>(null);
  /** undefined while measuring; null when the chat's agent is not running. */
  const measure = taken?.at === opens ? taken.measure : undefined;
  const [shortening, setShortening] = useState(false);
  /** A measure taken since the last run (a shorten) stands until the next run reports. */
  const fresh = useContextMeasure(target.sessionId);

  const last = outcomes.findLast((outcome) => outcome.contextTokens != null);
  const after = outcomes.at(-1)?.endedAt ?? 0;
  /** The provider's count at a request's end, mid-reply: newer than any run's end. */
  const midReply = useThreadStore(session, (state) => state.agent?.context);
  const growing = midReply?.cap != null && midReply.at > after;
  const reading = ringReading({
    run: growing
      ? {
          contextTokens: midReply.tokens,
          contextCap: midReply.cap,
          contextModel: midReply.model,
        }
      : last?.contextTokens != null
        ? {
            contextTokens: last.contextTokens,
            contextCap: last.contextCap,
            contextModel: last.contextModel,
          }
        : undefined,
    after,
    // A measure taken before this reply says less than its own count.
    fresh: growing && fresh !== "stale" ? undefined : fresh,
    live,
  });
  const { percent } = reading;

  const funnel = (step: FunnelStep, detail: string) =>
    void transport.client.system
      .funnelStep({ step, detail })
      .catch(() => undefined);

  const measureNow = async (): Promise<Measure | null> => {
    const result = await transport.client.agent
      .action({ ...target, action: "context" })
      .catch(() => null);
    if (result?.ok !== true || result.percent == null) return null;
    setContextMeasure(target.sessionId, {
      percent: result.percent,
      after,
      model: live,
    });
    return result;
  };

  // Measure what applies now, with the agent running: after a /compact (stale), once it runs
  // another model than the figure is for, or for a chat whose last run is
  // from before the ring (1.1.21), which kept its count but not its cap.
  const { workspaceId, sessionId } = target;
  const tried = `${sessionId}:${after}:${live}`;
  const remeasure =
    reading.measure && (fresh === "stale" || (!busy && !triedAfter.has(tried)));
  useEffect(() => {
    if (!remeasure) return;
    // Once per run end and model: one with no known window measures to nothing.
    triedAfter.add(tried);
    void transport.client.agent
      .action({ workspaceId, sessionId, action: "context" })
      .then((result) => {
        if (result.ok && result.percent != null)
          setContextMeasure(sessionId, {
            percent: result.percent,
            after,
            model: live,
          });
      })
      .catch(() => undefined);
  }, [remeasure, tried, after, live, workspaceId, sessionId, transport]);

  // A summary the agent made by itself (often just after a run reported its
  // size, which is then the size before it): measure again, as after /compact.
  useEffect(() => {
    if (summarisedAt == null) return;
    const key = `${sessionId}:${summarisedAt}`;
    if (seenSummaries.has(key)) return;
    seenSummaries.add(key);
    setContextMeasure(sessionId, "stale");
  }, [summarisedAt, sessionId]);

  const band =
    percent == null || percent < 50 ? null : percent >= 80 ? "80" : "50";
  useEffect(() => {
    const key = `${target.sessionId}:${band}`;
    if (band == null || !firstShown(key)) return;
    void transport.client.system
      .funnelStep({ step: "context_ring_shown", detail: band })
      .catch(() => undefined);
  }, [band, target.sessionId, transport]);

  // Not measured yet: a new chat is empty; an older one is known after its next reply.
  const measured = percent != null;
  const shown = measured ? Math.min(100, Math.round(percent)) : 0;
  const label =
    measured || outcomes.length === 0
      ? t("chat.context.full", { percent: percentOf.format(shown / 100) })
      : t("chat.context.notMeasured");
  const cap = measure?.cap ?? 0;
  const used = (measure?.parts ?? []).reduce(
    (sum, part) => sum + part.tokens,
    0
  );
  // A turn's own reads can carry a chat past the summary point: the parts are
  // then shares of what is used, and the chat reads as full.
  const whole = Math.max(cap, used);
  const share = (tokens: number) =>
    whole > 0 ? Math.round((tokens / whole) * 100) : 0;
  // A part under half a percent says nothing at this size.
  const parts = (measure?.parts ?? []).filter((part) => share(part.tokens) > 0);

  // Measured each time it opens, and once a chat open with no measure gets one.
  useEffect(() => {
    if (!open || !measured) return;
    const at = opens;
    void measureNow().then((result) => {
      setTaken({ at, measure: result });
      const largest = result?.parts?.reduce((a, b) =>
        b.tokens > a.tokens ? b : a
      );
      funnel("context_ring_opened", largest?.kind ?? "none");
    });
    // oxlint-disable-next-line exhaustive-deps -- per opening, and on a first measure
  }, [open, measured, opens]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) setOpens((count) => count + 1);
  };

  const shorten = async () => {
    setShortening(true);
    const result = await transport.client.agent
      .action({ ...target, action: "compact" })
      .catch(() => ({ ok: false as const, reason: "failed" as const }));
    setShortening(false);
    funnel(
      "context_ring_shortened",
      result.ok ? "ok" : result.reason.replace("-", "_")
    );
    if (!result.ok) {
      showError(
        // "Too short" would read wrong: what is left is the latest turns,
        // which a summary keeps.
        result.reason === "too-small"
          ? t("chat.context.nothingOlder")
          : result.reason === "busy"
            ? t("chat.commands.busy")
            : t("chat.composer.commandFailed")
      );
      return;
    }
    showInfo(t("chat.commands.compactDone"));
    setOpen(false);
    await measureNow();
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            data-slot="context-ring"
            className="h-[30px] w-[30px] rounded-full"
            aria-label={label}
            title={label}
          />
        }
      >
        <RingIcon shown={shown} />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        data-slot="context-breakdown"
        className="w-72 gap-3 text-[13px]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">{label}</span>
          {measured ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || shortening}
              onClick={() => void shorten()}
            >
              {t("chat.context.shorten")}
            </Button>
          ) : null}
        </div>
        {!measured ? null : measure === undefined ? (
          <p className="text-muted-foreground">{t("common.loading")}…</p>
        ) : measure === null ? (
          <p className="text-muted-foreground">{t("chat.context.notOpen")}</p>
        ) : (
          <>
            <div className="bg-muted flex h-2 overflow-hidden rounded-full">
              {parts.map((part) => (
                <span
                  key={part.kind}
                  style={{
                    width: `${(part.tokens / whole) * 100}%`,
                    background: COLOURS[part.kind],
                  }}
                />
              ))}
            </div>
            <ul className="flex flex-col gap-1">
              {parts.map((part) => (
                <li key={part.kind} className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="size-2 rounded-full"
                    style={{ background: COLOURS[part.kind] }}
                  />
                  <span className="flex-1">
                    {t(`chat.context.parts.${part.kind}`)}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {percentOf.format(share(part.tokens) / 100)}
                  </span>
                </li>
              ))}
              <li className="flex items-center gap-2">
                <span
                  aria-hidden
                  className="bg-muted ring-border size-2 rounded-full ring-1"
                />
                <span className="flex-1">{t("chat.context.free")}</span>
                <span className="text-muted-foreground tabular-nums">
                  {percentOf.format(Math.max(0, 100 - share(used)) / 100)}
                </span>
              </li>
            </ul>
            <p className="text-muted-foreground text-xs">
              {used <= cap &&
                `${t("chat.context.tokens", {
                  used: count.format(used),
                  cap: count.format(cap),
                })} `}
              {t("chat.context.note")}
            </p>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
};
