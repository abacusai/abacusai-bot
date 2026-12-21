/**
 * First-run milestones the app reports (see main/services/debug-sync/
 * funnel-beacon.ts). A fixed list, so nothing but these names ever leaves the
 * machine, whichever process asks.
 */
import { modelGroup } from "@abacus-ai/agent/model-group";

export const FUNNEL_STEPS = [
  // Main process.
  "app_opened",
  // Beside app_opened when the OS started the app at login, not the user.
  "opened_at_login",
  "auto_signin",
  "signup_clicked",
  "browser_returned",
  "signin_result",
  "first_message",
  // Onboarding screens, in their order.
  "screen_auth",
  "screen_welcome",
  "screen_connectors",
  // Setup's providers step is gone; older builds still send it.
  "screen_models",
  "screen_explainer",
  "onboarding_done",
  "tour_done",
  "tour_skipped",
  // The Chief of Staff popup that follows onboarding.
  "first_bot_shown",
  "first_bot_kept",
  "first_bot_cancelled",
  "first_bot_skipped",
  // The first-bot screen's other choice: straight to a session to build.
  "first_build_chosen",
  // The first-run screen: the card picked, and the inbox result after a Gmail sign-in.
  "first_choice_build",
  // A project that makes a bot (Lead Finder, the morning inbox): the detail is the project.
  "first_choice_template",
  // A project category tab tapped on the first-run screen: the detail is the category.
  "first_project_category",
  "first_choice_whatsapp",
  "first_choice_github",
  "first_choice_research",
  "first_choice_images",
  "first_choice_freetext",
  "screen_b_shown",
  // A bot the user made: the detail is its template, own_words for a bot made
  // from their own words, or custom.
  "bot_created",
  // A Connect card shown in a chat, and an account connected; the detail is
  // the connector.
  "connect_card_shown",
  "connect_done",
  // A bot asked to build offers a session (offer_session's card).
  "session_offer_shown",
  "session_offer_opened",
  // A coding starter on the session start page; the detail is which.
  "code_starter_tapped",
  // The session start page, once per draft: shown (detail: its starters and
  // whether an example waits in the box), another starter tapped (which), the
  // box first edited, and what was sent (example, starter, edited or own).
  "start_page_shown",
  "start_starter_tapped",
  "start_prompt_edited",
  "start_sent",
  // The first-run hint at Send (a pick's sample waits in the box): shown, and
  // closed by hand; the detail is the starters. Sent or edited ends it silently.
  "send_hint_shown",
  "send_hint_dismissed",
  // A bot's reply ended with tap-to-run tasks (suggest_tasks); the detail is
  // the bot's template, and a tap's also whether it copied.
  "task_suggestions_shown",
  "task_suggestion_tapped",
  // The next step (next-step.ts): a result handed over, by what it was; then
  // the offer under it, and a tap, as work or routine.
  "result_delivered",
  // Any result handed over in the user's own chat, clean or not (`_rough`: a
  // tool failed or the turn was troubled); result_delivered counts clean ones.
  // Both end on the chat's model group (chatFunnelDetail): site_rough_opus_gpt.
  "result_made",
  "next_step_shown",
  "next_step_tapped",
  // The chat box's suggested next message (next-suggestion.ts): shown faintly
  // after a reply with no cards; put in the box (detail: tab or arrow).
  "suggest_shown",
  "suggest_accepted",
  // A chat opened with the New line drawn above what came while the user was
  // away (scroller/away.ts), once per visit. new_line_jump: the arrow that
  // goes to the bottom from there, reported by that arrow when it lands.
  "new_line_shown",
  "new_line_jump",
  // The question a quit asks while work runs (main's quit-guard.ts); detail:
  // menu (Quit, the window's close, Restart) or outside (any other quit).
  // Then its answer; detail: quit, cancel, or done (the work ended first).
  "quit_question_shown",
  "quit_question_answer",
  // A chat summarized to make room; detail: who and the model's group
  // (chatSummarizedDetail): user (/compact) or auto (before a send that would
  // not fit, or the agent's own threshold), then router, opus_gpt, deepseek
  // or other, e.g. auto_router. Never the model.
  "chat_summarized",
  // A message the user sent in a desktop chat (normal or a bot's; not a
  // retry or the app's own turn); detail: the model's group, e.g. opus_gpt.
  // Counted when sent (a queued one when queued, with the model of that
  // moment), each message on its own: one stopped before it ran still
  // counts. Never the text, the model or an id.
  "turn_sent",
  // Each message turn_sent counts that asks what this app spends ("why so
  // many credits", "how much does this cost me"), on any plan, by word rules
  // on this computer (usage-words.ts). Detail: the model's group. Never the text.
  "credit_question",
  // Each message turn_sent counts that complains about the result ("still
  // doesn't work", "mesmo erro"), by word rules on this computer
  // (usage-intent.ts), on any model. Detail: the model's group.
  "user_complaint",
  // This account's arm of an A/B test, when this run first reads it
  // (main's app-tests.ts); detail: the test and its arm, e.g. resultcard_b.
  "ab_arm",
  // A free-limit test's limit refused something (main's free-limits.ts);
  // detail: the test, routines or sites.
  "ab_limit",
  // Once a day for an account in the routines test: its arm and how many
  // local Abacus routines it keeps; detail: routines_b_2, routines_a_3plus.
  "routine_count",
  // Second failure in a chat, first request category, credit handoff and usage signals.
  "user_complaint_repeat",
  "chat_category",
  "credit_closing",
  "paid_feature_ask",
  "turn_provider",
  "site_type",
  // The cost line under a top model's costly reply (router-after-upgrade.tsx),
  // once per chat; detail: the model's group (modelGroup). Then the
  // switch to the plan's router taken, or Stay.
  "cost_note_shown",
  "cost_note_switched",
  "cost_note_stayed",
  // A model picked in a chat's picker, and Settings' model for new chats
  // changed; detail: the model's provider (abacus, openrouter, ...), never the model.
  "chat_model_picked",
  "default_model_changed",
  // "Your work is waiting" (work-waiting.ts): a notice for a result the user
  // left, by which one, kind and whether it named a task; then a click.
  "work_waiting_shown",
  "work_waiting_clicked",
  // The app opened from an abacusaibot:// link; the detail is its src code.
  "opened_from_link",
  // "Pick up where you left off" on the home screen: shown, a chip or the
  // chat opened (detail: chip or chat), closed.
  "resume_card_shown",
  "resume_card_opened",
  "resume_card_dismissed",
  // The retry on a top model (retry-offer.ts). The line, by why it showed
  // (with _paid on a paying plan); a tap and a close; and the message sent
  // again on the model, once switched. Each ends on the chat's model group
  // (chatFunnelDetail), e.g. complaint_paid_deepseek.
  "retry_offer_shown",
  "retry_offer_tapped",
  "retry_offer_dismissed",
  // The rating line (rating-prompt.ts): shown (detail: the chat's task kind),
  // answered (the rating), a comment sent with it (the rating), closed. Each
  // ends on the chat's model group (chatFunnelDetail), e.g. good_router.
  "rating_prompt_shown",
  "rating_prompt_answered",
  "rating_prompt_commented",
  "rating_prompt_dismissed",
  // A thumbs up or down on a reply (TurnFeedbackInput); detail: up or down,
  // then the chat's model group, e.g. down_deepseek.
  "reply_thumbs",
  "retry_offer_resumed",
  // A paying plan's chat on its low-cost router: the top-model hint
  // (top-model-hint.ts). Shown (detail: the plan tier); a button tapped
  // (sonnet, opus or all); the chat switched (sonnet or opus); closed.
  "top_model_hint_shown",
  "top_model_hint_tapped",
  "top_model_hint_switched",
  "top_model_hint_dismissed",
  // The agent asked for a routine that already exists, and got that one back;
  // the detail is how it compared (same, alike or check-in) and where it lives.
  "routine_duplicate_avoided",
  // The first terminal shell an install starts (not a reattach); the detail
  // is the shell (system, powershell, pwsh, cmd, ...).
  "terminal_opened",
  // A free account's chat on another provider's model: the RouteLLM notice.
  "routellm_nudge_shown",
  "routellm_nudge_switched",
  "routellm_nudge_kept",
  // A free account's credit milestone card (credit-thresholds.ts).
  "credit_card_50_shown",
  "credit_card_50_upgrade",
  "credit_card_50_continue",
  "credit_card_80_shown",
  "credit_card_80_upgrade",
  "credit_card_80_continue",
  "credit_card_95_shown",
  "credit_card_95_upgrade",
  "credit_card_95_continue",
  // A paid plan's credit milestone card: its top-up, its next plan, keep going,
  // or (a chat on a top model) move that chat to the plan's low-cost model.
  "credit_card_paid_50_shown",
  "credit_card_paid_50_top_up",
  "credit_card_paid_50_next_plan",
  "credit_card_paid_50_continue",
  "credit_card_paid_50_switch_cheaper",
  "credit_card_paid_80_shown",
  "credit_card_paid_80_top_up",
  "credit_card_paid_80_next_plan",
  "credit_card_paid_80_continue",
  "credit_card_paid_80_switch_cheaper",
  "credit_card_paid_95_shown",
  "credit_card_paid_95_top_up",
  "credit_card_paid_95_next_plan",
  "credit_card_paid_95_continue",
  "credit_card_paid_95_switch_cheaper",
  // A free account's success pitch (success-pitch.ts); the detail is its trigger.
  "success_pitch_shown",
  "success_pitch_upgrade",
  "success_pitch_not_now",
  "success_pitch_withdrawn",
  "success_pitch_chat_told",
  // A free chat's build got big (success-pitch.ts big_task); the detail is
  // the signal: files, tools or credits.
  "big_task_shown",
  "big_task_upgrade",
  "big_task_not_now",
  "big_task_withdrawn",
  // Something meant to stay on (a server, a site, a routine): the free card
  // and the paid one's move; the detail is the kind.
  "keep_running_shown",
  "keep_running_upgrade",
  "keep_running_not_now",
  "keep_running_withdrawn",
  "keep_running_move",
  // A free account's turn ended because the free model is overloaded (the
  // free-model card); the detail is the turn's cause, or `first` for the
  // chat's first message, which tries the free model again before the card.
  "free_model_down_shown",
  "free_model_down_upgrade",
  "free_model_down_retry",
  // The offer to turn a long answer into a document (deliverable-offer.ts);
  // the detail is the button (doc or report) and the chat's skin.
  "deliverable_offer_shown",
  "deliverable_offer_clicked",
  "deliverable_offer_dismissed",
  // "Install as app" (artifact-apps.ts): installed (detail: artifact, site or
  // file), refused (too_big), opened (launcher, chat or list), a change the
  // agent made seen in the window, undone, data exported (csv or json), and
  // uninstalled (keep_data or delete_data). No names, paths or data.
  "installed_app_install",
  "installed_app_agent_install",
  "installed_app_refused",
  "installed_app_open",
  "installed_app_edit_seen",
  "installed_app_undo",
  "installed_app_export",
  "installed_app_uninstall",
  "installed_app_kept",
  "installed_app_delete",
  "installed_app_copy",
  // The user's servers (servers.ts): one saved after its check (detail: key
  // or password), a save that failed (the error kind: auth, notFound,
  // refused, ...), the card for a server in a chat answered (allow or deny),
  // the agent's first use of one in a chat by kind (run, read, write or
  // sudo), and one removed in Settings. No names, hosts, users or commands.
  "server_add",
  "server_add_failed",
  "server_allow",
  "server_work",
  "server_removed",
  // The ring of how full a chat is (context-ring.tsx): shown (detail: 50 or
  // 80, once per chat and band), opened (the largest part: conversation,
  // results, summary, memory, tools or app) and Compact's result (ok,
  // too_small, busy, not_running, invalid, failed).
  "context_ring_shown",
  "context_ring_opened",
  "context_ring_shortened",
  // Google cut a reply off on a model the user picked (the cut-off card);
  // the card's detail is its state: credits, out, held or paid.
  "cutoff_card_shown",
  "cutoff_continue",
  "cutoff_switch_routellm",
  "cutoff_upgrade",
  "cutoff_upgraded",
  "cutoff_verify",
  // The same, in the user's own chat app; the detail is the platform.
  "cutoff_chat_told",
  // The credits line under a finished turn, clicked; the detail is the plan tier.
  "turn_credits_clicked",
  // A reply ended on a promise of more work and the model was told to do it
  // (promised-work.ts); the detail is the model.
  "promised_work_recovery",
  // The Basic offer at the end of onboarding (the platform's onboarding offer).
  "onboarding_offer_shown",
  "onboarding_offer_upgrade",
  "onboarding_offer_skip",
  // The welcome right after a payment lands; shown's detail is the tier and
  // what it leads with (paused, chat, task or none), the unlock's is what it
  // opens. continue (detail: tier) picks up the last chat on the top model;
  // task (detail: build, inbox or business) starts a first task on it.
  "paid_welcome_shown",
  "paid_welcome_resume",
  "paid_welcome_routines",
  "paid_welcome_unlock",
  "paid_welcome_continue",
  "paid_welcome_task",
  "paid_welcome_closed",
  // A new payer took the welcome's first step: moving what they left on to
  // Abacus AI Agent; the detail is the kind.
  "paid_welcome_move",
  // A paid plan's deploy steps for a site the agent built; the detail is
  // where they showed (welcome, card or keep_running).
  "site_deploy_shown",
  "site_deploy_open_agent",
  "site_deploy_pack",
  "site_deploy_show_folder",
  "site_deploy_drag",
  "site_deploy_copy",
  "site_deploy_cancel",
  "site_deploy_retry",
  "site_deploy_dismissed",
  // A public link to a file the bot made (share.ts); share_opened's detail is
  // where it was opened (row, header or card), share_failed's the refusal.
  // The "Send it to anyone" card under a reply: shown and Not now.
  "share_opened",
  "share_created",
  "share_copied",
  "share_link_opened",
  "share_unshared",
  "share_failed",
  "share_card_shown",
  "share_card_not_now",
  // The daily streak (streak.ts): its card under a reply shown and closed
  // (detail: the streak's day), and its panel opened (detail: where).
  "streak_card_shown",
  "streak_card_closed",
  "streak_panel_opened",
  // A coding routine starter (coding-routines.ts): its row or section shown
  // (detail: where), a starter opened and a routine started (detail: which).
  "code_routine_shown",
  "code_routine_opened",
  "code_routine_started",
  // The GitHub watcher (github-watch.ts): its card or PR-tab line first shown
  // (once; detail: where), turned on (detail: how many repos) and off; an
  // event found (pr, review or ci) and where it was told (app or the chat
  // app); a Fix it (app or phone) and how that fix ended; the 24/7 line under
  // an event found after the computer was off, shown and tapped.
  "github_watch_offered",
  "github_watch_on",
  "github_watch_off",
  "github_watch_event",
  "github_watch_pinged",
  "github_watch_fix",
  "github_watch_fix_done",
  "github_watch_upsell_shown",
  "github_watch_upsell_tapped",
  // The "Retry with <top model>" card under a finished reply (top-model-retry.tsx),
  // shown, tapped (the upgrade dialog) and closed.
  "top_model_retry_shown",
  "top_model_retry_tapped",
  "top_model_retry_closed",
  // Every upgrade surface, one pair: its Upgrade on screen (lib/upgrade.ts
  // upgradeSeen, once per app run for the surface and its item) and its
  // upgrade page asked for (openUpgrade). Detail: the surface's UpgradeSrc.
  "upgrade_shown",
  "upgrade_tapped",
  // The prompt typed on the website before sign-up (website-prompt.ts): run
  // as the first task (detail: its length bucket), or not run because the
  // install already had chats or the person had typed their own words.
  "website_prompt_run",
  "website_prompt_skipped",
  // The one intro to a release's feature, after the update that brought it
  // (feature-intro.tsx): shown, tried and closed, or skipped when it has
  // nothing to point to (no page made before the update); the detail is the
  // feature.
  "feature_intro_shown",
  "feature_intro_tried",
  "feature_intro_closed",
  "feature_intro_skipped",
  // A chat's "Activity" panel tab: opened (detail: files, tasks,
  // files_tasks or empty), a file opened from it (panel) or from the files
  // card (card), a task action (stop or retry), and closed within 3 s of
  // opening (detail as opened).
  "activity_opened",
  "activity_file_opened",
  "activity_task_action",
  "activity_closed_fast",
  // A voice session's card rated (voice-session-part.tsx): the detail is the
  // rating, its turns and its minutes ("up_t3_m5"); no words of it.
  "voice_session_rated",
] as const;

export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export const isFunnelStep = (value: unknown): value is FunnelStep =>
  FUNNEL_STEPS.includes(value as FunnelStep);

/** The onboarding offer's steps the account records as well, by the platform's names for them. */
export const ONBOARDING_OFFER_ACCOUNT_STEPS = {
  onboarding_offer_shown: "shown",
  onboarding_offer_upgrade: "upgrade",
  onboarding_offer_skip: "skip",
} as const satisfies Partial<Record<FunnelStep, string>>;

export type OnboardingOfferAccountStep =
  (typeof ONBOARDING_OFFER_ACCOUNT_STEPS)[keyof typeof ONBOARDING_OFFER_ACCOUNT_STEPS];

export const onboardingOfferAccountStep = (
  step: FunnelStep
): OnboardingOfferAccountStep | null =>
  step in ONBOARDING_OFFER_ACCOUNT_STEPS
    ? ONBOARDING_OFFER_ACCOUNT_STEPS[
        step as keyof typeof ONBOARDING_OFFER_ACCOUNT_STEPS
      ]
    : null;

/**
 * A launched feature's use, counted per account too: every funnel step under
 * the feature's prefix, the rest of the name its step (installed_app_open is
 * install_app's open). The platform refuses a step it does not list.
 */
const FEATURE_STEP_PREFIXES = {
  install_app: "installed_app_",
  servers: "server_",
} as const;

export const featureAccountStep = (
  step: FunnelStep
): { feature: keyof typeof FEATURE_STEP_PREFIXES; step: string } | null => {
  for (const [feature, prefix] of Object.entries(FEATURE_STEP_PREFIXES))
    if (step.startsWith(prefix))
      return {
        feature: feature as keyof typeof FEATURE_STEP_PREFIXES,
        step: step.slice(prefix.length),
      };
  return null;
};

/** A feature intro's steps the account records too: it is shown once per account. */
const FEATURE_INTRO_ACCOUNT_STEPS = {
  feature_intro_shown: "shown",
  feature_intro_tried: "tried",
  feature_intro_closed: "closed",
  // Counted as seen, so the account's next intro can come.
  feature_intro_skipped: "skipped",
} as const satisfies Partial<Record<FunnelStep, string>>;

export type FeatureIntroAccountStep =
  (typeof FEATURE_INTRO_ACCOUNT_STEPS)[keyof typeof FEATURE_INTRO_ACCOUNT_STEPS];

export const featureIntroAccountStep = (
  step: FunnelStep
): FeatureIntroAccountStep | null =>
  step in FEATURE_INTRO_ACCOUNT_STEPS
    ? FEATURE_INTRO_ACCOUNT_STEPS[
        step as keyof typeof FEATURE_INTRO_ACCOUNT_STEPS
      ]
    : null;

/** A detail is a short code, never free text. */
/** A template or connector id as a detail: "abacus-gmailuser" is gmailuser, "personal-admin" personal_admin. */
export const funnelId = (id: string): string =>
  id.replace(/^abacus-/, "").replace(/-/g, "_");

/**
 * A step's detail, then the group of the chat's model (`model`: the one its
 * agent runs on, else the one it is set to): complaint_opus_gpt.
 */
export const withModelGroup = (detail: string, model: string | null): string =>
  model == null ? detail : `${detail}_${modelGroup(model)}`;

/** chat_summarized's detail: who, then the model's group when the agent says it. */
export const chatSummarizedDetail = (event: {
  by: string;
  group?: string;
}): string =>
  funnelDetail(event.group == null ? event.by : `${event.by}_${event.group}`);

export const funnelDetail = (value: unknown): string =>
  typeof value === "string"
    ? value.replace(/[^A-Za-z0-9_]/g, "").slice(0, 40)
    : "";

/**
 * Providers named as a detail: the app's own and the ones it lists by name
 * (the agent's BUILTIN_PROVIDERS, plus the free router). A custom provider's
 * id is the user's own words and goes as "custom".
 */
const NAMED_PROVIDERS = new Set([
  "abacus",
  "openllm",
  "anthropic",
  "openai-codex",
  "openai",
  "gemini",
  "openrouter",
  "deepseek",
  "baseten",
  "cerebras",
  "fireworks",
  "groq",
  "huggingface",
  "minimax",
  "mistral",
  "moonshotai",
  "nvidia",
  "opencode",
  "together",
  "vercel-ai-gateway",
  "xai",
  "zai",
]);

/** A model as a detail: its provider ("abacus/route-llm" is abacus), never the model. */
export const modelProviderDetail = (modelId: string): string => {
  const provider = modelId.split("/")[0] ?? "";
  if (provider === "") return "";
  return funnelDetail(
    NAMED_PROVIDERS.has(provider) ? provider.replace(/-/g, "_") : "custom"
  );
};
