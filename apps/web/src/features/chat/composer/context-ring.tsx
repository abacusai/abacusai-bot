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
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { showError, showInfo } from "#renderer/lib/toast";
import { useAppContext } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "#renderer/ui/popover";

import type { ThreadSession } from "../runtime/session";
import { useHost, useThreadStore } from "../store/selectors";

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

export type Measure = Extract<SessionActionResult, { ok: true }>;

/**
 * The ring itself: a full outline with a pie inside that fills clockwise
 * (amber from 80%). A pie, not an arc on a faint track, so a chat a fifth
 * full never reads as a loading spinner.
 */
const RingIcon = ({ shown }: { shown: number }) => {
  // A circle stroked as wide as its diameter draws the pie's sector.
  const r = 3.25;
  const length = 2 * Math.PI * r;
  const tone =
    shown >= 80
      ? "stroke-[var(--chat-status-attention)]"
      : "stroke-muted-foreground";
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden>
      <circle
        cx="8"
        cy="8"
        r="7"
        fill="none"
        strokeWidth="1.5"
        className={tone}
      />
      {shown > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          strokeWidth={r * 2}
          strokeDasharray={`${(length * shown) / 100} ${length}`}
          className={tone}
        />
      ) : null}
    </svg>
  );
};

type Figure = { tokens: number; cap: number; model?: string | null };

/** A figure is a share of its model's point: one counted on another model does not fit. */
const fitsModel = (counted: Figure | null, model: string | null | undefined) =>
  counted != null &&
  (counted.model == null || model == null || counted.model === model);

/**
 * What the ring shows: the chat's count when it fits the chat's model, else
 * the measure taken when the chat opened (for the model it is set to now),
 * else, while that is measured or when it cannot be, the last count even for
 * another model: an empty ring would say the chat is empty.
 */
export const shownFigure = (
  counted: Figure | null,
  model: string | null | undefined,
  opened: Pick<Measure, "tokens" | "cap"> | null | undefined
): Figure | null => {
  if (fitsModel(counted, model)) return counted;
  if (opened?.tokens != null && opened.cap != null)
    return { tokens: opened.tokens, cap: opened.cap, model };
  return counted;
};

/** The chat whose fill is shown, and whether its agent is in a turn. */
type FigureInput = {
  session: ThreadSession;
  target: { workspaceId: string; sessionId: string; model?: string | null };
  busy: boolean;
};

/**
 * How full a chat is, as the ring and the Activity tab show it: the agent's
 * one figure (its latest count after each request, summary or model change,
 * else the one the last run ended with), its label, the parts on demand, and
 * Shorten now. A chat whose runs carry no figure (made before the ring) is
 * measured once when it opens, by an agent started for that alone.
 */
export const useContextFigure = ({ session, target, busy }: FigureInput) => {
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
  /** The model the agent runs now (null: not running). */
  const live = useThreadStore(session, (state) => state.agent?.model || null);
  const [shortening, setShortening] = useState(false);

  // Right after a switch the session can still be the previous chat's: its
  // figure is not this chat's, so none is shown until this one's loads.
  const own = session.threadId === target.sessionId;
  /** The ring shows once the chat has its first message. */
  const started = useHost(session, (host) => host.messages.length > 0);
  const last = outcomes.findLast((outcome) => outcome.contextTokens != null);
  const after = outcomes.at(-1)?.endedAt ?? 0;
  const now = useThreadStore(session, (state) => state.agent?.context);
  const counted = !own
    ? null
    : now?.cap != null && now.at > after
      ? { tokens: now.tokens, cap: now.cap, model: now.model }
      : last?.contextTokens != null && last.contextCap != null
        ? {
            tokens: last.contextTokens,
            cap: last.contextCap,
            model: last.contextModel,
          }
        : null;
  const fits = fitsModel(counted, target.model);
  // A chat with no figure for its model now (made before the ring, or set
  // to another model since) is measured once when it opens; the ring and the
  // tab share the answer.
  const { data: opened } = useQuery({
    queryKey: ["context-opened", target.sessionId, target.model ?? null],
    queryFn: async () => (await measureNow()) ?? null,
    enabled: own && !fits && outcomes.length > 0 && !busy,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const figure = shownFigure(counted, target.model, own ? opened : null);
  const percent = figure == null ? null : (figure.tokens / figure.cap) * 100;

  const funnel = (step: FunnelStep, detail: string) =>
    void transport.client.system
      .funnelStep({ step, detail })
      .catch(() => undefined);

  /** What fills the chat, from the agent (its parts; it starts the agent). */
  const measureNow = async (): Promise<Measure | null> => {
    const result = await transport.client.agent
      .action({ ...target, action: "context" })
      .catch(() => null);
    return result?.ok === true && result.percent != null ? result : null;
  };

  // Not measured yet: a new chat is empty; an older one is known after its next reply.
  const measured = percent != null;
  const shown = measured ? Math.min(100, Math.round(percent)) : 0;
  const label =
    measured || outcomes.length === 0
      ? t("chat.context.full", { percent: percentOf.format(shown / 100) })
      : t("chat.context.notMeasured");

  /** Shorten now: true when the chat was summarised. */
  const shorten = async (): Promise<boolean> => {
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
      return false;
    }
    showInfo(t("chat.commands.compactDone"));
    return true;
  };

  return {
    percent,
    measured,
    shown,
    label,
    live,
    busy,
    shortening,
    count,
    percentOf,
    funnel,
    measureNow,
    shorten,
    /** The measure taken when a chat with no figure opened (its parts too). */
    opened: own ? (opened ?? null) : null,
    /** No ring before the chat's first message. */
    started: own && started,
  };
};

export type ContextFigure = ReturnType<typeof useContextFigure>;

/**
 * What fills the chat, as a breakdown (`measure`: undefined while measuring,
 * null when the agent is not running to say), with Shorten now. Shared by the
 * ring's popover and the Activity tab.
 */
export const ContextDetails = ({
  figure,
  measure,
  onShortened,
}: {
  figure: ContextFigure;
  measure: Measure | null | undefined;
  onShortened: () => void;
}) => {
  const { t } = useTranslation();
  const { measured, label, busy, shortening, count, percentOf } = figure;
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
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{label}</span>
        {/* Only when a summary would cut something; its place is kept while
            the measure runs, so nothing jumps under the pointer. */}
        {measured && (measure === undefined || measure?.canShorten === true) ? (
          <Button
            size="sm"
            variant="secondary"
            className={measure === undefined ? "invisible" : undefined}
            disabled={busy || shortening || measure === undefined}
            onClick={() =>
              void figure.shorten().then((done) => {
                if (done) onShortened();
              })
            }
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
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: COLOURS[part.kind] }}
                />
                <span className="min-w-0 flex-1 truncate">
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
                className="bg-muted ring-border size-2 shrink-0 rounded-full ring-1"
              />
              <span className="min-w-0 flex-1 truncate">
                {t("chat.context.free")}
              </span>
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
            {used < cap &&
              `${t("chat.context.untilSummary", {
                left: count.format(cap - used),
              })} `}
            {t("chat.context.note")}
          </p>
        </>
      )}
    </>
  );
};

export const ContextRing = (input: FigureInput) => {
  const figure = useContextFigure(input);
  const { measured, shown, label, percent, funnel, measureNow } = figure;
  const [open, setOpen] = useState(false);
  /** How often it was opened: a measure counts only for the opening it was taken for. */
  const [opens, setOpens] = useState(0);
  const [taken, setTaken] = useState<{
    at: number;
    measure: Measure | null;
  } | null>(null);
  /** undefined while measuring; null when the chat's agent is not running. */
  const measure = taken?.at === opens ? taken.measure : undefined;

  const band =
    percent == null || percent < 50 ? null : percent >= 80 ? "80" : "50";
  useEffect(() => {
    const key = `${input.target.sessionId}:${band}`;
    if (band == null || !firstShown(key)) return;
    funnel("context_ring_shown", band);
    // oxlint-disable-next-line exhaustive-deps -- once per band
  }, [band, input.target.sessionId]);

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

  // Opens on hover, a click, a tap or keyboard focus; a click never closes
  // it (it does what hovering does). Leaving both the ring and the popover,
  // Escape or a press outside closes it.
  const onOpenChange = (next: boolean, details?: { reason?: string }) => {
    if (next === open) return;
    if (!next && details?.reason === "trigger-press") return;
    setOpen(next);
    if (next) setOpens((n) => n + 1);
  };

  if (!figure.started) return null;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={250}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) onOpenChange(true);
        }}
        render={
          <Button
            variant="ghost"
            size="icon"
            data-slot="context-ring"
            className="h-[30px] w-[30px] rounded-full"
            aria-label={label}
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
        <ContextDetails
          figure={figure}
          measure={measure}
          onShortened={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
};
