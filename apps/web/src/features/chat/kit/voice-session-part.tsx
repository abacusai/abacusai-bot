/**
 * A voice session in the chat (owner, 15 Dec): a "Started voice chat"
 * marker where it began, and where it ended a "Stopped voice chat" marker
 * with its transcript card: the first thing the user said, how many turns,
 * Open (the whole transcript: each reply in full, the part not heard shown
 * as such) and a rating. Main keeps it in the thread; the model never sees it.
 */
import {
  voiceSessionOf,
  type VoiceSessionEntry,
  type VoiceSessionRecord,
} from "@abacus-ai/contract/voice-session";
import { Mic, ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "#renderer/lib/cn";
import { useAppContext } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import { Marker, MarkerContent, MarkerIcon } from "#renderer/ui/marker";

import { useChatView } from "./context";

const Entry = ({ entry }: { entry: VoiceSessionEntry }) => {
  const { t } = useTranslation();
  const who =
    entry.role === "user"
      ? t("chat.part.voice.you")
      : entry.role === "event"
        ? t("chat.part.voice.update")
        : t("chat.part.voice.voice");
  const unheard =
    entry.heard != null && entry.text.startsWith(entry.heard)
      ? entry.text.slice(entry.heard.length)
      : entry.heard != null
        ? entry.text
        : "";
  const heard = entry.heard ?? entry.text;
  return (
    <li className="flex flex-col gap-0.5">
      <span className="text-muted-foreground text-xs">{who}</span>
      <p className="text-sm whitespace-pre-wrap">
        {entry.heard != null && !entry.text.startsWith(entry.heard)
          ? null
          : heard}
        {unheard !== "" ? (
          <span className="text-muted-foreground">
            {unheard}{" "}
            <span className="text-xs italic">
              ({t("chat.part.voice.notHeard")})
            </span>
          </span>
        ) : null}
      </p>
      {entry.actions != null && entry.actions.length > 0 ? (
        <span className="text-muted-foreground text-xs">
          {t("chat.part.voice.handedOff")}
        </span>
      ) : null}
    </li>
  );
};

export const VoiceTranscript = ({
  entries,
}: {
  entries: readonly VoiceSessionEntry[];
}) => (
  <ol className="flex flex-col gap-3" data-slot="voice-transcript">
    {entries.map((entry, index) => (
      <Entry key={index} entry={entry} />
    ))}
  </ol>
);

const Card = ({ record }: { record: VoiceSessionRecord }) => {
  const { t } = useTranslation();
  const { session } = useChatView();
  const { client } = useAppContext().transport;
  const [open, setOpen] = useState(false);
  const entries = record.entries ?? [];
  const turns = entries.filter((entry) => entry.role === "user").length;
  const rate = (rating: "up" | "down") => {
    const cleared = record.rating === rating;
    void session
      .voiceSession({
        ...record,
        ...(cleared ? { rating: undefined } : { rating }),
      })
      .catch((error: unknown) =>
        console.warn("[voice] could not keep the rating", error)
      );
    // Counted with the other product steps: the rating, turns and minutes; no words.
    if (!cleared) {
      const minutes = Math.round(
        (record.at - (record.startedAt ?? record.at)) / 60_000
      );
      void client.system
        .funnelStep({
          step: "voice_session_rated",
          detail: `${rating}_t${turns}_m${minutes}`,
        })
        .catch(() => {});
    }
  };
  return (
    <div
      data-slot="voice-session-card"
      className="border-border bg-card flex flex-col gap-2 rounded-lg border p-3"
    >
      <div className="flex items-center gap-2">
        <Mic className="text-muted-foreground size-4" aria-hidden />
        <span className="text-sm font-medium">
          {t("chat.part.voice.title")}
        </span>
        <span className="text-muted-foreground text-xs">
          {t("chat.part.voice.turns", { count: turns })}
        </span>
      </div>
      {record.summary != null && record.summary !== "" ? (
        <p className="text-muted-foreground line-clamp-1 text-sm">
          {t("chat.part.voice.summary", { words: record.summary })}
        </p>
      ) : null}
      <div className="flex items-center gap-1">
        <Button size="sm" variant="outline" onClick={() => setOpen(!open)}>
          {open ? t("chat.part.voice.close") : t("chat.part.voice.open")}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("chat.part.voice.rateGood")}
          aria-pressed={record.rating === "up"}
          className={cn(record.rating === "up" && "text-foreground")}
          onClick={() => rate("up")}
        >
          <ThumbsUp
            aria-hidden
            className={cn(record.rating === "up" && "fill-current")}
          />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("chat.part.voice.rateBad")}
          aria-pressed={record.rating === "down"}
          className={cn(record.rating === "down" && "text-foreground")}
          onClick={() => rate("down")}
        >
          <ThumbsDown
            aria-hidden
            className={cn(record.rating === "down" && "fill-current")}
          />
        </Button>
      </div>
      {open ? <VoiceTranscript entries={entries} /> : null}
    </div>
  );
};

export const VoiceSessionPart = ({ part }: { part: unknown }) => {
  const { t, i18n } = useTranslation();
  const record = voiceSessionOf(part);
  if (record == null) return null;
  const time = new Intl.DateTimeFormat(i18n.language, {
    hour: "numeric",
    minute: "2-digit",
  }).format(record.at);
  const marker = (
    <Marker variant="separator">
      <MarkerIcon>
        <Mic aria-hidden />
      </MarkerIcon>
      <MarkerContent>
        {record.phase === "started"
          ? t("chat.part.voice.started", { time })
          : t("chat.part.voice.stopped", { time })}
      </MarkerContent>
    </Marker>
  );
  if (record.phase === "started") return marker;
  return (
    <div className="flex flex-col gap-2">
      {marker}
      <Card record={record} />
    </div>
  );
};
