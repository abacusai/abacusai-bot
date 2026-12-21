/**
 * The success pitch (contract success-pitch.ts), main's side. It reads each
 * turn's events while it runs and acts on the turn's one ending (TurnLedger):
 *
 * - a result that handed over a site or a file, or a short positive reaction
 *   to a reply that was a result (a message, a thumbs-up, a praise emoji),
 *   on a free account under half its free grant, stamps an offer in the
 *   prefs row for the session's latest reply; the renderer shows the card;
 * - the user's next message in that session ends the offer, and a complaint
 *   is logged as withdrawing it;
 * - a user who works mainly from their own chat app hears it there once ever,
 *   after a positive reaction, never in a contact's chat.
 *
 * On an install with the next step (next-step.ts), a result that ends on
 * it offers the plan as a row in the next step's card instead of a card of
 * its own (`place: "next_step"`), a failed tool along the way or not; one
 * that does not end on it offers nothing, and the card comes only with praise.
 *
 * Two more offers come from the same clean turn, in the app only, ahead of
 * the others: a turn that left something meant to stay on (a server or bot
 * started in the background, a routine) offers to keep it running 24/7,
 * once per thing; a chat that has written enough files offers the plan for
 * its big build, once per chat. A tool that failed along the way does not
 * hold either back: a long build has some.
 *
 * A turn where the user asked for something free or cheaper (billing_plan
 * with `ask: "cheaper"`, which only a free account's plan line asks for)
 * offers the plan's card ahead of all of them, in the app only, at any
 * point of the free grant.
 *
 * Never on a routine, a host lane, a turn the app opened itself (a bot's
 * first-run note, a routine's fire), or a turn that showed another card.
 * On every plan, a clean turn also marks whether the chat's latest result
 * is something to keep on, for its deploy steps (site-deploy.ts).
 */
import path from "node:path";

import { askedCheaper } from "@abacus-ai/agent/plan-asks";
import { visibleUserText } from "@abacus-ai/agent/user-text";
import type {
  DesktopEvent,
  UserTextTags,
} from "@abacus-ai/contract/agent-types";
import { freeLimitOf } from "@abacus-ai/contract/billing-plan";
import { isSuggestTasksTool } from "@abacus-ai/contract/bots/suggested-tasks";
import type { PrefsPatch, PrefsRow } from "@abacus-ai/contract/contract/rows";
import type { AbacusAccountInfo } from "@abacus-ai/contract/contracts";
import {
  creditAccountKey,
  pendingThreshold,
} from "@abacus-ai/contract/credit-thresholds";
import { isDeliverableUrl } from "@abacus-ai/contract/deliverables";
import type { FunnelStep } from "@abacus-ai/contract/funnel";
import { abacusPlanTier } from "@abacus-ai/contract/models";
import { keepSiteMarks } from "@abacus-ai/contract/site-deploy";
import {
  commandFolder,
  EMPTY_SUCCESS_PITCH_MARK,
  isBigBuild,
  isLongRunningCommand,
  KEEP_RUNNING_CAPS,
  type KeepKind,
  keepThingKey,
  pitchCaps,
  rememberOffered,
  isCleanReply,
  isComplaint,
  isPositiveReaction,
  mainlyInChatApps,
  type SuccessPitchLead,
  type SuccessPitchMark,
  type SuccessPitchMoment,
  type SuccessPitchOffer,
  type SuccessPitchPlace,
  offerCaps,
  offerUnderHalfOnly,
  successPitchAllowed,
  type SuccessPitchTrigger,
  underHalfOfFreeCredits,
} from "@abacus-ai/contract/success-pitch";

import { previewDirectory } from "../agent-tools/served-previews";
import { servedPage } from "../agent-tools/site-pack";
import { handedOverArtifacts } from "../session/session-artifacts.utils";
import type { TurnRecord } from "../session/turn-ledger";
import { appTestArm } from "./app-tests";

/** What a result handed over. */
type Delivered = "site" | "file";

/** What one open turn did, read off its events. */
interface TurnFacts {
  /** The user's own words opened it (not the app's note, not a routine). */
  byUser: boolean;
  /** More than one message joined it: a steer is not a reaction. */
  messages: number;
  praise: boolean;
  delivered: Delivered | null;
  /** The folder of the site it built, when known. */
  siteDir: string | null;
  /** The page it handed over as a file, when that is what set `siteDir`. */
  sitePage: string | null;
  /**
   * A site to deploy: one it served, or a page handed over and not said to be
   * a tool or game (those are kept as apps, with Install, not deployed).
   */
  deployable: boolean;
  /** The `artifact` tool made or changed a page this turn. */
  artifact: boolean;
  lead: SuccessPitchLead | null;
  /** Settled tool calls that went through. */
  tools: number;
  /**
   * An error, an error notice, another card in the turn, or a reply from the
   * free models chosen at the credit wall.
   */
  troubled: boolean;
  /** A tool call failed or was refused. */
  failed: boolean;
  /** The text since the turn's last tool call: its final reply. */
  reply: string;
  /** The first task of the next step the turn ended on (`after_result`), if any. */
  nextTask: string | null;
  /** The turn ended on a next step (`after_result`): tasks or a form. */
  endedOnNextStep: boolean;
  /** Files it wrote or edited, by full path. */
  files: Set<string>;
  /** Something it left on that is not a site: a server or a routine. */
  keep: Keep | null;
  /** Servers the turn started in the background, in order: each checked for listening at its end. */
  servers: Keep[];
  /** billing_plan went through with `ask: "cheaper"`: the user asked for something free or cheaper. */
  planAsked: boolean;
}

/** Something a turn left on, to keep running. */
interface Keep {
  kind: KeepKind;
  /** Its folder; null for a routine. */
  dir: string | null;
  name: string | null;
  /** A site handed over as one HTML file: that file. */
  page?: string | null;
  /** A server: the background job it runs as (`bg-n`), checked when the turn ends. */
  job?: string | null;
}

/**
 * When a job its turn left running is checked again: still alive then (a
 * polling bot, a server still starting), it gets the card; one that ended
 * by then (a backup, a build, one the user stopped) does not. A server that
 * says where it listens before then gets it at once.
 */
export const SERVER_WAIT_MS = 5 * 60_000;

/** The offer for something left on: once per thing. */
const keepSignal = (keep: Keep): Signal => ({
  trigger: "keep_running",
  moment: keep.kind,
  lead: "agents",
  name: keep.name,
  once: {
    list: "keepOffered",
    item: keepThingKey(keep.kind, keep.dir ?? keep.name),
  },
});

/** The job id in a background `bash` result ("Started bg-3 in the background: …"). */
const startedJob = (content: string): string | null =>
  /^Started (bg-\d+) in the background/.exec(content)?.[1] ?? null;

/** Chats whose totals are kept: the most recent ones. */
const CHATS_KEPT = 50;

/**
 * The "resultcard" A/B test's arm b: a result in a chat the user has worked
 * in this long gets the full card, not the next step's plan row, past half
 * the free credits too, at most one a day (RESULT_CARD_CAPS). Payers
 * pay mid-session, a median 20 turns in, right after a file or a site.
 */
const RESULT_CARD_TURNS = 10;

/** One offer the turn could make, in order of preference. */
interface Signal {
  trigger: SuccessPitchTrigger;
  moment: SuccessPitchMoment;
  lead: SuccessPitchLead | null;
  name?: string | null;
  detail?: string | null;
  /** In the next step's card rather than a card of its own. */
  place?: SuccessPitchPlace;
  /** Remembered as offered, so it comes once: the chat, or the thing. */
  once?: { list: "bigTaskChats" | "keepOffered"; item: string };
  /** The A/B test whose arm b made it (SuccessPitchOffer `test`). */
  test?: "resultcard";
}

/** A session's last closed reply, which a reaction can point at. */
interface LastReply {
  turnId: string;
  clean: boolean;
  lead: SuccessPitchLead | null;
}

export interface SuccessPitchDeps {
  prefs: () => { get(): PrefsRow; update(patch: PrefsPatch): unknown } | null;
  /** The account as last read; null when unknown. */
  account: () => AbacusAccountInfo | null;
  /** False for a routine's session or a host lane's: never pitched. */
  pitchable: (sessionId: string) => boolean;
  /** The session's workspace folder, to resolve a deliverable's path. */
  workspacePath: (sessionId: string) => string | null;
  /** A turn is still running in the session. */
  turnOpen: (sessionId: string) => boolean;
  /** The pitch in the user's own chat app, right after `sessionId`'s turn there; whether it went. */
  tellInChat: (sessionId: string) => Promise<boolean>;
  /** With `sessionId`, the detail also names the group of the chat's model. */
  funnel: (step: FunnelStep, detail: string, sessionId?: string) => void;
  /** Results end on a next step, which takes the card's place (off on the hosted computer). */
  nextStep: () => boolean;
  /**
   * A turn the user's own words opened ended, in any chat: a result handed
   * over (with the next step it ended on and the reply offering it), a
   * question for them, a stop partway, or a plain reply.
   */
  turnEnded?: (
    sessionId: string,
    ending: TurnEnding,
    task: string | null,
    reply: string | null
  ) => void;
  /** Someone's own words reached `sessionId` (any chat). */
  userWrote?: (sessionId: string) => void;
  /**
   * A background job of `sessionId` now: "serving" while it runs and has
   * said where it listens, "running" while it runs, null once it ended (or
   * is unknown).
   */
  jobState?: (sessionId: string, job: string) => "serving" | "running" | null;
  now?: () => number;
  /** Runs `run` after `ms` (a timer; tests run it by hand). */
  later?: (ms: number, run: () => void) => void;
}

/** Jobs one turn left running, still to be checked: each turn's apart, with its own deadline. */
interface PendingJobs {
  turnId: string;
  servers: Keep[];
  where: "app" | "chat";
  at: number;
  /** Its wait ran out (the timer said so: it may fire a few ms early). */
  due?: boolean;
}

/** How a turn the user opened ended, for "your work is waiting" (work-waiting.ts). */
export type TurnEnding = Delivered | "question" | "unfinished" | "chat";

/** A reply that ends asking the user something (any script's question mark). */
const ASKS = /[?？؟\u037e]\s*$/u;

/** Tools that are another card of their own: the pitch never stacks on them. */
const CARD_TOOLS = ["paid_feature", "offer_session"];

/** The first task of a next step that is more work, not a routine. */
const firstWorkTask = (tasks: unknown): string | null => {
  if (!Array.isArray(tasks)) return null;
  for (const task of tasks as { text?: unknown; routine?: unknown }[])
    if (
      task?.routine !== true &&
      typeof task?.text === "string" &&
      task.text.trim().length > 0
    )
      return task.text.trim();
  return null;
};

/** `tool`, under its MCP server's prefix (`agent-tools_serve`) or bare. */
const isTool = (name: string, tool: string): boolean =>
  name === tool || name.endsWith(`_${tool}`);

/** Whether a page is a tool or game, kept as an app. */
const APP_KINDS = new Set<unknown>(["tool", "game"]);
/** Every kind a presented page can be said to be. */
const KINDS = new Set<unknown>(["tool", "game", "site", "document"]);

/**
 * The pages a `present_deliverable` call said are a tool or game (an item's
 * own kind, else the call's), by where they are: a URL as given, a file by
 * its full path. Any other tool presents none.
 */
const presentedApps = (
  name: string,
  input: Record<string, unknown>,
  resolve: (where: string) => string | null
): ((location: string) => boolean) => {
  if (!isTool(name, "present_deliverable")) return () => false;
  const where = (location: string): string | null =>
    isDeliverableUrl(location) ? location : resolve(location);
  const apps = new Set<string>();
  const items = Array.isArray(input.items) ? input.items : [];
  for (const item of items) {
    if (typeof item !== "object" || item == null) continue;
    const { path: at, kind } = item as Record<string, unknown>;
    if (typeof at !== "string" || at.trim().length === 0) continue;
    const key = where(at.trim());
    // A kind the server does not know falls back to the call's, as it does.
    const said = KINDS.has(kind) ? kind : input.kind;
    if (key != null && APP_KINDS.has(said)) apps.add(key);
  }
  return (location) => {
    const key = where(location);
    return key != null && apps.has(key);
  };
};

/** Mail work: the user's inbox, drafts, sends. */
const MAIL_TOOL = /gmail|outlook|e-?mail|inbox|mail_/i;
/** Image and video work. */
const MEDIA_TOOL = /image|flux|video/i;

const HTML_FILE = /\.html?$/i;

/** Tools that write or change a file at `path`. */
const FILE_TOOLS = ["write", "edit", "batch_edit"];

/** A routine's name when the create gave none: the prompt's opening words. */
const ROUTINE_NAME_WORDS = 6;

export class SuccessPitchWatch {
  private readonly turns = new Map<string, TurnFacts>();
  /** Jobs a turn left running, not yet listening when it ended, by chat: checked again later. */
  private readonly pendingServers = new Map<string, PendingJobs[]>();
  private readonly lastReply = new Map<string, LastReply>();
  /** Per chat: the files it has written so far, for the big-build card. */
  private readonly chats = new Map<string, Set<string>>();
  /** The user's own turns per chat, for the resultcard test (the same chats as `chats`). */
  private readonly chatTurns = new Map<string, number>();

  constructor(private readonly deps: SuccessPitchDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private facts(sessionId: string): TurnFacts {
    let facts = this.turns.get(sessionId);
    if (facts == null) {
      facts = {
        byUser: false,
        messages: 0,
        praise: false,
        delivered: null,
        siteDir: null,
        sitePage: null,
        deployable: false,
        artifact: false,
        lead: null,
        tools: 0,
        troubled: false,
        failed: false,
        reply: "",
        nextTask: null,
        endedOnNextStep: false,
        files: new Set(),
        keep: null,
        servers: [],
        planAsked: false,
      };
      this.turns.set(sessionId, facts);
    }
    return facts;
  }

  /**
   * A message the agent accepted for `sessionId`. Its own words decide what
   * the turn is; the next message also ends the offer standing there.
   */
  userSaid(sessionId: string, text: string, tags?: UserTextTags): void {
    const words = visibleUserText(text, tags);
    const facts = this.facts(sessionId);
    facts.messages += 1;
    if (facts.messages === 1) {
      facts.byUser = words.length > 0;
      facts.praise = facts.byUser && isPositiveReaction(words);
    } else facts.praise = false;
    if (words.length > 0) {
      this.endOffer(sessionId, isComplaint(words));
      this.deps.userWrote?.(sessionId);
    }
  }

  /** One of the session's agent events, while its turn runs. */
  observe(sessionId: string, payload: DesktopEvent): void {
    if (payload.type !== "event") return;
    const event = payload.event;
    switch (event.type) {
      case "text_delta":
        this.facts(sessionId).reply += event.content;
        return;
      case "tool_call_start":
        if (!isSuggestTasksTool(event.toolName))
          this.facts(sessionId).reply = "";
        return;
      case "error":
        this.facts(sessionId).troubled = true;
        return;
      case "turn_complete":
        if (event.usage?.lane === "free") this.facts(sessionId).troubled = true;
        return;
      case "notification":
        if (
          event.severity === "error" ||
          event.severity === "warning" ||
          (event.actions?.length ?? 0) > 0
        )
          this.facts(sessionId).troubled = true;
        return;
      case "tool_execution_complete":
        this.toolSettled(sessionId, payload, event);
        return;
      default:
        return;
    }
  }

  private toolSettled(
    sessionId: string,
    payload: DesktopEvent,
    event: Extract<
      Extract<DesktopEvent, { type: "event" }>["event"],
      { type: "tool_execution_complete" }
    >
  ): void {
    const facts = this.facts(sessionId);
    const name = event.tool.name;
    // The reply stands: suggest_tasks comes after it and can end the turn.
    if (!isSuggestTasksTool(name)) facts.reply = "";
    else if (event.tool.input.after_result === true) {
      facts.nextTask = firstWorkTask(event.tool.input.tasks);
      facts.endedOnNextStep = true;
    }
    if (freeLimitOf(event.result.content) != null) {
      facts.troubled = true;
      return;
    }
    if (event.result.rejected === true) {
      facts.failed = true;
      return;
    }
    if (CARD_TOOLS.some((tool) => isTool(name, tool))) facts.troubled = true;
    facts.tools += 1;
    const input = event.tool.input;
    if (isTool(name, "billing_plan")) {
      // Only the free-or-cheaper ask: a price question, a plan-limit refusal or
      // an always-on ask reads the plan too, and its reply already carries it.
      if (askedCheaper(input)) facts.planAsked = true;
      return;
    }
    if (MAIL_TOOL.test(name)) facts.lead ??= "agents";
    if (MEDIA_TOOL.test(name)) facts.lead = "media";
    const workspace = this.deps.workspacePath(sessionId);
    const resolve = (where: string): string | null =>
      path.isAbsolute(where)
        ? where
        : workspace != null
          ? path.resolve(workspace, where)
          : null;
    if (
      FILE_TOOLS.some((tool) => isTool(name, tool)) &&
      typeof input.path === "string" &&
      input.path.trim().length > 0
    ) {
      const file = resolve(input.path.trim());
      if (file != null) facts.files.add(file);
      return;
    }
    if (
      isTool(name, "bash") &&
      input.background === true &&
      typeof input.command === "string" &&
      isLongRunningCommand(input.command)
    ) {
      const folder = commandFolder(input.command);
      const dir = folder != null ? resolve(folder) : workspace;
      facts.servers.push({
        kind: "server",
        dir,
        name: dir != null ? path.basename(dir) : null,
        job: startedJob(event.result.content),
      });
      return;
    }
    if (
      isTool(name, "cronjob") &&
      input.action === "create" &&
      event.result.content.startsWith("Created.")
    ) {
      const named = String(input.name ?? "").trim();
      const prompt = String(input.prompt ?? "").trim();
      facts.keep = {
        kind: "routine",
        dir: null,
        name:
          named.length > 0
            ? named
            : prompt.length > 0
              ? prompt.split(/\s+/).slice(0, ROUTINE_NAME_WORDS).join(" ")
              : null,
      };
      return;
    }
    if (isTool(name, "artifact")) facts.artifact = true;
    if (isTool(name, "serve") && input.action === "start") {
      facts.delivered = "site";
      facts.deployable = true;
      const directory = String(input.directory ?? "").trim();
      if (directory.length > 0) {
        // As the server keeps it, so a page presented from it compares equal.
        const dir = resolve(directory);
        facts.siteDir = dir == null ? null : path.resolve(dir);
        facts.sitePage = null;
      }
      return;
    }
    const appAt = presentedApps(name, input, resolve);
    for (const draft of handedOverArtifacts(payload, workspace)) {
      const site =
        (draft.kind === "link" && isDeliverableUrl(draft.location)) ||
        HTML_FILE.test(draft.location);
      if (site) {
        facts.delivered = "site";
        const dir =
          draft.kind === "link"
            ? previewDirectory(draft.location)
            : path.dirname(draft.location);
        if (appAt(draft.location)) {
          // A tool or game: kept as an app, not deployed, even when the
          // folder served for it has no site page of its own yet.
          if (
            facts.sitePage == null &&
            dir != null &&
            path.resolve(dir) === facts.siteDir
          ) {
            facts.deployable = false;
            facts.siteDir = null;
            facts.sitePage = null;
          }
          continue;
        }
        facts.deployable = true;
        const page =
          draft.kind === "link"
            ? dir == null
              ? null
              : servedPage(draft.location, dir)
            : path.resolve(draft.location);
        if (facts.siteDir == null) {
          facts.siteDir = dir;
          facts.sitePage = page;
        } else if (
          // `serve` named the folder; the link it handed over names the page.
          facts.sitePage == null &&
          dir != null &&
          path.resolve(dir) === facts.siteDir
        )
          facts.sitePage = page;
      } else facts.delivered ??= "file";
      if (draft.kind === "image") facts.lead = "media";
    }
  }

  /** A turn closed (TurnLedger), once: the pitch is decided here. */
  turnClosed(record: TurnRecord): Promise<void> {
    const facts = this.turns.get(record.sessionId) ?? null;
    this.turns.delete(record.sessionId);
    const files = facts != null ? this.addUp(record.sessionId, facts) : 0;
    const previous = this.lastReply.get(record.sessionId) ?? null;
    this.lastReply.delete(record.sessionId);
    if (facts?.byUser === true) this.tellTurnEnded(record, facts);
    // Jobs earlier turns left running, whose check fell in this turn or
    // which say where they listen now: settled whatever this turn was. Their
    // offer joins this turn's, so one card is chosen and only it counted.
    const carried = this.settlePending(record.sessionId);
    const offerCarried = (): Promise<void> =>
      this.offerAll(record.sessionId, carried);
    if (
      record.kind !== "reply" ||
      facts == null ||
      !facts.byUser ||
      !this.deps.pitchable(record.sessionId)
    )
      return offerCarried();
    // The turn did work, untroubled, and the reply does not say it failed;
    // a result also had no tool fail along the way.
    const settled =
      facts.tools > 0 && !facts.troubled && isCleanReply(facts.reply);
    // "Keep it running 24/7" is for what a turn left running: a server that
    // says where it listens gets it now; any other job still alive when
    // checked again (a polling bot, a slow start) gets it then
    // (serversChanged, aliveCheck). One that ended by then does not.
    const where =
      record.channel == null ? "app" : record.channel.owner ? "chat" : null;
    if (facts.keep == null && facts.servers.length > 0) {
      facts.keep =
        facts.servers.find(
          (each) => this.jobState(record.sessionId, each) === "serving"
        ) ?? null;
      const alive = facts.servers.filter(
        (each) => this.jobState(record.sessionId, each) != null
      );
      // A contact's chat is never pitched nor marked: nothing to wait for.
      if (facts.keep == null && alive.length > 0 && settled && where != null) {
        this.pendingServers.set(record.sessionId, [
          ...(this.pendingServers.get(record.sessionId) ?? []),
          { turnId: record.turnId, servers: alive, where, at: this.now() },
        ]);
        this.later(SERVER_WAIT_MS, () => {
          void this.aliveCheck(record.sessionId, record.turnId).catch(
            () => undefined
          );
        });
      }
    }
    const clean = settled && !facts.failed;
    // A site leads with apps; otherwise what the turn worked on, if anything.
    const lead = facts.delivered === "site" ? "apps" : facts.lead;
    this.lastReply.set(record.sessionId, {
      turnId: record.turnId,
      clean,
      lead,
    });
    // A contact's chat is never pitched, nor counted.
    if (where == null) return offerCarried();
    // A page from the `artifact` tool apart from a served or hand-written one.
    const made =
      facts.delivered === "site" && facts.artifact
        ? "artifact"
        : facts.delivered;
    if (made != null)
      this.deps.funnel(
        "result_made",
        clean ? made : `${made}_rough`,
        record.sessionId
      );
    // What this turn left on, else what an earlier one left that was offered
    // now: a clean result with nothing on would clear that mark.
    const carriedKeep = carried[0]?.keep ?? null;
    if (settled || carriedKeep != null)
      this.markKeep(
        record.sessionId,
        record.turnId,
        settled ? (this.keepOf(facts) ?? carriedKeep) : carriedKeep
      );
    const nextStep = this.deps.nextStep();
    if (clean && made != null)
      this.deps.funnel("result_delivered", made, record.sessionId);
    const signals: Signal[] = [];
    // Asked about plans, with nothing else on screen: the plan's card, ahead of the rest.
    if (facts.planAsked && !facts.troubled && where === "app")
      signals.push({ trigger: "plan_ask", moment: "plan_ask", lead: null });
    // An earlier turn's job, offered now: in the same choice as this turn's,
    // or on its own when this turn is answered elsewhere (the owner's chat).
    const apart: typeof carried = [];
    for (const each of carried)
      if (each.entry.where === "app" && where === "app")
        signals.push(keepSignal(each.keep));
      else apart.push(each);
    if (settled && where === "app") {
      // A served site is mostly a preview: only a server or a routine is offered.
      if (facts.keep != null) signals.push(keepSignal(facts.keep));
      if (isBigBuild(files))
        signals.push({
          trigger: "big_task",
          moment: "big_task",
          lead: "apps",
          detail: String(files),
          once: { list: "bigTaskChats", item: record.sessionId },
        });
    }
    // With the next step on, a result's offer rides in its card, or waits. As
    // a row there it needs no spotless turn: many builds have a tool fail.
    // The resultcard test's arm b gives a long chat's result the full card.
    const resultCard =
      where === "app" &&
      (this.chatTurns.get(record.sessionId) ?? 0) >= RESULT_CARD_TURNS &&
      appTestArm("resultcard") === "b";
    if (
      facts.delivered != null &&
      (resultCard
        ? settled
        : nextStep
          ? settled && facts.endedOnNextStep
          : clean)
    )
      signals.push({
        trigger: "deliverable",
        moment: facts.delivered,
        lead,
        ...(resultCard
          ? { test: "resultcard" as const }
          : nextStep
            ? { place: "next_step" as const }
            : {}),
      });
    else if (facts.praise && previous?.clean === true)
      signals.push({
        trigger: "positive_reaction",
        moment: "reaction",
        lead: previous.lead ?? facts.lead,
      });
    return this.offerAll(record.sessionId, apart).then(() =>
      this.decide(record.sessionId, where, signals, record.turnId)
    );
  }

  /** The distinct files the chat has written so far, with this turn's added. */
  private addUp(sessionId: string, facts: TurnFacts): number {
    const files = this.chats.get(sessionId) ?? new Set<string>();
    for (const file of facts.files) files.add(file);
    if (facts.byUser)
      this.chatTurns.set(sessionId, (this.chatTurns.get(sessionId) ?? 0) + 1);
    // Most recent last, so the oldest chat is the first to go.
    this.chats.delete(sessionId);
    this.chats.set(sessionId, files);
    for (const old of this.chats.keys()) {
      if (this.chats.size <= CHATS_KEPT) break;
      this.chats.delete(old);
      this.chatTurns.delete(old);
    }
    return files.size;
  }

  /**
   * A chat's background jobs changed: a job a turn left running that now
   * says where it listens gets what it would have had at the turn's end (the
   * deploy steps' mark, and the offer). While a turn runs, its end decides.
   */
  serversChanged(sessionId: string): Promise<void> {
    if (this.deps.turnOpen(sessionId)) return Promise.resolve();
    return this.offerAll(sessionId, this.settlePending(sessionId));
  }

  /**
   * A turn's wait is over (its timer): a job it left running that is still
   * alive (a polling bot, a server) gets the offer; one that ended does not.
   * While a turn runs, its end decides.
   */
  aliveCheck(sessionId: string, turnId: string): Promise<void> {
    for (const entry of this.pendingServers.get(sessionId) ?? [])
      if (entry.turnId === turnId) entry.due = true;
    return this.serversChanged(sessionId);
  }

  /** The chat's agent runtime ended: its job ids start over, so nothing it ran is waited on. */
  forgetJobs(sessionId: string): void {
    this.pendingServers.delete(sessionId);
  }

  /**
   * The chat's pending jobs, each turn's checked: one serving is offered
   * now; past its wait, one still alive is; a turn's jobs all ended, or
   * offered, are done with. The rest wait on. Returns what to offer.
   */
  private settlePending(
    sessionId: string
  ): { entry: PendingJobs; keep: Keep }[] {
    const entries = this.pendingServers.get(sessionId);
    if (entries == null) return [];
    const offers: { entry: PendingJobs; keep: Keep }[] = [];
    const left: PendingJobs[] = [];
    for (const entry of entries) {
      const state = (each: Keep) => this.jobState(sessionId, each);
      const keep =
        entry.servers.find((each) => state(each) === "serving") ??
        (entry.due === true || this.now() - entry.at >= SERVER_WAIT_MS
          ? entry.servers.find((each) => state(each) != null)
          : undefined);
      if (keep != null) offers.push({ entry, keep });
      else if (entry.servers.some((each) => state(each) != null))
        left.push(entry);
    }
    if (left.length > 0) this.pendingServers.set(sessionId, left);
    else this.pendingServers.delete(sessionId);
    return offers;
  }

  private offerAll(
    sessionId: string,
    offers: { entry: PendingJobs; keep: Keep }[]
  ): Promise<void> {
    return offers.reduce(
      (chain, each) =>
        chain.then(() => this.offerKept(sessionId, each.entry, each.keep)),
      Promise.resolve()
    );
  }

  private offerKept(
    sessionId: string,
    pending: PendingJobs,
    keep: Keep
  ): Promise<void> {
    this.markKeep(sessionId, pending.turnId, keep);
    if (pending.where !== "app") return Promise.resolve();
    return this.decide(
      sessionId,
      "app",
      [keepSignal(keep)],
      `${pending.turnId}:server`,
      false
    );
  }

  private jobState(
    sessionId: string,
    keep: Keep
  ): "serving" | "running" | null {
    if (keep.job == null || this.deps.jobState == null) return null;
    return this.deps.jobState(sessionId, keep.job);
  }

  private later(ms: number, run: () => void): void {
    if (this.deps.later != null) this.deps.later(ms, run);
    else setTimeout(run, ms).unref?.();
  }

  /** What a turn left on, for the deploy steps: a server or routine it started, else the site it served. */
  private keepOf(facts: TurnFacts): Keep | null {
    if (facts.keep != null) return facts.keep;
    if (!facts.deployable) return null;
    return {
      kind: "site",
      dir: facts.siteDir,
      name: facts.siteDir != null ? path.basename(facts.siteDir) : null,
      page: facts.sitePage,
    };
  }

  /**
   * Whether a routine created now in `sessionId` gets the "keep it running"
   * card when the turn closes: then the create's once-per-user line about
   * running with the computer off is not said too.
   */
  keepCardFor(sessionId: string): boolean {
    if (!this.deps.pitchable(sessionId)) return false;
    const account = this.deps.account();
    if (account == null) return false;
    const tier = abacusPlanTier(account);
    if (tier !== "free") return tier !== "unknown";
    const key = creditAccountKey(account);
    const prefs = this.deps.prefs();
    if (key == null || prefs == null) return false;
    return (
      underHalfOfFreeCredits(account.credits_used, account.credits_granted) &&
      successPitchAllowed(
        prefs.get().dismissals.keepRunningCards?.[key],
        undefined,
        this.now(),
        KEEP_RUNNING_CAPS
      )
    );
  }

  /**
   * Whether a free-or-cheaper ask in `sessionId` gets the plan's card under its
   * reply, so billing_plan's answer gives the plan in a line with its link and
   * the card adds the list. The card's own checks; the caller rules out a chat
   * app's turn. The reply never names the card, in case it still does not come.
   */
  planCardFor(sessionId: string): boolean {
    if (!this.deps.pitchable(sessionId)) return false;
    const account = this.deps.account();
    if (account == null || abacusPlanTier(account) !== "free") return false;
    const key = creditAccountKey(account);
    const prefs = this.deps.prefs();
    if (key == null || prefs == null) return false;
    const row = prefs.get();
    return (
      pendingThreshold(
        row.creditThresholds?.[key],
        row.dismissals.creditThresholdCards?.[key],
        account
      ) == null &&
      successPitchAllowed(
        row.dismissals.successPitchCards?.[key],
        row.successPitch?.[key],
        this.now()
      )
    );
  }

  /** How the user's turn ended, in any chat: what "your work is waiting" says about it. */
  private tellTurnEnded(record: TurnRecord, facts: TurnFacts): void {
    const clean =
      record.kind === "reply" &&
      facts.tools > 0 &&
      !facts.troubled &&
      !facts.failed &&
      isCleanReply(facts.reply);
    const ending: TurnEnding =
      clean && facts.delivered != null
        ? facts.delivered
        : record.kind !== "reply" || (facts.tools > 0 && !clean)
          ? "unfinished"
          : ASKS.test(facts.reply.trim())
            ? "question"
            : "chat";
    const task = clean && facts.delivered != null ? facts.nextTask : null;
    this.deps.turnEnded?.(
      record.sessionId,
      ending,
      task,
      task == null ? null : facts.reply
    );
  }

  /**
   * The session's latest finished turn, for the deploy steps on any plan:
   * something left on keeps its mark; any other clean result clears it.
   */
  private markKeep(sessionId: string, turnId: string, keep: Keep | null): void {
    const prefs = this.deps.prefs();
    if (prefs == null) return;
    const { [sessionId]: had, ...others } = prefs.get().siteReady ?? {};
    if (keep == null) {
      if (had != null) prefs.update({ siteReady: others });
      return;
    }
    prefs.update({
      siteReady: keepSiteMarks({
        ...others,
        [sessionId]: {
          turnId,
          siteDir: keep.dir,
          at: this.now(),
          kind: keep.kind,
          name: keep.name,
          ...(keep.page != null ? { page: keep.page } : {}),
        },
      }),
    });
  }

  /**
   * A thumbs-up or a praise emoji on the session's latest reply. Only between
   * turns, and only for a reply that was a result.
   */
  reacted(sessionId: string): Promise<void> {
    const previous = this.lastReply.get(sessionId);
    if (
      previous == null ||
      !previous.clean ||
      this.deps.turnOpen(sessionId) ||
      !this.deps.pitchable(sessionId)
    )
      return Promise.resolve();
    return this.decide(
      sessionId,
      "app",
      [
        {
          trigger: "positive_reaction",
          moment: "reaction",
          lead: previous.lead,
        },
      ],
      `${previous.turnId}:reaction`,
      false
    );
  }

  /** Offers the first of `signals` that is allowed now, if any. */
  private async decide(
    sessionId: string,
    where: "app" | "chat",
    signals: readonly Signal[],
    offerId: string,
    countTurn = true
  ): Promise<void> {
    const account = this.deps.account();
    // Free only: a paid, trial or unread plan is never pitched.
    if (account == null || abacusPlanTier(account) !== "free") return;
    const key = creditAccountKey(account);
    const prefs = this.deps.prefs();
    if (key == null || prefs == null) return;
    // Past half the grant, the credit milestone cards own the pitch, but for a plan ask.
    const underHalf = underHalfOfFreeCredits(
      account.credits_used,
      account.credits_granted
    );
    if (!underHalf && signals.every(offerUnderHalfOnly)) return;
    const row = prefs.get();
    const marks = row.successPitch ?? {};
    let mark: SuccessPitchMark = marks[key] ?? EMPTY_SUCCESS_PITCH_MARK;
    if (countTurn)
      mark =
        where === "app"
          ? { ...mark, appTurns: mark.appTurns + 1 }
          : { ...mark, chatTurns: mark.chatTurns + 1 };
    const now = this.now();
    const write = (next: SuccessPitchMark) =>
      prefs.update({
        successPitch: { ...prefs.get().successPitch, [key]: next },
      });
    const signal =
      signals.find((each) => {
        if (!underHalf && offerUnderHalfOnly(each)) return false;
        if (each.once != null && mark[each.once.list]?.includes(each.once.item))
          return false;
        return each.trigger === "keep_running"
          ? successPitchAllowed(
              row.dismissals.keepRunningCards?.[key],
              undefined,
              now,
              pitchCaps(each.trigger)
            )
          : successPitchAllowed(
              row.dismissals.successPitchCards?.[key],
              mark,
              now,
              offerCaps(each)
            );
      }) ?? null;
    if (signal == null) {
      if (countTurn) write(mark);
      return;
    }
    if (where === "app") {
      const { once, ...shown } = signal;
      const offer: SuccessPitchOffer = {
        id: offerId,
        sessionId,
        ...shown,
        at: now,
      };
      write({
        ...mark,
        offer,
        ...(once != null
          ? { [once.list]: rememberOffered(mark[once.list], once.item) }
          : {}),
      });
      return;
    }
    // A chat app hears it once ever, after praise, from a chat-first user.
    if (
      signal.trigger !== "positive_reaction" ||
      mark.chatToldAt != null ||
      !mainlyInChatApps(mark)
    ) {
      write(mark);
      return;
    }
    write({ ...mark, chatToldAt: now });
    const told = await this.deps.tellInChat(sessionId);
    if (told) this.deps.funnel("success_pitch_chat_told", signal.trigger);
    else write({ ...mark, chatToldAt: null });
  }

  /** A complaint right after the card, logged under its own trigger's events. */
  private withdrawn(offer: SuccessPitchOffer): void {
    if (offer.trigger === "big_task")
      this.deps.funnel("big_task_withdrawn", offer.detail ?? "files");
    else if (offer.trigger === "keep_running")
      this.deps.funnel("keep_running_withdrawn", offer.moment);
    else this.deps.funnel("success_pitch_withdrawn", offer.trigger);
  }

  /** The user moved on in `sessionId`: its offer ends; a complaint withdraws it. */
  private endOffer(sessionId: string, complaint: boolean): void {
    const prefs = this.deps.prefs();
    if (prefs == null) return;
    const marks = prefs.get().successPitch ?? {};
    for (const [key, mark] of Object.entries(marks)) {
      if (mark.offer?.sessionId !== sessionId) continue;
      if (complaint) this.withdrawn(mark.offer);
      prefs.update({
        successPitch: { ...marks, [key]: { ...mark, offer: null } },
      });
      return;
    }
  }
}

/**
 * The agent-event listener that feeds the watch: every event of a running
 * turn. The turn's end is the ledger's, never read here.
 */
export const successPitchListener =
  (watch: Pick<SuccessPitchWatch, "observe">) =>
  (sessionId: string, payload: DesktopEvent): void => {
    try {
      watch.observe(sessionId, payload);
    } catch (error) {
      console.warn(`[success-pitch] reading an event failed: ${String(error)}`);
    }
  };
