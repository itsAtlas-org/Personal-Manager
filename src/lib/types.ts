// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { EditBlock } from "./docEditor/connectedTypes";
import type { Picture } from "./docView";

export interface Conversation {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
  /** The project this chat is scoped to (Step 5), or null for a global chat. */
  project?: string | null;
  /** The Focus box started it, to look something up on the web. */
  from_focus?: boolean;
}

export interface Message {
  id: number;
  conversation_id: number;
  role: "user" | "assistant" | "system";
  content: string;
  model: string | null;
  created_at: string;
  /** Source documents this answer drew from (assistant turns only). */
  citations?: Citation[] | null;
  /** The line about a web search PM made by itself for this answer: a sentence of PM's, held only
   *  while PM is open. */
  web_searched?: string | null;
}

export interface Settings {
  /** Ordered preferred models (first = primary) for chat and for background work.
   *  The rest are auto-switch fallbacks when the matching toggle is on. */
  chat_models: string[];
  background_models: string[];
  chat_auto_switch: boolean;
  background_auto_switch: boolean;
  /** A background job chat pushes off the local model may use the next cloud model in the
   *  Background list (#787). Optional so an older-shaped mock still types; the backend always
   *  sends it. */
  background_cloud_when_pushed_aside?: boolean;
  /** When on, hovering a section shows an explanation panel (Step 4b help mode). */
  help_mode: boolean;
  /** The user's IANA time zone (e.g. "Europe/London"), or "" if not yet set — the UI
   *  auto-detects + persists one on first load. Drives the focus-view day boundaries
   *  and the briefing/agenda "now". */
  time_zone: string;
  /** Whether query-time reranking is on (a cross-encoder re-scores search hits for sharper
   *  relevance). Default on; stateless, so toggling it never triggers a Rebuild. */
  reranking: boolean;
  /** Indexing speed: "fast" (default, max throughput) or "gentle" (paced so a low-end machine
   *  stays usable while indexing runs in the background). */
  indexing_speed: string;
  /** Retrieval depth `k` — how many fused candidates reach the reranker (card 7H). The lever the
   *  in-chat Retrieval-explain panel tunes; default 6, stateless. */
  retrieval_k: number;
  /** The effective confidence-gate threshold — the minimum top rerank score for PM to trust its
   *  grounding — or null when a dev has disabled the gate. On by default; tuned in Developer mode (#402). */
  retrieval_confidence_threshold: number | null;
  /** What the gate goes by until a dev sets another number: each reranker has its own. */
  default_confidence_threshold: number;
  /** The cloud provider that EFFECTIVELY answers each role (settings.rs `Settings`), after the
   *  backend demotes a direct provider that isn't opted in. Everything that names "the model
   *  answering" (the composer chip, the sidebar footer, the context meter's switch button, the
   *  Reset diff) reads these and `*_cloud_model`, never `chat_models[0]`, which is OpenRouter's. */
  chat_provider: CloudProviderId;
  background_provider: CloudProviderId;
  /** The EFFECTIVE cloud primary of each role: the direct role's one model, else the first of the
   *  OpenRouter list (null if that list is empty). */
  chat_cloud_model: string | null;
  background_cloud_model: string | null;
  /** On whose terms each role's route is, when its provider has tiers (Gemini): an unknown or
   *  unchecked key reads as `free`, and `blocked` means the role is paused (a free key where PM only
   *  uses paid ones). null for OpenRouter and OpenAI. Optional so an older-shaped mock still types. */
  chat_route_terms?: RouteTerms | null;
  background_route_terms?: RouteTerms | null;
  /** Each role's ordered list of models and every row's status (commands/routes.rs). The list is the
   *  one truth for which models answer, in what order and with what effort; `chat_models`,
   *  `chat_provider`, `chat_cloud_model` and `chat_route_terms` above are DERIVED from it. Optional so
   *  an older-shaped mock still types; the backend always sends both. */
  chat_route?: RouteView;
  background_route?: RouteView;
}

// ---- A role's ordered list of models (commands/routes.rs, route.rs) -----------------------------
// "PM tries these top to bottom." Serde names are frozen; the Rust types ARE the contract.

/** Whether a row can answer right now, and why not, as a token the page words (`lib/roleRoute.ts`). */
export type RouteStatusKind =
  | "ready"
  | "not_on"
  | "no_key"
  | "key_unreadable"
  | "paused_region"
  | "paused_limit"
  | "not_working"
  | "retired"
  | "local_off"
  | "no_local_model"
  | "after_local_off"
  | "after_local_pick";

export interface RouteRowStatus {
  kind: RouteStatusKind;
  /** For `not_working`: why, as a short fragment ("busy", "no credit left or at a spend limit"). */
  reason?: string;
  /** For `not_working`: when it failed (RFC 3339), for "Not working since 14:05". */
  since?: string;
}

/** One row of a list. `provider` is `local` for this computer; `model` is then the model chosen for
 *  the role (empty when none is). `effort_options` is empty for every row but a direct model. */
export interface RouteRow {
  /** Stable within a list: `local`, or `provider:model`. */
  key: string;
  kind: "local" | "cloud";
  provider: CloudProviderId | "local";
  model: string;
  name: string;
  effort: string | null;
  effort_options: string[];
  /** The catalogue's note for the model (Fable carries one). */
  warning?: string;
  /** This computer's row, when Local AI points at a server on ANOTHER machine (a LAN or public
   *  address): the text leaves this computer, so no label says "this computer". Absent otherwise. */
  local_elsewhere?: boolean;
  status: RouteRowStatus;
}

/** A role's list. `derived` is true until the person's first edit. */
export interface RouteView {
  entries: RouteRow[];
  derived: boolean;
}

/** What a list edit answers: the list now, and the two things the first edit says aloud. */
export interface RouteEdited {
  route: RouteView;
  /** This edit stored the list for the first time. */
  materialised: boolean;
  /** On that first edit: saved OpenRouter models the list leaves out because they were not in use. */
  unused_saved: number;
}

export interface RouteStatusResult {
  chat: RouteView;
  background: RouteView;
  /** Background's list again while the assistant follows it. Optional so an older-shaped mock still
   *  types; PM always sends both. */
  assistant?: RouteView;
  /** The assistant has a list of its own. */
  assistant_own?: boolean;
}

// ---- Your own provider keys (opt-in; commands/direct_keys.rs, direct_providers.rs) --------------
// Serde names are frozen; the Rust types ARE the contract. No command ever returns a key: only
// presence and a check verdict.

/** A cloud provider's stored token (llm_gateway.rs CloudProvider). */
export type CloudProviderId = "openrouter" | "openai" | "gemini" | "anthropic";
/** Whoever PM can spend money with: ElevenLabs answers no chat, it only turns speech into words. */
export type PaidProviderId = CloudProviderId | "elevenlabs";
/** The two AI roles a provider is chosen for. */
export type RoleName = "chat" | "background";
/** The roles with an ordered list of models. The assistant's is Background's until the person gives it
 *  one of its own (`RouteStatusResult.assistant_own`). */
export type ListRole = RoleName | "assistant";
/** What a key check found. OPEN: a newer PM adds words (Gemini's tier and region), so render an
 *  unknown string as itself and never throw on it. `unexpected` is the object form `{unexpected: 418}`;
 *  narrow with `typeof`. */
export type KeyOutcome =
  | "ok"
  | "restricted"
  | "no_credit"
  | "rejected"
  | "region_blocked"
  | "malformed"
  | "unreachable"
  /** Google answered with a rate limit, a 5xx or a timeout and decided nothing. Not kept; never "check
   *  your connection". */
  | "busy"
  /** Google wants the project verified before the key can be used. Not kept. */
  | "needs_verification"
  /** The DECISION, made by the command: a free or unknown-tier key where PM only uses paid ones. Never
   *  kept, never stored; `refusal` says where PM thinks this computer is. */
  | "free_key_refused"
  | { unexpected: number };
/** On whose terms a key is (direct_providers.rs KeyTier). Unknown reads as free everywhere. */
export type KeyTier = "paid" | "free" | "unknown";
/** The terms a role's route is on (direct_providers.rs RouteTerms). */
export type RouteTerms = "paid" | "free" | "blocked";
/** Why a free or unknown key is not used here (region.rs RegionRefusal). `label` and `zone` are from
 *  Rust, one source: PM read the OS time zone as `zone` and placed the computer in `label`. `basis` is
 *  `free` (Google said so) or `unknown` (nothing was asked or the check couldn't decide). */
export interface RegionRefusal {
  kind: "uk" | "eea" | "switzerland" | "unplaceable";
  label: string;
  zone: string;
  basis: "free" | "unknown";
}
/** An extra word about a verdict. OPEN like `KeyOutcome`: an unknown one is no note. `chat_untried`:
 *  the test chat couldn't be tried, so the model listing's verdict stands. `read_only`: the key lists
 *  models but can't chat. `no_access`: it can do neither. */
export type KeyNote = "chat_untried" | "read_only" | "no_access";
/** A role moved off a provider, in the same transaction as the change that moved it. `to` is
 *  "openrouter" in this version. The UI never computes a move: this is the command's own answer. */
export interface RoleMove {
  role: ListRole;
  from: CloudProviderId;
  to: CloudProviderId;
  /** The role's list would have been empty, so OpenRouter's default came back. False means the
   *  provider's rows left the list and the rest stayed ("Removed Claude from Chat"). Optional so an
   *  older-shaped mock still types. */
  restored_default?: boolean;
}
/** The answer to a key check. `listed` is the OpenRouter-style catalogue ids the key can see. */
export interface KeyCheckResult {
  outcome: KeyOutcome;
  saved: boolean;
  listed: string[];
  listed_total: number;
  note?: KeyNote | string | null;
  /** Gemini: paid, free or unknown. Absent for a provider with no tiers. */
  tier?: KeyTier | null;
  /** Set with `free_key_refused`, and with a re-check of a saved key that is paused: where PM thinks
   *  this computer is. Absent otherwise. */
  refusal?: RegionRefusal | null;
}
/** The last verdict as stored. The key's fingerprint is blanked in Rust and never arrives. */
export interface StoredKeyCheck {
  at: string;
  outcome: KeyOutcome;
  listed: string[];
  listed_total: number;
  note?: KeyNote | string | null;
  /** The tier now, for the key beside it (a failed call that said "free" shows here at once). */
  tier?: KeyTier | null;
  /** When a failed call told PM the project is on the free tier after the check said paid (ISO). */
  flipped_free_at?: string | null;
}
/** One bundled catalogue row. Prices are USD per MILLION tokens. */
export interface DirectModelView {
  id: string;
  name: string;
  note: string | null;
  context: number;
  max_output: number;
  price_in: number;
  price_cached_in: number | null;
  price_out: number;
  effort_levels: string[];
  effort_default: string | null;
  input_modalities: string[];
  checked_on: string;
  retires_on: string | null;
  /** null where the provider has no free tier at all, false for a model only a paid key can use. */
  free_tier?: boolean | null;
  /** The next announced price change; `price_in`/`price_out` above are the prices in force today. */
  next_price?: { from: string; price_in: number; price_out: number } | null;
  /** "disabled" on a model whose thinking Low effort switches off in the Background role (Anthropic's
   *  Haiku), else null. Optional so a fixture that predates it still type-checks. */
  thinking_off?: string | null;
}
/** What a role does on a provider, EFFECTIVELY: `effort` null means the field is omitted (chat's default). */
export interface DirectRoleView {
  uses_this_provider: boolean;
  model: string;
  effort: string | null;
}
export interface DirectProviderView {
  provider: CloudProviderId;
  name: string;
  opted_in: boolean;
  key: KeyPresence;
  /** null unless `key === "present"`: a verdict carried in a backup is never shown beside no key. */
  key_check: StoredKeyCheck | null;
  shares_data: boolean;
  /** On whose terms the key is NOW (a check, a failed call or the stored row), only when it is about
   *  THIS key. null for a provider with no tiers, with no key, or for a key with no usable verdict:
   *  that reads as free and the card says PM hasn't checked it. */
  tier?: KeyTier | null;
  /** Set when the provider is on, its key is here, the verdict reads free and this computer is where
   *  PM only uses paid keys. The UI never computes this: Rust read the region. */
  blocked?: RegionRefusal | null;
  /** The person's daily spend limit for this provider and where today stands against it. A sibling
   *  of `blocked`: Rust works out the day, the spend and whether the limit is reached. */
  limit: LimitView;
  catalogue_checked_on: string;
  terms_checked_on: string;
  /** `assistant` only while it has a list of its own. */
  roles: { chat: DirectRoleView; background: DirectRoleView; assistant?: DirectRoleView | null };
  models: DirectModelView[];
}
/** A provider's daily spend limit as the card, the chip and the Usage read-out show it
 *  (daily_limit.rs LimitView). Never computed in the page. */
export interface LimitView {
  /** The limit in dollars, or null while it is off. */
  limit_usd: number | null;
  /** What PM has logged today. Zero while the limit is off: nothing is read then. */
  spent_today_usd: number;
  /** Calls today PM could not price: the figure is a floor when this is above zero. */
  unpriced_today: number;
  /** Paused for today. Also true when the limit is on but PM could not read it. */
  reached: boolean;
  /** The pause is because PM could not read the limit or today's usage, not because it was reached. */
  unreadable: boolean;
  /** When the pause lifts by itself: the next midnight in the person's zone (UTC, RFC 3339). */
  resumes_at: string;
  /** A key proven free (a free Gemini key): nothing to limit. */
  free_key: boolean;
  /** What the field starts from when the limit is turned on. */
  suggested_usd: number;
}
/** `stored` and `effective` differ when a stored direct provider was demoted at read. */
export interface RoleProviderView {
  stored: CloudProviderId;
  effective: CloudProviderId;
}
export interface DirectProvidersState {
  providers: DirectProviderView[];
  roles: { chat: RoleProviderView; background: RoleProviderView };
}

/** What PM keeps of a connected file beside its search index and summary (Rust `kept_text::Keep`). */
export type KeepOfFiles = "nothing" | "words" | "text";

/** Which photos PM says what they show of: none, the ones it sees for the first time, or those it already
 *  had too (Rust `readers::Describing`). */
export type DescribingPhotos = "off" | "new" | "all";

/** How PM reads files, and what it keeps of the connected ones (Rust `kept_text::Choices`). */
export interface FileReadingChoices {
  scans: boolean;
  photos: boolean;
  describe: DescribingPhotos;
  sheet_rows: boolean;
  keep: KeepOfFiles;
}

/** How far reading the connected files again has come (Rust `file_reading::Progress`). */
export interface ReadingAgain {
  running: boolean;
  done: number;
  total: number;
}

/** Settings > Search's choices for files (Rust `FileChoices`). `found` is for how many of 100 questions
 *  the right passage was found, as `[scans][sheet_rows][nothing, words, text]`, 0 for off and 1 for on. */
export interface FileChoices {
  choices: FileReadingChoices;
  unset: FileReadingChoices;
  found: number[][][];
  can_read_scans: boolean;
  /** The model that describes photos is on this computer. */
  can_describe: boolean;
  connected_files: number;
  reading_again: ReadingAgain;
}

/** Web search from chat (Rust `WebSearchState`). The composer offers its Web toggle when `key` is
 *  "present" and `enabled` is true. The key itself is never sent here. */
export interface WebSearchState {
  key: KeyPresence;
  enabled: boolean;
  /** "Let PM decide when to search". */
  auto?: boolean;
}

/** A speech model PM can download (Rust `speech::ModelView`). */
export interface VoiceModel extends VoiceWeights {
  about: string;
  memoryMb: number;
  /** Whether it can tell by itself which language it hears (`"auto"`). */
  detectsLanguage: boolean;
  languages: { code: string; name: string; rough: boolean }[];
}

/** A model that PM can fetch, and how much of it is here (Rust `speech::WeightsView`). */
export interface VoiceWeights {
  id: string;
  name: string;
  maker: string;
  /** The publisher's own page. */
  page: string;
  licence: { name: string; url: string; open: boolean; summary: string };
  bytes: number;
  /** How many of them are on this computer. */
  here: number;
  whole: boolean;
}

/** What the speech engine is busy with. One at a time. */
export interface VoiceJob {
  kind: "install" | "try" | "remove";
  model: string;
  phase: "engine" | "model" | "loading" | "listening";
  /** How far the phase is, of how much: 0 of 0 for a phase that can't say. */
  here: number;
  of: number;
  /** The words of a try so far. */
  heard: string;
  stopping: boolean;
}

/** What "Try it on this computer" came to (Rust `speech::trial::Trial`). */
export interface VoiceTrial {
  model: string;
  /** YYYY-MM-DD. */
  day: string;
  verdict: "keeps_up" | "barely" | "too_slow" | "wrong_words";
  loadMs: number;
  firstWordMs: number | null;
  delayMs: number;
  longestDelayMs: number;
  busyPercent: number;
  coresTenths: number;
  memoryBytes: number | null;
  wordsWrong: number;
  words: number;
  rewrites: number;
}

/** This computer, or the company the user chose instead (Rust `speech::cloud::By`). */
export type VoiceBy = "here" | "openrouter" | "openai" | "elevenlabs";

/** Whether PM has ElevenLabs' key, never the key, and the daily limit for it (Rust
 *  `commands::voice::VoiceKey`). */
export interface VoiceKeyState {
  key: "present" | "absent" | "unreadable";
  limit: LimitView;
}

/** One of OpenRouter's speech models that keep nothing (Rust `openrouter::SpeechModel`). PM's choice is the
 *  first of the list. */
export interface VoiceCloudModel {
  id: string;
  name: string;
  maker: string | null;
  /** In dollars, about. Null when OpenRouter doesn't say it in a way PM knows. */
  usdPerHour: number | null;
  /** The day OpenRouter takes it away, `YYYY-MM-DD`. */
  ends: string | null;
}

/** A voice PM can download, to speak with on this computer (Rust `speech::VoiceView`). */
export interface VoicePack extends VoiceWeights {
  about: string;
  memoryMb: number;
  /** The languages it speaks, in two letters. */
  languages: string[];
  /** The people it can sound like. */
  sounds: { id: number; woman: boolean }[];
}

/** A company's voice, as the user chose it (Rust `speech::choice::CloudVoice`). */
export interface VoiceOnlineChoice {
  model: string;
  voice: string;
  name: string;
  /** What a thousand letters cost, when the company says so. */
  usdPerThousand: number | null;
  /** The speeds it takes, from and to. */
  speeds: [number, number] | null;
}

/** One of a company's voices. What kind it is stands in the company's own words, where it says so (Rust
 *  `openrouter::AloudVoice`). */
export interface VoiceOnline {
  id: string;
  name: string;
  /** The ones it is at home in, in two letters. */
  languages: string[];
  gender: string | null;
  age: string | null;
  accent: string | null;
  style: string | null;
  goodFor: string | null;
  about: string | null;
  /** Where the company keeps a recording of it, which costs nothing to hear. */
  recording: string | null;
  /** Who shares it, for one of ElevenLabs' library that isn't among the account's own. */
  owner: string | null;
}

/** What kind of voice is looked for in ElevenLabs' library (Rust `elevenlabs_speech::Wanted`). */
export interface VoiceWanted {
  search?: string;
  language?: string;
  gender?: string;
  age?: string;
  accent?: string;
  style?: string;
  goodFor?: string;
  page?: number;
}

/** A voice that is heard before it is chosen (Rust `commands::voice::Trying`): the company's recording of it,
 *  or the voice itself. */
export type VoiceTrying = { recording: string } | { voice: VoiceAloudChange };

/** How a sentence is said, by a voice that can (Rust `speech::tone::Tone`). */
export type Tone =
  | "warm"
  | "cheerful"
  | "excited"
  | "calm"
  | "gentle"
  | "encouraging"
  | "serious"
  | "concerned"
  | "apologetic"
  | "curious"
  | "playful";

/** One more piece of an answer that is being written: words of it, or how those behind it are said (Rust
 *  `speech::tone::Piece`). */
export type AnswerPiece = { kind: "words"; text: string } | { kind: "tone"; tone: Tone };

/** A company's model that reads aloud, and its voices (Rust `openrouter::AloudModel`). */
export interface VoiceOnlineModel {
  id: string;
  name: string;
  maker: string | null;
  voices: VoiceOnline[];
  languages: string[];
  speeds: [number, number] | null;
  usdPerThousand: number | null;
  /** The day OpenRouter takes it away, `YYYY-MM-DD`. */
  ends: string | null;
}

/** How PM talks with the user (Rust `speech::choice::AloudView`). */
export interface VoiceAloud {
  /** Who reads aloud. Never OpenAI. */
  by: VoiceBy;
  /** Which of its sounds each voice on this computer has, by the voice's id. */
  sounds: Record<string, number>;
  openrouter: VoiceOnlineChoice | null;
  elevenlabs: VoiceOnlineChoice | null;
  speed: number;
  /** How long a pause is the end of what the user says. */
  patience: "quick" | "normal" | "patient";
  /** PM may listen while it speaks. */
  headphones: boolean;
}

/** What to change of it (Rust `speech::choice::AloudChange`). */
export interface VoiceAloudChange extends Partial<Omit<VoiceAloud, "sounds">> {
  /** A voice on this computer, and the sound it gets. */
  sound?: [string, number];
}

/** Settings → Voice as it stands (Rust `speech::Status`). */
export interface VoiceStatus {
  models: VoiceModel[];
  /** What PM can speak with on this computer. */
  voices: VoicePack[];
  aloud: VoiceAloud;
  /** The chosen one's id. */
  model: string;
  /** The one that tells a meeting's voices apart. */
  speakers: VoiceWeights;
  /** The one that knows the user's voice from others, whether PM has learned that voice here, and whether it
   *  leaves out what others say into a text box or in a talk. */
  ownVoice: VoiceWeights;
  knowsVoice: boolean;
  onlyMe: boolean;
  language: string;
  /** Who turns speech into words. */
  by: VoiceBy;
  /** OpenRouter's id for its chosen speech model. */
  cloudModel: string | null;
  /** Whether what is said into a text box is tidied up. */
  tidy: boolean;
  /** The chosen model and the engine are both on this computer. */
  ready: boolean;
  job: VoiceJob | null;
  /** How the last job went wrong, until the next one begins. */
  trouble: string | null;
  /** The id of the model that it is about, for the page that model is on. */
  troubleWith: string | null;
  trial: VoiceTrial | null;
}

/** The model that tidies up what was said (Rust `commands::voice::TidiedBy`). */
export interface VoiceTidiedBy {
  /** Null when one is chosen and can't be asked right now. */
  model: string | null;
  /** Who reads the words for that, or null when they stay on this computer. */
  sentTo: string | null;
  /** The first of the user's Background models, when another one does it in its place. */
  insteadOf: string | null;
  /** It does so because the computer runs on battery. */
  onBattery: boolean;
}

/** Listening that has begun (Rust `commands::voice::Begun`). */
export interface DictationBegun {
  /** The number to end it by. */
  id: number;
  /** The company that hears it, or null when it stays on this computer. */
  company: string | null;
  /** Whether words come while the user speaks, or only after. */
  live: boolean;
  /** PM writes down only the user's own voice: a passage is among the words once it is over, and nobody
   *  else's. */
  checked: boolean;
}

/** How it went with a sentence that was read aloud, so that PM learns the voice (Rust `speech::whose::Read`):
 *  on to the next one, too little of it was heard, PM knows the voice, or not all were read by one person. After
 *  the last two it is over. */
export type SentenceRead = "next" | "short" | "learned" | "mixed";

/** What PM hears while the user speaks into a text box (Rust `speech::dictation::Event`). */
export type DictationEvent =
  | { kind: "open" }
  | { kind: "level"; level: number }
  | { kind: "nothing"; hint: string }
  /** The passages that are done since the last time, and the one being said. */
  | { kind: "words"; done: string[]; text: string }
  /** What is being said now, where PM can't tell before it is over whose voice it is. Not among the words. */
  | { kind: "saying"; text: string }
  /** A passage that isn't among the words, because it sounded like somebody else. */
  | { kind: "another"; text: string }
  /** The last words are out, and a model tidies them up. Who reads them for that, or null when they stay on
   *  this computer. */
  | { kind: "tidying"; sent_to: string | null }
  /** The clean text, in place of all the words. */
  | { kind: "tidied"; text: string }
  /** The last one. `why` when the user didn't ask for it, and `again` the number for `retryDictation`
   *  when Rust still has sound whose words never came. */
  | { kind: "over"; why: string | null; again: number | null };

/** Speaking that PM has got ready for (Rust `commands::voice::Speaks`). */
export interface SpeakingBegun {
  /** The number to give it sentences by. */
  id: number;
  /** The company that is sent the words, or null when they stay on this computer. */
  company: string | null;
}

/** What the person hears of PM (Rust `speech::aloud::Event`). */
export type SpeakingEvent =
  /** The sentence with this number, counted from 0, begins to be heard. */
  | { kind: "saying"; n: number }
  /** The last one. `why` when it couldn't go on. */
  | { kind: "over"; why: string | null };

/** Some words of a meeting, and who said them as far as PM can tell while it records: "You", "Others", or
 *  null when nobody asks or nothing tells. */
export interface MeetingLine {
  who: string | null;
  text: string;
}

/** How a meeting's recording goes (Rust `speech::recorder::View`). */
export interface Meeting {
  stage: "none" | "recording" | "writing" | "voices" | "summing" | "saving" | "stuck" | "done";
  title: string;
  /** How long it is, in seconds, and how much of that is still to be worked through: for its words, or for
   *  its voices. */
  seconds: number;
  behind: number;
  /** How loud the microphone is, from 0 to 1, and how loud all that is recorded. */
  level: number;
  heard: number;
  /** How it goes with what this computer plays: not asked for, nothing played yet, heard, or why it
   *  can't be had. */
  computer: { is: "off" | "quiet" | "heard" } | { is: "trouble"; why: string };
  /** The last passages, and the one being said. */
  words: MeetingLine[];
  saying: MeetingLine[];
  /** What is in the way, or why it ended by itself. */
  why: string | null;
  /** Its document, once it is there. */
  document: number | null;
  /** The sound is still here, for the user to save or to delete. */
  sound: boolean;
}

/** A meeting that is a document now (Rust `commands::meetings::Recorded`). */
export interface RecordedMeeting {
  /** When its recording began. */
  began: string;
  document: Document;
}

/** The pill that floats above the other windows while PM records (Rust `Pill`). */
export interface MeetingPill {
  on: boolean;
  /** With the last words in it. */
  words: boolean;
  /** Whether it can stay above them on this desktop. */
  stays: boolean;
}

/** What one message asks of the web (Rust `WebChoice`): Web pressed for it, not, or PM decides, which
 *  Rust allows only while the setting says so. */
export type WebChoice = "on" | "off" | "auto";

/** One search-language / embedder choice offered at vault creation. */
export interface LanguageOption {
  id: string;
  label: string;
  multilingual: boolean;
}

/** The vault's search-language choices (onboarding picker + Settings switcher): the selectable
 *  embedders, the current selection, and whether the vault already has documents. `has_documents`
 *  is true when switching the language means a re-index (the UI confirms + runs the guided
 *  Re-index) rather than a free choice on an empty vault. */
export interface LanguageOptions {
  options: LanguageOption[];
  selected: string;
  has_documents: boolean;
}

/** State of the optional biometric app-lock (a soft UI gate; the store is encrypted at
 *  rest regardless). `available` is whether the OS can verify (Windows Hello enrolled, a Mac with a
 *  password, or polkit on Linux) — the Settings toggle is disabled when it's false. */
export interface AppLockStatus {
  enabled: boolean;
  available: boolean;
  /** Why it isn't available, where PM can say (Linux). */
  why_not: "needs_setup" | "no_service" | "always_yes" | "always_no" | null;
  /** Turning it on is refused until the person has verified once in this session (`unlockApp`). */
  prove_first: boolean;
  /** Enabled, and not verified since the start or since PM locked itself. Computed backend-side. */
  locked: boolean;
  rules: AppLockRules;
}

/** One thing the safety check looked at (`guard::checkup::Line`). */
export interface SafetyLine {
  topic: "disk" | "lock" | "backup" | "apps" | "devices" | "keys" | "developer";
  state: "good" | "look" | "unknown";
  why:
    | "disk_closed"
    | "disk_closing"
    | "disk_paused"
    | "disk_open"
    | "disk_open_files_closed"
    | "disk_unknown"
    | "lock_on"
    | "lock_off"
    | "lock_never"
    | "lock_unavailable"
    | "backup_recent"
    | "backup_old"
    | "backup_never"
    | "apps_used"
    | "apps_unused"
    | "devices_met"
    | "devices_unmet"
    | "keys_unused"
    | "developer_on";
  /** The apps, devices or companies it is about. */
  names: string[];
  /** How long ago the last backup was. */
  days: number | null;
  /** The person said that it's fine for them. */
  answered: boolean;
  /** Goes back with an answer as it came (`safetyAnswer`). */
  mark: { why: string; of: string[] };
}

/** An account PM is signed in to. */
export interface SafetySignIn {
  provider: string;
  account: string;
  services: string[];
}

export interface SafetyCheckResult {
  lines: SafetyLine[];
  sign_ins: SafetySignIn[];
}

/** When PM locks itself while it runs (`autolock::Rules`). */
export interface AppLockRules {
  /** Minutes without input, or 0 for never. */
  after_minutes: number;
  /** When the computer sleeps, locks or turns its screen off. */
  with_computer: boolean;
}

/** What a Linux system takes besides the password to open PM (`applock::Methods`). */
export interface AppLockMethods {
  /** "not_used": a finger is enrolled, and the system doesn't ask for it in a question like PM's. */
  fingerprint: "no_reader" | "no_finger" | "not_used" | "ready";
  face: boolean;
}

// --- "Remove PM data" teardown (Settings → Data & Security) ---

/** Which classes of PM's on-machine data to remove. Browser local storage is cleared in the
 *  webview (not part of the backend command), so it isn't represented here. */
export interface WipeSelection {
  /** The regenerable runtime (Python engine, OCR) — re-downloads on next use. */
  regenerable: boolean;
  /** The Markdown vault + encrypted database (the real user data). Irreversible. */
  vaultAndDb: boolean;
  /** Every OS-keychain secret; implies revoking Google grants + reporting Microsoft accounts. */
  keychain: boolean;
  /** Interface preferences. The webview clears its own `localStorage` first; this tells the backend
   *  to also remove the OS-level store behind it (on macOS a set of real `~/Library` directories
   *  `localStorage.clear()` can't reach). A no-op on Windows/Linux. */
  localStorage: boolean;
}

/** What the user must still do to remove PM *itself* after a full wipe — the platforms diverge
 *  completely, so the backend decides rather than the UI guessing. */
export type FinishStep =
  /** Not a full purge; PM stays installed. */
  | "none"
  /** Windows: launch the NSIS uninstaller, which clears the program files and the leftovers. */
  | "windowsUninstaller"
  /** macOS: no uninstaller exists — the user drags the `.app` to the Trash. */
  | "macosDragToTrash"
  /** Linux: the package manager or the AppImage file owns the binary. */
  | "manualRemoval";

/** What a wipe actually did, for the "done" summary. All counts are best-effort. */
export interface WipeReport {
  /** Human-readable labels of the classes removed. */
  removed: string[];
  /** Approx bytes freed on disk. */
  freedBytes: number;
  /** Google grants revoked at Google's end. */
  googleRevoked: number;
  /** Google tokens that couldn't be revoked (offline / already invalid); local copy gone regardless. */
  googleRevokeFailures: number;
  /** Connected Microsoft account emails — no programmatic revoke, so the user finishes at
   *  account.microsoft.com (the UI links there). */
  microsoftAccounts: string[];
  /** Linked Apple IDs (iCloud). PM deleted its copy of each app-specific password, but Apple has no
   *  revoke call, so the user deletes it at account.apple.com (the UI links there). */
  appleAccounts: string[];
  /** The Google account the backups go to, when PM deleted its sign-in but left its grant at Google
   *  so the backups stay restorable; the UI links to myaccount.google.com/permissions. */
  googleKeptForBackups: string[];
  /** Keychain entries deleted. */
  keychainDeleted: number;
  /** True when the store or keychain was touched, so the app can't keep running and must close. */
  quitRequired: boolean;
  /** True when EVERY class was removed — a "remove PM completely" wipe. */
  fullPurge: boolean;
  /** How the user finishes removing PM itself; `"none"` unless this was a full purge. */
  finishStep: FinishStep;
  /** OS-written leftovers removed from outside the data dir (macOS/Linux). */
  osLeftoversRemoved: number;
  /** Everything PM knows about and did NOT remove, each with its full path and a plain reason —
   *  a vault belonging to another account, a folder still holding the user's own files, a marker
   *  other accounts still need. The promise is not "PM deleted everything", it is "nothing of
   *  yours is left somewhere you don't know about", and this is the half that makes that true. */
  couldNotRemove: Leftover[];
}

/** One thing the erase left behind, and why, so the user can finish by hand. */
export interface Leftover {
  /** Full path, ready to paste into a file manager. */
  path: string;
  /** Why it is still there — reads as a sentence following the path. */
  reason: string;
}

// --- Shared & portable vaults (spec §2–6) ---

/** How the vault's SQLCipher key is held: a random key in this device's keychain (the
 *  default, bound to one OS profile) or one derived from a passphrase (openable from any
 *  profile/machine that knows it). */
export type VaultMode = "device" | "passphrase";

/** Windows Smart App Control enforcement state (Windows-only; everything else is "unknown").
 *  "enforced" means SAC will silently block our unsigned update installer — the updater UI
 *  warns instead of offering a restart that would no-op. Mirrors Rust `SmartAppControlState`. */
export type SmartAppControlState = "off" | "enforced" | "evaluation" | "unknown";

/** Machine-branchable classification of a vault-path failure — mirrors Rust
 *  `VaultFaultCode` (kebab-case on the wire). The recovery surfaces branch on this
 *  instead of string-matching: `denied` gets Repair access, `no-vault`/`not-found` the
 *  honest gone-folder story, `store-missing` the create-don't-delete recovery (the vault
 *  survived, only pm.sqlite is gone), `wrong-passphrase` its own message, `corrupt` the
 *  damaged-store guidance, `newer-store` "update PM" and never a destructive recovery (a newer
 *  PM wrote this healthy store; INVARIANTS.md I-28), `half-changed` which account's PM has to be opened
 *  or closed first (again never a destructive one), `putting-right` a change that stopped and that the
 *  page has only to ask to be put right, `not-answering` a folder on a drive that gives no answer at all
 *  (try again, or another vault; never a destructive one), `other` the generic Retry surface. */
export type VaultFaultCode =
  | "denied"
  | "not-found"
  | "no-vault"
  | "store-missing"
  | "wrong-passphrase"
  | "corrupt"
  | "newer-store"
  | "half-changed"
  | "putting-right"
  | "not-answering"
  | "other";

/** A vault failure the UI can branch on AND display verbatim — mirrors Rust `VaultFault`.
 *  `message` is a ready-to-show sentence; `op`/`path` say what was being done where. */
export interface VaultFault {
  code: VaultFaultCode;
  op: string;
  path: string | null;
  message: string;
}

/** What `repair_vault_access` achieved: the folder answers again, and whether the store
 *  reopened right away (`repaired` without `reopened` ⇒ the passphrase prompt is next). */
export interface RepairOutcome {
  repaired: boolean;
  reopened: boolean;
  warnings: string[];
}

/** The joiner-facing record that a pointed shared vault was DELETED by its owner (read from
 *  the discovery tombstone) — drives the one-time "switched you back to your own vault"
 *  notice instead of the generic "couldn't open your vault" screen. */
export interface DeletedVaultNotice {
  folder: string;
  /** RFC3339; formatted DD-MM-YYYY for display. */
  deleted_at: string | null;
}

/** A recorded, confirmed change of a shared vault's owner: who held it, who took it, and when.
 *  Both SIDs can be null — no owner had been recorded, or the claimant's SID couldn't be read as
 *  it was stamped. Windows-only, like vault ownership itself. */
export interface OwnershipTransfer {
  from_sid: string | null;
  to_sid: string | null;
  /** RFC3339; formatted DD-MM-YYYY for display. */
  at: string;
}

/** The vault's current state for the UI: its key mode, whether it needs unlocking on
 *  this profile (a passphrase vault whose key isn't cached here yet), whether the
 *  Markdown is encrypted at rest, where it lives on disk, and its stable id. */
export interface VaultStatus {
  mode: VaultMode;
  needs_unlock: boolean;
  markdown_encrypted: boolean;
  location: string;
  vault_id: string | null;
  /** Whether the stored search index was produced by a different retrieval config than this
   *  build (a model, chunking, or splitter change) — i.e. a one-time Rebuild is recommended.
   *  The Documents view shows this as a dismissible banner. False when locked or empty. */
  retrieval_rebuild_needed: boolean;
  /** Why the store is unavailable beyond needing an unlock — a classified fault (boot open
   *  failure, denied/gone pointed root, mid-session access loss), or null in the normal
   *  case. Replaces the old string-only `open_error`; branch on `fault.code`. */
  fault: VaultFault | null;
  /** The folder this profile's pointer names, when one is set (a moved or joined vault) —
   *  lets the UI offer "go back to a local vault" when that folder stops answering. */
  pointed_root: string | null;
  /** Whether a vault already sits at this profile's DEFAULT location while a pointer
   *  redirects elsewhere (a joiner's set-aside vault) — drives the detach confirm's copy:
   *  "switch back to the set-aside vault" vs "start a new, empty vault". */
  has_set_aside_vault: boolean;
  /** A shared folder this profile detached from whose vault still answers (or is merely
   *  access-denied — repairable), so Settings can offer "Rejoin …". Null when never
   *  detached or when the folder no longer holds a vault. */
  retired_root: string | null;
  /** Set when the shared vault this profile points at was DELETED by its owner (a tombstone
   *  marks the folder). The app shows a one-time notice and switches back to a local vault. */
  deleted_notice: DeletedVaultNotice | null;
  /** Whether the current Windows account owns the active vault. True for a device vault or a legacy
   *  shared vault (no owner recorded); a shared vault stamped with an owner is owned only by its
   *  creator's account, so a joiner sees false. Connectors are set up only by the owner. */
  is_owner: boolean;
  /** Who owns the active vault, with "unknown" kept apart from "ours" — the distinction `is_owner`
   *  folds away and a delete button needs. `device`: this account's alone. `owned`: a shared vault
   *  this account created. `joined`: a shared vault someone else created. `unknown`: no owner
   *  recorded, or an OS that can't tell us (every shared vault off Windows). */
  ownership: "device" | "owned" | "joined" | "unknown";
  /** The last confirmed ownership takeover this vault records, or null if it has never had one.
   *  Written under the vault metadata's MAC by a confirmed change-passphrase, so it is
   *  tamper-evident; surfaced here so the Vault card can say it happened. */
  ownership_transfer: OwnershipTransfer | null;
  /** "This vault's settings file was altered outside PM", when the last open said so — the same
   *  sentence `vault://meta-warning` carries. Repeated here because the boot open happens before
   *  the app subscribes to events, and because the condition now persists: a failed integrity
   *  check is no longer signed away on the next launch. Null when there is nothing to report. */
  meta_warning: string | null;
  /** What PM did, this time it was started, about a change to the vault that had stopped: put the
   *  vault back as it was, or found the change done. Null when there was none. */
  notice: string | null;
  /** Whether a change to this vault stopped and is still to be put right, so that leaving the vault means
   *  `leaveVaultKeepCopy`. */
  change_unfinished: boolean;
  /** How the copy from before that change opens: with its passphrase, or (`device`) with a key only this
   *  account has. Null when there is no copy in its place. */
  copy_mode: "device" | "passphrase" | null;
  /** The vault that "Start fresh" put aside since PM was started, for as long as it is there. */
  fresh_start: OldVault | null;
}

/** An old vault, or a copy of one, that PM keeps in a folder of its own until the person deletes it. */
export interface OldVault {
  /** The name PM gave that folder: all the page may name it by. */
  id: string;
  folder: string;
  /** The copy from before a change to a vault, not a vault that made room for another. */
  is_copy: boolean;
  /** The day it was put there, YYYY-MM-DD. */
  put_there: string;
}

/** One of them in Settings → Storage. */
export interface SizedVault extends OldVault {
  size_bytes: number;
}

/** Non-fatal warnings from a vault operation (a folder-ACL or discovery-marker hiccup);
 *  the operation itself succeeded and encryption still protects the vault. */
export interface VaultOpOutcome {
  warnings: string[];
}

/** What "Clean up now" did: how long PM's database was and is, in bytes. */
export interface CleanedUp extends VaultOpOutcome {
  before: number;
  after: number;
}

/** Result of joining a shared vault: whether this instance came up as the active writer
 *  (false ⇒ the other account holds it and the curtain shows), plus non-fatal warnings. */
export interface AdoptOutcome {
  active_writer: boolean;
  warnings: string[];
}

/** One shared vault another account has advertised on this machine (non-secret; the
 *  passphrase remains the real gate — joining re-validates everything). */
export interface SharedVaultAd {
  schema: number;
  vault_id: string;
  vault_root: string;
  label: string;
  owner?: string | null;
  updated_at: string;
}

/** The suggested cross-account location for a shared vault. `path` is null on platforms
 *  without a machine-wide default (the UI falls back to a folder pick). */
export interface SuggestedLocation {
  path: string | null;
  writable: boolean;
}

/** One local Windows account, for the share wizard's "who can open it" picker. */
export interface LocalAccount {
  name: string;
  sid: string;
  is_current: boolean;
}

/** Cooperative single-writer state for a shared vault. `active` = this instance is the
 *  writer (always true for a device vault), and the curtain shows when it isn't; `contended` =
 *  another profile holds it (nobody does after a failed take-over, or once the one PM handed it
 *  to has closed); `stale` = that holder looks crashed, so a warned force-take is offered;
 *  `other_profile` names it for the UI. */
export interface VaultLockStatus {
  active: boolean;
  contended: boolean;
  stale: boolean;
  /** The holder is part-way through changing the vault's key: it can't be taken over until PM has
   *  finished, or been opened again, in that account. */
  half_changed: boolean;
  /** PM is finding out whether the holder is still there (a few seconds), and opens the vault by itself
   *  if not. */
  checking: boolean;
  /** "Continue here" was pressed, and PM is waiting for the holder to hand over. */
  requesting: boolean;
  /** PM can't look who has it (`problem` says why): the folder isn't there, or can't be read. */
  unseen: boolean;
  /** Why the last try to get the vault came to nothing, as a sentence to show. */
  problem: string | null;
  other_profile: string | null;
}

/** A model from the OpenRouter catalogue, for the Settings model picker.
 *  Prices are USD per token (the picker renders them per-million). */
export interface ModelInfo {
  id: string;
  name: string;
  description: string;
  context_length: number | null;
  prompt_price: number | null;
  completion_price: number | null;
  input_modalities: string[];
}

/** Spend for one model over a window (the cost logger). `cost_usd` is null when the
 *  model isn't in the price cache yet — shown as "—", not an understated $0. */
export interface ModelSpend {
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  request_count: number;
  cost_usd: number | null;
  /** Which road the calls took. `null` is a cloud row from before PM recorded it ("Before PM
   *  recorded this"): never guessed from the model id. */
  served: ServedRoad | null;
  /** Prompt tokens read from the provider's cache, and tokens spent thinking (already inside
   *  `completion_tokens`, so never added to a cost). */
  cached_tokens: number;
  thinking_tokens: number;
  /** Replies the provider's safety system refused. Only Anthropic reports it in a way PM reads. */
  refused_requests: number;
  /** Calls PM could not price, or could only price in part. */
  unpriced_requests: number;
  /** `cost_usd` is a floor ("at least"), or unknown, for a model that isn't local. */
  partial: boolean;
}

/** Which road a Usage row took: OpenRouter, one of the person's own keys, or this computer. */
export type ServedRoad = PaidProviderId | "local";

/** Spend for one mod, all time. `name` is null once the mod is uninstalled (its history stays); the
 *  page words that as "removed mod". `cost_usd` is null when nothing it spent could be priced. */
export interface ModAiSpend {
  mod_id: string;
  name: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  request_count: number;
  cost_usd: number | null;
  /** Some of what the mod spent could not be priced, so `cost_usd` is a floor. */
  partial: boolean;
}

/** The token types PM can't price, as the fixed slugs the log stores (never a vendor's own words). */
export type UnpricedTokenSlug =
  "audio_tokens" | "prediction_tokens" | "non_text_prompt" | "server_tool_use" | "new_token_type";

/** How many replies in the last 30 days carried one such token type. */
export interface PartialReason {
  slug: UnpricedTokenSlug;
  replies: number;
}

/** The Settings "Usage & cost" payload (token spend priced from OpenRouter). */
export interface CostSummary {
  last_30d: ModelSpend[];
  all_time: ModelSpend[];
  /** Per-mod spend (a mod's calls are also in the lists above, by model). */
  by_mod: ModAiSpend[];
  total_30d_usd: number | null;
  total_all_time_usd: number | null;
  /** The totals are floors: some calls in the window couldn't be priced ("at least"). */
  total_30d_partial: boolean;
  total_all_time_partial: boolean;
  /** Calls in the last 30 days that couldn't be priced. */
  unpriced_30d: number;
  /** The named token types PM can't price in the last 30 days, with how many replies each. */
  partial_reasons: PartialReason[];
  /** Replies in the last 30 days a LATER row of the person's own list answered. Absent or null
   *  when there were none (older fixtures omit it; the backend always sends it). */
  list_walks?: ListWalks | null;
  pricing_updated_at: string | null;
}

/** The persistent record of a list's walks: how many, why the earliest moved, and when. */
export interface ListWalks {
  replies: number;
  first_reason: string;
  /** RFC 3339; the page words the date as DD-MM-YYYY. */
  first_at: string;
}

/** A source of an answer — the provenance shown under it. Mirrors `retrieval::Citation`. The backend
 *  reads the rows saved before there were kinds and always sends a `kind`. */
export type Citation = DocumentCitation | ChatCitation | WebCitation | OnlineCitation;

/** One of the person's own documents. */
export interface DocumentCitation {
  kind: "document";
  document_id: number;
  title: string;
  source_path: string | null;
  vault_path: string;
  /** Its newer version's title, when it was marked as an old one at the time of the answer (#1452). */
  replaced_by?: string | null;
}

/** A past chat (board card 7E PR3): the last three point back to the exact turn, so clicking it
 *  reopens that conversation there. */
export interface ChatCitation {
  kind: "chat";
  document_id: number;
  title: string;
  source_path: string | null;
  vault_path: string;
  conversation_id: number | null;
  turn_id: number | null;
  dated: string | null;
}

/** A web page found for this answer (#593). Title and address are the page's own words: shown as text,
 *  and linked to only through `webSourceLink`. Neither is stored, so once PM has been closed `url` is
 *  null and the title says only that it was a web page. */
export interface WebCitation {
  kind: "web";
  title: string;
  url: string | null;
  /** When PM searched (RFC 3339). */
  fetched_at: string | null;
}

/** A file of the person's own that was found at its service for this answer and isn't in PM: its page
 *  there, and the service's name. */
export interface OnlineCitation {
  kind: "online";
  title: string;
  url: string | null;
  place: string;
}

/** One assembled request message shown in the Developer-mode "prompt sent to the API" dropdown —
 *  the exact `{role, content}` pairs PM handed to the model for a turn (card #395). */
export interface PromptMessage {
  role: string;
  content: string;
}

/** Developer-mode grounding-confidence readout for a turn (card #402): the top rerank score of the
 *  retrieved grounding, the active gate threshold, and whether the gate fired (swapping in the
 *  low-confidence instruction, or leaving the files out of a message that is only small talk). A
 *  null top score means the turn was ungrounded or reranking was off. All of it is about the
 *  person's own files: web results have no score. */
export interface GroundingConfidence {
  top_score: number | null;
  threshold: number | null;
  gated: boolean;
}

/** Mirrors `llm_gateway::ThinkingNote`. */
export type ThinkingNote = "fell_back" | "no_room";

/** One one-click offer on the "not working" card. Mirrors `offers::Offer`. `provider` and `model` are
 *  what a click sends back (the backend re-checks them); `kind` says where the offer comes from. */
export interface NotWorkingOffer {
  key: string;
  provider: "openrouter" | "openai" | "gemini" | "anthropic" | "local";
  model: string;
  /** The model as a person names it. */
  label: string;
  /** Who gets the reply: "Google", "Anthropic", "OpenAI", "OpenRouter", "this computer". */
  company: string;
  /** One line on what that company does with the reply, from the provider's own warning. */
  data_note: string;
  kind: "same_key" | "other_company" | "openrouter" | "local";
}

/** The person's daily limit as the card shows it. Mirrors `offers::LimitInfo`. */
export interface NotWorkingLimit {
  provider: string;
  limit_usd: number;
  spent_today_usd: number;
  /** RFC 3339: when the pause lifts by itself. */
  resumes_at: string;
}

/** The card a failed chat reply shows. Mirrors `offers::NotWorking`. */
export interface NotWorkingInfo {
  /** The id of the user turn that failed. */
  turn_id: number;
  /** The failure class token (`busy`, `no_credit`, `refused`, `limit_reached`, ...). */
  class: string;
  headline: string;
  reason: string;
  /** The error's own sentence when the reason is only a class line (what to do about it: where to add
   *  credit, make a new key, how long to wait); null when the reason already says it. */
  detail: string | null;
  /** Said only when it is true; absent otherwise. */
  reassurance: string | null;
  offers: NotWorkingOffer[];
  can_edit_list: boolean;
  limit: NotWorkingLimit | null;
  /** Every entry already tried for this turn, this failure included. Handed back unchanged with the
   *  next click so the next card never offers one of them again. */
  tried: EntryRef[];
}

/** What a click on an offer sends: the provider token and the model id the offer carried. */
export interface EntryRef {
  provider: NotWorkingOffer["provider"];
  model: string;
}

export type ChatEvent =
  | { type: "token"; text: string }
  // Sent INSTEAD of `error` when the reply could not be answered and there is something to offer
  // (or the failure is one the person can act on).
  | ({ type: "not_working" } & NotWorkingInfo)
  // Developer mode only: the exact assembled request + the confidence readout, once before streaming.
  | { type: "prompt"; messages: PromptMessage[]; confidence: GroundingConfidence }
  // `served_by` is which provider actually answered ("local"/"cloud"), for the per-message footer.
  // `on_battery` is the On battery policy having moved this turn to the cloud (#432) — a deliberate
  // route the footer words, never a failure, so it never arrives as a `fallback` event.
  | {
      type: "done";
      message_id: number;
      content: string;
      citations: Citation[];
      served_by: "local" | "cloud";
      on_battery: boolean;
    }
  | { type: "error"; message: string }
  // The reply was served by cloud despite a local-endpoint preference (#297): local failed or was
  // resting, so cloud answered. NOT an error — the reply is real. `reason` is the backend slug
  // (`hard_failure:<kind>` / `cooldown`); `FallbackStrip` maps it to friendly copy. Arrives after
  // the tokens, before `done`. `kind` is which strip: "local" is the local-to-cloud path above;
  // "list" is a later row of the person's own list answering because the ones above it could not
  // (`steps` says what became of each of those, `answered` who replied).
  | ({ type: "fallback" } & ChatFallback)
  // The model's thinking, live, only when the send asked for it (showThinking). Never persisted,
  // never part of `done.content`. Arrives before the answer's tokens.
  | { type: "thinking"; text: string }
  // `fell_back`: drop the live thinking, the cloud is answering instead. `no_room`: this turn was
  // answered without thinking because the conversation leaves no room for it.
  | { type: "thinking_note"; note: ThinkingNote }
  // Only for a message sent with Web on, before the reply: the web couldn't be searched and why, or was
  // searched for the beginning of the message only. A whole sentence of PM's. NOT an error: the reply
  // follows.
  | { type: "web_note"; note: string }
  // The question needs something of PM this chat may not see, and the person hasn't said (#1442). There is
  // no reply and nothing was sent: the chat asks, and sends the message again once it is answered.
  // `project` is the one whose chat this is, which is all it would see.
  | { type: "ask_access"; areas: ChatArea[]; project: string | null }
  // Before the reply: the parts of PM that were looked in for this message, by title. Not persisted.
  | ({ type: "looked_in" } & LookedIn);

/** What PM looked in for one answer: the parts by title, and each mail that fitted (#1499). */
export interface LookedIn {
  parts: string[];
  /** One in PM has its `id`, one that is only in Gmail the address of its page there. */
  mails: { id: number | null; url: string | null; label: string }[];
}

/** Frontend-only: where the user left the live thinking fold. The live fold and the settled one are
 *  separate mounts with a gap between them, so this is how a fold opened to read mid-answer stays
 *  open, at the same place, when the turn settles (and when the user comes back mid-reply). */
export interface ThoughtFold {
  open: boolean | null; // their own open/closed click; null = never clicked, the automatic fold rules
  scrollTop: number | null; // how far down the box they scrolled; null = following its end
}

/** Frontend-only (not a Rust mirror): the live thinking while a reply streams. */
export interface LiveThought {
  text: string;
  startedAt: number; // Date.now() at the first `thinking` event
  answeredAt: number | null; // Date.now() at the first `token` after thinking began
  fold?: ThoughtFold; // absent until the user touches the live fold
}

/** Frontend-only: a finished turn's thinking, kept for the session under its message id. */
export interface ChatThought {
  text: string; // "" when skipped
  seconds: number | null; // whole seconds thinking, null when nothing was timed
  skipped: boolean; // true after a `no_room` note
  fold?: ThoughtFold; // the live fold as the user left it; absent when they never touched it
}

/** Who answered a turn, as the per-message footer words it: `served_by` plus the `on_battery` flag
 *  from the same `done` event, folded into one value so the footer has one table to read. */
export type ServedBy = "local" | "cloud" | "cloud-on-battery";

/** A cloud-served fallback the chat honesty strip renders (#297). Mirrors `ChatEvent`'s `fallback`
 *  arm minus the discriminant. Shared by `useChatStream`'s transient state and `FallbackStrip`. */
export interface ChatFallback {
  kind: "local" | "list";
  from_model: string;
  to_model: string;
  /** "local": `hard_failure:<kind>` / `cooldown` / `endpoint_refused`. "list": the first note's
   *  log token (`list_<class>` / `list_skip_<reason>`). */
  reason: string;
  /** "list" only: each row above the answering one, in order. Empty for "local". */
  steps: FallbackStep[];
  /** "list" only: the row that replied. `null` for "local". */
  answered: FallbackAnswered | null;
}

/** A row of the person's list that did not answer a turn. `how`: "failed" (a request came back
 *  unanswered), "paused" (PM held it back: paused where the person is, or by their daily limit) or
 *  "skipped" (passed over for another reason, nothing sent). `why` is Rust's short class wording. */
export interface FallbackStep {
  label: string;
  company: string;
  why: string;
  how: "failed" | "paused" | "skipped";
}

/** The row that replied: its model, and the company that got the reply. */
export interface FallbackAnswered {
  label: string;
  via: string;
}

/** A larger-context model the Upgrade option can switch to (board card 7D). */
export interface ModelOption {
  id: string;
  name: string;
  context_length: number;
}

/** Whether Compress can reclaim context, and how much would fold (board card 7D). */
export interface CompressDecision {
  available: boolean;
  foldable: number;
  reason: string | null;
}

/** How full the context window of the model that answered the last reply is for a conversation, plus what the user can do
 *  about it (board card 7D, `chat_context_status`). `context_window`/`used_tokens`/`percent` are null
 *  when unknown (a custom model with no catalogued window, or no reply measured yet) ⇒ the meter shows
 *  "unknown" and never alerts. `percent` is a 0–1 fraction (the bar caps it at 1). */
export interface ContextStatus {
  model: string;
  context_window: number | null;
  used_tokens: number | null;
  percent: number | null;
  alerting: boolean;
  /** Where a LOCAL model's window came from: "slots" | "loaded_model" | "models_meta" | "default".
   *  Null for a catalogued cloud model, whose window is published fact. */
  window_source: string | null;
  /** The window is what the server said it actually loaded, rather than something PM inferred. An
   *  inferred window must never be rendered as if it were measured (#792). */
  window_proven: boolean;
  compress: CompressDecision;
  /** Always empty unless `provider` is OpenRouter: the switch buttons come from OpenRouter's catalogue. */
  upgrade: ModelOption[];
  /** The cloud provider answering chat; the meter names it. */
  provider: CloudProviderId;
}

/** The pre-compress state to Undo with — held by the UI and echoed back to `revert_compress`. */
export interface CompressSnapshot {
  prev_summary: string | null;
  prev_cursor: number | null;
  prev_prompt_tokens: number | null;
}

/** Result of a Compress (board card 7D, `compress_chat`): the bullets just folded in (the HITL "what was
 *  condensed" the user verifies), a rough token reclaim, and the snapshot to Undo with. */
export interface CompressResult {
  condensed_bullets: string;
  reclaimed_est: number;
  snapshot: CompressSnapshot;
}

/** Ranked importance of a document. `archive` is an explicit "shelved" level (hidden from the Map,
 *  sunk to the bottom of lists, still searchable); `null` is untriaged / unset — a distinct state. */
export type Importance = "high" | "medium" | "low" | "archive" | null;

/** One tag in the registry, as the `@` autocomplete and the tag pickers see it (#276). */
export interface TagSummary {
  name: string;
  /** A project mirrors a real project; a group tag is a free-form label. Pinning either scopes a
   *  chat, but the two are separate namespaces — a project called "Research" and a label called
   *  "research" are different things. */
  kind: "project" | "group";
  /** How many documents carry it. The list is ordered by this, so tags in real use come first. */
  documents: number;
}

/** A connected account as the `@` menu offers it. Named in a message, only its files are searched. */
export interface AccountMention {
  /** The address, which is also what goes after the `@`. */
  name: string;
  google: boolean;
  microsoft: boolean;
}

/** A milestone as the `@` menu offers it (`milestones::mentions`, which owns what `name` is). */
export interface MilestoneMention {
  id: number;
  /** What goes after the `@`: the title, or `title (project)` where the title alone is not enough. */
  name: string;
  /** `title (project)`, which reaches it whether or not the menu needs that form just now. */
  qualified: string;
  title: string;
  project: string;
  done: boolean;
  /** Finished, or its project is archived: listed after everything else. */
  set_aside: boolean;
}

export interface Document {
  id: number;
  title: string;
  source_path: string | null;
  ext: string | null;
  byte_size: number | null;
  chunk_count: number;
  created_at: string | null;
  ingested_at: string;
  /** Organisation metadata (Step 4). */
  project: string;
  /**
   * The OTHER projects this document belongs to (#275) — never including `project`, which is the
   * PRIMARY (home) project. A document is primary in exactly one place and linked into the rest:
   * the home is what owns its filing activity and its pull on the Map, so the distinction is real
   * and the UI shows it.
   */
  linked_projects: string[];
  /** The current version, when you marked this document as an old one (#1452). */
  newer_version?: { id: number; title: string } | null;
  /** Who wrote it, where PM knows (#1712): "ai" for an answer saved from a chat. Null is not known, and never
   *  a reason to take a text for your own words. */
  written_by?: "user" | "ai" | "other" | null;
  tags: string[];
  importance: Importance;
  reviewed: boolean;
  last_activity: string | null;
  /**
   * "vault" — a fully-stored document (its body lives in the Markdown vault); "index_only" — a
   * pointer we index but don't hold (body fetched live, only a summary readable offline); "chat" — a
   * conversation, born as a document on first index and backed by a Markdown vault file (epic 7);
   * "photo" — an image (OCR + EXIF, synthetic Markdown body); "spreadsheet" — a workbook rendered to a
   * synthetic Markdown body. All non-index_only types resolve to an on-disk Markdown body for the reader.
   */
  source_type: "vault" | "index_only" | "chat" | "photo" | "spreadsheet";
  /**
   * Reachability of an index-only item's source. "ok" normally; "source_missing" (deleted at the
   * source, kept findable) and "unreachable" (expired auth / offline drive) are set by the
   * observe-and-react layer. Always "ok" for a vault document.
   */
  source_state: "ok" | "source_missing" | "unreachable";
  /** Source URL / id shown for an index-only item in place of a local `source_path`. */
  external_ref: string | null;
  /** The stable source id for an index-only item (`null` for a vault document). */
  source_id: string | null;
  /** The immediate parent folder of a connector-synced item — `_id` is the connector-unique key and
   *  `_name` the leaf name for display; both null for a vault / chat / photo document. Drives the
   *  "Approve this and N more from this folder" action. */
  source_parent_folder_id: string | null;
  source_parent_folder_name: string | null;
  /** The folders ABOVE the item, root-most first — the breadcrumb (#736), mirroring the anchor
   *  location's trail so the list reads it without a second query.
   *
   *  Three values, three meanings: `null` is "PM hasn't worked it out", `[]` is "it sits at the top
   *  of its corpus", and an array is the trail. The corpus itself — My Drive, Shared with you, this
   *  device — is NOT in here; `documentBreadcrumb` adds it from `source_id`, because it is a name PM
   *  gives the place rather than something the provider said. */
  source_folder_path: string[] | null;
  /** What the SOURCE says about the document, as opposed to what PM measured at ingest (#701).
   *  `null` means the provider did not say — rendered as "Unknown", never blank and never
   *  attributed to you. Only the two cloud connectors and the local folder fill any of these. */
  source_author: string | null;
  source_last_modified_by: string | null;
  /** The source's own creation time (ISO-8601), distinct from `created_at`, which is PM's. */
  source_created_at: string | null;
  /** The source file's size in bytes, distinct from `byte_size`, which measures what PM ingested.
   *  Null for a Google-native Doc/Sheet/Slide, which has no byte size at all. */
  source_size_bytes: number | null;
  /** When the SOURCE last changed — Drive/OneDrive's own modified time, or a local file's mtime.
   *  Stored since v11 and refreshed on every sync; it had no way of reaching a screen until #707. */
  source_modified_at: string | null;
  /** When PM last had something new to write down about this document — not when it last looked, so
   *  a file nobody has touched keeps an old stamp. Falls back to the ingest time, since first sight
   *  is a refresh too, and is therefore never null in practice. */
  pm_refreshed_at: string | null;
}

/** What the editor may do with a document (#1135), and one line to show for it.
 *  "in_place": Save writes the document's own file, and Save as is offered too. "copy_only": the text
 *  opens and can be changed, but only kept as a new document. "none": it isn't opened in the editor. */
export interface DocumentEditPolicy {
  mode: "in_place" | "copy_only" | "none";
  reason: string;
  /** A connected document, edited where it lives: `openConnectedDocument` opens it. */
  elsewhere?: DocumentElsewhere;
}

export interface DocumentElsewhere {
  kind: "word" | "google_doc" | "markdown" | "text";
  home: "computer" | "google_drive" | "one_drive";
  /** PM may change files there. If not, `allowConnectedEditing` asks Google or Microsoft first. */
  allowed: boolean;
  /** Its account's files become documents of PM's own when they are edited. */
  turns?: boolean;
}

/** What the document editor opens with. */
export interface DocumentEdit {
  id: number;
  title: string;
  policy: DocumentEditPolicy;
  /** The text alone: the header PM keeps at the top of the vault file is never sent. Line ends are
   *  "\n", with no blank lines at either end. Null when `policy.mode` is "none". */
  body: string | null;
  /** Names `body`. A save sends it back, so one based on text that has since changed is refused. */
  base_hash: string | null;
}

/** Why a save or a new document was turned down. Nothing was written, so the editor keeps the text. */
export type DocumentRefusal =
  /** The document's text changed after it was opened. Save as keeps this version. */
  | "stale"
  /** A Rebuild is running, or something else that can't share the index or the vault (a change of key, a
   *  move). `message` says which. */
  | "rebuilding"
  /** The document engine isn't set up. */
  | "engine_not_ready"
  /** Another person or computer has the shared vault. */
  | "another_writer"
  /** Past 2 MiB of text. */
  | "too_long"
  /** Past 200 characters. */
  | "title_too_long"
  /** Past 200 characters. */
  | "project_too_long"
  /** The policy says no; `message` is its reason. */
  | "not_editable"
  /** The document has been deleted. Save as keeps the text. */
  | "gone"
  /** A connected document: Google or Microsoft hasn't let PM change files yet. */
  | "needs_permission"
  /** Another app on this computer has the file open. */
  | "open_elsewhere"
  /** Some of it can't look in the file as it does in the editor. Saving with `anyway` does it. */
  | "looks_different";

/** What `saveDocumentText` and `createDocument` came to. `message` is ready to show. A failure
 *  part-way is a rejection instead, and its words say what state it left. */
export type DocumentWrite =
  | {
      status: "saved";
      document: Document;
      /** The `base_hash` for the editor's next save. */
      base_hash: string;
      /** False when the text was already exactly what is saved, so nothing was written. */
      changed: boolean;
      /** A copy whose original had been deleted by the time it was made. */
      original_gone: boolean;
    }
  | { status: "refused"; because: DocumentRefusal; message: string };

/** What was typed in the document editor and not saved, as PM keeps it. */
export interface DocumentDraft {
  /** Random, and the editor's. */
  id: string;
  /** Null for a document of its own: a new one, or one whose document is gone. */
  document_id: number | null;
  /** As its box has it. `renamed`: that isn't what the document is called. */
  title: string;
  renamed: boolean;
  /** Null: where the document is filed, wherever that is by now. "" for Unsorted. */
  project: string | null;
  /** `page`: the blocks of a Word file or a Google Doc, as JSON. */
  form: "text" | "page";
  /** Names the version it was typed on, as `base_hash` does. */
  mark: string | null;
  body: string;
}

export interface DocumentDraftListed {
  id: string;
  document_id: number | null;
  title: string;
  typed_at: string;
}

export interface DocumentDrafts {
  /** Names the vault they are in. */
  store: string;
  drafts: DocumentDraftListed[];
}

/** A connected document for the editor, as it is where it lives. */
export interface ConnectedOpened {
  kind: DocumentElsewhere["kind"];
  /** Names exactly what was opened. A save sends it back, and is refused when the file is another now. */
  mark: string;
  /** The text of a Markdown or text file. */
  body: string | null;
  /** The blocks of a Word file or a Google Doc (`sidecar/pm_edit.py`). */
  page: { blocks: EditBlock[]; pictures: Picture[]; tracked?: boolean } | null;
  /** The blocks to show instead of the page's: an edit made on it that isn't where the file lives yet. */
  edited?: EditBlock[];
}

export type ConnectedOpen =
  | ({ status: "open"; title: string; policy: DocumentEditPolicy } & ConnectedOpened)
  | { status: "refused"; because: DocumentRefusal; message: string };

export type ConnectedChange =
  { kind: "text"; text: string } | { kind: "page"; was: EditBlock[]; now: EditBlock[] };

export type ConnectedWrite =
  | {
      status: "saved";
      document: Document;
      /** The file as it is now: what the next save is made on. */
      opened: ConnectedOpened;
      changed: boolean;
      came_back_different: boolean;
      /** Search has the new text. Otherwise the next sync brings it. */
      indexed: boolean;
      /** It was changed there as well, and what came back has that in it. */
      joined: boolean;
      /** Whose version has something in it that isn't in the document now. PM keeps those. */
      lost: EditSide[];
      /** The edit is a document of its own, because this one was changed there as well. */
      apart: boolean;
    }
  | ({
      /** The edit is on this computer, and not where the file lives yet. */
      status: "kept";
      document: Document;
      message: string | null;
    } & KeptState)
  | { status: "refused"; because: DocumentRefusal; message: string };

/** Whether backups also hold PM's copies of cloud files, and what those take up now. */
export interface BackupCopies {
  keep: boolean;
  files: number;
  bytes: number;
}

/** Made in PM, or where the document lives (`connected_edit::join::Side`). */
export type EditSide = "here" | "there";

/** How an edit stands that PM keeps and hasn't sent (`connected_edit::kept`). */
export interface KeptState {
  /** PM sends it when it can; the person has to choose; the source doesn't take it. */
  state: "waiting" | "asks" | "stuck";
  why: "gone" | "not_allowed" | "signed_out" | "disconnected" | "refused" | "in_use" | null;
}

/** A place that was changed on both sides. An empty text: it wasn't there, or was deleted. */
export interface EditClash {
  base: string;
  here: string;
  there: string;
  /** Whose is in the document. */
  taken: EditSide;
}

/** What the person said to each place, with the places they saw. */
export interface EditAnswer {
  clashes: EditClash[];
  sides: EditSide[];
}

/** An earlier version of a document. `lost`: the other side's stands where both had changed the same.
 *  `before`: what PM saved an edit over. */
export interface EarlierVersion {
  id: string;
  what: "lost" | "before";
  side: EditSide;
  made_at: string;
  clashes: EditClash[];
}

/** What PM keeps of a document's edits: the one that waits, and earlier versions, the newest first. */
export interface DocumentVersions {
  /** Where it lives, or lived. */
  home: DocumentElsewhere["home"];
  edit: (KeptState & { typed_at: string; clashes: EditClash[] }) | null;
  versions: EarlierVersion[];
  /** For a document of PM's own that stays in step with the one there. */
  linked?: LinkedTo | null;
}

/** How a document of PM's own and its original in Google Drive or OneDrive stand. */
export interface LinkedTo {
  kind: DocumentElsewhere["kind"];
  /** When PM last looked there. */
  looked_at: string | null;
  /** Why PM can't reach it, if it can't. */
  why: KeptState["why"];
  /** Only the person's yes is missing for PM to change it. */
  asks: boolean;
  /** What is in PM's document and can't be in the other. */
  only_here: { pictures: number; lines: number };
}

/** A document of PM's own that would have no way to its original any more once an account is disconnected. */
export interface PartedDocument {
  id: number;
  title: string;
  /** Something in it isn't in the file yet. */
  unsent: boolean;
}

/** How many of each thing a file has that a document of PM's can't hold (`sidecar/pm_edit_holds.py`). */
export type FileHolds = Partial<Record<FileHeld, number>>;
export type FileHeld =
  | "comments"
  | "maybe_comments"
  | "suggestions"
  | "pictures"
  | "joined"
  | "nested"
  | "margins"
  | "notes"
  | "formulas"
  | "fields"
  | "boxes"
  | "contents"
  | "tabs";

type NotTurned = { status: "refused"; because: DocumentRefusal; message: string };

export type BeforeTurning =
  { status: "looked"; home: DocumentElsewhere["home"]; holds: FileHolds } | NotTurned;

export type Turned = { status: "done"; document: Document } | NotTurned;

/** An editor's text with what came from the original, and what is saved (`baseHash` for the next save). */
export interface JoinedText {
  text: string;
  saved: string;
  base_hash: string;
}

/**
 * One chunk's span in a document, for the reader's chunk-boundary overlay. `start_offset`/`end_offset`
 * are BYTE offsets into the document body (see `readDocumentBody`); they are `null` for chunk kinds that
 * predate the offset columns (chat turns). Leaves (`kind === "leaf"`) are the embedded units; `parent_id`
 * groups sibling leaves under a structural parent (parents are never embedded).
 */
export interface ChunkSpan {
  id: number;
  ordinal: number;
  parent_id: number | null;
  kind: string;
  start_offset: number | null;
  end_offset: number | null;
}

/** The reader's live fetch of an index-only body plus whether the stored chunk offsets still index it
 *  exactly (a content-hash identity match). When `aligned` is false the saved chunk map is stale
 *  (e.g. rebuilt from the offline summary) and the overlay would land in the wrong places — the reader
 *  offers a Re-index instead of drawing it. */
export interface IndexOnlyFetch {
  body: string;
  aligned: boolean;
  /** It is from PM's copy, because the source couldn't give it. */
  copy: CopyInstead | null;
}

/** That what is shown is PM's copy of a cloud file, and not what the source has now. */
export interface CopyInstead {
  kept_at: string;
  /** The source doesn't have the file any more. Otherwise it couldn't be reached. */
  gone: boolean;
}

/** What PM can say of its copy without reading it (`file_copies::Here`). */
export interface DocumentCopyHere {
  kept_at: string;
  size: number;
  /** What kind of file it is. */
  ext: string;
}

/** Which files of an account PM keeps a copy of (`file_copies::Settings`). */
export interface CopySettings {
  keep: "nothing" | "opened" | "everything";
  /** 0: any size. */
  largest_mb: number;
  media: boolean;
  shared: boolean;
  space_mb: number;
  gone: "at_once" | "a_month" | "for_good";
  /** What becomes of a document that was changed in PM and there. */
  both_changed: "join" | "latest" | "apart" | "ask";
  /** How long PM keeps what a document said before an edit. */
  earlier: "a_month" | "three_months" | "for_good";
  /** A Google Doc or a Word file becomes a document of PM's own when it is edited. */
  turn: boolean;
}

interface CopyCount {
  files: number;
  bytes: number;
}

export interface FileCopies {
  /** The ones that are saved. */
  settings: CopySettings;
  /** What they come to, or what the draft that was asked about would. */
  sizes: {
    /** On this computer now. */
    kept: CopyCount;
    /** What "everything" would keep, at the size the source gives. */
    everything: CopyCount;
    /** Files among them whose size the source didn't say. */
    unknown: number;
    too_large: number;
    media: number;
    shared: number;
    waiting: number;
    no_room: number;
    refused: number;
  };
  on_battery: boolean;
}

/** A decrypted image served to the reader as base64 + mime, for a `data:` URL (the asset protocol is off
 *  and a vault-saved original may be ciphertext). */
export interface ImageData {
  base64: string;
  mime: string;
}

/** What became of a picture that was to be added to a document. */
export type PictureAdded =
  { status: "kept"; name: string } | { status: "unknown_kind" } | { status: "too_large" };

/** The AI's proposed organisation for a document, shown under To review in Documents. */
export interface MetadataProposal {
  project: string;
  tags: string[];
  importance: Importance;
  reasoning: string;
}

/** A confirmed review decision sent to `commit_review`. Carries the AI proposal
 *  so the backend logs only the fields the user actually changed. */
export interface ReviewDecision {
  document_id: number;
  project: string;
  tags: string[];
  importance: Importance;
  proposed_project: string;
  proposed_tags: string[];
  proposed_importance: Importance;
  /** Whether an AI proposal was actually on screen for this row. False with suggestions off (the
   *  default) or before the model answered — `proposed_*` then just mirror the document's own
   *  values, so there is nothing to correct and the backend logs nothing. */
  had_proposal: boolean;
}

/** What approving one document changed: its filing before and after, for the list, and beside it what
 *  `undo_review` needs, which is Rust's alone (`commands/review_undo.rs`) and goes back as it came. */
export interface FiledDocument {
  document_id: number;
  before: DocumentFiling;
  after: DocumentFiling;
}

export type DocumentFiling = Pick<Document, "project" | "linked_projects" | "tags" | "importance">;

/** Streamed as proposals come back from `propose_metadata`. */
export type ReviewEvent =
  | { type: "proposed"; document_id: number; proposal: MetadataProposal }
  | { type: "finished"; proposed: number };

// --- Whole-library re-tag (#580) ---

/** What a re-tag pass would cover, so its cost can be stated before anything is billed. */
export interface RetagScope {
  documents: number;
  /** Model calls: one for the vocabulary, then one per batch of documents. */
  calls: number;
}

/** The re-tag pass's live snapshot (mirrors the Rust `RetagJobState`).
 *
 *  Read on mount so a Teach tab that was unmounted mid-pass can rejoin one still running — and can
 *  collect the (billed) vocabulary of a first phase that finished while it was away, which used to
 *  be destroyed outright. */
export interface RetagJobState {
  running: boolean;
  /** Which half is in flight. `vocabulary` is one model call and has nothing countable to report,
   *  so it renders as an indeterminate shimmer rather than a bar stuck at zero. */
  phase: "vocabulary" | "labelling" | null;
  processed: number;
  total: number | null;
  started_at_ms: number | null;
  /** The vocabulary the first phase settled on — empty until it has. */
  vocabulary: string[];
  /** How many documents the last finished pass changed. */
  last_changed: number | null;
}

export type RetagEvent =
  /** The vocabulary the first call settled on — shown while the rest of the pass runs, so a bad
   *  vocabulary can be seen (and the pass abandoned) without waiting for every document. */
  | { type: "vocabulary"; tags: string[] }
  | { type: "progress"; done: number; total: number }
  | { type: "finished"; changed: number }
  /** A phase stopped, however it stopped — the only thing a re-entering view can rely on to
   *  release itself. `finished` says a pass SUCCEEDED and carries its result; a pass that failed,
   *  or one whose first phase simply ended, sends only this. Emitted from the backend guard's
   *  drop, so no exit path can omit it. */
  | {
      type: "ended";
      phase: "vocabulary" | "labelling";
      error: string | null;
    };

/** One document's staged re-tag: what it carries now, and what the pass proposes instead.
 *  Only documents whose tags would actually change are returned. */
export interface TagProposalRow {
  document_id: number;
  title: string;
  current_tags: string[];
  proposed_tags: string[];
}

// --- Canonical entities (the Teach tab; entity-resolution foundation) ---

/** A canonical entity with its known aliases — the unit the Teach tab manages. `type` is
 *  "project" today (people are not entities: they have their own tables). The canonical name is
 *  itself one of `aliases` (stored as a self-alias), so every name a document was filed under is
 *  listed. */
export interface Entity {
  id: number;
  type: string;
  canonical_name: string;
  aliases: string[];
  /** DB-only derived confidence in [0,1] (1.0 under today's exact-match resolution). Surfaced for
   *  future use; not yet shown in the Teach tab. */
  confidence: number;
  /** Whether the user has deliberately vouched for this entity (rename / merge / add-alias /
   *  explicit review correction). Portable truth, carried in the encrypted rules file. */
  user_confirmed: boolean;
}

// --- Structured preferences (spec §4.5 — the typed model that replaces the Learning-You blob) ---

/** One structured preference record — PM's memory of the user as a typed, queryable rule, retrieved
 *  by scope+condition at the decision point instead of one prose blob injected whole. The Teach tab
 *  manages these. */
export interface Preference {
  id: number;
  /** "global" (always) | "project" (one entity) | "context" (a stated situation). */
  scope: string;
  /** Set iff `scope === "project"` — the canonical entity this is about. */
  entity_id: number | null;
  /** Joined canonical name for `entity_id` (display-only). */
  project_name: string | null;
  /** When it applies — the predicate text for a context preference (null for global/project). */
  condition: string | null;
  value: string;
  /** "user" (written here or in Focus) | "chat" (said in a chat) | "imported" (from another AI) | "inferred" (PM
   *  noticed it). */
  source: string;
  /** Revisable confidence in [0,1] (1.0 for user-stated; lower for inferred). */
  confidence: number;
  /** Whether the user has vouched for this record (stated, edited, or confirmed in Teach). */
  user_confirmed: boolean;
  created_at: string;
  updated_at: string;
  /** The last day it holds (`YYYY-MM-DD`), or null when it has no end. */
  ends_on: string | null;
  /** That day has passed, in the person's zone: PM no longer uses it. */
  ended: boolean;
  kind: MemoryKind;
  /** Whom of the contacts it is about, and what they are called now. */
  person_id: number | null;
  person: string | null;
  /** The first day it holds, or null since it was said. */
  starts_on: string | null;
  /** The one whose place it took. */
  replaces: number | null;
  /** The chat it was said in and the message, while that chat is there. */
  conversation_id: number | null;
  message_id: number | null;
}

/** What sort of thing PM remembers. */
export type MemoryKind = "preference" | "fact" | "decision" | "plan";

/** A preference without an id yet — what the natural-language parse returns (for the form to
 *  prefill) and the shape the structured add path builds. `project_name` is display-only; the
 *  backend has resolved it to `entity_id` for a project-scoped record. */
export interface DraftPreference {
  scope: string;
  entity_id: number | null;
  project_name: string | null;
  condition: string | null;
  value: string;
  /** The last day it holds (`YYYY-MM-DD`), when an end was named. */
  ends_on: string | null;
  kind?: MemoryKind | null;
}

// --- Personal Assistant: focus view & projects (Step 5, spec §4.1) ---

/** The one status a project shows in the focus view. Exactly one applies.
 *
 *  `part_of` was retired with the `parent` field (#278) — it described a project's
 *  relationship rather than whether it wants attention, and it hid the project's real
 *  status behind it. Folding a project into another is now an explicit *Merge into*. */
export type ProjectStatus = "due_soon" | "blocked" | "quick_win" | "take_a_look" | "on_track";

/** A rough effort estimate for a project ("quick" → Quick win), or unset. */
export type ProjectSize = "quick" | "standard" | "large" | null;

/** A birthday a calendar keeps, by the event's iCal id (`people::birthdays`). */
export interface BirthdayOnCalendar {
  uid: string;
  calendar_id: string;
  /** Google took it from the contact, so the person's date is the one that counts. */
  from_contact: boolean;
  /** `MM-DD`. */
  day: string;
}

/** Someone with a birthday, or whom a calendar's birthday belongs to. */
export interface PersonBirthday {
  id: number;
  uid: string;
  name: string;
  /** `YYYY-MM-DD`, `--MM-DD` with no year, or null when PM doesn't know it. */
  birthday: string | null;
  leap_day: LeapDay | null;
  is_me: boolean;
  events: BirthdayOnCalendar[];
}

/** What the Calendar needs for birthdays, as `calendar_birthdays` answers. */
export interface Birthdays {
  people: PersonBirthday[];
  /** Birthdays of nobody PM knows for sure, with who it could be by the name in the title. */
  asks: { uid: string; person: number }[];
}

/** What the Calendar draws for one installed mod, as `calendar_overlays` answers. `source` is the
 *  calendar id its entries are drawn under and hidden by (`mod:<mod id>`; the Pinboard's stays
 *  `pm:pinboard`), `label` its row in the calendar list, and `tab` its tab's name while a click on an
 *  entry can open it. In an entry, `id` is the mod's own, `date` a real `YYYY-MM-DD` day and `label`
 *  is never empty. */
export interface CalendarOverlay {
  source: string;
  label: string;
  tab: string | null;
  /** `twin`: the calendar that shows the same day of the same thing, as PM keeps it there for the mod. */
  entries: { id: string; date: string; label: string; twin?: string }[];
  /** The repeating events of the person's own that stand for one of its items: by uid, with the mod's name
   *  for the item (its entry on a day is `<key>:<day>`) and the item's title. Left out when there are none. */
  events?: { uid: string; key: string; title: string }[];
}

/** Whose an event of the person's own is, when a mod has it in its list (ownEvents.ts). */
export interface EventModMark {
  /** The mod's calendar source. */
  source: string;
  /** The mod's name on the Calendar, and its tab's when one can be opened. */
  label: string;
  tab: string | null;
  /** The mod's title for it. */
  title: string;
  /** What the mod says of the event's day ("Film box: £9.99"), null when it says nothing of it. */
  today: string | null;
}

/** One mod's panel on Focus (#1309), from the lines it last sent; only a mod that runs has one. `label`
 *  is the mod's words for it, `tab` its tab's name when it has one, `updated_at` when the lines came
 *  (UTC, null while there are none). In a line, `site` is where a press on it goes, when it opens an
 *  address: the address itself stays in the backend. Everything in it is the mod's text, never markup. */
export interface FocusModPanel {
  mod_id: string;
  label: string;
  tab: string | null;
  updated_at: string | null;
  lines: FocusLine[];
  /** A press on a line without an address opens the mod's page in the panel, and not its tab. */
  opens_here: boolean;
}

export interface FocusLine {
  id: string;
  text: string;
  detail: string | null;
  site: string | null;
  /** From when until when it stands there (UTC), null for always: the page keeps to it by its own clock. */
  from: string | null;
  until: string | null;
}

/** The line along the top of Focus (#1272): one a day. `from` is the mod it is from, or null when it is
 *  PM's own pick (#1514), and then `pick` says where it is from. The words are never markup. */
export interface FocusStripLine {
  from: { mod_id: string; label: string; tab: string | null } | null;
  line: FocusLine;
  /** What it is sent away by. */
  key: string;
  pick: FocusPick | null;
}

/** What a watched entry says of itself; empty where it says nothing. `document` is the address of the
 *  document it stands in (`lib/targets.ts`), and `place` its name. */
export interface FocusPick {
  why: string;
  check: string;
  source: string;
  place: string;
  document: string | null;
  link: string | null;
}

/** What a press on a line came to: `opened`, or PM's question first (`ask`), about the address that goes
 *  back with a yes. */
export interface FocusLineOpened {
  opened: boolean;
  ask: { address: string; summary: string } | null;
}

/** One project milestone (card 7). A milestone is either PM-native (a user-set,
 *  editable `due_date`) or calendar-linked (`calendar_linked` / `event_uid` set), in
 *  which case `due_date` is the read-only date synced from the calendar event. */
export interface Milestone {
  id: number;
  project_name: string;
  label: string;
  /** The effective date — user-set for PM-native, synced from the calendar for linked. */
  due_date: string | null;
  event_uid: string | null;
  /** True when the date comes from a linked calendar event (read-only). */
  calendar_linked: boolean;
  /** True for a linked milestone whose event isn't in the current mirror (gone/unsynced). */
  event_missing: boolean;
  state: "met" | "unmet" | null;
  /** Richer progress (v42). Null on a row whose status was never set — render it from `state`
   *  (see `milestoneStatus`) rather than showing a blank. `state` stays what drives the focus
   *  view; the backend writes both together so they can't disagree. */
  status: MilestoneStatus | null;
  /** The days it has been in progress, once that is over two weeks and unless "Not now" was pressed
   *  within the last one. Left out or null = nothing to say. */
  in_progress_days?: number | null;
  /** Where an externally-owned milestone came from ("sheets", "notion", …); null = PM-native. */
  source_type: string | null;
  /** The source's own row id for an externally-owned milestone; null = PM-native. */
  external_id: string | null;
  sort_order: number;
  /** The mod that made it, from the ledger written with it; null for the user's own and for
   *  everything made before mods. Decoration only: never a decision (`MadeBy`). */
  madeBy: MadeBy | null;
}

/** Who made a task or milestone, as the ledger recorded it (`made_by.rs`): the mod's name when it
 *  was made, its tier and whether the package was signed. Drawn as clamped text and ALWAYS with the
 *  tier word beside it (`madeByLabel`), so an unsigned mod named "Atlas" reads as unsigned. */
export interface MadeBy {
  name: string;
  tier: "first" | "second" | "third";
  signed: boolean;
}

/** The four progress values a milestone's `status` admits, coarsest-first. Mirrors
 *  `milestones::STATUSES` in Rust. */
export type MilestoneStatus = "not_started" | "in_progress" | "almost_done" | "done";

// --- Personal Assistant: tasks (PA-1) ---

/** A task's progress. Mirrors `tasks::STATUSES`. */
export type TaskStatus = "todo" | "doing" | "done";
/** Which Runway lane a task sits in. Mirrors `tasks::LANES`. */
export type TaskLane = "foreground" | "background";
/** A hard deadline, or a date to aim for. Mirrors `tasks::DEADLINE_KINDS`. */
export type DeadlineKind = "hard" | "soft";
/** Where a task's deadline comes from: its own date, or a linked milestone's or event's date.
 *  Mirrors `tasks::DEADLINE_FROM`. */
export type DeadlineFrom = "date" | "milestone" | "event";
/** How a stack's tasks relate. Mirrors `tasks::STACK_KINDS`. */
export type TaskStackKind = "sequential" | "in_order" | "waiting_on";
/** Who made a task. Mirrors `tasks::SOURCES`. */
export type TaskSource = "user" | "assistant";

/** One task from the global list (`tasks::Task`). Every link is optional and independent. Display
 *  logic (tone, sorting, next-up) reads `effective_deadline`, never `deadline`. */
export interface Task {
  id: number;
  title: string;
  why: string | null;
  project_name: string | null;
  /** The linked project is archived. Lists hide these by default. */
  project_archived: boolean;
  milestone_id: number | null;
  /** A calendar event's iCal UID: a soft link into the mirror. */
  event_uid: string | null;
  /** The planned window, `YYYY-MM-DD` local days; `do_end` only with `do_start`. */
  do_start: string | null;
  do_end: string | null;
  /** The task's OWN deadline, as stored. */
  deadline: string | null;
  deadline_kind: DeadlineKind;
  deadline_from: DeadlineFrom;
  /** The date every surface uses: the own deadline, or the linked milestone's or event's date per
   *  `deadline_from`, falling back to the own deadline when that link can't resolve. */
  effective_deadline: string | null;
  /** `deadline_from` names a link that couldn't resolve (event gone, milestone undated or
   *  deleted), so `effective_deadline` fell back to the task's own date. */
  deadline_missing: boolean;
  /** The linked milestone's label, while it exists. */
  milestone_label: string | null;
  /** The linked event's title from the calendar mirror, while it's there. */
  event_title: string | null;
  status: TaskStatus;
  completed_at: string | null;
  lane: TaskLane;
  stack_id: number | null;
  parked: boolean;
  /** Position in the one global order. */
  ordinal: number;
  source: TaskSource;
  created_at: string;
  updated_at: string;
  /** The mod that made it, from the ledger written with it; null for the user's own and for
   *  everything made before mods. Decoration only: never a decision (`MadeBy`). */
  madeBy: MadeBy | null;
}

/** A named group of tasks (`tasks::TaskStack`). */
export interface TaskStack {
  id: number;
  title: string;
  kind: TaskStackKind;
  note: string | null;
  created_at: string;
  updated_at: string;
}

/** What the task editor writes (everything but status, ordinal and source). `deadlineFrom`
 *  `"milestone"` needs `milestoneId`, and `"event"` needs `eventUid`. */
export interface TaskInput {
  title: string;
  why: string | null;
  project: string | null;
  milestoneId: number | null;
  eventUid: string | null;
  doStart: string | null;
  doEnd: string | null;
  deadline: string | null;
  deadlineKind: DeadlineKind;
  deadlineFrom: DeadlineFrom;
  lane: TaskLane;
  stackId: number | null;
  parked: boolean;
}

/** One checklist line to import as a task. */
export interface ChecklistItem {
  title: string;
  done: boolean;
}

/** What a checklist import did: the ids it created, and how many lines it skipped (blank,
 *  already a task in that scope, or repeated). */
export interface ImportResult {
  created: number[];
  skipped: number;
}

/** An explicit judgement on a grounded answer (Stage-4 card 10). */
export type AnswerRating = "up" | "down";

/** Feedback already recorded for one answer. Mirrors `retrieval_feedback::AnswerFeedback`. */
export interface AnswerFeedback {
  /** The rating given, or null when the answer hasn't been rated. */
  rating: AnswerRating | null;
}

/** The milestone driving a project's status + card line (nearest unmet). */
export interface GoverningMilestone {
  id: number;
  label: string;
  due_date: string | null;
}

/** One focus-view row: a project, its derived status, and the signals behind it. */
export interface ProjectOverview {
  name: string;
  status: ProjectStatus;
  doc_count: number;
  last_activity: string | null;
  /** Legacy single deadline — superseded by `milestones` (card 7); kept for compat. */
  deadline: string | null;
  size: ProjectSize;
  blocked_by: string | null;
  importance: Importance;
  /** Computed structural auto-importance — the value "Auto" resolves to (independent of
   *  the manual `importance` override). `null` when nothing depends on this project. */
  auto_importance: Importance;
  /** The upcoming one-off event linked to this project, or whose title names it (Step 6, #1333):
   *  the zero-milestone fallback that drives "Due soon" only when the project has none. */
  calendar_event: CalendarMatch | null;
  /** The soonest upcoming meeting linked to this project, repeating or not; never a guess. */
  next_meeting: NextMeeting | null;
  /** All milestones, resolved (calendar-linked dates synced) and date-ordered. */
  milestones: Milestone[];
  /** The governing milestone (nearest unmet) driving the status + card line, if any. */
  governing_milestone: GoverningMilestone | null;
  /** The days nothing has happened on a project due within seven days, once that is seven or
   *  more; else null. */
  standing_still: number | null;
  /** Archived by the user (#1018): Focus shows it in the Archive folder, not the list. */
  archived: boolean;
}

/** What a *Merge into* would move, counted live from the rows the merge will touch (#279).
 *  `files` excludes chat documents so the confirmation sentence doesn't count a chat twice. */
export interface MergePreview {
  files: number;
  milestones: number;
  chats: number;
  /** Tasks linked to the project; they move with it. */
  tasks: number;
  /** The target's canonical name — what the source's documents end up filed under, and so the
   *  exact string the user must type to confirm. */
  into_canonical: string;
}

/** Where a deleted project's non-chat documents go (#573). `delete` destroys the index rows AND
 *  the vault Markdown; for an index-only cloud document it removes PM's pointer only and never
 *  touches the file at the provider. */
export type FileDisposition = "unsorted" | "delete";

/** Where a deleted project's chats go: un-scoped to general, or destroyed. */
export type ChatDisposition = "global" | "delete";

/** What happens to a deleted project's NAME. `free` kills the entity and its aliases so the name
 *  can be used again; `unsorted` keeps it as an alias of the inbox, so anything later naming it
 *  files to Unsorted instead of silently recreating the project. */
export type NameDisposition = "free" | "unsorted";

/** What deleting a project would affect, counted from the rows the delete will touch. `files`
 *  excludes chat documents so a chat isn't counted twice. */
export interface DeletePreview {
  files: number;
  chats: number;
  milestones: number;
  /** Tasks linked to the project. They stay, without a project. */
  tasks: number;
  canonical: string;
  name_fate: NameFate;
}

/** What a delete will do with the project's name. Only `choice` leaves it to the user; `kept` means
 *  it is another name for `owner` and stays one, and `freed` that another project has the same name
 *  in different capital letters, so it is only set free. */
export type NameFate = { kind: "choice" } | { kind: "kept"; owner: string } | { kind: "freed" };

/** The AI's proposed triage metadata for a project (AI-proposes-you-confirm). */
export interface ProjectProposal {
  size: ProjectSize;
  blocked_by: string | null;
  deadline: string | null;
  reasoning: string;
}

/** Streamed as project proposals come back from `propose_project_metadata`. */
export type ProjectProposalEvent =
  | { type: "proposed"; project: string; proposal: ProjectProposal }
  | { type: "finished"; proposed: number };

// --- health ---

/** Where health data came from (Rust `health::store::SourceKind`). */
export type HealthSource =
  "google" | "health_connect" | "whoop" | "strava" | "google_export" | "daylio" | "pm";

/** How much PM has of one source (Rust `health::store::Held`). */
export interface HealthHeld {
  kind: HealthSource;
  /** Unix seconds, when PM last took something from it. */
  read_at: number | null;
  sleeps: number;
  workouts: number;
  /** Days with a figure. */
  days: number;
  /** Entries of a mood. */
  moods: number;
  /** The first and last day there is anything of, YYYY-MM-DD. */
  first: string | null;
  last: string | null;
}

/** One of the person's other devices, or a code that waits for one (Rust `linked::run::View`). */
export interface LinkedDevice {
  link: string;
  stage: "inviting" | "joining" | "check" | "linked";
  /** The code as text, and as rows of 0 and 1, while it waits. */
  code: string | null;
  picture: string[];
  /** Unix seconds. */
  code_ends: number | null;
  name: string;
  check_number: string | null;
  paired_at: string | null;
  met_at: string | null;
  phase: "paused" | "looking" | "met" | "open" | "stopped" | null;
  route: "direct" | "relay" | null;
  why:
    | "helper_unreachable"
    | "other_away"
    | "no_direct_path"
    | "direct_path_lost"
    | "dropped"
    | "other_paused"
    | "version"
    | "refused"
    | "invite_expired"
    | null;
  /** Whether all that changed here is known to be there. Null while the two aren't connected. */
  up_to_date: boolean | null;
  trouble: string | null;
  /** The vault was linked on another computer, which has the key. */
  elsewhere: boolean;
}

export interface LinkedDevices {
  /** What this computer calls itself. */
  name: string;
  relay: boolean;
  takes_health: boolean;
  /** Whether a linked phone may ask this computer's own AI model. */
  lends_model: boolean;
  /** What PM sees of this computer's networks: a VPN that is on, a private one such as Meshnet or Tailscale.
   *  And how often a link was lost in the last half hour. */
  here: { vpn: boolean; mesh: boolean; drops: number };
  /** What a device was called that ended the link itself. */
  ended: string | null;
  /** Devices that another one of the person's was linked with. */
  joined: { name: string; with: string }[];
  links: LinkedDevice[];
}

/** Something that two devices changed before they met (Rust `linked::differ::Difference`). */
export interface LinkDifference {
  id: string;
  kind: string;
  name: string | null;
  field: string;
  kept: string | null;
  lost: string | null;
  lost_by: string;
  at: string;
}

/** A Google account whose Google Health PM reads (Rust `commands::health::HealthAccount`). */
export interface HealthAccount {
  email: string;
  /** What the person ticked on Google's page. */
  parts: { activity: boolean; sleep: boolean; body: boolean };
  needs_reconnect: boolean;
  reading: boolean;
  /** How far back PM is, YYYY-MM-DD, until `whole`. */
  back_to: string | null;
  whole: boolean;
  error: string | null;
  last_synced_at: string | null;
  held: HealthHeld | null;
}

/** A mood in a file, for the question which of five steps it is (Rust `health::moods::Named`). */
export interface MoodName {
  name: string;
  entries: number;
  /** 1 the lowest to 5 the best; null when nobody knows yet. */
  step: number | null;
  /** The person said so. */
  said: boolean;
}

/** A day and the average of its moods, 1 to 5 (Rust `health::moods::DayMood`). */
export interface MoodDay {
  /** YYYY-MM-DD, where the person was. */
  day: string;
  average: number;
}

/** Something a day can be given (Rust `health::diary::Activity`). */
export interface MoodActivity {
  id: string;
  name: string;
  /** Not offered any more; the days that have it still say it. */
  hidden: boolean;
}

export interface MoodGroup {
  id: string;
  name: string;
  hidden: boolean;
  activities: MoodActivity[];
}

/** What can be picked in the Moods tab (Rust `commands::mood_diary::Diary`). */
export interface MoodDiary {
  choices: {
    /** The words for the steps 1 to 5. */
    words: string[];
    groups: MoodGroup[];
  };
  /** What the person had in another app and can't pick in PM yet, the one used most first. */
  elsewhere: { activities: string[] };
}

/** One entry, wherever it came from (Rust `health::diary::Written`). */
export interface MoodEntry {
  id: string;
  /** YYYY-MM-DD, where the person was. */
  day: string;
  /** HH:MM, by the person's clock. */
  time: string | null;
  /** 1 the lowest to 5 the best. */
  step: number;
  name: string;
  activities: string[];
  /** The ids of `activities`. Null for an entry from another app, which can't be changed here. */
  picked: string[] | null;
  title: string | null;
  note: string | null;
  from: HealthSource;
}

export interface MoodDraft {
  /** Null for a new one. */
  id: string | null;
  day: string;
  time: string | null;
  step: number;
  activities: string[];
  note: string;
}

/** The question how a day was (Rust `commands::mood_reminder::Question`). */
export interface MoodQuestion {
  day: string;
  /** The words for the steps 1 to 5. */
  words: string[];
}

/** One change to what can be picked (Rust `health::diary::Change`). */
export type MoodChange =
  | { kind: "word"; step: number; name: string }
  | { kind: "add_group"; name: string }
  | { kind: "rename_group"; id: string; name: string }
  | { kind: "move_group"; id: string; up: boolean }
  | { kind: "remove_group"; id: string }
  | { kind: "add_activity"; group: string; name: string }
  | { kind: "rename_activity"; id: string; name: string }
  | { kind: "move_activity"; id: string; group: string; at: number }
  | { kind: "remove_activity"; id: string }
  | { kind: "bring_back"; id: string };

/** What chosen export files hold of one service (Rust `commands::health_files::HealthFile`). */
export interface HealthFile extends Omit<HealthHeld, "read_at"> {
  /** What PM hasn't got of it, or what it has just taken. */
  taken: { new: number; changed: number; gone: number; days: number; left_out: number };
  mood_names: MoodName[];
  /** Rows PM couldn't read. */
  unread: number;
}

/** An export file PM keeps (Rust `health::kept::KeptFile`). */
export interface KeptHealthFile {
  id: string;
  name: string;
  /** Bytes. */
  size: number;
  /** Unix seconds. */
  kept_at: number;
  kinds: HealthSource[];
}

// --- Google grants shared across features ---

/** A PM feature that signs in to a Google account (Rust `commands::shared::GoogleUse`). */
export type GoogleUse = "calendar" | "drive" | "backup" | "contacts" | "mail" | "health" | "live";

/** What of a Google account answers may search at Google (Rust `google_live::Part`). */
export type GoogleLivePart = "drive" | "gmail" | "calendar";

/** An account they may, with the parts that are ticked. */
export interface GoogleLiveAccount {
  email: string;
  parts: { part: GoogleLivePart; state: "ok" | "unreachable" | "error" }[];
}

export interface GoogleLiveStatus {
  on: boolean;
  has_client: boolean;
  accounts: GoogleLiveAccount[];
}

/** What a Google Calendar, Drive or Contacts disconnect returns: the features still using the
 *  account, which kept PM's access at Google alive. Empty when the disconnect was the last and access
 *  was revoked. */
export interface GoogleDisconnect {
  kept_for: GoogleUse[];
  /** The kept access still lets PM change the account's calendar events (editing was granted once
   *  and never revoked). Only a Calendar disconnect sets it. */
  calendar_write: boolean;
  /** The kept access still lets PM change the account's contacts (sending was turned on once and
   *  the grant never revoked). Absent when it does not. */
  contacts_write?: boolean;
}

// --- Google Contacts accounts (Rust `contacts_accounts`, `commands::contacts_google`) ---

/** How a linked account is used: Copy once, or Keep in sync. */
export type ContactsMode = "once" | "live";

/** Whether PM may send changes to an account's Google Contacts, the same four answers as calendar
 *  editing's: `needs_consent` means sending was turned on but the sign-in no longer carries Google's
 *  permission to change contacts. Sending belongs to Keep in sync: any other mode reads `off`. */
export type ContactsSending = "off" | "on" | "paused" | "needs_consent";

/** What an account does with its lists (Google's contact groups, iCloud's lists, Outlook's categories), which are PM's
 *  labels: keep them in step, copy them once, or leave them alone. */
export type ContactsListsMode = "keep" | "once" | "off";

/** An account's Lists choice (`contacts_accounts::ListsChoice`). */
export interface ContactsLists {
  mode: ContactsListsMode;
  /** The day (`YYYY-MM-DD`) a `"once"` copy finished; `null` while it is owed, and otherwise. */
  copied: string | null;
}

/** One account Contacts knows (`contacts_accounts::ContactsAccount`). */
export interface ContactsAccount {
  /** The provider's word (`google`, `icloud`, `microsoft`): with the address, the account's identity, since two providers
   *  can hold one address. */
  provider: string;
  /** Lowercased. */
  email: string;
  /** `null` for an account that is only a set of kept links ("Not syncing"). */
  mode: ContactsMode | null;
  /** There is a Contacts sign-in on this computer. */
  signed_in: boolean;
  /** A restored store has the account's row but not its sign-in: "Reconnect". */
  needs_reconnect: boolean;
  sending: ContactsSending;
  /** Links to Google contacts the account keeps, tombstones and copies included. */
  links: number;
  /** Links to Google labels. */
  label_links: number;
  /** Since when Sync is Paused (an ISO instant); `null` when it is On. */
  paused_since: string | null;
  lists: ContactsLists;
}

/** What linking an account did. */
export interface LinkedContacts {
  account: ContactsAccount;
  /** The account had sending on or paused, and this read-only link turned it off: say so
   *  ("Connecting again gave PM reading only, so sending your changes to Google is off."). */
  sending_turned_off: boolean;
}

/** What "Forget this account's links" did: the sign-in it let go of and the links it deleted. */
export interface ForgotContactsLinks {
  disconnect: GoogleDisconnect;
  forgotten: { people: number; labels: number };
}

// --- Apple (iCloud) accounts (Rust `icloud_accounts`, `commands::icloud`) ---

/** One Apple ID as Connectors shows it. The app-specific password is never here: only whether PM has one. */
export interface AppleAccount {
  /** Lowercased. */
  apple_id: string;
  /** The Apple ID has a Contacts row. */
  contacts: boolean;
  /** The Apple ID has a Calendar row. */
  calendar: boolean;
  /** The Apple ID has a Mail row. */
  mail: boolean;
  /** The keychain holds a password PM can read. */
  has_password: boolean;
  /** A row is there and the password isn't (a restore, a joined vault), or Apple refused it: type a
   *  new app-specific password for the same Apple ID. */
  needs_reconnect: boolean;
}

/** What a link or a reconnect did: the Apple ID and its Contacts part as the account block reads it. */
export interface LinkedApple {
  apple: AppleAccount;
  /** Null when its contacts aren't linked. */
  contacts: ContactsAccount | null;
}

/** What adding a service with the password PM already holds came to (`turn_on_icloud_calendar`,
 *  `add_icloud_contacts`). `refused`: Apple refused that password; else PM has none. Either way the
 *  page asks for one. */
export type WithHeld<T> = ({ outcome: "on" } & T) | { outcome: "needs_password"; refused: boolean };

/** What stopping Contacts or unlinking did to PM's copy of the password. Apple has no revoke call, so
 *  when the copy is deleted the page says to delete the password at account.apple.com too. */
export interface AppleRelease {
  /** PM's copy of the app-specific password is gone from the keychain. */
  password_deleted: boolean;
  /** It stays because another iCloud service of this Apple ID still uses it. */
  kept_for_other_service: boolean;
}

/** What Forget this account's links did to an Apple account. */
export interface ForgotAppleLinks {
  release: AppleRelease;
  forgotten: { people: number; labels: number };
}

// --- Mail (Rust `mail`, `commands::mail`) ---

/** A name and an address, as a mail gives them. Either may be empty. */
export interface MailParty {
  name: string;
  address: string;
}

/** A folder of a linked mailbox, or a label of a Gmail one, whose `all` holds every mail there is. */
export interface MailFolder {
  id: number;
  name: string;
  role: "inbox" | "sent" | "archive" | "other" | "all" | "drafts" | "junk" | "trash";
  unread: number;
  /** PM hasn't had all of it yet. */
  coming?: boolean;
}

/** A linked mailbox, in the Mail tab's list. */
export interface MailAccount {
  source_id: string;
  /** `server`: one at any other provider, on a server the person named. */
  provider: "icloud" | "gmail" | "outlook" | "server";
  /** The Apple ID, or the address of any other account, whose sign-in opens it. */
  owner: string;
  /** Where a mailbox at any other provider is, and the user name it is opened with. */
  server?: { place: string; name: string };
  /** The address its mail comes to. */
  address: string;
  /** The inbox first; none until PM has read the mailbox once. */
  folders: MailFolder[];
  last_synced_at: string | null;
  needs_reconnect: boolean;
  /** Mail in it can be moved to a folder from PM. A Gmail or Outlook account's only once that was turned on, and one at
   *  another provider's only where its server can move a mail in one step. */
  can_file: boolean;
  /** It is told when a mail was read in PM, or marked unread: a Gmail or Outlook one only once filing was
   *  turned on. */
  can_mark: boolean;
  /** The person lets PM send from it. */
  can_send: boolean;
  /** They let PM make rules that run in Gmail or Outlook itself. */
  can_rule: boolean;
  /** Whether the assistant may read its mail. Null until the person was asked. */
  assistant: boolean | null;
  live: {
    /** PM is reading it right now. */
    reading: boolean;
    /** PM hasn't all of it yet. */
    more: boolean;
    /** How far PM is, while it copies what is there. The minutes are null until it can tell. */
    copying?: { have: number; of: number; minutes_left: number | null };
    offline: boolean;
    error: string | null;
    /** Mails PM couldn't make sense of and went past, and what was wrong as a code to pass on. */
    left_out?: { mails: number; code: string };
  };
}

/** What one page at Google or Microsoft can link of an account, in the order PM does it. */
export type AccountService = "calendar" | "contacts" | "files" | "mail";

/** What a page that asked for everything came to (`link_google_everything`). */
export interface LinkedEverything {
  email: string;
  services: {
    service: AccountService;
    /** `on`: linked, with all PM can do there. `reads`: linked, and only read. `held`: Google Contacts,
     *  with sending paused because changes from before wait. `not`: not linked, and `says` has why. */
    came: "on" | "reads" | "held" | "not";
    says: string | null;
  }[];
}

/** An account that doesn't let PM do everything yet, and what that is (`accounts_not_everything`). */
export interface AccountLeft {
  company: "google" | "microsoft";
  email: string;
  /** `linked`: PM reads it already, and may change nothing there. */
  left: { service: AccountService; linked: boolean }[];
}

/** What PM found out about an address before any password (`find_mail_server`). */
export interface MailServerFound {
  address: string;
  /** Null when PM found none: the person has to name it. */
  server: string | null;
  /** A provider with something to say about its passwords. */
  known: "yahoo" | "aol" | "fastmail" | "gmx" | "web_de" | "zoho" | "virgin" | null;
}

/** Something PM looked up for a mail the assistant wrote. `used`: it says it took something from it. */
export type MailWrittenFrom = { used: boolean } & (
  | { what: "mails"; count: number }
  /** `given`: the assistant was told when the person is free then. Otherwise only the person sees it. */
  | {
      what: "day";
      day: string;
      events: { id: string; title: string; when: string }[];
      given: boolean;
    }
  | { what: "person"; uid: string; name: string; details: string[] }
);

/** What the assistant wrote for a draft. Mirrors `Written` in src-tauri/src/assistant/letters.rs. */
export interface MailWritten {
  text: string;
  /** A subject, where the mail had none. */
  subject: string | null;
  told: MailWrittenFrom[];
  /** Dates, times, numbers, links and addresses in it that nobody gave. */
  unsaid: string[];
  missing: string | null;
}

/** Where a line typed in the Focus box leads: a mail to answer, whom to write to, or whom it may mean. */
export interface MailForWords {
  about: number | null;
  to: MailParty[];
  pick: MailParty[];
}

/** Which mail to list. */
export type MailScope =
  | { kind: "inboxes" }
  | { kind: "everything" }
  | { kind: "folder"; id: number }
  /** Mail with a star: an account's, or without one everybody's. */
  | { kind: "flagged"; source_id?: string }
  /** The folders every account has for the same thing, together. */
  | { kind: "role"; role: MailFolder["role"] }
  /** The conversations in which somebody waits, by the last mail of each. */
  | { kind: "waiting"; list: "you" | "others" }
  /** What came through a mailing list. */
  | { kind: "newsletters" }
  /** What has a tag of the person's. */
  | { kind: "tag"; id: number };

export interface MailTag {
  id: number;
  name: string;
}

/** Which mail a rule is for. Of one list any entry will do, and each that has something must fit. */
export interface MailRuleWhen {
  from: string[];
  to: string[];
  subject: string[];
  files: boolean;
  newsletters: boolean;
}

export interface MailRuleDraft {
  source_id: string;
  /** What the person typed, "" when they filled it in by hand. */
  said: string;
  when: MailRuleWhen;
  does: { folder: number | null; read: boolean; tag: number | null };
  /** It runs in Gmail or Outlook itself, also while PM is closed. */
  at_provider: boolean;
}

export interface MailRule extends MailRuleDraft {
  id: number;
  on: boolean;
  /** How many mails it did something with, and when it last did. */
  caught: number;
  last_at: string | null;
  /** Why it can't do its work, in PM's words. */
  trouble: string | null;
  /** Its folder or its tag is gone, so it does nothing. */
  lost: boolean;
}

/** A rule that was made in Gmail or Outlook and not in PM, in words: to read only. */
export interface MailRuleThere {
  id: string;
  /** Outlook's rules have one. */
  name: string;
  which: string;
  what: string;
  on: boolean;
}

/** Mail of an inbox that belongs together, with where PM would put it (`mail/store/tidy.rs`). */
export interface MailPile {
  /** What it is known by. */
  who: string;
  kind: "sender" | "company" | "list" | "newsletters" | "old";
  /** Empty for the last two kinds. */
  name: string;
  /** The newest first. */
  mails: number[];
  unread: number;
  senders: number;
  newest: string;
  oldest: string;
  /** A folder there is, when PM knows one for it. */
  folder: number | null;
  /** Else the name for a new one. */
  new_folder: string;
  /** The person said to leave it. */
  left: boolean;
}

export interface MailPiles {
  /** The largest first. */
  piles: MailPile[];
  /** How many mails are in no pile. */
  rest: number;
}

/** A mail of an open pile. */
export interface MailGlimpse {
  id: number;
  from: MailParty;
  subject: string;
  received_at: string;
}

/** A pile the person said yes to, and how far it is. */
export interface MailMove {
  id: number;
  source_id: string;
  who: string;
  name: string;
  folder: number;
  state: "moving" | "stopped" | "done" | "back" | "back_stopped";
  /** How many mails it was for, how many of them are there now, and how many are still to go. */
  mails: number;
  moved: number;
  to_go: number;
  /** Why it stands still, in PM's words. */
  trouble: string | null;
}

export interface MailPileYes {
  source_id: string;
  who: string;
  name: string;
  folder: number;
  mails: number[];
}

/** The person's words as the lines of a rule, read by a model that sees nothing else. */
export interface MailRuleWords {
  from: string[];
  to: string[];
  subject: string[];
  files: boolean;
  newsletters: boolean;
  folder: string;
  archive: boolean;
  read: boolean;
  tag: string;
  left_out: string;
}

/** What a rule would have caught of the mail that is here. */
export interface MailRuleCaught {
  count: number;
  inbox: number;
  some: MailRow[];
}

/** The lists PM keeps itself: how much is in each, and the person's tags. */
export interface MailLists {
  you: number;
  others: number;
  /** The unread ones. */
  newsletters: number;
  /** By name, each with how many mails have it and how many of them are unread. */
  tags: (MailTag & { mails: number; unread: number })[];
  /** PM still asks which of the mail it has belongs together. */
  coming: boolean;
}

/** The mail under today's plan, of the accounts the assistant may read. */
export interface MailToday {
  /** Conversations with an unread mail that came in the last day. */
  new: number;
  you: number;
  others: number;
  /** Three at most, the one that has waited longest first. */
  longest: { id: number; from: MailParty; subject: string; since: string }[];
}

/** Where a page of the list ended. */
export interface MailAfter {
  received_at: string;
  id: number;
}

/** A conversation with somebody, on their page (#1506). Mirrors `WithMail` in src-tauri/src/mail/store/with.rs. */
export interface MailWith {
  /** The newest mail in it that is from them or to them. */
  id: number;
  received_at: string;
  /** Its sender's words: shown as text, never as markup. */
  subject: string;
  from_them: boolean;
  /** How many of its mails are from them or to them. */
  mails: number;
}

/** Mirrors `MailWithPerson` in src-tauri/src/commands/mail_people.rs. */
export interface MailWithPerson {
  /** There is a mailbox to read. */
  linked: boolean;
  /** Mail shows on people's pages. One switch for all of them, off at first. */
  shown: boolean;
  entries: MailWith[];
  next: MailAfter | null;
}

/** Mirrors `WrittenTo` in src-tauri/src/commands/mail_people.rs: whom the person writes to and doesn't have in
 *  People. PM keeps none of it. */
export interface WrittenTo {
  /** There is a mailbox to look in. */
  linked: boolean;
  people: {
    /** Nothing where no mail had one. */
    name: string;
    address: string;
    /** How many they sent, and when the last one went. */
    mails: number;
    last: string;
    known:
      { is: "same_name"; who: { id: number; name: string } } | { is: "unsure" } | { is: "new" };
  }[];
}

/** Somebody ticked, and the contact they are, or null for a new one. */
export interface WrittenToPick {
  name: string;
  address: string;
  onto: number | null;
}

/** A mail in a list. All of its words are its sender's: shown as text, never as markup. */
export interface MailRow {
  id: number;
  source_id: string;
  folder: string;
  /** The user's own Gmail labels on it. */
  labels: string[];
  /** And their tags, which are PM's own. */
  tags: MailTag[];
  from: MailParty;
  /** Of what the person sent or has a draft of, whom it is to: the first few. Of other mail, nobody. */
  to: MailParty[];
  subject: string;
  snippet: string;
  received_at: string;
  /** Here and, where PM may tell it, in the mailbox too. */
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  /** How many files it has. */
  files: number;
  /** In a stacked list, the older mails of its conversation that the list has too, the newest first. */
  rest?: MailRow[];
}

export interface MailPage {
  rows: MailRow[];
  /** Where the next page starts; null after the last. */
  next: MailAfter | null;
}

export interface MailFile {
  name: string;
  /** In bytes, as sent. */
  size: number;
}

/** Where a link in a mail really goes, and the words it was given. */
export interface MailLink {
  words: string;
  url: string;
}

export interface MailMessage {
  row: MailRow;
  to: MailParty[];
  cc: MailParty[];
  files: MailFile[];
  /** Null when PM has no text for it. */
  text: string | null;
  links: MailLink[];
  /** Only the start of a very long mail is here. */
  cut: boolean;
}

/** `no_text`: why its text couldn't be fetched. */
/** The folder a mail most likely belongs in, counted from where mail like it went before. */
export interface MailGuess {
  folder: number;
  /** What the earlier mail has in common: the sender and how the subject begins, the sender or mailing
   *  list, or only the company. */
  like: "subject" | "sender" | "company";
  /** The person put such a mail there in PM before. */
  own: boolean;
}
export interface MailExpected {
  /** Null when nothing says so clearly. */
  guess: MailGuess | null;
  /** The folders of mail like it, the likeliest first. */
  likely: number[];
}
/** A mail in an inbox that was read and has a folder PM expects. */
export interface MailReady {
  id: number;
  source_id: string;
  from: MailParty;
  subject: string;
  received_at: string;
  guess: MailGuess;
}
/** One mail to one folder. `from` is the Gmail label it leaves, when one is open; else it leaves the
 *  inbox. */
export interface MailToFile {
  id: number;
  folder: number;
  from?: number;
}
/** What a press on a folder came to. */
export interface MailFiled {
  /** To take back with `undoMailFiling`; null when nothing moved. */
  press: number | null;
  moved: number[];
  /** Not in their folder any more: moved or deleted somewhere else. */
  missing: number;
  /** Why the rest stayed where it is. */
  stopped: string | null;
}
export interface OpenedMail {
  mail: MailMessage;
  /** Its whole conversation, the oldest first, with what the person sent. Left out when it is alone. */
  talk?: MailRow[];
  no_text: string | null;
}

/** A mail being written (`mail::outbox::Draft`). It is in PM only until it is sent. */
export interface MailDraft {
  id: number;
  source_id: string;
  kind: MailDraftKind;
  /** The mail it answers or hands on, while PM has it. */
  about: number | null;
  from_name: string;
  to: MailParty[];
  cc: MailParty[];
  bcc: MailParty[];
  subject: string;
  text: string;
  quote: { head: string; text: string; forwarded: boolean } | null;
  /** "unsure": it may have gone out, and only the person can find out. */
  state: "draft" | "sending" | "unsure";
  /** Why it didn't go out. */
  said: string | null;
  /** The address the answered mail came from, when the answer doesn't go there. */
  came_from: string | null;
  files: MailDraftFile[];
  /** How many files of a mail that is handed on PM hasn't fetched yet: they don't go along. */
  files_left: number;
  changed_at: string;
}
/** A file that goes along with a mail. */
export interface MailDraftFile {
  id: number;
  name: string;
  size: number;
  /** The person added it. Otherwise it came with the mail they hand on. */
  own: boolean;
}
export type MailDraftKind = "new" | "reply" | "reply_all" | "forward";

/** What the person changed in a draft. */
export interface MailDraftEdit extends Pick<
  MailDraft,
  "source_id" | "from_name" | "to" | "cc" | "bcc" | "subject" | "text"
> {
  /** Whether what is quoted stays. */
  quoted: boolean;
}

/** A mail as it would go out (`mail::outbox::Look`). */
export interface MailLookOver {
  from: MailParty;
  to: MailParty[];
  cc: MailParty[];
  bcc: MailParty[];
  /** Of an answer: who gets it that wasn't on the mail it answers. */
  added: string[];
  subject: string;
  words: string;
  files: MailDraftFile[];
  /** Sending asks for it: one changed letter makes another. */
  seal: string;
}
export type MailSendOutcome = "sent" | "sent_without_copy" | "not_sent" | "unsure";

/** One element of a mail as its sender made it (`mail::page::Element`): only what is on Rust's lists. */
export interface MailElement {
  tag: string;
  attrs?: [string, string][];
  style?: [string, string][];
  /** The number of the picture it shows. */
  picture?: number;
  inside?: MailNode[];
}
export type MailNode = string | MailElement;

/** How a mail looks (`commands::MailPage`). */
export interface MailLook {
  nodes: MailNode[];
  sheet: string;
  /** The pictures that came with it, by number, as `data:` addresses. */
  pictures: Record<string, string>;
  /** The numbers of those on the web. */
  on_the_web: number[];
  /** "ask": when the person presses it; "always": they said so for this sender; "never": it is Spam. */
  web_pictures: "ask" | "always" | "never";
}

/** One account's sync state (`contacts_sync::status::AccountStatus`): what the status line reads. */
export interface ContactsSyncStatus {
  /** The provider's word, as on the account. */
  provider: string;
  /** Lowercased. */
  account: string;
  mode: ContactsMode | null;
  /** When the last pass finished (an ISO instant). */
  last_synced_at: string | null;
  /** Google signed PM out: nothing syncs until the account is reconnected. */
  signed_out: boolean;
  /** Items in "Changes to check" for the account. */
  changes_to_check: number;
  /** Contacts the last complete full sync could not take (no room on the person, a value PM
   *  refuses), and for an Apple account the cards PM has gone on without since. Kept after a Copy
   *  once lets go of its sign-in, so a copy that left some out never reads as whole. */
  skipped: number;
  /** Lists Apple never gave, so PM went on without them (never Google's). */
  skipped_lists: number;
  /** The last pass couldn't reach Google ("Offline, last synced 09:14"). */
  offline: boolean;
  /** Waiting out a rate limit or a failure before the next try. */
  backing_off: boolean;
  /** A pass is running now. */
  syncing: boolean;
  /** The People API isn't turned on: the sentence that says where to turn it on. */
  error: string | null;
  /** Since when Sync is Paused (an ISO instant); `null` when it is On. */
  paused_since: string | null;
}

/** One question both sides answered differently (`people_google::merge::Conflict`). `field` is a
 *  name part, `"birthday"`, `"notes"`, `"starred"`, a detail kind or `"label"`; or `"contact"`, which
 *  asks nothing: PM can't read the contact it has a change for (`people::unreadable`). */
export interface ContactConflict {
  field: string;
  item_key?: string;
  attribute?: string;
  pm: unknown;
  google: unknown;
  seen_at: string;
  /** PM's change can't be written there without losing something: keeping PM's keeps it in PM. */
  unwritable?: boolean;
}

/** One thing waiting for the user (`contacts_sync::status::ChangeItem`). */
export type ContactChange =
  | {
      kind: "conflicts";
      provider: string;
      account: string;
      source_id: number;
      person_id: number;
      person_name: string;
      conflicts: ContactConflict[];
    }
  | {
      kind: "deleted";
      provider: string;
      account: string;
      source_id: number;
      person_id: number;
      person_name: string;
      /** When PM learned of it (an ISO instant). */
      deleted_at: string | null;
    }
  | {
      /** The user deleted this person in PM and ticked deleting their contact too, and the contact has
       *  changed at the provider since: nothing was deleted there. */
      kind: "delete_changed";
      provider: string;
      account: string;
      source_id: number;
      person_id: number | null;
      /** `null` once the person has been deleted for good: PM no longer knows who it was. */
      person_name: string | null;
      /** They are in Trash, where their switches wait for a restore. */
      in_trash: boolean;
      /** When PM found it changed (an ISO instant). */
      found_at: string;
      /** PM can't read what it says now, so it won't delete it: keeping it there is the one answer. */
      unreadable: boolean;
    }
  | {
      /** The user deleted this label in PM, and the iCloud list it was has changed since: nothing was
       *  deleted there. */
      kind: "list_delete_changed";
      provider: string;
      account: string;
      /** The list, as its answer names it. Not for showing. */
      list: string;
      label_name: string;
      /** When PM found it changed (an ISO instant). */
      found_at: string;
    }
  | {
      /** PM can't change this label's iCloud list without losing something of it, so what the user did
       *  to the label stays in PM. There is nothing to choose: once seen, it isn't said again. */
      kind: "list_unwritable";
      provider: string;
      account: string;
      label_id: number;
      label_name: string;
    }
  | {
      kind: "label_deleted";
      provider: string;
      account: string;
      label_id: number;
      label_name: string;
    }
  | {
      kind: "label_collides";
      provider: string;
      account: string;
      label_id: number;
      label_name: string;
      google_name: string;
      /** Whether "Merge them" is offered: the label with that name has no link on the account. */
      can_merge: boolean;
      /** The accounts where merging also deletes a list: they have one for each of the two labels. */
      also_deletes: { provider: string; account: string }[];
    };

/** What waits to be sent for an account (`commands::contacts_google::WaitingChanges`): the
 *  people with changes PM owes it, and the contacts waiting to be deleted (not people with
 *  changes). Labels renamed or deleted in PM are counted apart: they are not people or contacts. */
export interface ContactsWaitingChanges {
  changes: number;
  deletes: number;
  labels_renamed: number;
  labels_deleted: number;
  /** New lists PM would make at Apple. */
  lists_new: number;
}

/** Which question an answer is for: the entry's own `field`, `item_key` and `attribute`. */
export interface ContactConflictRef {
  field: string;
  item_key?: string;
  attribute?: string;
}

export type ContactConflictAnswer = "keep_pm" | "use_google" | "keep_both";
export type ContactDeletedAnswer = "keep_in_pm_only" | "move_to_trash" | "add_back";
export type ContactChangedDeleteAnswer = "delete_anyway" | "keep_there";
export type ContactLabelDeletedAnswer = "delete_in_pm" | "keep_in_pm_only";
export type ContactLabelCollisionAnswer = "keep_pm_name" | "merge_them";

/** An account a label is a group in, and whether PM is sending for it now. */
export interface LabelGoogleAccount {
  provider: string;
  account: string;
  sending: boolean;
}

// --- Personal Assistant: Calendar connectors (multi-provider, read-only — cards 6A/6B) ---

/** A connected calendar account (Google/Outlook) or iCal subscription — one connector source. */
export interface CalendarAccount {
  /** Stable source id: `gcal:<email>` | `outlook:<email>` | `ics:<hex>`. */
  id: string;
  /** `google` | `microsoft` | `apple` | `other`. */
  provider: string;
  email: string | null;
  label: string;
  state: "ok" | "unreachable" | "error";
  last_synced_at: string | null;
}

/** One calendar within an account/subscription — the picker + unified-view unit. */
export interface Calendar {
  /** Stable mirror id: `<source>:<remoteId>` for OAuth, the feed id for a subscription. */
  id: string;
  source_id: string;
  provider: string;
  remote_id: string | null;
  name: string;
  color: string | null;
  selected: boolean;
  is_primary: boolean;
  /** Shown on the Calendar tab but its events are kept out of the assistant (briefing, flags, chat,
   *  focus). Independent of `selected` — a quiet calendar still syncs and renders. */
  quiet: boolean;
  /** Work or personal, or null when untyped. Events inherit this; an event may override it. */
  kind: EventKind | null;
  // What editing needs to know (v57, Rust `CalendarFacts`), from Google's calendar list. Empty or
  // null for Outlook and subscriptions.
  /** owner | writer | writerWithoutPrivateAccess | reader | freeBusyReader. */
  access_role: string | null;
  /** The calendar's IANA time zone. */
  time_zone: string | null;
  /** Notifications a new event gets unless it says otherwise. */
  default_reminders: Reminder[];
  /** Conference kinds the calendar can add (`hangoutsMeet`, …). */
  conference_types: string[];
  /** The owner's address; Google sets it only for secondary calendars. */
  data_owner: string | null;
}

/** One notification: `popup` or `email`, so many minutes before the start. */
export interface Reminder {
  method: string;
  minutes: number;
}

/** How an event reads: work or personal (v45). Declared per calendar, inherited by its events. */
export type EventKind = "work" | "personal";

/** Whether PM's time zone follows this computer or stays the one chosen (settings.rs
 *  `TIME_ZONE_MODE_KEY`). */
export type TimeZoneMode = "auto" | "manual";

/** The stored time zone and its mode (settings.rs `TimeZoneSetting`). */
export interface TimeZoneSetting {
  /** The stored IANA zone, or "" when none was ever stored (the backend then reasons in UTC). */
  zone: string;
  /** `null` when no mode was ever stored: an install from before 3.214.0, read as Auto. */
  mode: TimeZoneMode | null;
}

/** What `follow_time_zone` did (settings.rs `FollowOutcome`): wrote the zone, found it already
 *  there (Auto may have been recorded), wrote nothing on Manual, or refused a zone it can't use.
 *  `previous` is the setting before. */
export type FollowOutcome =
  | { outcome: "followed" | "unchanged"; previous: TimeZoneSetting }
  | { outcome: "manual" }
  | { outcome: "refused" };

/** Why the computer's location couldn't be read (location/os_location.rs `LocationFault`). Each has
 *  its own plain sentence in Settings (spec 4.3, `LOCATION_FAULT_TEXT`): `off` (PM refused in the
 *  system), `denied` (no location service PM may use), `unavailable` (not on this system yet),
 *  `not_installed` (needs the installed PM), `timeout` (the service didn't answer), `no_fix` (it
 *  couldn't tell where the computer is), `too_coarse` (it only found the rough area). */
export type LocationFault =
  "off" | "denied" | "unavailable" | "not_installed" | "timeout" | "no_fix" | "too_coarse";

/** One location read with the position gone (location/zone.rs `LocationReading`): the distinct zone
 *  names at the fix and at the edges of its accuracy circle (the fix's own zone first), and when the
 *  system measured it. More than one name may still keep one clock (`zonesAgree` decides). */
export interface LocationReading {
  zones: string[];
  /** The fix's own time, RFC 3339 UTC. */
  at: string;
}

/** Why the webview asks for the location (location/cadence.rs `Reason`). Rust decides whether a
 *  read is due: `launch` only when nothing is remembered, `focus` when the newest reading is over 2
 *  hours old, `zone_change` always, `confirm` when the newest is 10 minutes to 3 hours old, `peek`
 *  never; none within an hour of a failed read or 2 minutes of the last attempt, and only the main
 *  window ever causes a read. */
export type LocationReason = "launch" | "focus" | "zone_change" | "confirm" | "peek";

/** What `location_zone` answers (location/cadence.rs `LocationState`). Never a position. */
export interface LocationState {
  /** The two newest usable readings, newest first. Kept across a failed attempt: freshness (2 h,
   *  3 h for the older of two) is the webview's call. */
  reads: LocationReading[];
  /** `ok` (the last attempt worked, or none yet: `checked_at` is null), `not_opted_in` (this
   *  computer hasn't opted in; `reads` is then empty), or the last attempt's fault. */
  status: "ok" | "not_opted_in" | LocationFault;
  /** When the last attempt finished, RFC 3339 UTC; null before the first. */
  checked_at: string | null;
}

/** The whole calendar surface in one read (every provider). */
export interface CalendarOverview {
  google_client_configured: boolean;
  microsoft_client_configured: boolean;
  accounts: CalendarAccount[];
  calendars: Calendar[];
  /** ISO timestamp of the last successful sync, if any. */
  last_sync: string | null;
  /** How far ahead the focus-view agenda looks (the narrow horizon), in days. */
  window_days: number;
  /** The live band's start (RFC3339), the start of last month: every sync fetches from here. Before
   *  it is history, kept whole once downloaded (`history_ready`). */
  mirror_start: string;
  /** The live band's end (RFC3339), 13 months out: the view loads the months after it as it scrolls
   *  to them (`loadCalendarMonths`). */
  mirror_end: string;
  /** Every selected Google and Outlook calendar has had its history downloaded, so a month before
   *  `mirror_start` shows everything there is. While false, the view says older events are still
   *  on their way. */
  history_ready: boolean;
  /** Whether PM may edit each account's calendars, keyed by account id (`gcal:<email>`,
   *  `outlook:<email>`, `icloudcal:<apple id>`). */
  editing: Record<string, EditingStatus>;
  /** The Google accounts whose calendars PM may make, name, colour and share (#1724), by account id. */
  managing?: string[];
  /** Google's default length for a new event, in minutes, keyed by account id like `editing`. An
   *  account missing here has none stored yet: a new event then lasts an hour. */
  default_length: Record<string, number>;
  /** Each Google account's "Automatically add Google Meet video conferences to events I create",
   *  keyed by account id like `editing` (C18b). An account missing here has none stored yet: a new
   *  event then starts with no call. */
  auto_meet: Record<string, boolean>;
  /** Whom to ask for edit access, keyed by PM's calendar id (C20b): only calendars shared with you
   *  to view only, with an owner PM can name. The backend decides; the view only offers it. */
  ask_access: Record<string, AskOwner>;
  /** Each Outlook account's categories, keyed by account id (`outlook:<email>`). One missing here has
   *  none PM could read. */
  categories?: Record<string, OutlookCategory[]>;
}

/** What PM gives somebody on a calendar (`manage::Access`): when it is busy, every event, or changing them. */
export type CalendarAccess = "busy" | "see" | "change";

/** One line of who sees a Google calendar (`manage::Shared`). */
export interface CalendarShared {
  /** Google's id of the line. */
  id: string;
  whom: "person" | "group" | "domain" | "everyone";
  /** The address, or the domain; empty for everyone. */
  who: string;
  /** Google's word for what they may do. */
  role: string;
  /** The account itself, or another owner: PM changes neither. */
  fixed: boolean;
}

/** Whom to ask for edit access to one calendar shared with you to view only (`calendar_ask`). */
export interface AskOwner {
  /** The owner's address, as Google gave it. */
  owner: string;
  /** The owner is one of the Google accounts connected to PM: the view says how to share the
   *  calendar from there, rather than opening an email to themselves. */
  connected: boolean;
}

/** What asking a calendar's owner for edit access came to (`requestCalendarAccess`). PM opens an
 *  email in the mail app and sends nothing itself. */
export type AccessAsk =
  | { outcome: "opened"; owner: string }
  | { outcome: "no_mail_app"; owner: string }
  | { outcome: "no_owner" };

/** Calendar editing for one Google, Outlook or Apple account (`calendar_editing::EditingStatus`). `paused` is
 *  the user's own "Turn off editing" in PM (the service still allows it); `needs_consent` means editing was
 *  turned on but the account's sign-in no longer carries the permission to change events. */
export type EditingStatus = "off" | "on" | "paused" | "needs_consent";

/** A subscribed iCal feed, without its secret URL (for display). `provider` tags it for grouping. */
export interface IcsFeedInfo {
  id: string;
  label: string;
  /** `apple` | `outlook` | `google` | `other`. */
  provider: string;
}

/** A subscription that shows what a linked iCloud calendar already shows. */
export interface FeedDuplicate {
  feed_id: string;
  calendar_name: string;
  apple_id: string;
}

// --- Shared detached-sync types (index-only connectors: Drive / OneDrive / local folders) ---
// The Drive, OneDrive, and local-folder connectors all run the same detached, single-flighted,
// stop-able index-only sync, so they share one report/issue/event shape (mirrors the Rust structs).
// Each connector's in-flight *snapshot* keeps its own target field (`account` vs `folder`).

/** A file a sync tried to index but couldn't (an unsupported/empty type, or a fetch/read error),
 *  surfaced in the post-sync report so the user knows exactly what was left out. */
export interface SyncIssue {
  name: string;
  reason: string;
}

/** The outcome of one index-only sync pass: indexed/updated/removed counts, the not-indexed list,
 *  and whether the user stopped it early. Shared by every index-only connector. */
export interface SyncReport {
  indexed: number;
  updated: number;
  removed: number;
  skipped: number;
  failed: number;
  /** The user pressed Stop — already-indexed files are kept; the rest were left for next time. */
  cancelled: boolean;
  /** Files attempted but not indexed (capped; see `issues_truncated`). */
  issues: SyncIssue[];
  /** True when more files couldn't be indexed than `issues` lists. */
  issues_truncated: boolean;
}

/** Streamed progress while a sync runs (mapped onto the shared IngestProgress bar). */
export type SyncEvent =
  /** A pass is starting: how many items it will work through, and which target it is for (`null` =
   *  every target). One run can emit several — each request folded in mid-run gets its own pass. */
  | { type: "counted"; total: number; target: string | null }
  | { type: "item"; processed: number; total: number; name: string }
  /** `report: null`: PM's own run changed nothing and has nothing to tell, so the report already
   *  on screen stays. */
  | { type: "finished"; report: SyncReport | null };

/** A connected Google Drive account (Connectors → Drive). Each is independent — its own token,
 *  sync cursor, and indexed items. */
export interface DriveAccount {
  id: string;
  email: string;
  label: string;
  last_synced_at: string | null;
  state: "ok" | "unreachable" | "error";
  /** How many index-only documents this account currently has. */
  indexed: number;
  /** Whether this account granted the read-only Sheets scope. `false` for accounts connected before
   *  Sheets support — their Google Sheets index by name only until the user reconnects. */
  has_sheets_scope: boolean;
}

/** The Drive connector's state for Settings. */
export interface DriveStatus {
  /** The shared BYO Google client is configured (provider-level). */
  oauth_client_configured: boolean;
  accounts: DriveAccount[];
}

/** A shared drive (Team Drive) an account can see — from `drives.list`, for the "add" picker. */
export interface SharedDrive {
  id: string;
  name: string;
}

/** A folder inside a (shared) drive — one node of the folder picker's lazy tree. */
export interface DriveFolder {
  id: string;
  name: string;
}

/** One shared drive an account opted into, and how much of it to index. */
export interface SharedSelection {
  drive_id: string;
  name: string;
  /** `null` = the entire shared drive; otherwise index only these folders (recursively). */
  folders: string[] | null;
  /** Subfolder ids to skip within the chosen `folders` (each prunes that folder + its subtree). */
  exclude?: string[];
  /** Also index files that live directly in the shared drive's root (folder-scoped mode only). */
  include_root_files?: boolean;
}

/** One item at the top of an account's "Shared with me" collection — a directly-shared file or folder
 *  offered in the picker. `is_folder` decides whether choosing it pulls in a whole subtree. */
export interface SwmRoot {
  id: string;
  name: string;
  is_folder: boolean;
  /** Who shared it with you (Drive's `sharingUser`, else the first owner). Null when Drive reports
   *  neither — it names the directly-shared root only, not items inside a shared folder. */
  shared_by: string | null;
  /** When it was shared with you (`sharedWithMeTime`), for the "Recent" order. ISO-8601. */
  shared_with_me_time: string | null;
}

/** What one account indexes: the personal My Drive plus any opted-in shared drives. Default scope is
 *  My Drive on, no shared drives — so a freshly-connected account behaves exactly as before. */
export interface DriveScope {
  my_drive: boolean;
  /** `null` = the entire My Drive (delta-cursor sync); otherwise index only these folders
   *  (recursively, re-enumerated each sync). */
  my_drive_folders: string[] | null;
  /** Subfolder ids to skip within the chosen `my_drive_folders` (each prunes that folder + subtree). */
  my_drive_exclude?: string[];
  /** Also index files loose in My Drive's root (folder-scoped mode only). */
  my_drive_include_root_files?: boolean;
  shared: SharedSelection[];
  /** Index files/folders shared directly with this account ("Shared with me"). Off by default. */
  shared_with_me?: boolean;
  /** `null`/absent = every shared-with-me root; otherwise only these picked roots (file OR folder ids). */
  shared_with_me_roots?: string[] | null;
}

/** Snapshot of an in-flight Drive sync, so the UI can resume showing progress after navigating away
 *  and back. `running` is false when nothing is syncing; `last_report` holds the most recent result
 *  (so a user returning after it finished still sees the summary). */
export interface DriveSyncState {
  running: boolean;
  processed: number;
  total: number | null;
  /** Epoch ms this run actually began, so a bar mounting mid-run counts elapsed time from the true
   *  start instead of restarting at 0:00. Null when idle. */
  started_at_ms: number | null;
  /** The account (email) being synced, or null for an all-accounts pass. */
  account: string | null;
  last_report: SyncReport | null;
  /** The targets still awaiting a sweep, and whether an all-targets sweep is owed. Both derived by
   *  the backend from its own queue, so a row that reads "Queued" survives this view unmounting —
   *  the same one-owner rule as `stopping` (#725).
   *
   *  `queued_all` is not redundant: queueing an all-targets sync CLEARS the specific ones (one sweep
   *  covers them), and PM's own schedule asks for exactly that every 15 minutes. So a named request
   *  made during a long sync is folded into an unnamed sweep, and reading `queued` alone would show
   *  nothing owed at all. */
  queued: string[];
  queued_all: boolean;
  /** True when a Stop has already been requested for the running pass. Derived by the backend from
   *  the connector's cancel flag, so the run's stop state has exactly ONE owner and a view mounting
   *  mid-stop reflects it rather than starting again from "not stopping" (#699). */
  stopping: boolean;
}

// --- Encrypted backup (Proton Drive / user cloud) — PR1 local `.pmbackup` archive + restore ---

/** Strength of a candidate passphrase, from the `score_passphrase` command (M-4). Mirrors the
 *  backend floor (`validate_passphrase_strength`) so the meter and the gate agree. Advisory — the
 *  command layer is the real check. */
export interface PassphraseScore {
  /** zxcvbn strength, 0 (weakest) .. 4 (strongest). */
  score: number;
  /** True iff it clears the create/change floor (padding AND length AND score). */
  acceptable: boolean;
  /** Non-empty but below the length floor. */
  too_short: boolean;
  /** Starts or ends with whitespace — refused at create/change (kdf.rs policy Rule 2). */
  padded: boolean;
  /** A short human warning when weak, else null. */
  warning: string | null;
  /** Actionable suggestions to strengthen it. */
  suggestions: string[];
}

/** Which stage a backup/restore is in (mirrors the Rust `BackupPhase`). */
export type BackupPhase =
  "snapshot" | "strip" | "pack" | "upload" | "download" | "restore" | "validate";

export type BackupKind = "backup" | "export" | "restore";

/** The outcome of a finished backup/restore, kept in the snapshot so the UI still shows it on return. */
export interface BackupReport {
  kind: BackupKind;
  vault_id: string | null;
  /** Where a restore materialized the vault (absolute path) — for a follow-up "switch". Null for a backup. */
  target_dir: string | null;
  /** The archive's creation timestamp (RFC3339), surfaced on restore. */
  created_at: string | null;
  /** Destinations that failed this run while at least one other succeeded (F-22), as
   *  `"<label>: <error>"` strings — for a non-blocking "backed up, but X failed" banner. Empty on a
   *  clean run and always empty for a restore.
   *
   *  Genuine UPLOAD failures only. A keep-last-N prune that could not trim used to land here too,
   *  which reported a destination whose archive uploaded perfectly as having failed. */
  failed_destinations: string[];
  /** Retention trouble on a destination whose upload SUCCEEDED — its own sentence, never under the
   *  "destination failed" headline. */
  retention_notes: RetentionNote[];
}

/** One destination's keep-last-N trouble (mirrors the Rust `RetentionNote`). */
export interface RetentionNote {
  /** `BackupDestination::kind()` — the stable machine key ({@link BackupPlace}), never the label,
   *  so the UI can match a note to that destination's live listing without string-matching a name
   *  that is allowed to be reworded. */
  kind: string;
  /** Ready-to-show sentence, already naming the destination. */
  message: string;
  /** True when this is a count fact (archives over the limit could not be trimmed) rather than a
   *  transport failure. ONLY a count fact may be auto-suppressed by a fresh listing showing the
   *  destination back under its limit — a trim that errored is not healed by the count. */
  over_limit: boolean;
}

/** What a keep-last-N trim actually managed to do at a destination.
 *
 *  `skipped` exists because Google Drive grants PM per-file write authority: it may only modify
 *  files its own OAuth client created. An archive uploaded under an earlier grant stays visible and
 *  listable while refusing every write, so a trim can legitimately succeed at nothing. `trashed: 0`
 *  on its own can't tell "nothing was over the limit" from "PM wasn't allowed to touch any of it". */
export interface RetentionOutcome {
  /** Moved to the cloud's trash — recoverable, never a hard delete. In a folder there is no trash: these
   *  are deleted for good. */
  trashed: number;
  /** Chosen for trimming, but the destination refused PM write access; in a folder, files that couldn't
   *  be deleted. */
  skipped: number;
}

/** What is the same for all of a run, on the snapshot and on every event. */
interface BackupRun {
  /** Null before the first run since PM started. */
  kind: BackupKind | null;
  /** The file (or for readable documents the folder) the person chose. Null for a backup to the cloud and
   *  for a restore. */
  dest: string | null;
  /** Stop was pressed, and the run hasn't come to where it can. */
  stopping: boolean;
}

/** Snapshot of an in-flight backup/restore, so the UI resumes progress after navigating away. */
export interface BackupState extends BackupRun {
  running: boolean;
  /** Epoch ms this run actually began, so a bar mounting mid-run counts elapsed time from the true
   *  start instead of restarting at 0:00. Null when idle. */
  started_at_ms: number | null;
  phase: BackupPhase | null;
  fraction: number;
  last_report: BackupReport | null;
  last_error: string | null;
  /** A restored vault still waiting to be switched to, so the Backup panel can re-offer the
   *  "switch to it" button after being closed and reopened (null when nothing is staged). */
  pending_restore: RestoreSummary | null;
}

/** Streamed backup/export/restore progress (mapped onto the shared IngestProgress bar in percent mode). */
export type BackupEvent = BackupRun &
  (
    | { type: "phase"; phase: BackupPhase; fraction: number }
    | { type: "finished"; report: BackupReport }
    | { type: "failed"; message: string }
  );

/** A restore's frontend-safe summary (no embedded key) — lets the UI offer "switch to it now". */
export interface RestoreSummary {
  vault_id: string;
  key_mode: string;
  markdown_encryption: string;
  app_version: string;
  created_at: string;
  target_dir: string;
  /** The mods the backup held, all `pending` here: whether a mod's files are on this computer isn't
   *  known until the vault is opened ({@link SwitchOutcome.mods} is the settled answer). */
  mods: RestoredMod[];
}

/** Where a restored mod stands (mirrors the Rust `adopt_mods::Standing`). `pending`: the store isn't
 *  open yet; `back`: it runs (the registry serves it, not merely an `active` row); `paused`: here but
 *  switched off or held by the safety list; `parked`: it can't run, and `note` says what gets it
 *  back; `installing`: an install that hadn't finished; `waiting`: on, but waiting for the user to
 *  open it the first time. */
export type RestoredModStanding =
  "pending" | "back" | "paused" | "parked" | "installing" | "waiting";

/** One mod a restore lists, with the words to show beside it. */
export interface RestoredMod {
  id: string;
  name: string;
  version: string;
  tier: "first" | "second" | "third";
  signed: boolean;
  /** `catalogue` or `file`. */
  source: string;
  standing: RestoredModStanding;
  /** What to do or what happened (spec §1.11's "Install X to get this back"), or null when the mod
   *  is simply back, or still `pending` (nothing is known before the switch). */
  note: string | null;
}

/** What `switch_to_vault` answers: the reconcile's warnings (it used to drop them) and the settled
 *  standing of each restored mod, read after the open and the same-machine recovery have run. */
export interface SwitchOutcome {
  warnings: string[];
  mods: RestoredMod[];
}

/** Whether the official `proton-drive` CLI is installed (for backing up to Proton Drive). PM
 *  does not bundle it; when `installed` is false the UI links `install_url` to install it. */
export interface ProtonCliStatus {
  installed: boolean;
  /** Resolved executable path when found, else null. */
  path: string | null;
  install_url: string;
}

/** Whether the installed CLI has an active Proton session. A clean "not signed in" is
 *  `connected: false` with no `error`; `error` is a real failure (network / CLI crash). */
export interface ProtonConnStatus {
  connected: boolean;
  /** The signed-in account email, when the CLI surfaced it. */
  account: string | null;
  error: string | null;
  /** The tool's own version ("0.6.0"), when it says one. */
  version: string | null;
}

/** What the last automatic backup didn't reach (`backup::missed`). */
export interface BackupMissedNote {
  /** When that run was, RFC3339. */
  at: string;
  missed: {
    kind: BackupPlace;
    why:
      | "tool_missing"
      | "signed_out"
      | "tool_failed"
      | "no_access"
      | "away"
      | "not_it"
      | "no_room"
      | "failed";
  }[];
}

/** A place backups go to, by `BackupDestination::kind()`. */
export type BackupPlace = "proton" | "gdrive" | "folder";

/** The folder or USB drive backups go to on this computer (`backup_folder_status`). */
export interface BackupFolderStatus {
  /** Its path, to be shown. Null when none was chosen for this vault on this computer. */
  folder: string | null;
  /** Whether it is there now: false for a drive that isn't connected. */
  here: boolean;
  /** There is a folder at that path, and it isn't the one that was chosen: another drive, or none. */
  not_it: boolean;
  /** PM couldn't read all of what it had written down, so one may have been chosen and be forgotten. */
  unread: boolean;
}

/** A browser sign-in PM is waiting on (`signin://open`, oauth_loopback.rs `SignInPage`): Google's,
 *  Microsoft's or Proton's page, offered in the window to copy into another browser or open again.
 *  The link carries the sign-in's one-time state, so it is never logged or shown whole. */
export interface SignInPage {
  /** Tells one sign-in from another: `signin://closed` carries the id that ended. */
  id: number;
  /** Whose page it is: "Google", "Microsoft" or "Proton". */
  provider: string;
  /** What it signs in for ("Google Drive backup"), so two of one provider's can be told apart. */
  label: string;
  url: string;
  /** Whether PM opened the default browser on it. When it didn't, the link is the only way in. */
  opened: boolean;
}

/** One of PM's encrypted archives already at a backup destination (Proton Drive, Google Drive, a folder),
 *  for the restore picker. All use the same archive naming, so this shape is shared. */
export interface BackupEntry {
  name: string;
  /** Cleartext size in bytes, when reported. */
  size: number | null;
}

/** What is in the backup folder (`list_folder_backups`). */
export interface FolderBackups {
  /** The newest first: this vault's, and any other that is there. */
  backups: BackupEntry[];
  /** How many of them trimming to the last few would count. Rust's to say: a name alone doesn't tell. */
  own: number;
}

/** Automatic-backup schedule: one cadence + keep-last-N retention + the keychain opt-in state,
 *  fanned out to every enabled destination. A non-`off` cadence requires `passphrase_stored`
 *  (unattended runs can't prompt); Google backups additionally require a granted `gdrive_account`. */
export interface BackupSchedule {
  frequency: "off" | "daily" | "weekly" | "monthly";
  retention_n: number;
  passphrase_stored: boolean;
  /** When the last automatic backup completed (RFC3339), or null. */
  last_backup_at: string | null;
  /** Whether scheduled runs push to Proton Drive (defaults on). */
  proton_enabled: boolean;
  /** Whether scheduled runs push to Google Drive (opt-in). */
  gdrive_enabled: boolean;
  /** The Google account (email) chosen for backup, or null if none is set up. */
  gdrive_account: string | null;
  /** Per-destination last-success stamps (F-22, RFC3339 or null) — distinct from `last_backup_at`
   *  (the shared cadence clock), these reveal a destination that has gone stale while a sibling keeps
   *  succeeding. */
  proton_last_backup_at: string | null;
  gdrive_last_backup_at: string | null;
  /** The folder backups go to on this computer, or null when none was chosen; whether scheduled runs use
   *  it; and when a backup last reached it. This computer's own, not the vault's. */
  folder: string | null;
  folder_enabled: boolean;
  folder_last_backup_at: string | null;
}

// `DriveBackupAccount` used to live here: a hand-copied second mirror of the Rust `DriveAccount`,
// which is what `backup_gdrive_status` actually serializes. It drifted, as a copy does — it never
// grew `has_sheets_scope` — and a mirror that is missing a field the backend sends is a claim about
// the wire that is simply false. `GdriveBackupStatus.accounts` now uses `DriveAccount` itself, so
// there is one mirror to keep true instead of two.

/** The Google Drive backup destination's status: which account is set up, whether it has the
 *  `drive.file` write grant yet (a re-consent is required — connector scopes are read-only),
 *  whether it's enabled, and the connected accounts to choose from on first grant. */
export interface GdriveBackupStatus {
  account: string | null;
  has_write_scope: boolean;
  enabled: boolean;
  accounts: DriveAccount[];
}

// --- Personal Assistant: Microsoft OneDrive connector (board card 4B, spec §8.1) ---
// A near-mirror of the Google Drive types above. One personal drive per account (no shared drives),
// indexed whole (delta cursor) or folder-scoped.

/** A connected Microsoft OneDrive account (Connectors → Drive). Each is independent — its own token,
 *  sync cursor, and indexed items. */
export interface OneDriveAccount {
  id: string;
  email: string;
  label: string;
  last_synced_at: string | null;
  state: "ok" | "unreachable" | "error";
  /** How many index-only documents this account currently has. */
  indexed: number;
}

/** The OneDrive connector's state for Settings. */
export interface OneDriveStatus {
  /** The BYO Microsoft client id is configured (provider-level). */
  oauth_client_configured: boolean;
  accounts: OneDriveAccount[];
}

/** A folder inside the drive — one node of the OneDrive folder picker's lazy tree. */
export interface OneDriveFolder {
  id: string;
  name: string;
}

/** What one account indexes: the whole personal OneDrive, or the chosen folders. Default scope is the
 *  whole drive — so a freshly-connected account indexes everything. */
export interface OneDriveScope {
  /** `null` = the entire OneDrive (delta-cursor sync); otherwise index only these folders
   *  (recursively, re-enumerated each sync). */
  folders: string[] | null;
  /** Subfolder ids to skip within the chosen `folders` (each prunes that folder + its subtree). */
  exclude?: string[];
}

/** Snapshot of an in-flight OneDrive sync, so the UI can resume showing progress after navigating
 *  away and back. */
export interface OneDriveSyncState {
  running: boolean;
  processed: number;
  total: number | null;
  /** Epoch ms this run actually began, so a bar mounting mid-run counts elapsed time from the true
   *  start instead of restarting at 0:00. Null when idle. */
  started_at_ms: number | null;
  account: string | null;
  last_report: SyncReport | null;
  /** The targets still awaiting a sweep, and whether an all-targets sweep is owed. Both derived by
   *  the backend from its own queue, so a row that reads "Queued" survives this view unmounting —
   *  the same one-owner rule as `stopping` (#725).
   *
   *  `queued_all` is not redundant: queueing an all-targets sync CLEARS the specific ones (one sweep
   *  covers them), and PM's own schedule asks for exactly that every 15 minutes. So a named request
   *  made during a long sync is folded into an unnamed sweep, and reading `queued` alone would show
   *  nothing owed at all. */
  queued: string[];
  queued_all: boolean;
  /** True when a Stop has already been requested for the running pass. Derived by the backend from
   *  the connector's cancel flag, so the run's stop state has exactly ONE owner and a view mounting
   *  mid-stop reflects it rather than starting again from "not stopping" (#699). */
  stopping: boolean;
}

// --- Local folders (index-only connector, board card 6) ---

/** A tracked local folder as the Connectors UI lists it (mirrors the Rust `LocalFolder`). Every file
 *  inside is index-only — a searchable pointer + summary; the bytes stay on disk and are read on
 *  demand. `present` is whether the path is a readable directory right now (an unmounted/removed root
 *  reads `false` even while `state` is still `ok`, so the row can nudge before the next sync flags it). */
export interface LocalFolder {
  /** The stable folder key (the connector source id is `local:<key>`). */
  key: string;
  /** The absolute path being tracked. */
  path: string;
  /** The folder's own name, shown as the label. */
  label: string;
  state: "ok" | "unreachable" | "error";
  last_synced_at: string | null;
  /** How many index-only documents this folder currently has. */
  indexed: number;
  /** Whether the path is a readable directory right now (false = unmounted/removed). */
  present: boolean;
  /** Root-relative subfolders excluded from indexing (empty = the whole folder is indexed). */
  exclude: string[];
  /** The key of a watched folder this one is inside, whether or not that one leaves it out. PM refuses
   *  to add such a pair now, so neither of one from before could be added again (#1212). */
  inside: string | null;
  /** Whether that folder takes this one's files in as well, so that PM has them twice. */
  twice: boolean;
  /** The key of a watched folder inside this one. */
  contains: string | null;
  /** Whether this is iCloud Drive's own folder. */
  icloud: boolean;
  /** Whether PM downloads files that are only in the cloud, to read them. Null on a folder from before
   *  PM asked: it does, as it always has. */
  download: boolean | null;
  /** The files the last sync left unread because they are only in the cloud. */
  cloud_only: { files: number; bytes: number };
}

/** iCloud Drive's folder on this computer (mirrors the Rust `ICloudDrive`): `path` is null without one. */
export interface ICloudDrive {
  system: "macos" | "windows" | "linux";
  path: string | null;
}

/** One immediate subfolder for the local folder picker: its root-relative path (what an exclude
 *  stores) and its own name (what the tree shows). */
export interface LocalSubfolder {
  rel: string;
  name: string;
}

/** Snapshot of an in-flight local-folder sync, so the UI can restore progress after navigating away.
 *  `running` is false when idle; `last_report` holds the most recent result. */
export interface LocalFolderSyncState {
  running: boolean;
  processed: number;
  total: number | null;
  /** Epoch ms this run actually began, so a bar mounting mid-run counts elapsed time from the true
   *  start instead of restarting at 0:00. Null when idle. */
  started_at_ms: number | null;
  /** The folder key being synced, or null for an all-folders pass. */
  folder: string | null;
  last_report: SyncReport | null;
  /** The targets still awaiting a sweep, and whether an all-targets sweep is owed. Both derived by
   *  the backend from its own queue, so a row that reads "Queued" survives this view unmounting —
   *  the same one-owner rule as `stopping` (#725).
   *
   *  `queued_all` is not redundant: queueing an all-targets sync CLEARS the specific ones (one sweep
   *  covers them), and PM's own schedule asks for exactly that every 15 minutes. So a named request
   *  made during a long sync is folded into an unnamed sweep, and reading `queued` alone would show
   *  nothing owed at all. */
  queued: string[];
  queued_all: boolean;
  /** True when a Stop has already been requested for the running pass. Derived by the backend from
   *  the connector's cancel flag, so the run's stop state has exactly ONE owner and a view mounting
   *  mid-stop reflects it rather than starting again from "not stopping" (#699). */
  stopping: boolean;
}

/** Progress for an optional component's install-download — photo-OCR, or the macOS Python fetch
 *  (0..1, monotonic). Rendered as a percentage — a download has no file count — tiered by Depth (bar at
 *  minimal, bar + % at standard and power). One shape for both channels (X-D6). */
export interface InstallProgressEvent {
  fraction: number;
}

/** Whether the optional photo-OCR component (rapidocr + pi-heif) is installed. */
export interface OcrStatus {
  installed: boolean;
}

/** One on-device component in the Storage manager (the venv, the photo-OCR
 *  stack and the active search model). `status` drives the action: removable now, blocked behind a
 *  dependent, required, in-use (managed elsewhere), installable (an optional component not yet
 *  downloaded — the photo-OCR stack, whose `size_bytes` is then an estimate), or stale (on disk but
 *  not working since an update: offers Install to repair it AND Remove). */
export type StorageStatus =
  "required" | "in_use" | "removable" | "blocked" | "installable" | "stale";
export interface StorageBlocker {
  label: string;
  /** The component id to scroll to (remove that one first). */
  anchor: string;
}
export interface StorageManage {
  label: string;
  /** The Settings tab to jump to (e.g. "search" for the embedder, "general" for the map toggle). */
  tab: string;
}
export interface StorageComponent {
  id: string;
  label: string;
  detail: string;
  size_bytes: number;
  /** The size is an estimate, not a real on-disk measurement (the embedder's shared cache). */
  approximate: boolean;
  /** Indented under the component above it (the image libraries under photo OCR). */
  child: boolean;
  status: StorageStatus;
  blockers: StorageBlocker[];
  manage: StorageManage | null;
  note: string | null;
}
/** One installed mod's footprint (spec §1.14), for the Storage tab's Mods section. */
export interface StorageMod {
  id: string;
  name: string;
  version: string;
  /** Real bytes of its files under `data/mods/<vault>/<store>/<id>`; 0 when it has none here. */
  folder_bytes: number;
  /** Approximate: the bytes of the values it stored in the database, not the file's growth. */
  data_bytes: number;
}
/** What PM keeps of the map on this computer, for the Storage tab's row. */
export interface StorageMap {
  /** All of it, the areas included. */
  size_bytes: number;
  /** How many areas the person downloaded, one on a drive that isn't there now included, and what they
   *  take up, in folders of the person's own too. */
  areas: number;
  area_bytes: number;
  /** What the lists of postcodes and towns take up. */
  list_bytes: number;
  streaming: boolean;
  /** Whether an installed mod draws a map. */
  drawn: boolean;
}
export interface StorageReport {
  /** The on-device components' total, the map's and the copies' included; the mods' footprint is in `mods`, not added
   *  to it. */
  total_bytes: number;
  components: StorageComponent[];
  mods: StorageMod[];
  /** Null when there is nothing to say: nothing kept or downloaded, nothing streamed, no mod that draws a
   *  map. */
  map: StorageMap | null;
  /** PM's copies of files that live in a cloud account. */
  copies_bytes: number;
}

/** What the "Map data" window shows (#1269). */
export interface MapDataInfo {
  /** Whether PM asks for the parts of the map someone looks at. Off until the person turns it on, and
   *  this computer's own. */
  streaming: boolean;
  /** What the parts PM kept take up on this computer, the most they may, and for how many days. */
  keptBytes: number;
  keptCapBytes: number;
  keptDays: number;
  /** The credit that goes with the map, as plain text. */
  credit: string;
  /** The areas the person downloaded, the newest first. */
  areas: MapAreaInfo[];
  /** The folder an area that is downloaded now goes to, and whether that is PM's own. */
  folder: string;
  folderIsOwn: boolean;
  /** PM couldn't read all of a list of areas, so files of ones it doesn't show may be in folders the person
   *  chose. */
  listUnread: boolean;
  /** Whether PM streams no nearer than a town for a page that shows people. On until the person turns it
   *  off. */
  townLevel: boolean;
  /** The lists that say where a postcode or a town is. */
  lists: PlaceListInfo[];
  /** The ones the person asked for that aren't here yet, by name: the first is being downloaded, and the
   *  others wait for it. */
  listsComing: string[];
  /** The ones that didn't come, until they are asked for again or PM closes. */
  listsMissed: PlaceListMissed[];
  /** The ones that a press on Download would get. */
  listsToGet: string[];
}

/** A list of GeoNames' on this computer. PM places an address by it, and asks nobody. */
export interface PlaceListInfo {
  /** A country by its two capitals (ISO 3166-1), "towns", or "world" once all of the countries' are here. */
  name: string;
  bytes: number;
  /** When it was downloaded, in milliseconds since 1970. */
  at: number;
}

/** A list that didn't come, and why, in PM's words. */
export interface PlaceListMissed {
  name: string;
  why: string;
}

/** West, south, east, north, in degrees. `west` is the larger where the area crosses the 180th
 *  meridian. */
export type MapAreaBounds = [west: number, south: number, east: number, north: number];

/** How near a downloaded area goes: with buildings, or as far as the streets. */
export type MapAreaZoom = 14 | 13;

/** How the last part of an area ended (Rust `areas::End`). All but `ready` leave it partly here:
 *  `limit` the site's limit for one download, `stopped` by the person, `network` no answer, `site` an
 *  answer that was no use, `disk` it couldn't be saved, `folder` all of it came and couldn't be put in the
 *  folder they chose, `closed` PM ended. */
export type MapAreaEnd =
  "ready" | "limit" | "stopped" | "network" | "site" | "disk" | "folder" | "closed";

/** What there is where an area is kept (Rust `areas::Place`): `here` its file, or all that was ever put there;
 *  `away` nothing PM can find, though something can be on a drive that isn't connected; `foreign` a file by
 *  its name that isn't PM's; `unreadable` a file PM can't read now, or a folder that doesn't answer. */
export type MapAreaPlace = "here" | "away" | "foreign" | "unreadable";

/** An area of the map the person downloaded, as PM's own window shows it. A mod is told less: never the
 *  folder. */
export interface MapAreaInfo {
  id: string;
  name: string;
  bounds: MapAreaBounds;
  maxZoom: MapAreaZoom;
  /** `waiting`: the person pressed for a part of it, and another area is being downloaded. `missing`: it was
   *  whole, and its file isn't there now, or can't be used. */
  state: "ready" | "partial" | "downloading" | "waiting" | "missing";
  /** Goes back with a delete, and with "Keep it in PM's own folder": PM does neither when it finds something
   *  else than the person was shown. */
  place: MapAreaPlace;
  bytes: number;
  /** How many of its squares are here, and how many it has. */
  squares: number;
  of: number;
  /** Null while a part is on its way, or waits. */
  end: MapAreaEnd | null;
  /** When the last part ended, or began. */
  at: string;
  /** The folder the person chose for it, or null for PM's own. */
  folder: string | null;
}

/** What downloading an area would come to, for one of the two ways to do it. */
export interface MapAreaSize {
  maxZoom: MapAreaZoom;
  squares: number;
  /** About how many bytes: a guess from measured averages. */
  bytes: number;
  /** In how many parts those come, each a press of its own. */
  parts: number;
  tooLarge: boolean;
}

/** One attendee on an event, as surfaced in the detail popup. */
export interface Attendee {
  name: string | null;
  email: string | null;
  /** accepted | declined | tentative | needsAction (provider terms). */
  response: string | null;
  optional: boolean;
  organizer: boolean;
  /** This account is the attendee (Rust `is_self`, serialised as `self`). */
  self: boolean;
}

/** A meeting's phone number, and what to type once it answers (Rust `calendar::DialIn`). Never logged. */
export interface DialIn {
  number: string;
  codes: { kind: string; value: string }[];
  /** A page with the numbers of other countries. */
  more: string | null;
}

/** A Google Calendar event label (Rust `calendar_labels::ShownLabel`): a colour, which may have a name. */
export interface EventLabel {
  name: string | null;
  color: string;
}

/** A mirrored calendar event (the agenda list + the detail popup). `start` is an ISO datetime, or a
 *  plain date for all-day events. The fields below `uid` are the richer detail the popup shows; they
 *  are populated per provider and default to empty on the assistant/focus read paths. */
export interface CalendarEvent {
  /** Only on the copy the Calendar draws: the mod the event belongs to (ownEvents.ts). */
  mod_mark?: EventModMark;
  id: string;
  calendar_id: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: string;
  end: string | null;
  all_day: boolean;
  html_link: string | null;
  /** The event's stable iCal UID — the anchor a milestone links to (card 7). */
  uid: string | null;
  // The synced mirror always sends the fields below; PM's own synthetic overlay events (milestones,
  // pinboard) omit them, so they're optional — and the detail popup, which only opens for synced
  // events, reads them null-safely.
  /** How the time reads on the owner's calendar: busy | free | tentative | oof | elsewhere. */
  show_as?: string | null;
  /** The organiser as a display string. */
  organizer?: string | null;
  attendees?: Attendee[];
  /** A video-call join link (Meet / Teams). */
  conference_url?: string | null;
  /** How to join the call by phone, when its provider says. Absent otherwise. */
  dial_in?: DialIn | null;
  recurring?: boolean;
  /** How the series repeats, in words ("Weekly on Monday"): iCal rows only, as a Google or Outlook
   *  occurrence doesn't carry its series' rule. */
  recurrence_summary?: string | null;
  status?: string | null;
  visibility?: string | null;
  created?: string | null;
  updated?: string | null;
  // What editing needs to know (v57, Google only). The etag never leaves the backend.
  /** default | birthday | fromGmail | focusTime | outOfOffice | workingLocation. */
  event_type?: string | null;
  /** The organiser is the calendar this copy appears on (Google `organizer.self`), not necessarily
   *  PM's account. Read with the calendar's `access_role`. */
  organizer_self?: boolean;
  /** Google refuses changes to its summary, description, location, start, end and recurrence. */
  locked?: boolean;
  guests_can_modify?: boolean;
  /** The repeating event this occurrence belongs to. */
  series_id?: string | null;
  /** This occurrence's place in its series (its identity once moved). */
  original_start?: string | null;
  /** Google's own colour for the event ("1"–"11"), and its label. */
  color_id?: string | null;
  event_label_id?: string | null;
  /** From the listed rows only: that label's name and colour ("#rrggbb"), when PM knows its calendar's
   *  list of them. Absent otherwise. */
  label?: EventLabel | null;
  /** The zone the start is written in (Google `start.timeZone`) and the end's (v65, Google only): an
   *  IANA name the backend could parse, else null. Not the calendar's zone. */
  start_zone?: string | null;
  end_zone?: string | null;
  /** From the unified-view list only: why nothing about the event may change, or null when something
   *  can — assuming editing is on for its account (merge `CalendarOverview.editing` for that). The
   *  editor asks Google again when it opens. */
  edit_block?: ReadOnlyReason | null;
  /** From the unified-view list only, assuming editing is on as `edit_block` does: whether it may be
   *  deleted (the backend's own rule, so the view never offers a delete the send would refuse), and
   *  whether the user may reply to it (Yes, No, Maybe), which follows the guest list, not who
   *  organises it (C14). */
  can_delete?: boolean;
  can_respond?: boolean;
  /** From the unified-view list only, as `can_delete`: whether its start and end may change, the
   *  backend's own rule, so the calendar never offers a drag the move would refuse (C16a). */
  can_retime?: boolean;
  /** From the listed rows (the unified view's and the agenda's): PM's copy kept only the first
   *  8,000 characters of the description, so the pop-up says where the rest is (C19). Absent when
   *  it kept all of it. */
  description_cut?: boolean;
  /** PM's milestone overlay events only (never sent by the backend): the milestone is reached. What
   *  `isEventPast` reads to let a met milestone recede; the check mark in its summary is display only. */
  done?: boolean;
  /** Mods' entries only (never sent by the backend): a click has nowhere to go, so no view draws the
   *  entry as something to press. */
  inert?: boolean;
}

// --- Calendar editing (#884; mirrors `calendar_write::dto`) ---

/** Why PM won't change an event, or one part of it. */
export type ReadOnlyReason =
  | "not_google"
  | "editing_off"
  | "calendar_read_only"
  | "private_event"
  /** Someone else organises it and hasn't let guests change it: its shared fields stay theirs
   *  (C14). */
  | "not_organizer"
  /** The calendar this copy is on isn't on the event's guest list: there's no reply to send (C14). */
  | "not_invited"
  /** The guest list of someone else's event stays the organiser's, even where they let guests
   *  change the rest (C14). */
  | "organizer_only_guests"
  /** A one-off in PM that has since become a repeating event in Google. */
  | "became_repeating"
  /** Focus time, out of office, a working location, or a kind of Google event PM doesn't know. */
  | "special_type"
  /** A birthday or other special date: only its name, notifications, colour and, where it was
   *  added in Google Calendar, its date may change (C20). */
  | "special_date_fields"
  /** A special date linked to a contact: Google Contacts owns its day (C20). */
  | "date_from_contacts"
  /** The calendar owner's own birthday: their Google Account owns its day (C20). */
  | "date_from_profile"
  /** Gmail added it: only its busy or free, visibility, notifications, colour and the user's reply
   *  may change (C20). */
  | "from_gmail_fields"
  | "locked"
  /** The description has formatting PM can't edit, such as a table or coloured text: it stays as
   *  Google holds it unless the user replaces it with plain text (C19). */
  | "unsupported_formatting"
  /** A Google Calendar label sets its colour, and PM doesn't change labels (C13). */
  | "label_read_only"
  /** Google holds a notification PM can't read, so the list stays as it is (C13). */
  | "reminders_unreadable"
  /** The event's video call is another service's, or a kind PM doesn't make: shown and kept
   *  (C18). */
  | "other_call"
  /** What only Google Calendar has: a colour of its own, a Meet call, moving to another calendar. */
  | "not_on_outlook"
  /** An Outlook meeting's joining details live in its description, which PM leaves alone. */
  | "meeting_text"
  /** What PM leaves alone on an iCloud event: its colour, visibility, guests, call and calendar. */
  | "not_on_icloud"
  /** The service can't be reached, and PM's own copy doesn't hold this part, or it could email somebody. */
  | "no_connection"
  /** An iCloud event with guests, whom Apple may email about a change. */
  | "guests_on_icloud";

export type ShowAs = "busy" | "free";

/** An event's notifications: the calendar's defaults, or its own list, sent whole (C13). */
export interface RemindersDraft {
  use_default: boolean;
  overrides: Reminder[];
}

/** An event's colour: its calendar's, or one of Google's eleven by id ("1" to "11") (C13). A
 *  Google Calendar label isn't PM's to set. */
export type ColourChoice =
  | { kind: "calendar" }
  | { kind: "colour"; id: string }
  /** An Outlook event's categories, by name, all of them (#1490). Never empty: none is `calendar`. */
  | { kind: "categories"; names: string[] };

/** One category of an Outlook account: a name the person gave it, and its colour (`#rrggbb`) or none. */
export interface OutlookCategory {
  name: string;
  color: string | null;
}
export type EventVisibility = "default" | "public" | "private" | "confidential";

/** When an event happens, as the editor holds it: wall-clock times in named zones, or whole days.
 *  Dates are `YYYY-MM-DD`, times `HH:MM`; `last_day` is the last day covered (inclusive). */
export type TimeDraft =
  | {
      kind: "timed";
      start_date: string;
      start_time: string;
      start_zone: string;
      end_date: string;
      end_time: string;
      end_zone: string;
    }
  | { kind: "all_day"; first_day: string; last_day: string };

/** What the user saw of an event's time when they dragged it: the mirror row's start, end and kind,
 *  exactly as the mirror holds them (a date for an all-day event, else a UTC `…Z` instant). A move
 *  changes only times, so only times decide whether a version Google changed since may still be
 *  moved. */
export interface SeenTimes {
  start: string;
  end: string | null;
  all_day: boolean;
}

/** Where a drag put an event, in this computer's wall time: dates `YYYY-MM-DD`, times `HH:MM`, and
 *  `last_day` the last day covered (inclusive), as `TimeDraft` holds them. The backend says it again
 *  in the event's own zone, so moving an event never changes which zone it is in. */
export type MoveTo =
  | { kind: "timed"; start_date: string; start_time: string; end_date: string; end_time: string }
  | { kind: "all_day"; first_day: string; last_day: string };

/** A drag of one event (C16a): the row (its id), what the user saw of its time, where it went, and
 *  this computer's zone (null when it can't tell; never a guessed UTC). Its choices are asked with
 *  the same values the move sends, which the choice token binds. */
export interface MoveRequest {
  event_id: string;
  seen: SeenTimes;
  to: MoveTo;
  device_zone: string | null;
}

/** An Undo the backend offers for a write that just landed: its token (PM's own, never an event's
 *  id) and for how many seconds (8, as a delete's). */
export interface UndoOffer {
  undo_token: string;
  undo_seconds: number;
}

/** The fields the user touched. Omitted or null means untouched; `""` clears location/description. */
export interface EventPatchDraft {
  summary?: string | null;
  location?: string | null;
  /** Plain lines, or formatting as PM's editor writes it (Google's own subset). "" clears it. */
  description?: string | null;
  /** The user chose "Replace with plain text…": a description whose formatting PM can't edit may
   *  change. Only beside the description it replaces; on its own it reopens nothing (C19). */
  replace_formatting?: boolean;
  time?: TimeDraft | null;
  show_as?: ShowAs | null;
  visibility?: EventVisibility | null;
  /** How it repeats from now on; omitted or null leaves it as it is (C11). A one-off given a rule
   *  starts repeating; for an occurrence, the rule is the whole repeating event's, never this
   *  occurrence's alone. */
  recurrence?: RepeatDraft | null;
  /** Guests the user added, took off or marked optional, as changes to Google's own list, never
   *  the list itself (C12). An empty list is no change. */
  guests?: GuestOp[] | null;
  /** What guests may do: change the event, invite others, see the guest list. */
  guests_can_modify?: boolean | null;
  guests_can_invite_others?: boolean | null;
  guests_can_see_other_guests?: boolean | null;
  /** Its notifications, the whole list or the calendar's defaults (C13). */
  reminders?: RemindersDraft | null;
  /** Its colour (C13). */
  colour?: ColourChoice | null;
  /** Add or remove its Google Meet call (C18); omitted leaves the call as it is. Never the
   *  request's id: the backend puts in its own. */
  meet?: MeetChange | null;
  /** Another calendar of the same Google account to put the event on, by PM's calendar id
   *  (C18d); omitted, or its own calendar, leaves it where it is. */
  calendar?: string | null;
}

/** Adding or removing a Google Meet call (C18). Only Meet: PM never makes another service's. */
export type MeetChange = "add" | "remove";
/** Whose video call an event has: Google Meet, another service's (a Calendar add-on), or a kind PM
 *  doesn't make (Google's old Hangouts, a bare link). */
export type CallKind = "meet" | "add_on" | "other";
/** How far Google has got with the call: a request may still be pending, or have failed. */
export type CallState = "ready" | "pending" | "failed";
/** The event's video call, as Google holds it: never its phone details or notes (C18). */
export interface CallForEdit {
  kind: CallKind;
  /** The service's name ("Google Meet", "Zoom Meeting"), "" when Google gives none. Text only. */
  name: string;
  /** The link to join by video (https), or null while there is none. */
  join: string | null;
  state: CallState;
}

/** Whether Google emails the guests about a change: Send is "all", Don't send "none" (C12).
 *  "external_only" is never offered. */
export type Notify = "all" | "none" | "external_only";

/** A reply to an invitation (C14). */
export type Rsvp = "yes" | "no" | "maybe";
/** Which occurrences of a repeating event a reply is for (never "this and following"). */
export type RsvpScope = "this" | "all";
/** The user's own reply as the editor opened it. */
export interface ReplyForEdit {
  /** Google's word: accepted | declined | tentative | needsAction. */
  response: string | null;
  /** "" for none. Everyone invited can see it. */
  note: string;
}

/** What the user wants for one guest after the save: on it, required or optional, or off it. */
export type GuestState = "absent" | "required" | "optional";

/** One guest the user added, took off or marked optional, matched by address whatever its case. */
export interface GuestOp {
  email: string;
  to: GuestState;
}

/** Who Google would email with Send, in numbers only: never the user, never a room. `people` are
 *  different guests, `emails` one per guest per event written; `complete` false: "at least".
 *  `told_cancelled`: guests on an occurrence the change cancels and on nothing else it writes, told
 *  that occurrence is cancelled, never among `updated`; none when `cancelled`. */
export interface GuestNotice {
  updated: number;
  invited: number;
  removed: number;
  told_cancelled: number;
  cancelled: boolean;
  people: number;
  emails: number;
  complete: boolean;
}

/** One guest as the editor shows it, from Google's fresh copy. `response` as Google says it
 *  (accepted, declined, tentative, needsAction); `self` is the calendar this copy is on. */
export interface GuestForEdit {
  email: string;
  name: string | null;
  response: string | null;
  optional: boolean;
  organizer: boolean;
  self: boolean;
  room: boolean;
}

/** A change to how an event repeats: a rule from the editor's set, or "Does not repeat". */
export type RepeatDraft = { kind: "rule"; rule: RepeatRule } | { kind: "once" };

/** A guest on a new event: who, and whether they're optional. */
export interface NewGuest {
  email: string;
  optional: boolean;
}

/** A new event, for creating an event: every field as the editor holds it (empty text is left out
 *  of what goes to Google). */
export interface NewEventDraft {
  summary: string;
  time: TimeDraft;
  location: string;
  /** Plain lines, or formatting as PM's editor writes it. */
  description: string;
  show_as: ShowAs;
  visibility: EventVisibility;
  /** How it repeats; null doesn't repeat. The backend starts it on the first day the rule makes
   *  (the repeat menu's words say which) and moves the end with it. */
  recurrence: RepeatRule | null;
  /** Who it invites, in the order added: each gets an invitation if the user chooses Send. */
  guests: NewGuest[];
  /** What guests may do, only where it isn't Google's own (they may invite others and see the
   *  list, not change the event): left out, Google's applies. */
  guests_can_modify?: boolean;
  guests_can_invite_others?: boolean;
  guests_can_see_other_guests?: boolean;
  /** Its own notifications (C13): null on the defaults, and Google gives it the calendar's. */
  reminders: RemindersDraft | null;
  /** One of Google's eleven colours (C13): null on the calendar's, and it has none of its own. */
  colour: ColourChoice | null;
  /** Ask Google for a new Google Meet call (C18b). The backend mints the request's id. */
  meet: boolean;
}

// --- Repeat rules (#884, C11; mirrors `calendar_recur::wire`) ---

/** A day of the week, Monday first. */
export type DayCode = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
/** Which of a month's weekdays: the first four or the last, never a fifth. */
export type NthCode = "first" | "second" | "third" | "fourth" | "last";

export type RepeatPattern =
  | { kind: "daily" }
  /** Monday first, each day once. */
  | { kind: "weekly"; days: DayCode[] }
  | { kind: "monthly_day"; day: number }
  | { kind: "monthly_weekday"; nth: NthCode; weekday: DayCode }
  /** On the first occurrence's own date. */
  | { kind: "yearly_date" }
  | { kind: "yearly_weekday"; month: number; nth: NthCode; weekday: DayCode };

/** `date` is the last day an occurrence can start on (YYYY-MM-DD, in the event's zone); `count`
 *  is 1 to 730. */
export type RepeatEnds =
  { kind: "never" } | { kind: "on_date"; date: string } | { kind: "after"; count: number };

/** A repeat rule from the editor's set. `interval`: every 1 to 99 days, weeks, months or years. */
export interface RepeatRule {
  pattern: RepeatPattern;
  interval: number;
  ends: RepeatEnds;
}

/** One ready-made rule of the repeat menu, with the repeat menu's words for it. */
export interface RepeatPreset {
  label: string;
  rule: RepeatRule;
}

/** A wall-clock time as the editor's fields hold it. */
export interface WallTime {
  date: string;
  time: string;
  zone: string;
}

/** Where a new repeating event starts, as the editor's fields hold it. `end`: where its first
 *  occurrence ends, so an end the rule moves into a skipped hour is said too. */
export type RepeatStart =
  | { kind: "timed"; date: string; time: string; zone: string; end?: WallTime | null }
  | { kind: "all_day"; date: string };

/** A rule in the repeat menu's words, and the day (YYYY-MM-DD) its first occurrence falls on;
 *  `moved` when that isn't the day asked for. Or why it can't be saved, in words. */
export type RepeatView =
  | { outcome: "ready"; summary: string; starts: string; moved: boolean }
  | { outcome: "refused"; message: string };

/** What the user saw of an event when they chose to delete it, from the row they clicked. */
export interface SeenSummary {
  summary: string;
  start: string;
  end: string | null;
  all_day: boolean;
  location: string | null;
  /** The row was someone else's ordinary event, so the user was asked to remove it and told the
   *  organiser hears, rather than asked to delete it (C14d). The delete stops if Google's copy no
   *  longer says so. */
  removal: boolean;
}

/** What may change on one event, field by field, and why the rest can't. */
export interface FieldPermissions {
  summary: boolean;
  time: boolean;
  /** How it repeats: closed with the time, and on every event someone else organises, whatever
   *  they let guests change (C14). */
  repeat: boolean;
  location: boolean;
  description: boolean;
  show_as: boolean;
  visibility: boolean;
  /** The guest list and what guests may do (C12). */
  guests: boolean;
  /** Its notifications and its colour (C13). */
  reminders: boolean;
  colour: boolean;
  /** May add or remove a Google Meet call (C18). */
  meet: boolean;
  /** May go to another calendar of the same account: the organiser's, never a locked event's
   *  (C18d). The save checks the calendar chosen. */
  calendar: boolean;
  delete: boolean;
  /** The user may reply (Yes, No, Maybe). No field of the editor's: the reply sits apart from
   *  them, and never makes a draft to save (C14). */
  respond: boolean;
  /** The time may change only to one whole day, all day (a birthday, C20): the When block shows one
   *  date. Narrows `time`; no field of its own. */
  one_day: boolean;
  reasons: ReadOnlyReason[];
}

/** One event as the editor shows it, from a fresh copy (never the mirror, which clips text). */
export interface EventForEdit {
  summary: string;
  location: string;
  /** As Google holds it, plain lines or formatted: the editor reads which (`looksLikeHtml`, C19d). */
  description: string;
  time: TimeDraft;
  /** Google's exact start and end of a timed event (RFC 3339), null for all-day: which of a repeated
   *  hour's two times an untouched half is, for the pre-save check. */
  start_at: string | null;
  end_at: string | null;
  show_as: ShowAs;
  visibility: EventVisibility;
  attachments: string[];
  html_link: string | null;
  /** Every guest on Google's list with an address, the user and the organiser included, in
   *  Google's order (C12). */
  guests: GuestForEdit[];
  /** What guests may do, Google's defaults filled in. */
  guests_can_modify: boolean;
  guests_can_invite_others: boolean;
  guests_can_see_other_guests: boolean;
  /** Google didn't send the whole guest list, so it can't change. */
  guests_omitted: boolean;
  /** The organiser's address, on the guest list or not: no guest change may touch it (the
   *  backend's `check`). */
  organizer_email: string | null;
  /** Its notifications as Google holds them; none at all reads as the calendar's defaults (C13). */
  reminders: RemindersDraft;
  /** An Outlook event's categories, by name (#1490): `color_id` then holds them as one text. */
  categories?: string[];
  /** Google's colour id and label id, null when unset. A label sets the colour Google draws. */
  color_id: string | null;
  label_id: string | null;
  /** The user's own reply, from the guest-list entry marked as the calendar this copy is on; null
   *  without one (C14). */
  reply: ReplyForEdit | null;
  /** The calendar this copy is on organises the event (Google's `organizer.self`). */
  organizer_self: boolean;
  /** Its video call as Google holds it, null for none (C18). */
  call: CallForEdit | null;
  /** The event's calendar offers Google Meet (C18). */
  meet_offered: boolean;
}

/** What opening the editor came to. `session` names it in later saves. */
export type EditLoad =
  | {
      outcome: "ready";
      session: string;
      event: EventForEdit;
      permissions: FieldPermissions;
      /** What the editor showed, in the mirror's terms, for a delete started from it. */
      seen: SeenSummary | null;
      /** Its series, when it's an occurrence of one PM could read. */
      series: SeriesInfo | null;
      /** The service can't be reached: this is PM's own copy, and a save waits until it can. */
      offline?: boolean;
    }
  | { outcome: "gone" }
  | { outcome: "reauth" }
  | { outcome: "failed"; message: string };

/** An occurrence's series, as the editor shows it. */
export interface SeriesInfo {
  /** The series' first occurrence, where "this and following" is every occurrence. */
  first: boolean;
  /** How it repeats, as Google Calendar says it ("Weekly on Monday"). */
  repeats: string;
  /** The rule as one from the repeat menu's set, or null for one PM can only show (`repeats` says
   *  it), which can only be replaced. */
  rule: RepeatRule | null;
  /** Its first occurrence's day (YYYY-MM-DD), in the zone it repeats in. */
  starts: string;
  /** The zone it repeats in; null for an all-day one, which repeats by days. */
  zone: string | null;
}

/** What the choices for a change to a repeating occurrence are asked for: an open editor's draft, or
 *  a delete of a mirrored row. */
export type ChoiceRequest =
  | { kind: "edit"; session: string; draft: EventPatchDraft }
  | { kind: "delete"; event_id: string; seen: SeenSummary }
  /** A drag of an occurrence (C16a): the same values the move sends. */
  | ({ kind: "move" } & MoveRequest);

/** What the user should know before choosing a row. Dates are `YYYY-MM-DD` in the series' zone. */
export type SeriesWarning =
  | { warning: "split_sibling" }
  /** `complete` false: PM couldn't see every changed occurrence, so "some". */
  | { warning: "exceptions_may_reset"; count: number; complete: boolean }
  | { warning: "start_moved"; from: string; to: string }
  /** `before`/`after`: the days in words ("every Sunday"), null where the rule names none. */
  | {
      warning: "repeat_day_changes";
      from: string;
      to: string;
      before: string | null;
      after: string | null;
      shift_days: number;
    }
  | { warning: "length_changes" }
  | { warning: "not_carried"; attachments: boolean; conference: boolean; label: boolean }
  | { warning: "new_identity" }
  /** It stops repeating: only the occurrence on `day` stays, as an event of its own. */
  | { warning: "becomes_one_event"; day: string }
  /** This many occurrences changed on their own fall on days a new repeat skips: their changes go. */
  | { warning: "changes_lost"; count: number }
  /** Every occurrence goes to the calendar PM calls `to` (C18e). */
  | { warning: "changes_calendar"; to: string };

/** One of "This event", "This and following" and "All events". `token` names the plan in the save;
 *  `guests`, who Google would email with Send, left out when nobody (C12). */
export type ScopeRow =
  | { row: "offered"; warnings: SeriesWarning[]; token: string; guests?: GuestNotice }
  /** "This and following" from the first occurrence: every occurrence, as "All events". */
  | { row: "as_all"; warnings: SeriesWarning[]; token: string; guests?: GuestNotice }
  | { row: "refused"; message: string }
  | { row: "conflict"; fields: string[] }
  /** A change PM couldn't finish holds this series: settle it first (as `partial_split` says,
   *  `emails` included). */
  | { row: "pending"; token: string; offers: SplitAction[]; from: string; emails?: SplitAction[] };

/** What to do about a "this and following" change PM couldn't finish. */
export type SplitAction = "remove" | "finish" | "check";

/** The three choices for one change to a repeating occurrence, each planned against Google now. */
export type SeriesChoices =
  | { outcome: "not_repeating" }
  /** `notice`: said once beside the rows, how a change PM was making when it closed came out. */
  | { outcome: "ready"; this: ScopeRow; following: ScopeRow; all: ScopeRow; notice?: string }
  | { outcome: "refused"; result: WriteOutcome };

/** Which occurrences of a repeating event a save or delete is for. */
export type SeriesScope = "this" | "following" | "all";

/** `milestone_not_offered`: a "this and
 *  following" change landed, but PM couldn't tell which repeating event Google made of the new
 *  part, so the milestones `milestone_moves` lists stay on the earlier part. `partly_applied`: Google
 *  applied a one-event save without keeping all of it (a colour it wouldn't clear beside a new
 *  title, say), so the event is as Google holds it (C13 review round 1). `kept_own_reply`: a reply
 *  to every occurrence landed, and the occurrences `left_behind` names, answered on their own
 *  before, kept their own answer (C14). `call_pending`: saved, and Google is still making the video
 *  call asked for; `call_failed`: saved, but Google didn't make it (C18). `links_left_behind`: on
 *  the other calendar it became a new event in Google, so a milestone or reminder to prepare linked
 *  to it stays with the old one (C18d). `project_link_not_carried`: a "this and following" change
 *  landed on an event in a project, or with people or a reminder of its own in PM, and its new part
 *  couldn't be given them (#1333). */
export type WriteWarning =
  | "mirror_refresh_pending"
  | "left_on_old_series"
  | "milestone_not_offered"
  | "partly_applied"
  | "kept_own_reply"
  | "call_pending"
  | "call_failed"
  | "links_left_behind"
  | "project_link_not_carried";

/** A milestone PM may move to the new part of a repeating event: its date (YYYY-MM-DD) before the
 *  change. */
export interface MilestoneOffer {
  id: number;
  label: string;
  project: string;
  date: string;
}

/** What moving milestones to a "this and following" change's new part needs. Days are YYYY-MM-DD
 *  in the user's zone; null when PM can't say. */
export interface MilestoneMoves {
  /** Where Move sends a milestone; null: PM couldn't tell (`milestone_not_offered`). */
  new_series_ical: string | null;
  /** Where Move back sends it. */
  earlier_series_ical: string;
  new_title: string;
  earlier_title: string;
  /** The new part's first occurrence. */
  first_day: string | null;
  /** The earlier part's last occurrence: a milestone left on it reads overdue from then. */
  earlier_last_day: string | null;
  /** Today, as the change landed: whether that last day has passed yet, for the words. */
  today: string;
  milestones: MilestoneOffer[];
}

/** A milestone to move between the two parts of a repeating event a "this and following" change
 *  made (C9b-2): what Move and Move back send, and the words. */
export interface MilestoneMove {
  milestoneId: number;
  label: string;
  project: string;
  /** Each part's title, as Google holds it after the change. */
  newTitle: string;
  earlierTitle: string;
  /** Where Move sends it, and the new part's first day: the date it shows until the next read
   *  (null when PM can't say: it keeps its own). */
  toIcal: string;
  toDate: string | null;
  /** Where Move back sends it, and its date before the change. */
  backIcal: string;
  backDate: string;
  /** The earlier part's last day, and today as the change landed, for the words. */
  earlierLastDay: string | null;
  today: string;
  /** The new part wasn't in PM's calendar yet when the change landed. */
  pending: boolean;
}

/** How a create ended, and the new event's permanent ID once its service answered with one. Mirrors
 *  `Created` in src-tauri/src/commands/calendar_edit.rs. */
export type CreatedEvent = WriteOutcome & { made?: string };

/** What a save came to. `saved` and `no_change` are the successes. */
export type WriteOutcome =
  /** `left_behind`: the days (YYYY-MM-DD) of occurrences changed on their own that a series delete
   *  couldn't cancel, so they may still show (`left_on_old_series`), or that kept their own answer
   *  to a reply for every occurrence (`kept_own_reply`). `milestone_moves`: a "this and following" change that
   *  landed, with milestones linked to the earlier part dated from its first day on, but not one on
   *  an occurrence it left there (C9b-2). */
  | {
      outcome: "saved";
      warnings: WriteWarning[];
      left_behind?: string[];
      milestone_moves?: MilestoneMoves;
      /** Undo for a few seconds: a move or an editor's save of a one-off, or of one occurrence,
       *  that Google answered and that changed only the core fields, notifications or colour
       *  (C16a, C16d). Left out otherwise. */
      undo?: UndoOffer;
      /** PM's id of the calendar the event is on now, when the save put it on another one (C18d):
       *  from what Google holds, never from what the editor chose. Left out otherwise. */
      calendar?: string;
    }
  | { outcome: "no_change" }
  /** Something must be chosen first; nothing was sent. `scope`: which occurrences (none was named,
   *  or the plan changed since the user chose). `guests`: whether Google emails these guests, which
   *  has no default (C12); `again`: an answer came, given for other numbers. */
  | { outcome: "needs_choice"; scope: boolean; guests?: GuestNotice; again?: boolean }
  /** Google answered success and kept what was there; `split`: the new part a "this and
   *  following" change made was removed too. */
  | { outcome: "ignored_by_google"; split: boolean }
  /** A "this and following" change PM couldn't finish: Google may hold part of it. `offers` is what
   *  Google's state allows now; `from` is the day the change starts (YYYY-MM-DD). `note`: a settle
   *  that didn't end it says why, while PM still holds it (so its buttons stay). `emails`: the
   *  offers that would email guests, since the change went with Send (C12); left out when none. */
  | {
      outcome: "partial_split";
      token: string;
      offers: SplitAction[];
      from: string;
      note?: string;
      emails?: SplitAction[];
    }
  /** The new part of a change PM couldn't finish was removed: the event is as it was. */
  | { outcome: "split_removed" }
  | { outcome: "conflict"; fields: string[] }
  | { outcome: "gone" }
  | { outcome: "read_only"; reason: ReadOnlyReason }
  | { outcome: "busy" }
  | { outcome: "reauth" }
  /** The answer never arrived and PM couldn't look afterwards: it may or may not have happened. */
  | { outcome: "unconfirmed" }
  /** A new event whose answer never arrived: creating it again with `retry_token` looks for it
   *  first and sends it again, under the same id, only if Google still doesn't show it, so a
   *  second copy is very unlikely. PM's own token, never the event's id. */
  | { outcome: "ambiguous"; retry_token: string }
  /** The service can't be reached: PM keeps the change and sends it later (#1723). `id` names it among
   *  {@link WaitingChange}s. */
  | { outcome: "kept"; id: string }
  | { outcome: "failed"; message: string }
  /** The other changes in a save landed and the calendar change didn't, for `message` (C18d): the
   *  editor reads Google's copy again before anything more is sent. Only a save answers it.
   *  `warnings`: what those changes have to say beside "saved" (a call Google didn't make, say), as
   *  a save's are; left out when nothing. */
  | { outcome: "not_moved"; message: string; warnings?: WriteWarning[] }
  /** A calendar change that landed unseen, found on `calendar` by a Save holding more than Google's
   *  copy there (review round 1 of PR 1): the session has ended, the event's row is `row_id` now, and
   *  what the user changed since is still theirs to save. Only a save answers it. */
  | {
      outcome: "moved_earlier";
      row_id: string;
      calendar: string;
      warnings?: WriteWarning[];
    };

/** A field of an event that both the person and the service changed. */
export type ClashField =
  | "summary"
  | "location"
  | "description"
  | "time"
  | "show_as"
  | "visibility"
  | "colour"
  | "reminders";

/** What each side made of it. A time is `{ start, end, all_day }`, as the calendar holds it; anything else
 *  is the field's own value, null for none. */
export interface Clash {
  field: ClashField;
  mine: unknown;
  theirs: unknown;
}

/** Why a change that waits asks the person, or, for one that waits, what for when that isn't the
 *  connection. */
export type WaitingWhy =
  "old" | "restored" | "changed" | "gone" | "guests" | "not_allowed" | "refused" | "signed_out";

/** A calendar change made without a connection, until the service has it (#1723). */
export interface WaitingChange {
  id: string;
  /** The version an answer is for. */
  rev: number;
  /** The calendar row it is about: for a new event PM's own, until the service has it. */
  event_id: string;
  calendar_id: string;
  kind: "new" | "edit" | "delete";
  /** The event as it is with the change; for a delete, as it was. */
  title: string;
  start: string;
  end: string | null;
  all_day: boolean;
  /** A new event that repeats, which shows only its first time until it is sent. */
  repeats: boolean;
  made_at: string;
  state: "waiting" | "asks";
  why: WaitingWhy | null;
  /** The service's words, or PM's, for why it wasn't taken. */
  message: string | null;
  clashes: Clash[];
}

/** What the person says to one. `fields`: whose version of each field stays, theirs unless named. */
export type WaitingAnswer =
  | { say: "send" }
  | { say: "take_back" }
  | { say: "fields"; mine: ClashField[] }
  | { say: "again" }
  | { say: "notify"; notify: Notify };

/** A delete still waiting out its Undo window, for a webview that reloaded. */
export interface HeldDeleteInfo {
  undo_token: string;
  event_id: string;
  summary: string;
  seconds_left: number;
  /** The rows a series delete hides while it waits (PM's own row ids). */
  hidden?: string[];
  /** It takes someone else's event off the user's calendar (C14d), so the notice says "Removing". */
  removal?: boolean;
}

/** What asking to delete came to: held for its Undo window (`undo_token` cancels it), or refused.
 *  A series delete names the rows it hides (`hidden`). */
export type DeleteStart =
  | { outcome: "held"; undo_token: string; undo_seconds: number; hidden?: string[] }
  | { outcome: "refused"; result: WriteOutcome };

/** The `calendar://delete-settled` event: how a held delete ended at Google. */
export interface DeleteSettled {
  undo_token: string;
  event_id: string;
  result: WriteOutcome;
}

/** The `calendar://write-outcome` event: a calendar whose mirror a save or delete just changed. */
export interface CalendarWriteLanded {
  calendar_id: string;
}

/** The `calendar://synced` event: calendars whose events a sync or a change check just wrote. None
 *  when no event was, but an account's state or a calendar's Quiet changed: read them again too. */
export interface CalendarSynced {
  calendar_ids: string[];
}

/** One event of a calendar file, as the list shows it. */
export interface CalendarFileEvent {
  title: string;
  start: string;
  all_day: boolean;
  /** How it repeats, in words. */
  repeats: string | null;
  /** How many of its dates were changed or taken out on their own. */
  changed: number;
}

/** What is in a calendar file (.ics) the user picked. */
export interface CalendarFile {
  token: string;
  name: string;
  /** The first of them, by when they start. */
  events: CalendarFileEvent[];
  total: number;
  left_out: { title: string; why: "time" | "repeat" | "cancelled" | "from_then_on" }[];
  left_out_total: number;
  /** How many have guests, who aren't brought along. */
  with_guests: number;
  /** How many name a time zone PM doesn't know. */
  unknown_zones: number;
  /** The file ends in the middle, or has more than PM reads. */
  cut_short: boolean;
}

/** What came of bringing a calendar file in, all its runs into one calendar together. */
export interface FileBroughtIn {
  added: number;
  there: number;
  not_added: { title: string; why: string }[];
  not_added_total: number;
  /** Still to do: it was stopped, or stopped by itself (`problem`). */
  waiting: number;
  problem: string | null;
}

/** What a change check of the Google calendars did (`check_google_calendars`). */
export interface CalendarCheck {
  /** Google calendars asked about. */
  checked: number;
  /** Calendars fetched again because something in them changed. */
  fetched: string[];
}

/** A focus-agenda row: a mirrored event plus whether it has already ended. The focus agenda widens
 *  the strict "not yet ended" gate to also list events that finished earlier today (in the user's
 *  zone); `ended` (`end < now`) is true for exactly those, so the view can show them de-emphasised
 *  until the user's local midnight. Every other consumer keeps the strict gate and never sees them. */
export interface AgendaEvent extends CalendarEvent {
  ended: boolean;
  /** The user declined it on every copy that has their own guest entry: struck through, as Google
   *  draws it (#884, C14b). Said here because the agenda's rows carry no guest list. */
  declined: boolean;
}

/** One row of a project page's meetings (#1333). Mirrors `ProjectMeeting` in
 *  src-tauri/src/event_projects.rs. */
export interface ProjectMeeting extends AgendaEvent {
  repeats: boolean;
}

/** What a project's page shows of the calendar. `upcoming`: linked to it and not over, a series once
 *  at its next date. `suggested`: coming soon, nothing said of them, their titles naming it. */
export interface ProjectMeetings {
  upcoming: ProjectMeeting[];
  suggested: ProjectMeeting[];
}

/** Which rule made a flight leg (`calendar_flights.rs`): `gmail`, an event Gmail made whose title
 *  has the English word "flight"; `gmail_zones`, an event Gmail made whose two zones keep different
 *  clocks, whatever its title says (other languages, trains); `keyword`, an event the user typed
 *  with the word and two clock-different zones. */
export type FlightLegKind = "gmail" | "gmail_zones" | "keyword";

/** One flight (or train) the calendar says the user takes, from `from_zone` at `depart` to `to_zone`
 *  at `arrive` (UTC, `YYYY-MM-DDTHH:MM:SSZ`). Both zones are IANA names the backend parsed; they may be
 *  the same for a `gmail` leg. `id` is the mirror row's id, stable across syncs (the key "Not on this
 *  flight" keeps). Always on the user's own main calendar, timed, 20 minutes to 24 hours, not
 *  cancelled, not declined. */
export interface FlightLeg {
  id: string;
  from_zone: string;
  to_zone: string;
  depart: string;
  arrive: string;
  kind: FlightLegKind;
}

/** The travel check's flight evidence about now (`flight_evidence`): the legs touching
 *  `[now - 3 days, now + 2 days)`, soonest first (the same flight on two calendars comes once), and
 *  whether one of the user's own events titled "flight" started in the last 48 hours (the hint,
 *  which names no zone). */
export interface FlightEvidence {
  legs: FlightLeg[];
  hint: boolean;
}

/** Which project an event belongs to, for its panel (#1333). Kept in PM only. Mirrors `EventProject` in
 *  src-tauri/src/event_projects.rs. */
export interface EventProject {
  /** Its calendar gives it a permanent ID. Without one it can't be linked, and the rest is empty. */
  linkable: boolean;
  repeats: boolean;
  project: string | null;
  /** The answer (a project, or none) is for this occurrence alone, not every time it repeats. */
  only_this: boolean;
  /** The user said it belongs to no project, so PM doesn't guess. */
  dismissed: boolean;
  /** The project its title names, when nothing was said and PM may guess. */
  suggestion: string | null;
  /** The projects to choose from: no inbox, no archived one but the one it's in. */
  projects: string[];
  /** The milestone that uses this event, whatever was said of its project. */
  milestone: EventMilestone | null;
}

/** The milestone linked to an event, as the event's details name it. */
export interface EventMilestone {
  project_name: string;
  label: string;
}

/** Which occurrences a choice of project is for; on an event that doesn't repeat they mean the same. */
export type EventProjectReach = "every" | "only_this";

/** Someone a task is for, or about (#1506): beside the task, never in `Task`, which a mod's frame gets.
 *  Mirrors `TaskPerson` in src-tauri/src/people/on_tasks.rs. */
export interface TaskPerson {
  id: number;
  uid: string;
  name: string;
}

/** Someone the user put on an event, in PM alone. Mirrors `EventPerson` in src-tauri/src/people/on_events.rs. */
export interface EventPerson {
  id: number;
  uid: string;
  name: string;
  /** The first name alone, for a title that calls them by it. */
  given: string;
  /** On this occurrence alone, not every time it repeats. */
  only_this: boolean;
}

/** What PM keeps beside an event, for its details. Mirrors `EventKept` there. */
export interface EventKept {
  /** False when its calendar gives it no permanent ID, so nothing can be kept. */
  linkable: boolean;
  repeats: boolean;
  people: EventPerson[];
  /** PM's own reminder: so many days before (0: on the day), or none. */
  remind: { days: number; only_this: boolean } | null;
}

/** A PM reminder that is due. Mirrors `DueReminder` there. */
export interface DueEventReminder {
  event_id: string;
  title: string;
  start: string;
  all_day: boolean;
  /** Days until it starts; 0 is today. */
  days_left: number;
  people: EventPerson[];
}

/** Somebody in People, as a reminder names them. Mirrors `Who` in src-tauri/src/adds_up.rs. */
export interface AddsUpWho {
  uid: string;
  name: string;
}

/** One fact of a reminder that puts several together. Days are counted from today; an `href` is PM's own
 *  address of the thing (`lib/targets`). Mirrors `Fact` there. */
export type AddsUpFact =
  | {
      kind: "letter";
      who: AddsUpWho;
      waits: "you" | "them";
      subject: string;
      on: string;
      days: number;
      href: string;
    }
  | {
      kind: "due";
      title: string;
      project: string | null;
      on: string;
      days: number;
      begun: boolean;
      href: string;
    }
  | { kind: "open"; title: string; href: string }
  | {
      kind: "meeting";
      who: AddsUpWho;
      title: string;
      on: string;
      start: string;
      all_day: boolean;
      days: number;
      href: string;
    }
  | { kind: "more"; count: number }
  | { kind: "booked"; minutes: number };

/** Mirrors `Reminder` there. */
export interface AddsUp {
  key: string;
  facts: AddsUpFact[];
  /** Tomorrow is too late to do something about it. */
  pressing: boolean;
}

/** A project's next linked meeting. Mirrors `NextMeeting` in src-tauri/src/projects.rs. */
export interface NextMeeting {
  summary: string;
  start: string;
  /** Today or tomorrow, by the user's days (or under way): the backend says, so the page never
   *  counts days itself. */
  soon: boolean;
}

/** The upcoming event a project with no milestones takes for its deadline (shown on its focus
 *  card). */
export interface CalendarMatch {
  summary: string;
  start: string;
}

/** The daily briefing shown on the focus view (Step 7, spec §4 P1). `stale` is true
 *  when it's empty or older than the freshness window, so the focus view can kick off
 *  a background refresh. */
export interface DailyBriefing {
  briefing: string;
  updated_at: string | null;
  stale: boolean;
  /** The assistant's plan for today, which shows instead of `briefing`. */
  plan?: DayPlan | null;
  /** Why there is no plan for today where there should be one. */
  note?: string | null;
  /** How far the plan is, while one is being made. */
  planning?: Planning | null;
  /** The assistant is on, so the Focus box can do more than ask. */
  assistant?: boolean;
}

/** Where the making of the day's plan is (`Planning` in src-tauri/src/commands/assistant_report.rs). */
export interface Planning {
  step: "reading" | "project" | "writing";
  /** Which project the first look is at, from 1, and of how many. Both 0 where it reads none. */
  number: number;
  of: number;
  project: string | null;
  /** When this step began. */
  since: string;
  /** What the model took over the last plan. */
  usual_seconds: number | null;
}

/** A structured proactive flag (board card 9): a decision the briefing and chat render, anchored on a
 *  stable milestone id (`anchor_kind: "milestone"`) or calendar iCal UID (`"calendar"`). Resolving a
 *  flag filters it out of the rendered set rather than editing prose — the sentence is volatile, the
 *  flag underneath is stable. Mirrors `Flag` in src-tauri/src/flags.rs (`r#type` serialises as `type`). */
export interface Flag {
  id: number;
  anchor_kind: string;
  anchor: string;
  type: string;
  /** How far ahead of the anchored time the flag fires; null = the type's default. */
  threshold: string | null;
  /** "active" | "resolved". */
  state: string;
  /** Which path closed it — "detection" | "assertion"; null while active. */
  source: string | null;
  confidence: number;
  /** A deliberate user vouch — true iff closed by assertion. */
  user_confirmed: boolean;
  /** `documents.source_id` of the satisfying artifact (rename-survives identity), if any. */
  artifact_ptr: string | null;
  /** The artifact's open URL — display-only (moves on rename). */
  artifact_url: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  /** Which occurrence of a calendar event this flag is about: a series occurrence's place in the
   *  series when it says so (Google's originalStartTime, an iCal override's RECURRENCE-ID; moving it
   *  doesn't change it), else its start; null for a milestone or a pre-v33 flag. */
  instance_at: string | null;
}

/** Where the polymorphic focus box routes one line the user typed (board card 9, decisions 6–7): a
 *  background classifier places it, then the frontend acts (resolve/prefer, on the user's confirm — both
 *  are writes), answers under the box or asks where to look (answer/choose, with the assistant on, #1446),
 *  or navigates (ask/edit). Mirrors `FocusRoute` in src-tauri/src/flags.rs, tagged by `kind`. */
export type FocusRoute =
  | { kind: "resolve"; flag_id: number; label: string }
  | { kind: "prefer"; draft: DraftPreference }
  | { kind: "ask"; text: string }
  | { kind: "answer"; text: string }
  /** `world`: it is about something outside PM. Otherwise PM couldn't place it. `web`: what a chat can do with
   *  it. "no": nothing by itself, for want of a key. "line": search for exactly the line. "goes_on": go on in
   *  the chat that looked up the last one. */
  | { kind: "choose"; text: string; world: boolean; web: "no" | "line" | "goes_on" }
  /** The person lets PM decide when to search, so a chat looks this up at once. */
  | { kind: "look_up"; text: string }
  /** It needs the web and something of theirs: PM shows the words first. */
  | { kind: "both"; text: string }
  | { kind: "edit"; project: string | null }
  /** About PM itself. `idea`: something the person wants of it. */
  | { kind: "about_pm"; text: string; idea: boolean }
  /** Something is to be added, moved, ticked off or deleted. `flag`: the reminder it is about, where PM knows. */
  | { kind: "change"; text: string; flag: number | null }
  /** A mail to somebody PM knows: the Mail tab opens a draft, and the assistant helps to write it. */
  | { kind: "mail"; text: string }
  | { kind: "unclear" };

/** One question typed in the Focus box and the assistant's answer. Mirrors `Exchange` in
 *  src-tauri/src/assistant/focus.rs. */
export interface FocusExchange {
  id: number;
  asked_at: string;
  question: string;
  /** Markdown, with PM's own links in it. */
  answer: string;
  model: string | null;
  /** Answered on a server of the person's own. */
  local: boolean;
  /** The next line may go on from it. */
  open: boolean;
  /** What an answer about PM itself offers besides its words; null for any other answer. */
  about_pm: PmOffer | null;
  /** Where the answer came from, when a chat looked it up on the web. */
  web: FromWeb | null;
  /** It was told from the person's health figures, so it doesn't go on in a chat. */
  health: boolean;
  /** The web pages it cites, while PM still has their addresses. Not in the reply to a question, only in
   *  `FocusTalk`. */
  pages?: WebCitation[];
  /** PM's line about what it searched for, as long. */
  searched?: string | null;
}

/** Mirrors `FromWeb` in src-tauri/src/assistant/lookup.rs. */
export interface FromWeb {
  chat: number;
  message: number;
  /** The assistant put it together with what PM knows. */
  both: boolean;
  /** The words the assistant wrote and the person sent. */
  words: string | null;
}

/** A line a chat is looking up on the web, or one that failed. Mirrors `LookingUp` in
 *  src-tauri/src/commands/assistant_lookup.rs. */
export interface FocusLookup {
  id: number;
  question: string;
  words: string | null;
  chat: number;
  /** Why there is no answer; null while it runs. */
  failed: string | null;
}

/** Mirrors `Offer` in src-tauri/src/assistant/about_pm.rs. */
export interface PmOffer {
  /** A prompt to copy, for somebody who makes PM. */
  prompt: string | null;
  /** It is something PM doesn't have, which somebody could make. */
  wish: boolean;
  a_mod: boolean;
  looked_online: boolean;
}

/** Mirrors `Talk` in src-tauri/src/commands/assistant_focus.rs. */
export interface FocusTalk {
  /** The newest first. */
  exchanges: FocusExchange[];
  /** The question that is being answered now, asked in any window. */
  running: string | null;
  /** The oldest first. */
  lookups: FocusLookup[];
}

/** Machine-readable cause of a setup failure, so the UI can show a tailored
 *  troubleshooting guide. Mirrors `SidecarErrorKind` in src-tauri/src/sidecar.rs. */
export type SidecarErrorKind =
  | "python_too_old"
  | "python_missing"
  | "python_download_failed"
  | "pip_failed"
  | "requirements_missing"
  | "packaging_bug"
  | "unknown";

/** Lifecycle of the Python document engine (sidecar). */
export type SidecarStatus =
  | { state: "not_installed" }
  | { state: "installing" }
  | { state: "ready" }
  | { state: "error"; message: string; kind: SidecarErrorKind };

/** Whether the untrusted-file worker is OS-confined (issue #286), for the Dev tab's Sandbox panel.
 *  Reflects the last spawn this session; sandboxing fails open, so `unconfined` is a normal (logged)
 *  state, not an error. Mirrors `SandboxReport` in src-tauri/src/sidecar.rs. */
export type SandboxReport =
  | { state: "unsupported" }
  | { state: "not_spawned" }
  | {
      state: "confined";
      mechanism: string;
      staging_dir: string;
      granted_dirs: string[];
      layers: string[];
    }
  | { state: "degraded"; layers: string[]; code: string; detail: string }
  | { state: "unconfined"; code: string; detail: string };

/** The worker's answer to the dev-only network-block self-test (issue #286): whether the OS refused a
 *  direct outbound socket AND out-of-process DNS resolution (the macOS mDNSResponder exfil path), each
 *  with a human detail, plus the socket errno. Mirrors `NetSelftest` in commands_dev.rs.
 *
 *  The DNS fields are `snake_case` because that is what actually arrives: Tauri auto-maps casing for
 *  command ARGUMENTS, never for the fields of a returned struct, and `NetSelftest` carries no serde
 *  `rename_all`. Declaring them `dnsBlocked`/`dnsDetail` (as this did until 3.81.3) type-checked fine
 *  and read `undefined` at runtime, so the panel reported "DNS: not blocked" on every platform whatever
 *  the worker found — a security readout that could only ever fail one way. */
export interface NetSelftest {
  blocked: boolean;
  detail: string;
  errno: number | null;
  dns_blocked: boolean;
  dns_detail: string;
}

/** A snapshot of the rebuild currently running (if any) — mirrors `IngestJobState`. The rebuild
 *  runs detached from whichever view started it, so a view mounting later reads this to restore
 *  progress it never saw, then follows `ingest://progress` live. */
export interface IngestJobState {
  running: boolean;
  processed: number;
  total: number | null;
  /** Epoch ms this run actually began, so a bar mounting mid-run counts elapsed time from the true
   *  start instead of restarting at 0:00. Null when idle. */
  started_at_ms: number | null;
  /** The current setup message (engine install / model download); null once counting starts. */
  prep: string | null;
  /** The last finished rebuild's counts, so returning after it completed still shows the result. */
  last_report: IngestReport | null;
  /** The tail of the Activity list (capped backend-side), so returning to the tab restores the rows
   *  instead of showing an empty card until the next file finishes. */
  recent: IngestItem[];
  /** True when older rows have been dropped from `recent`. */
  recent_truncated: boolean;
}

/** One Activity row carried in the rebuild snapshot; mirrors `IngestItem`. Same shape the view
 *  builds from live events, so a restored row and a live one are indistinguishable. */
export interface IngestItem {
  name: string;
  status: "working" | "done" | "skipped" | "failed";
  detail: string | null;
}

/** What one automatic chat-identity repair pass did; mirrors `chat::ChatIdentityHeal`. */
export interface ChatIdentityHeal {
  scanned: number;
  restamped: number;
  rows_restored: number;
  reindex_queued: number;
  relinked: number;
  /** Chat files moved out of the vault root into `chats/` (#281). */
  relocated: number;
  unrepaired: string[];
}

/** The chat-identity integrity readout; mirrors `commands::ChatIdentityReport`. `stored` is the last
 *  automatic pass (vault open, or the Rebuild precondition); `live` is a fresh scan taken on request. */
export interface ChatIdentityReport {
  total_sessions: number;
  intact: number;
  stored: ChatIdentityHeal | null;
  live: ChatIdentityHeal;
}

/** The counts a finished rebuild reports; mirrors `IngestReport`. */
export interface IngestReport {
  ingested: number;
  skipped: number;
  failed: number;
  /** Entries the walk could not read — a folder that would not open, an entry whose stat was
   *  refused. In none of the other three counters, because these were never seen at all. */
  unreadable: number;
}

/** Result of a plaintext vault export; `null` from the command means the user cancelled the picker. */
export interface PlaintextExportOutcome {
  count: number;
  dest: string;
}

export type IngestEvent =
  | { type: "preparing"; message: string }
  | { type: "counted"; total: number }
  | { type: "started"; path: string; name: string }
  | { type: "skipped"; path: string; reason: string }
  /** `warning` is set when the file landed but something about it is not what the user would
   *  assume — today only a photo whose text recognition was requested and did not run. It replaces
   *  the plain chunk count on that file's Activity row. */
  | { type: "done"; document: Document; warning: string | null }
  | { type: "failed"; path: string; error: string }
  /** `unreadable` counts entries the enumeration could not read (a locked folder, a refused stat),
   *  which are absent from `counted.total` and from all three other counters — so a run with a
   *  non-zero value here is NOT the clean import the rest of the numbers describe. */
  | {
      type: "finished";
      ingested: number;
      skipped: number;
      failed: number;
      unreadable: number;
    };

// --- Developer mode (issue #78): read-only inspection surfaces ---
// Mirrors the structs in src-tauri/src/commands_dev.rs. Every value is already redacted by the
// backend, so these are exactly what the Dev tab may display.

/** The vault's stored retrieval-config stamp (index-time config); mirrors `RetrievalConfig`. */
export interface RetrievalStamp {
  version: number;
  chunk_target_tokens: number;
  chunk_overlap_tokens: number;
  prepend_headings: boolean;
  boundary_strategy: string;
  splitter_version: number;
  embedder_id: string;
  dimension: number;
  index_params: string;
  /** How passages are cut into words for the keyword search (F-33). */
  fts_segmentation: string;
}

/** Index-time + runtime facts for the Dev tab's System panel. */
export interface DevSystemInfo {
  /** The store's `PRAGMA user_version` (the applied migration level). */
  migration_version: number;
  embedder_id: string;
  embedder_label: string;
  /** The live physical vector width of `chunk_vec`. */
  vector_dim: number;
  reranking_enabled: boolean;
  retrieval_stamp: RetrievalStamp | null;
}

/** Counts over one stretch of mirrored Google events, for the travel check's Step 0 probe. */
export interface DevFlightProbeCounts {
  google_rows: number;
  /** Rows with at least one zone. None at all usually means no full sync has run since PM began
   *  keeping zones, not that Google sends none. */
  google_with_a_zone: number;
  /** Rows Gmail made, and of those: with both zones; with two zones keeping different clocks; whose
   *  title says "flight"; with both the word and two zones. */
  gmail: number;
  gmail_both_zones: number;
  gmail_zones_differ: number;
  gmail_flight_word: number;
  gmail_flight_word_both_zones: number;
  /** Other Google rows whose title says "flight", and of those with two clock-different zones. */
  other_flight_word: number;
  other_flight_word_zones_differ: number;
  /** How many rows each rule accepts, counted on its own (one row can meet two). */
  rule_gmail: number;
  rule_gmail_zones: number;
  rule_keyword: number;
}

/** One leg as the probe shows it: no id and no title. */
export interface DevFlightProbeLeg {
  kind: FlightLegKind;
  from_zone: string;
  to_zone: string;
  depart: string;
  arrive: string;
}

/** The travel check's Step 0 probe (`dev_flight_probe`): counts only. */
export interface DevFlightProbe {
  /** `past` counts `[from, now)`, `upcoming` counts `[now, to)` (365 days each way). */
  from: string;
  now: string;
  to: string;
  /** Where the live band starts: rows from here on are re-read at every full sync, so their zones
   *  are current. Older rows keep none until Google changes them, so `past` can undercount and
   *  `past_live` (the part of `past` from `live_from` on) is the one to trust. */
  live_from: string;
  /** When PM last finished a full sync, or null if never. */
  last_sync: string | null;
  past: DevFlightProbeCounts;
  past_live: DevFlightProbeCounts;
  upcoming: DevFlightProbeCounts;
  /** The legs from 30 days back to 30 days ahead, soonest first. */
  legs: DevFlightProbeLeg[];
}

/** One row of the counts dashboard. */
export interface DevTableCount {
  table: string;
  rows: number;
}

/** A redacted page of one inspected table: projected column names + rendered cell strings. */
export interface DevTablePage {
  table: string;
  columns: string[];
  rows: string[][];
  total: number;
  limit: number;
  offset: number;
}

/** One ranked candidate from a "Retrieval explain" run, with every per-stage score (issue #81).
 *  `preview` is the chunk's body text truncated to a char cap — never the full body. */
export interface DevRetrievalRow {
  final_rank: number;
  chunk_id: number;
  document_id: number;
  title: string;
  heading: string | null;
  preview: string;
  /** 0-based rank in the vector KNN branch + the raw `vec0` distance; null if keyword-only. */
  vector_rank: number | null;
  vector_distance: number | null;
  /** 0-based rank in the keyword/FTS branch; null if vector-only. */
  keyword_rank: number | null;
  fused_score: number;
  /** A `@tag` pin lifted this chunk: it was fused a second time through the pinned sub-branches,
   *  which is why its fused score outruns what its two branch ranks alone would give. */
  pinned: boolean;
  /** Found by the search for this question together with the one before it; its ranks and scores are
   *  that search's. */
  with_before: boolean;
  decay_factor: number;
  decayed_score: number;
  reranker_score: number | null;
}

/** Result of a "Retrieval explain" run: the ranked rows + the engine context to read them by. */
export interface DevRetrievalExplain {
  embedder_id: string;
  embedder_label: string;
  reranking_enabled: boolean;
  /** Whether the reranker actually ran and reordered (vs. left the fused order). */
  reranked: boolean;
  rrf_k: number;
  half_life_days: number;
  k: number;
  rows: DevRetrievalRow[];
}

// --- Local AI: Workbench (#296) + the user-configured local endpoint (#297) -------------------
// Return DTOs are snake_case (Tauri only camelCases invoke ARG names). Mirrors of the Rust structs
// in hardware.rs / fit.rs / local_ai.rs / openai_compat.rs.

/** How well a curated model fits this machine (fit.rs Verdict, snake_case wire form). */
export type LocalFitVerdict =
  "comfortable" | "tight" | "halved_context" | "stay_on_cloud" | "unknown";

/** The sizing verdict for one model on this machine (fit.rs FitResult). `quant` is a GGUF label like
 *  "Q4_K_M". `kv` is the cache precision this config was sized at: "f16" (the conservative default) or
 *  "q8_0" when the cache was compressed to keep a larger context or quant. `notes` carries the
 *  situational caveats (GPU-vs-RAM speed, halved context, thin headroom). */
export interface LocalFitResult {
  verdict: LocalFitVerdict;
  quant: string | null;
  context: number | null;
  kv: "f16" | "q8_0";
  est_memory_gb: number | null;
  est_tokens_per_sec: number | null;
  /** Where `est_tokens_per_sec` comes from, which decides how much it can be trusted and how the UI
   *  words it (fit.rs SpeedBasis). null exactly when there is no speed figure. */
  speed_basis: LocalSpeedBasis | null;
  /** Set only when the figure was corrected by a speed measurement on this computer (#1305). */
  speed_correction?: LocalAppliedCorrection;
  notes: string[];
}

/** What a measured speed did to PM's estimate (fit.rs AppliedCorrection). `own`: a build of this very
 *  model was measured, rather than another model. */
export interface LocalAppliedCorrection {
  factor: number;
  own: boolean;
}

/** What a speed estimate was worked out from (fit.rs SpeedBasis).
 *  - `gpu_published`: resident on a discrete card PM recognised — an estimate from the card's
 *    published memory speed, scaled by PM's own tests;
 *  - `gpu_typical`: resident on a discrete card PM did not recognise, at a typical 400 GB/s, scaled
 *    the same way;
 *  - `shared`: resident in memory shared with the processor — shown only when a measurement on this
 *    computer corrected it, because PM doesn't estimate this by itself yet;
 *  - `system`: runs from system RAM, at a typical 40 GB/s. */
export type LocalSpeedBasis = "gpu_published" | "gpu_typical" | "shared" | "system";

/** This machine's hardware scan (hardware.rs Hardware). A null field = "couldn't read it", never 0. */
export interface LocalHardware {
  platform: string;
  total_ram_gb: number;
  available_ram_gb: number;
  cpu_brand: string | null;
  cpu_cores: number | null;
  cpu_threads: number | null;
  disk_free_gb: number | null;
  gpu_name: string | null;
  gpu_vendor: string | null;
  vram_gb: number | null;
  /** "nvidia-smi" | "dxgi" | "adapter_ram" | "apple_unified" | "amd_sysfs" | "drm_i915" | "drm_xe" —
   *  how VRAM was read. */
  vram_source: string | null;
  /** The GPU's peak memory bandwidth (GB/s) when its model is recognised, else null (the speed
   *  estimate then uses a flat default). It never changes what fits, but on a discrete card the
   *  speed estimate built from it decides the pick through the chat floor, and whether the faster
   *  card-resident option is offered. */
  gpu_bandwidth_gbps: number | null;
  unified_memory: boolean;
  is_wsl: boolean;
  notes: string[];
}

/** The relationship between a model's highest-quality (system-RAM) config and a faster GPU-resident
 *  config (fit.rs GpuFit, `#[serde(tag = "kind")]`). `single` = one config is the whole story;
 *  `split` = a distinct faster config that fits VRAM (`fit`); `no_gpu_resident` = a GPU exists but
 *  nothing fits it (still usable in system RAM). */
export type LocalGpuFit =
  { kind: "single" } | { kind: "split"; fit: LocalFitResult } | { kind: "no_gpu_resident" };

/** What a curated model's weights are licensed under (local_catalog.rs EntryLicence).
 *
 *  `open` is the field with behaviour attached: false means bespoke publisher terms rather than an
 *  open-source licence (Gemma 2/3, Llama 3.x, the largest Qwen 2.5), and the UI shows `summary` and
 *  asks before a download. Disclosure, not enforcement — PM fetches no weights itself. */
export interface LocalModelLicence {
  id: string;
  name: string;
  url: string;
  open: boolean;
  summary: string;
}

/** One curated model scored against this machine (local_ai.rs Recommendation). */
/** One rung's Ollama download, resolved from the quant that rung was measured at (local_ai.rs). */
export interface LocalPullTarget {
  /** `hf.co/<repo>:<QUANT>`, or null when Ollama cannot fetch this quant. */
  tag: string | null;
  /** Why `tag` is null: a split GGUF, which Ollama's registry route refuses by design. */
  sharded: boolean;
  /** This rung is the SAME file as the highest-quality one, run with different settings. */
  same_file: boolean;
}

export interface LocalRecommendation {
  repo: string;
  display_name: string;
  architecture: string;
  role_hint: string | null;
  /** Which of the languages PM speaks beside English (`de`, `hi`, `zh`) its publisher says it was made
   *  for. Empty: English only, or no other named. */
  languages: string[];
  /** The month its publisher brought it out, `2026-08`. */
  released: string;
  /** The name of the model in PM's list that replaces it, or null. */
  replaced_by: string | null;
  /** That newer model runs on this computer, so this one waits behind "Show older models". */
  older: boolean;
  parameters_b: number;
  active_parameters_b: number;
  context_length: number;
  multimodal: boolean;
  reasoning: boolean | null;
  /** The Ollama pull target for the quant `fit` chose (`hf.co/<repo>:<QUANT>`), or null when there
   *  is none to offer — a sharded GGUF, or a quant whose registry manifest didn't match the bytes
   *  the catalogue measured. Null means "checked, not offerable": render no button, and say why. */
  ollama_pull: string | null;
  /** The second rung's download (local_ai.rs `PullTarget`). `null` means the card shows only ONE
   *  config — not that the second one can't be fetched, which is `{ tag: null, ... }`. */
  gpu_pull: LocalPullTarget | null;
  /** The fitted quant ships as split GGUF shards, which Ollama's registry route refuses — the one
   *  reason a model PM would otherwise offer has no Download button. */
  sharded_quant: boolean;
  /** What the weights are licensed under — labels every row, and gates the download on restricted
   *  terms. */
  licence: LocalModelLicence;
  /** The highest-quality config that fits system RAM (unchanged from before the two-budget split). */
  fit: LocalFitResult;
  /** Whether a faster GPU-resident config is worth showing beside `fit` (#457). */
  gpu: LocalGpuFit;
}

/** A model the configured endpoint already serves (local_ai.rs InstalledModel). `matched_repo` links
 *  it back to a curated entry when PM recognises it. */
export interface LocalInstalledModel {
  id: string;
  matched_repo: string | null;
  fit: LocalFitResult;
  /** The fit is for the user's own file at the window the server proved it serves, not the
   *  catalogue's figure for the model (local_ai.rs InstalledModel.measured). */
  measured: boolean;
  /** PM can show this model runs at least partly from system memory rather than the dedicated
   *  graphics card (local_ai.rs InstalledModel.spills_gpu): the server holds some, but less than
   *  all, of it on the card — which a model that would fit alone does too when another program holds
   *  the card — or, not known to be loaded, PM's figures for the user's own file at the served
   *  context are over the card's whole memory even on a compressed cache. Only for a server on this
   *  computer; false on unified memory, without a card, and whenever PM can't show it. The only
   *  ground for saying so; `fit.speed_basis` is sized f16 first and runs high by design. */
  spills_gpu: boolean;
  /** The server loaded it with nothing on the card: it isn't using the graphics card at all (a
   *  container started without it, an unsupported card, a CPU-only build), so every model it runs is
   *  in system memory and switching models won't help (local_ai.rs InstalledModel.card_unused). */
  card_unused: boolean;
  /** PM's estimate for it on the graphics card, one decimal, when PM can show it fits the card but
   *  is too slow for chat there; null otherwise, including when PM can't tell which build it is
   *  (local_ai.rs InstalledModel.under_chat_floor_tps). Most often a heavier build of the pick's
   *  own model, which `passed_over` never names because it isn't larger. */
  under_chat_floor_tps: number | null;
  /** Set only when a speed measurement on this computer corrected that figure. */
  under_chat_floor_correction?: LocalAppliedCorrection;
}

/** Which runner a model found on disk belongs to (local_disk.rs DiskSource). */
export type LocalDiskSource = "ollama" | "hugging_face" | "lm_studio" | "folder";

/** A model downloaded to this machine that no endpoint is currently serving (local_ai.rs
 *  OnDiskModel, #449). Scored on its REAL on-disk size, not the catalog's figure for that quant. */
export interface LocalOnDiskModel {
  name: string;
  source: LocalDiskSource;
  path: string;
  /** Weights only, in GB — the same base the catalog's per-quant size uses. */
  size_gb: number;
  /** The vision projector that loads with it, measured on disk; 0 when there is none. */
  sidecar_gb: number;
  /** null when PM couldn't tell which quantization the file is — the fit is then `unknown`. */
  quant: string | null;
  /** 1, or the shard count for a split GGUF. */
  shards: number;
  matched_repo: string | null;
  fit: LocalFitResult;
}

/** One model the local server currently has loaded (local_ai.rs ResidentEntry). */
export interface LocalResidentEntry {
  model: string;
  /** Total bytes the server placed for it, in GB. */
  size_gb: number;
  /** The share the server calls GPU-resident, in GB. A FLOOR — it excludes the runtime's own context
   *  and compute buffers, measured 1.25 GB low on a real load. Never render it as "your card is
   *  holding this much". */
  size_vram_gb: number;
  /** PM caused this load, so PM may release it. A model started from a terminal is never PM's. */
  pm_loaded: boolean;
}

/** What the graphics card is holding, and what PM may do about it (local_ai.rs GpuResidency). */
export interface LocalGpuResidency {
  /** null when PM could not ask — no endpoint, unreachable, or a server with no such route. That is
   *  a different fact from `[]`, a server answering that it holds nothing. */
  resident: LocalResidentEntry[] | null;
  vram_gb: number | null;
  /** Connected external displays PM can attribute to a dedicated card. Linux only — no other OS will
   *  say which chip drives an output. Reported, never acted on. */
  dgpu_displays: string[];
  /** "server" | "on-exit" | "idle". */
  policy: string;
  idle_minutes: number;
  /** This endpoint has no unload route PM drives, so the two active policies can't do anything here.
   *  PM unloads only through Ollama's own API (/api/ps and a zero keep_alive). LM Studio can eject a
   *  model itself (in the app, `lms unload`, or its REST API since 0.4.0), but PM doesn't drive it; a
   *  llama-server started with a model holds it until it stops. */
  no_unload_route: boolean;
}

/** The stored release policy (local_ai.rs ReleaseSettings). */
export interface LocalReleaseSettings {
  policy: string;
  idle_minutes: number;
  /** "On battery, hand the memory back" (#432), in whole minutes. 0 = off. */
  battery_idle_minutes: number;
}

/** How two models bound to the two roles behave sharing one server (fit.rs CoResidencyFit).
 *
 *  The question is not whether the machine will FAIL — Ollama queues and evicts rather than failing.
 *  It is whether both stay loaded, or the server swaps between them at a few seconds a switch. */
export interface LocalCoResidency {
  /** Against system RAM: "fits" | "too_close" | "exceeds" | "unknown". */
  ram: string;
  /** Against dedicated video memory; null when memory is unified or there is no discrete card. */
  vram: string | null;
  /** The two footprints summed, in GB; null when either could not be sized. */
  combined_gb: number | null;
  ram_budget_gb: number;
  vram_budget_gb: number | null;
}

/** A model root PM can prove is there but is not allowed to read (local_disk.rs BlockedRoot) — a
 *  packaged Linux Ollama's store, or a folder pointed at someone else's home. */
export interface LocalBlockedRoot {
  source: LocalDiskSource;
  path: string;
}

/** The Workbench payload: the hardware scan + the fit-scored catalog + installed models + models
 *  found on disk (local_ai.rs Recommendations). */
export interface LocalRecommendations {
  hardware: LocalHardware;
  reserve_gb: number;
  gpu_reserve_gb: number;
  /** The speed PM's pick must reach on a discrete graphics card to count as quick enough for chat
   *  (better_fit.rs ChatSpeed). The backend owns the figure; copy prints it, never a literal. */
  chat_speed: LocalChatSpeed;
  catalog_version: number;
  catalog_generated_at: string;
  endpoint_configured: boolean;
  cadence: string;
  rescan_due: boolean;
  curated: LocalRecommendation[];
  installed: LocalInstalledModel[];
  /** Downloaded but not currently served (#449), de-duplicated against `installed`. */
  on_disk: LocalOnDiskModel[];
  /** Which runners' model folders exist on this machine AND could be read — so "Ollama is here with
   *  nothing downloaded" can be said differently from "Ollama isn't installed". */
  disk_sources_present: LocalDiskSource[];
  /** Roots that are there and unreadable. Separate from `disk_sources_present` because it supports a
   *  different sentence: PM names the cause instead of reporting an absence it never observed. */
  disk_blocked: LocalBlockedRoot[];
  /** How many models the endpoint answered with; null when nothing answered (not configured,
   *  unreachable, or refused). `0` — a running server with nothing pulled — is a different state. */
  endpoint_inventory: number | null;
  /** The two role models weighed against this machine together; null when only one model is in play
   *  (a role on cloud, a role unbound, or the same model on both). */
  co_residency: LocalCoResidency | null;
  /** How many models the crawl found on disk BEFORE the already-served ones were removed. Separates
   *  "no model folder here" from "a folder, with nothing downloaded in it". */
  disk_found: number;
  /** The crawl hit its bound, so `on_disk` is a prefix rather than everything on disk. */
  disk_truncated: boolean;
  /** The extra folder the crawl includes, when one is set. */
  scan_dir: string | null;
  /** Licence ids the user has already read and accepted, so a second Gemma does not re-ask. */
  terms_accepted: string[];
  /** PM's pick for this computer (better_fit.rs Pick). Optional on this side so a payload without it
   *  — an older backend — renders the no-pick path rather than crashing. It writes nothing and never
   *  reorders `curated`. */
  pick?: LocalPick;
  /** The free RAM every verdict in this payload was scored against, read live for this call.
   *  `hardware.available_ram_gb` is the cached scan's figure, which can be minutes old. */
  live_available_ram_gb: number;
  /** Without the speed measurements, `pick` would be another model or another build. Left out when it
   *  would not. */
  pick_changed_by_measurement?: boolean;
  /** The speeds measured with the button (#1305), newest first, each with what it does to the figures
   *  above. */
  speed_measurements: LocalSpeedMeasurement[];
}

/** What a kept measurement does to PM's figures now, or the first reason it does nothing
 *  (local_bench/corrections.rs Standing). */
export type LocalSpeedStanding =
  | "corrects"
  | "agrees"
  | "replaced"
  | "other_computer"
  | "other_card"
  | "spilled"
  | "card_unused"
  | "graphics_unused"
  | "place_unknown"
  | "not_on_mains"
  | "varied"
  | "miscounted"
  | "build_unknown"
  | "size_differs"
  | "no_estimate"
  | "far_off";

/** Where a model was while it was timed (local_bench.rs Residency): wholly on the graphics (all but a
 *  sliver), partly in system memory, on none of this computer's separate card, on none of its shared
 *  graphics, in system memory with no card to be on, or the server didn't say. */
export type LocalSpeedResidency =
  "resident" | "spilled" | "card_unused" | "graphics_unused" | "system" | "unknown";

/** One finished speed measurement (local_bench.rs SpeedRow). Every number is already rounded, and
 *  everything that takes a decision was decided in Rust. */
export interface LocalSpeedMeasurement {
  /** RFC 3339, UTC. */
  measured_at: string;
  /** The catalogue's name and the quant, or the served id for a model PM doesn't list. */
  name: string;
  /** It was taken on this computer: settings travel in a backup and a shared vault. False when PM
   *  can't tell. */
  this_computer: boolean;
  /** The graphics card in it then is the one in this computer now. */
  same_card: boolean;
  gpu_name: string | null;
  /** The median of `runs`, in tokens a second. */
  tps: number;
  runs: number[];
  /** PM's own estimate for this build where it ran, before any correction; null when PM made none. */
  estimate_tps: number | null;
  shared_memory: boolean;
  /** How far apart the runs were, and whether that is far enough to say so. */
  spread_pct: number;
  varied: boolean;
  residency: LocalSpeedResidency;
  /** How much of a `spilled` model ran from system memory; null for any other. */
  off_card_pct: number | null;
  /** Whether it is quick enough for chat; null unless it says something about the separate card that is
   *  in this computer now. */
  quick_enough: boolean | null;
  thinking: boolean;
  /** PM couldn't tell what the computer was running on, at one reading or more. */
  power_unknown: boolean;
  /** PM knows which build this is, so a missing estimate is missing for another reason. */
  build_known: boolean;
  /** What it does to PM's figures now. */
  standing: LocalSpeedStanding;
  /** What PM's figure for its build is corrected to, one decimal, and the factor that is against PM's
   *  estimate; null when the measurement doesn't count. */
  applied_tps: number | null;
  factor: number | null;
  /** The catalogue entry it was matched to. */
  repo: string | null;
  /** A mixture of experts, which corrects its own model only. */
  moe: boolean;
  /** The newest measurement of its build, taken with another version of this than the computer has
   *  now; null when nothing is known to have changed. */
  changed_since: "driver" | "server" | null;
  /** What Copy results puts on the clipboard. */
  copy_text: string;
}

/** What a running speed measurement is doing (local_measure.rs Phase): waiting for PM's other work,
 *  loading the model, resting before run `run`, or timing it. */
export type LocalMeasurePhase = "waiting" | "loading" | "resting" | "running";

/** How a speed measurement ended (local_measure.rs Ending). Only `done` has a result, and that is in
 *  `speed_measurements`. */
export type LocalMeasureEnding =
  | "done"
  | "chat"
  | "unplugged"
  | "cancelled"
  | "server_changed"
  | "switched_off"
  | "released"
  | "wait_timeout"
  | "server_failed"
  | "too_short"
  | "not_saved";

/** The running (or last-finished) speed measurement, owned by the backend so it survives the tab
 *  unmounting (local_measure.rs MeasureSnapshot). */
export interface LocalMeasure {
  /** The model, as the page names it. */
  name: string;
  running: boolean;
  phase: LocalMeasurePhase;
  /** The run it is on, or resting before; 0 until the first. */
  run: number;
  runs: number;
  /** Chat's own model was loaded and isn't the one being measured, so it may have to load again. */
  chat_may_reload: boolean;
  /** Unix milliseconds. */
  started_at_ms: number;
  /** Null while it runs. */
  ending: LocalMeasureEnding | null;
  /** Why the server couldn't run the model at all, in PM's words; null for any other ending. */
  detail: string | null;
}

/** What PM's pick was judged against (better_fit.rs PickBasis): a discrete graphics card, memory
 *  shared between processor and graphics, or system RAM. */
export type LocalPickBasis = "gpu" | "shared" | "system";

/** How the pick's config relates to the highest-quality one that fits free memory at the pick's
 *  context (better_fit.rs Rung): the same ("quality"), a smaller quant stepped down to stay on the
 *  graphics card ("gpu"), a build stepped down to be quick enough for chat on the graphics card
 *  ("chat"), or one stepped down to be quick enough for background work from shared or system memory
 *  ("speed"). */
export type LocalPickRung = "quality" | "gpu" | "chat" | "speed";

/** Why PM is not picking a model (better_fit.rs NoPick). */
export type LocalNoPick = "nothing_on_gpu" | "too_slow_for_chat" | "too_slow" | "too_little_memory";

/** A larger model that also fits the graphics card, passed over because PM expects it to reply under
 *  the chat floor there (better_fit.rs PassedOver). Only on the gpu basis. */
export interface LocalPassedOver {
  repo: string;
  display_name: string;
  quant: string;
  /** One decimal; print with toFixed(0), as speedShort does. */
  est_tokens_per_sec: number;
  /** Set only when a speed measurement on this computer corrected that figure. */
  speed_correction?: LocalAppliedCorrection;
  /** The user's own copy of it; null when PM's list is the only source. */
  have: LocalOwnedRef | null;
}

/** The chat floor (better_fit.rs ChatSpeed): `floor_tps` = `reply_tokens` / `reply_secs` — an
 *  answer of a few paragraphs (`reply_tokens`) streamed in `reply_secs`. */
export interface LocalChatSpeed {
  floor_tps: number;
  reply_tokens: number;
  reply_secs: number;
}

/** A model the user already has, named beside a catalogue pick that is at least 15% larger, or as
 *  the larger model PM passed over for speed (better_fit.rs OwnedRef). */
export interface LocalOwnedRef {
  id: string;
  display_name: string;
  served: boolean;
}

/** PM's pick for this computer (better_fit.rs Pick, `#[serde(tag = "kind")]`). */
export type LocalPick =
  | {
      kind: "catalogue";
      repo: string;
      display_name: string;
      rung: LocalPickRung;
      /** The Ollama tag for the picked rung (`hf.co/<repo>:<QUANT>`). */
      tag: string;
      fit: LocalFitResult;
      /** Weights plus any vision projector, in GB — what Ollama pulls. */
      download_gb: number;
      basis: LocalPickBasis;
      also_have: LocalOwnedRef | null;
      passed_over: LocalPassedOver | null;
    }
  | {
      kind: "owned";
      id: string;
      repo: string;
      display_name: string;
      /** The endpoint serves it now; otherwise it is on disk. */
      served: boolean;
      /** Which runner's folder it is in; null for a served model. */
      source: LocalDiskSource | null;
      /** The file on disk; null for a served model. */
      path: string | null;
      shards: number;
      /** The figures are for the file the user has, not the version PM would pick. */
      measured: boolean;
      fit: LocalFitResult;
      basis: LocalPickBasis;
      passed_over: LocalPassedOver | null;
    }
  | {
      kind: "nothing";
      reason: LocalNoPick;
      basis: LocalPickBasis;
      /** `nothing_on_gpu` only: some model would run from system memory instead. */
      system_fallback: boolean;
    };

/** A local model that would fit this machine better than the one in use (better_fit.rs Suggestion,
 *  #437). Passive information — a flag, never a gate. */
export interface LocalBetterFit {
  repo: string;
  display_name: string;
  /** The model it improves on, so the copy can name both. */
  replaces: string;
  /** Already on this machine (#449), so the suggestion is "use it", not "download it". */
  already_downloaded: boolean;
  /** Without the speed measurements, PM would suggest another model or none. Left out when it
   *  wouldn't. */
  changed_by_measurement?: boolean;
}

/** How often PM re-checks whether a better-fitting model has appeared (local_catalog.rs
 *  RescanCadence). `manual` turns the notice off. */
export type LocalRescanCadence = "on-catalog-update" | "weekly" | "monthly" | "manual";

/** An auto-detected local server (local_ai.rs DetectedEndpoint). */
export interface DetectedEndpoint {
  url: string;
  label: string;
  models: string[];
}

/** The pre-save posture + reachability check for a candidate endpoint (local_ai.rs EndpointCheck).
 *  `message` carries the warning/refusal copy to render. */
export interface EndpointCheck {
  reachable: boolean;
  normalized_url: string;
  /** Everything the server serves, verbatim — including embedders. This is the reachability
   *  readout ("Reachable · N model(s)"); shrinking it would misreport the endpoint. */
  models: string[];
  /** `models` minus the embedding/reranking models: the ones that can actually answer a chat
   *  turn. Anything that BINDS a model to a role picks from here, never from `models[0]`. */
  assignable: string[];
  /** "loopback" | "private" | "public". */
  posture: string;
  /** "ok" | "warn_unencrypted" | "refused_public_cleartext". */
  scheme_verdict: string;
  exposed_on_network: boolean;
  message: string | null;
}

/** The saved local-endpoint config (local_ai.rs LocalLlmConfig). Routing is
 *  "cloud" | "local" | "local-then-cloud"; the token value never leaves Rust (`has_token` only). */
/** One model the endpoint serves, with whether it can answer a chat turn (local_ai.rs
 *  ServedModel). The flag travels with the id rather than the id being filtered out, so the role
 *  pickers can show an embedder disabled-with-a-reason instead of silently omitting it. */
export interface LocalServedModel {
  id: string;
  embedding: boolean;
  /** Ollama hands it on to its cloud, so it doesn't run on the server itself. */
  cloud: boolean;
}

export interface LocalLlmConfig {
  base_url: string | null;
  chat_model: string | null;
  background_model: string | null;
  /** The model the assistant uses once it has a list of its own. */
  assistant_model?: string | null;
  chat_routing: string;
  background_routing: string;
  assistant_routing?: string;
  has_token: boolean;
  /** The saved server is not this computer, by the backend's test, which the model lists use too
   *  (`local_is_elsewhere_url`). Every place that names the server or its row words it from this.
   *  False with no address saved. */
  server_elsewhere: boolean;
}

/** The Local AI switch (D7, local_ai_switch.rs `LocalAiSwitch`). */
export interface LocalAiSwitch {
  on: boolean;
  /** Chat is routed to a local model while the switch is off, so nothing answers it until a model
   *  is picked. Always false while on. */
  chat_needs_model: boolean;
  background_needs_model: boolean;
  /** Only ever true for an assistant with a list of its own. */
  assistant_needs_model?: boolean;
  /** A server address or token is still saved, so "Forget server and token" has something to do. */
  server_saved: boolean;
}

/** Whether an AI provider is available, for the keyless-onboarding gate (#295, settings.rs
 *  `AiProviderStatus`). Any one dismisses the first-run wizard; see `lib/aiGate.ts`. */
export interface AiProviderStatus {
  /** Whether CHAT has a cloud key (its provider's). The first-run gate asks this one. */
  has_cloud_key: boolean;
  /** Whether BACKGROUND has one. Background work gates on this: a restore can leave Chat keyed and
   *  Background on a provider with no key on this device. */
  background_has_cloud_key: boolean;
  /** Whether CHAT has a model on this computer. The first-run gate asks this one. */
  local_configured: boolean;
  /** Whether BACKGROUND has one. Background work gates on this. */
  background_local_configured: boolean;
  onboarding_done: boolean;
  /** A first set-up that was left on the way: PM goes on with it. */
  setup_left?: SetupLeft | null;
}

/** Where a first set-up was left, with the answers nothing else holds yet (settings.rs `SetupLeft`). */
export interface SetupLeft {
  level: string;
  step: string;
  places: { cloud: boolean; local: boolean; later: boolean };
  /** What the models' lists were last set up for. */
  placed: string;
  /** Setup switched Local AI on itself. */
  local_ai_here: boolean;
  /** Folders chosen and not added yet. */
  folders: string[];
  /** How files are kept is written, so the search language isn't asked again. */
  vault_written: boolean;
}

/** The machine's power source as last read, before PM settles on it (power.rs PowerSource). */
export type PowerSourceName = "ac" | "battery" | "unknown";
/** What PM acts on, after the level and time guards (power.rs PowerState). "mains" also covers a
 *  machine PM can't read and a reading PM has stopped trusting. */
export type PowerState = "mains" | "battery" | "battery_low";
/** Which roles the On battery policy may move (power.rs PowerScope). "both" is chat and background
 *  work; the assistant is always named, as it reads all of PM. */
export type PowerScope =
  | "chat"
  | "background"
  | "both"
  | "assistant"
  | "chat+assistant"
  | "background+assistant"
  | "both+assistant";
/** What the policy is doing to one role right now (llm_gateway.rs PowerRoute). */
export type PowerRoute = "unchanged" | "needs_consent" | "kept_local" | "cloud";
/** Why the policy can never move a role, in the order the copy prefers (llm_gateway.rs
 *  PowerBlocked). */
export type PowerBlocked =
  | "cloud_routing"
  | "no_local_model"
  | "no_key"
  | "key_unreadable"
  | "local_only"
  | "paused"
  | "limit_reached";

/** One role's half of the On battery answer (local_ai.rs PowerRoleView). */
export interface PowerRoleView {
  route: PowerRoute;
  /** null = the policy can move this role. */
  blocked: PowerBlocked | null;
  /** The role's bound local model — parked, not gone, while `route` is "cloud". null for a role
   *  that goes to the cloud anyway. */
  local_model: string | null;
  /** Where this role's requests really go right now, from its preference, the endpoint, the model
   *  and the key together (llm_gateway.rs EffectiveRoute). Every route sentence is worded from this,
   *  never guessed from the preference alone. */
  effective: EffectiveRoute;
  /** Whether this role's cloud key can be read (llm_gateway.rs KeyPresence): the key of
   *  `cloud_provider`. */
  cloud_key: KeyPresence;
  /** The cloud provider this role's cloud leg goes to, so copy can name it. */
  cloud_provider: CloudProviderId;
  /** On whose terms that provider's route is, when it has tiers (Gemini); `blocked` means the role
   *  is paused. null for OpenRouter and OpenAI. */
  route_terms?: RouteTerms | null;
}

/** Where a role's requests really go (llm_gateway.rs EffectiveRoute). `cloud_then_local` is a list
 *  that asks the cloud first and has this computer behind it; `cloud_for_power` is a
 *  "Local, fall back to cloud" role the On battery policy has moved; `nothing` is a role with no key
 *  for its cloud route or no local model for its local one; `unknown` is a role PM can't place
 *  because it couldn't read the saved keys. */
export type EffectiveRoute =
  | "cloud"
  | "local_only"
  | "local_then_cloud"
  | "cloud_then_local"
  | "cloud_for_power"
  | "nothing"
  | "unknown";

/** Whether a role's cloud key can be read (llm_gateway.rs KeyPresence). `unreadable` is never "no
 *  key": the store couldn't be read, so it may well be there. */
export type KeyPresence = "present" | "absent" | "unreadable";

/** One thing PM can do less of while it saves power (power_saving.rs `Save`). */
export type PowerSave = "files" | "checks" | "models" | "backups" | "motion" | "light";

/** Power saving: what is chosen, and what is on now (power_saving.rs `View`). */
export interface PowerSaving {
  /** Who switched it on, or null while it is off. */
  why: "you" | "battery" | null;
  /** Whether it starts by itself on battery. */
  auto: boolean;
  /** At which charge, 100 being as soon as it is unplugged; `wait` is the seconds before that. */
  level: number;
  wait: number;
  /** What is ticked, whether it is on or not. */
  what: PowerSave[];
  /** What PM does less of now. */
  saving: PowerSave[];
  /** Switched off for this time on battery. */
  held: boolean;
  source: PowerSourceName;
  percent: number | null;
  has_battery: boolean;
}

/** The On battery policy's stored values and live state (#432, local_ai.rs PowerView). Computed in
 *  Rust by the same functions routing uses, so the UI only words it and never re-derives the
 *  threshold, the return band or the one-minute guard. */
export interface PowerView {
  /** The latest raw reading, before settling. */
  source: PowerSourceName;
  percent: number | null;
  has_battery: boolean;
  /** What PM acts on. */
  state: PowerState;
  /** The open store's switch level; 0 = never switch, 100 = as soon as it is unplugged. */
  threshold: number;
  /** Seconds between the plug and the move, with a level of 100 only. */
  wait: number;
  /** The level the battery has to climb back to before PM returns to local while unplugged. */
  return_at: number;
  roles: PowerScope;
  /** The roles the user has said may go to the cloud on battery, or null for none. Per role: a yes
   *  about background work is not a yes about chat. */
  consent: PowerScope | null;
  /** Some role would move now but for the one-time question — the consent strip's only trigger. */
  consent_needed: boolean;
  /** Whole seconds until PM moves `moving` to the cloud, or null when nothing counts down. */
  moves_in: number | null;
  /** The roles that go when the count ends. */
  moving: PowerScope | null;
  /** What was said about this time on battery ("Stay here", "Switch now"), until the plug is back. */
  hold: "here" | "cloud" | null;
  /** "Keep using local until I quit PM". In memory only, never saved. */
  keep_local: boolean;
  /** Some OpenRouter key exists for either role. Chat's "no_key" alone can't tell a keyless setup
   *  from one with only a background key. */
  any_cloud_key: boolean;
  chat: PowerRoleView;
  background: PowerRoleView;
  assistant: PowerRoleView;
  /** The assistant has a list of its own; without one it uses Background's models. */
  assistant_own: boolean;
}

/** Live endpoint status for the tab's connection chip (local_ai.rs LocalLlmStatus). */
export interface LocalLlmStatus {
  configured: boolean;
  reachable: boolean;
  in_cooldown: boolean;
  cooldown_remaining_s: number;
  /** Seconds the model is still left alone by background work only, after several of its replies in
   *  a row overran their deadline; chat isn't affected. 0 when not, and while the whole server is
   *  resting. */
  background_cooldown_remaining_s: number;
  probed_now: boolean;
  /** The local model bound to Chat, but only when chat routing actually sends chat to it — null
   *  while the role goes to cloud, including while the On battery policy has moved it, so the cloud
   *  model is the true answer for that row. */
  chat_local_model: string | null;
  /** The same for background work. */
  background_local_model: string | null;
  /** The context window the server is actually serving for the demanding role (background if it is
   *  local, else chat). Null until a call has loaded a model — both proven rungs of the ladder only
   *  answer while one is resident. */
  served_window: number | null;
  /** Whether `served_window` was measured or is PM's conservative floor. Never present a guess as a
   *  reading. */
  served_window_proven: boolean;
  /** WHICH rung answered: "slots" | "loaded_model" | "models_meta" | "default", or null when nothing
   *  has been measured yet. The same field the chat context meter already ships (`ContextStatus`),
   *  spelled the same way, so there is one convention for this and not two.
   *
   *  The boolean above is not enough: the two unproven rungs are wrong in OPPOSITE directions.
   *  "default" is PM's floor — an under-estimate. "models_meta" is the server's claim about the
   *  MODEL's trained capacity — an over-estimate of this load, and `served_window` reports it RAW
   *  while the gateway clamps it to the floor, so without the source the panel can show a reassuring
   *  32,768 while PM is quietly compressing everything to fit 4,096. */
  window_source: string | null;
  /** A local call for this role is in flight right now — answering, or queued behind something that
   *  is. PM knows this from its own slot, so it needs no server and can never be stale. */
  chat_answering: boolean;
  background_answering: boolean;
  /** Whether the role's model is on the graphics card. `null` is "PM cannot tell" — an endpoint with
   *  no `/api/ps` (llama-server, LM Studio, a `/v1`-only proxy), or nothing seen recently enough to
   *  still be worth saying. Never render it as "not loaded". */
  chat_loaded: boolean | null;
  background_loaded: boolean | null;
  /** PM itself handed this model back, on the user's release policy — the difference between "your
   *  server let it go" and "you asked PM to". Only meaningful while it is not loaded. The loaded and
   *  released fields describe the role's BOUND local model, also while the On battery policy has
   *  parked it. */
  chat_released: boolean;
  background_released: boolean;
  /** The On battery policy (#432). */
  power: PowerView;
}

/** What one "does this actually work" test found (local_ai.rs LocalTestResult). */
export interface LocalTestResult {
  model: string;
  /** It answered with something usable — not truncated, not blank. */
  ok: boolean;
  /** What it actually said, trimmed and capped. Evidence, not a claim. */
  reply: string | null;
  elapsed_ms: number;
  /** The test had to load the model, so PM owns that load. `null` when PM could not tell. */
  loaded_for_test: boolean | null;
  /** Other models the server was holding when the test started — so a pass can say why the next
   *  chat message might be slow. PM cannot stop a server making room; it can say what was there. */
  was_holding: string[];
  /** What went wrong, in the user's words. */
  message: string | null;
}

/** The in-flight (or last-finished) test, owned by the backend so it survives the tab unmounting
 *  (local_ai.rs TestSnapshot). */
export interface LocalTestSnapshot {
  role: string;
  /** What it is asking. Compared against what the role is set to NOW, so a result is never shown
   *  under a model the user changed to while it was running. */
  model: string;
  running: boolean;
  result: LocalTestResult | null;
}

/** A server that can be asked to download a model (server_downloads.rs DownloadsInto). */
export type PullInto = "ollama" | "lm_studio" | "llama_server";

/** One progress tick of a model download (openai_compat.rs PullProgress). */
export interface PullProgress {
  status: string;
  completed_bytes: number | null;
  total_bytes: number | null;
  done: boolean;
}

/** The one in-flight (or last-terminal) model pull — the backend-owned job's snapshot, so a
 *  remounted settings view can pick the download back up instead of re-arming the button
 *  (local_slot.rs PullSnapshot). `running: false` is terminal: consult `error` and `status`
 *  (`"cancelled"` after a cancel). */
export interface PullSnapshot {
  model: string;
  status: string;
  completed_bytes: number | null;
  total_bytes: number | null;
  running: boolean;
  error: string | null;
  /** When the backend began this pull (epoch ms), so an elapsed time survives the view remounting. */
  started_at_ms: number;
}

/** Two documents PM believes are the same thing, and why; mirrors `duplicates::DuplicatePair`.
 *  Each side is a full `Document` so a duplicate renders with the same row and badges as the list. */
export interface DuplicatePair {
  a: Document;
  b: Document;
  /** Their openings are identical once case, punctuation and whitespace are folded away. */
  same_opening: boolean;
  /** Cosine of their first-chunk embeddings, when it cleared the near-duplicate threshold. */
  similarity: number | null;
}

/** What one duplicate scan found — and what it did not do; mirrors `duplicates::DuplicateReport`. */
export interface DuplicateReport {
  scanned: number;
  pairs: DuplicatePair[];
  /** The library was past `similarity_limit`, so only the opening-text signal ran. Surfaced rather
   *  than swallowed: "nothing found" from a half-run scan is a claim PM hasn't earned. */
  similarity_skipped: boolean;
  similarity_limit: number;
  /** Pairs hidden because the user already chose to keep both — reported, never silently
   *  subtracted. */
  dismissed: number;
  /** When this report was produced. Shown because a result that arrived on its own, with no button
   *  pressed, is otherwise indistinguishable from one that is hours stale. */
  checked_at: string;
  /** True when this covers only what arrived since the last check, not the whole library (#711).
   *  Surfaced for the same reason `similarity_skipped` is. */
  incremental: boolean;
}

/** Where PM's data is on disk; mirrors `commands::export::DataLocations` (#712).
 *
 *  Two paths because there genuinely are two once a vault has been moved or joined: the vault folder
 *  holds the store and the Markdown, while this profile's own folder keeps the pointer to it plus the
 *  regenerable runtime. Before #712 no command exposed either, which is how the Settings card came to
 *  show one path beside a button that opened a different one. */
export interface DataLocations {
  /** The folder holding pm.sqlite, vault-meta.json and the Markdown — what "Open data folder" opens. */
  vault_root: string;
  /** This profile's own folder. Equal to `vault_root` for a vault that has never been moved. */
  app_data_dir: string;
  /** True when the two differ. The card names the second folder only then. */
  pointed: boolean;
}

/** One place a document's file lives; mirrors `commands::reader::DocumentPlace` (#710/#711).
 *
 *  The raw `source_id` travels rather than a pre-rendered label, so `sourceLabel.ts` — which already
 *  decodes the connectors' namespaces for documents — serves locations too, instead of a second copy
 *  of those rules living in Rust and drifting from it. */
export interface DocumentLocation {
  source_id: string;
  /** For THIS place, not the document: a file with two places is routinely reachable at one and not
   *  the other, which is the whole reason they are shown apart. */
  state: "ok" | "unreachable" | "source_missing";
  external_ref: string | null;
  source_modified_at: string | null;
  source_parent_folder_name: string | null;
  /** The folders above THIS place, root-most first (#736). Per-place because that is where two
   *  copies of one file differ: the same Drive file is `My Drive › Projects › Q3` to its owner and
   *  `crisis › study guide` to whoever it was shared with. Same three meanings as on `Document`. */
  source_folder_path: string[] | null;
  /** The place whose id is the document's permanent identity anchor — an ordering, never a claim
   *  that this copy is the good one. */
  anchor: boolean;
}

// --- People (Contacts, PR A): mirrors of `people::*` ---
//
// Field names are the wire names, not the Rust ones: a person's `uid` is `people::Person::ident`
// and a birthday is `born_on`, renamed in serde so CodeQL's name heuristics stay quiet.

/** Which day a 29 February birthday is marked on in years without one. Mirrors `people::LEAP_DAYS`;
 *  null on a person means "not answered yet", which reads as 28 February. */
export type LeapDay = "feb28" | "mar1";

/** What a detail is. Mirrors `people::DETAIL_KINDS`. */
export type PersonDetailKind =
  | "email"
  | "phone"
  | "address"
  | "web"
  | "work"
  | "school"
  | "nickname"
  | "former_name"
  | "date"
  | "relation"
  | "custom"
  | "location"
  | "to_you";

/** One stored detail of a person (an email, a phone, an address, a job…). `parts` is the flat
 *  string map a structured kind (address, work, school) keeps beside its one-line `value`. */
export interface PersonDetail {
  id: number;
  kind: PersonDetailKind;
  label: string;
  value: string;
  parts: Record<string, string> | null;
  from_date: string | null;
  to_date: string | null;
  is_current: boolean;
  position: number;
  /** The person a relation is, when the user linked one (`people::links`); `value` is their name. */
  linked?: { id: number; in_trash: boolean } | null;
  /** Where an address or a "where they are now" row is on the map; only the record's own read fills
   *  it (a sync or an export never reads it), and it is PM's alone: Google and Apple never get it. */
  place?: PlacePin | null;
}

/** How exact a pin is, finest first (`people::place::PRECISIONS`). */
export type PlacePrecision = "building" | "street" | "postcode" | "city" | "region" | "country";

/** A stored pin (`people::place::PlacePin`). Nothing writes a new one since the online address
 *  search was taken out. */
export interface PlacePin {
  lat: number;
  lon: number;
  precision: PlacePrecision;
  /** ISO 3166-1 alpha-2, or empty when the service gave none. */
  country_code: string;
  source: "photon";
  /** `YYYY-MM-DD`: the day it was picked. */
  at: string;
}

/** A label as a person carries it, by its whole name ("Friends/Hiking"). */
export interface PersonLabelRef {
  id: number;
  name: string;
}

/** A label, where it sits among the others, and how many people outside Trash are in it
 *  (`people::Label`). A label with a "/" in its name and no parent is an ordinary one. */
export interface PersonLabel {
  id: number;
  uid: string;
  /** The whole name: "Friends/Hiking". */
  name: string;
  /** Its own name, under its parent: "Hiking". The whole name again for one at the top. */
  short: string;
  /** The label it is under. */
  parent_id: number | null;
  /** People added to a label under this one get this one too. */
  inherit: boolean;
  /** How many people carry it or any label below it, each once: those a click on it shows. */
  people: number;
  /** How many carry the label itself. */
  own: number;
}

/** Something the user is about to do to a label (`people::labels::Change`). */
export type LabelChange =
  | { kind: "rename"; name: string }
  | { kind: "move"; parent_id: number | null }
  | { kind: "delete" };

/** The lists (or Google labels) an account has for the labels a change renames. With `sending` false they
 *  are renamed there once PM sends to the account again. */
export interface LabelRenamedLists {
  provider: string;
  account: string;
  lists: number;
  sending: boolean;
}

/** What a change to a label would do (`people::labels::Preview`). */
export interface LabelChangePreview {
  /** What the label will be called, whole; null when it is to be deleted. */
  name: string | null;
  /** How many labels are renamed, the label itself among them. */
  labels: number;
  /** How many labels are directly under it. */
  sublabels: number;
  /** Of those, how many can't take the name they'd get when it is deleted, and keep their whole name. */
  staying: number;
  accounts: LabelRenamedLists[];
  /** The whole name another label has already: the change would be refused, and nothing else is said. */
  clash: string | null;
}

/** The people just put on a label (`people::labels::Gained`). */
export interface LabelGained {
  label_id: number;
  people: number[];
}

/** One link from a person to a vCard file or an address book's contact (`people::sources::SourceInfo`).
 *  Never holds the contact's own copy. */
export interface PersonSource {
  id: number;
  provider: "vcard" | "google" | "icloud" | "microsoft";
  /** The account the link belongs to (a lowercased address); empty for a file. */
  account: string;
  state: string;
  synced_at: string | null;
  created_at: string;
  /** PM changed something since the last write to the source. */
  dirty: boolean;
  /** How many "same field changed" questions are open. */
  open_conflicts: number;
  /** A create PM sent was never found in a complete listing since: the record offers Retry. */
  retry?: boolean;
  /** Fields Google would not keep ("Google didn't keep: ..."): field words, never values. */
  didnt_keep?: string[];
}

/** How often to be in touch (`people::in_touch::Every`): "P10D", "P6W", "P3M" or "P1Y". */
export type TouchEvery = string;

/** What is set for somebody to keep in touch with (`people::in_touch::InTouch`). Days are `YYYY-MM-DD`. */
export interface InTouch {
  every: TouchEvery;
  /** The newest meeting, call, message or mail, or null. A note isn't one. */
  last: string | null;
  /** That was a mail, which the timeline doesn't show. */
  mail: boolean;
  /** The day it is time again, or was. */
  due: string;
}

/** Somebody it is time to be in touch with (`people::in_touch::ReachOut`). */
export interface ReachOut extends InTouch {
  id: number;
  uid: string;
  display_name: string;
}

/** One person, everything (`people::Person`). */
export interface Person {
  id: number;
  uid: string;
  display_name: string;
  /** The number of their photo, another one whenever the photo changes. Absent reads as none. */
  photo?: string | null;
  given_name: string;
  middle_name: string;
  family_name: string;
  name_prefix: string;
  name_suffix: string;
  /** `YYYY-MM-DD`, or `--MM-DD` when the year is unknown. */
  birthday: string | null;
  /** For a 29 February birthday, the day to mark in other years; null until answered. */
  leap_day: LeapDay | null;
  met_where: string;
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. */
  met_on: string | null;
  notes: string;
  /** The notes in their blocks where any has formatting, else empty or absent. */
  note_blocks?: NoteBlock[];
  starred: boolean;
  /** When they went to Trash, or null. */
  /** This person is the user. Absent reads as not. */
  is_me?: boolean;
  trashed_at: string | null;
  created_at: string;
  /** Moves on every change; the editor sends it back as `base_updated_at`. */
  updated_at: string;
  details: PersonDetail[];
  labels: PersonLabelRef[];
  /** The newest "met" entry's date, or null. */
  last_met: string | null;
  /** How often to be in touch with them, when the user set it. */
  in_touch?: InTouch | null;
  /** The first page of their timeline, newest first. */
  timeline: TimelinePage;
  sources: PersonSource[];
  /** The names of the projects they are linked to. */
  projects: string[];
  /** Whose record has them as a relation, by name (`people::links`). Read only: it is written there. */
  related_to?: RelatedTo[];
  /** Who was merged into them in the last 30 days, newest first: each can be separated again. Empty for
   *  somebody in Trash. */
  merged?: MergedIn[];
  /** Where on the clock they are (`people::zone_hint`); null with no address or place. */
  zone_hint?: ZoneHint | null;
  /** The ids of the details a map of Atlas's own shows (`people.places`): each address that holds today,
   *  and where they are now. Empty for somebody in Trash. */
  on_map?: number[];
  /** Their own order of the record (`people::order`); absent or null is the usual one. */
  order?: PersonOrder | null;
}

/** A merge that can still be taken apart (`people::merge::apart::MergedIn`). */
export interface MergedIn {
  /** The merge, for `separatePeople`. */
  id: number;
  /** What the other person was called before it. */
  name: string;
  merged_at: string;
}

/** Someone who has this person as a relation. `label` is what this person is to them ("Sister"), or
 *  empty. */
export interface RelatedTo {
  id: number;
  name: string;
  label: string;
  /** The user's own record. */
  is_me: boolean;
}

/** A person's own order of the record's sections and of the groups inside them. Kept in PM only;
 *  `personRecord.recordOrder` reads it, leaving out what it doesn't know. */
export interface PersonOrder {
  sections: string[];
  name: string[];
  contact: string[];
  work: string[];
}

/** What Rust reads of where a person is, for their time difference: a zone name from an address's
 *  pin, else a country with the town and region as written. Never a position. */
export interface ZoneHint {
  /** A current "where they are now" entry, their home address, or their first address. */
  source: "now" | "home" | "address";
  detail_id: number;
  zone: string | null;
  /** ISO 3166-1 alpha-2, or empty. */
  country: string;
  /** The town, then the region, as written. */
  areas: string[];
}

/** An account kept in sync, and what it has no box for (`contacts_sync::stored_where::Account`). */
export interface StoredAccount {
  provider: string;
  account: string;
  /** PM is sending to it now. */
  sends: boolean;
  /** Kinds of detail, `met` (where and when you met) and `work_dates` (when a job began and ended). */
  no_box: string[];
}

/** An account that has a copy of the person (`stored_where::Place`). */
export interface StoredPlace {
  provider: string;
  account: string;
  /** PM is reading it: signed in, and not paused. */
  current: boolean;
  /** Its lists and PM's labels are kept in sync. */
  labels: boolean;
}

/** How a thing stands in one place (`stored_where::At`). */
export interface StoredAt {
  state: "same" | "partly" | "waiting" | "unheard" | "asked" | "not_there" | "apart";
  /** The place has something different for the same thing. */
  other: boolean;
  lacks: ("dates" | "date" | "label" | "parts")[];
}

export type StoredField =
  "name" | "shown_name" | "birthday" | "notes" | "star" | "detail" | "label";

/** A thing that isn't the same in every place (`stored_where::Thing`). */
export interface StoredThing {
  field: StoredField;
  /** The detail's or the label's id; null for the others. */
  id: number | null;
  /** One for each of `places`, in their order. */
  at: StoredAt[];
}

/** Which of PM, Google and iCloud each thing of a person is in (`stored_where::Stored`). No values. */
export interface StoredWhere {
  /** Every linked account, whether or not the person is in it. */
  accounts: StoredAccount[];
  places: StoredPlace[];
  /** There is, or may be, a copy that is none of `places`. */
  elsewhere: boolean;
  things: StoredThing[];
}

/** One row of the People list (`people::PersonRow`). */
export interface PersonRow {
  id: number;
  uid: string;
  display_name: string;
  /** The number of their photo, another one whenever the photo changes. Absent reads as none. */
  photo?: string | null;
  /** The primary email, else the primary phone. */
  primary: string | null;
  /** The first work organisation. */
  company: string | null;
  labels: PersonLabelRef[];
  starred: boolean;
  last_met: string | null;
  /** The state of the person's first link to each account provider, by provider word
   *  (`{ google: "linked" }`). A provider the person has no link to is absent. */
  link_states: Record<string, string>;
  trashed_at: string | null;
  /** `YYYY-MM-DD`, or `--MM-DD` when the year is unknown. */
  birthday: string | null;
  /** The 29 February answer, so the strip needs no second trip. */
  leap_day: LeapDay | null;
  zone_hint?: ZoneHint | null;
  /** This person is the user. Absent reads as not. */
  is_me?: boolean;
  /** What they are to the user ("mum", or an own word). Absent reads as none. */
  relations?: string[];
}

/** Whether People offers its "This is me" line, and who the picker starts on (`people::me`). */
export interface MePrompt {
  offer: boolean;
  suggested: { id: number; name: string } | null;
}

/** One detail to save (`people::DetailDraft`). A detail that carries its `id` is updated in
 *  place; one without is new; a stored one the draft leaves out is deleted. */
export interface PersonDetailDraft {
  id: number | null;
  kind: PersonDetailKind;
  label: string;
  value: string;
  parts: Record<string, string> | null;
  from_date: string | null;
  to_date: string | null;
  is_current: boolean;
  /** The person a relation is. Left out reads as nobody, so a save sends it every time. */
  linked: number | null;
}

/** A part of somebody's notes (`people::note_blocks`): its plain words, and the same as Markdown where
 *  they have formatting. */
export interface NoteBlock {
  text: string;
  md?: string;
}

/** One person to create or save (`people::PersonDraft`): the whole record. Every field is
 *  required on purpose: Rust defaults an omitted one, and a save writes every column, so a
 *  draft that left out `notes` or `starred` would blank them on the stored person. */
export interface PersonDraft {
  display_name: string;
  given_name: string;
  middle_name: string;
  family_name: string;
  name_prefix: string;
  name_suffix: string;
  birthday: string | null;
  /** Only kept with a 29 February birthday: any other birthday stores nothing here. */
  leap_day: LeapDay | null;
  met_where: string;
  met_on: string | null;
  notes: string;
  note_blocks: NoteBlock[];
  starred: boolean;
  details: PersonDetailDraft[];
}

// --- People: the timeline and "who did you meet?" (`people::timeline`, `people::meet`) ---

/** What an entry on a timeline is. Mirrors `people::INTERACTION_KINDS`. */
export type InteractionKind = "met" | "call" | "message" | "note";

/** Someone else on a shared entry (`people::timeline::EntryPerson`). */
export interface EntryPerson {
  id: number;
  display_name: string;
}

/** One entry on a person's timeline (`people::timeline::TimelineEntry`). */
export interface TimelineEntry {
  id: number;
  kind: InteractionKind;
  /** The user's civil date, `YYYY-MM-DD`. */
  on_date: string;
  /** An instant (ISO UTC) when the time is known. */
  at: string | null;
  note: string;
  /** The calendar event's iCal id, when the entry came from one. */
  event_uid: string | null;
  /** That occurrence's start as the calendar stored it. */
  event_start: string | null;
  /** The event's title, copied. */
  event_title: string | null;
  /** Everyone else on the entry (never the viewer, never anyone in Trash). */
  others: EntryPerson[];
  created_at: string;
}

/** Where the next page of a timeline starts: pass the last page's `next` back unchanged. */
export interface TimelineCursor {
  on_date: string;
  at: string;
  id: number;
}

/** One page of a timeline, newest first (`people::timeline::TimelinePage`). */
export interface TimelinePage {
  entries: TimelineEntry[];
  next: TimelineCursor | null;
}

/** The calendar occurrence an entry came from. */
export interface InteractionEventLink {
  uid: string;
  start: string;
  title: string;
}

/** One entry to add, or the edit to save over an existing one (an edit leaves `event` as it was). */
export interface InteractionDraft {
  kind: InteractionKind;
  /** `YYYY-MM-DD`. */
  on_date: string;
  /** An RFC 3339 instant, or null when the time isn't known. */
  at: string | null;
  note: string;
  /** Everyone the entry names: at least one, none in Trash. */
  people: number[];
  event?: InteractionEventLink | null;
}

/** What a guest answered the invite (`people::meet::Reply`); null when the calendar says nothing PM
 *  understands (a bare iCal ATTENDEE, an unknown word). */
export type GuestReply = "yes" | "no" | "maybe" | "awaiting";

/** A guest PM knows (someone in People, not in Trash): pre-ticked on the card when they accepted. */
export interface OwedKnownGuest {
  id: number;
  display_name: string;
  email: string;
  reply: GuestReply | null;
  zone_hint?: ZoneHint | null;
}

/** A guest PM doesn't know: listed under "Not in People yet", unticked unless they accepted a small
 *  meeting that names the user. */
export interface OwedUnknownGuest {
  /** The name on the invite (empty when it has none). */
  name: string;
  email: string;
  reply: GuestReply | null;
  /** Set when the address belongs only to someone in Trash: say "In Trash", and ticking them
   *  sends `{ id }` so they come back instead of a second person being made. */
  trashed_id: number | null;
}

/** One meeting owed an answer (`people::meet::OwedMeeting`). */
export interface OwedMeeting {
  /** The event's iCal id. */
  uid: string;
  /** The occurrence's start as the calendar stored it (an instant, or a date for all-day). */
  start: string;
  end: string | null;
  title: string;
  all_day: boolean;
  /** Part of a series, so "Don't ask about this series" applies. */
  recurs: boolean;
  known: OwedKnownGuest[];
  unknown: OwedUnknownGuest[];
  /** The invite names the user (Google's `self`, or a guest at one of their account addresses). */
  you_listed: boolean;
}

/** An event's guests sorted for the card (`people::meet::EventGuests`). */
export interface EventGuests {
  known: OwedKnownGuest[];
  unknown: OwedUnknownGuest[];
  you_listed: boolean;
}

/** One address of a person whose name, nickname, former name, email or company matched what the
 *  guest field holds (`people::guest_matches::GuestMatch`). */
export interface PeopleGuestMatch {
  id: number;
  /** The person's display name. */
  name: string;
  email: string;
  /** The address's label ("work", "home"), when it has one. */
  label: string | null;
  /** The person's first address. */
  primary: boolean;
}

/** The meeting being made, for who to offer as its guests (`people::expected::Meeting`). */
export interface MeetingToFill {
  title: string;
  /** The addresses on its guest list already. */
  guests: string[];
  /** The contacts put on it with "@", by id. */
  people: number[];
}

/** Why somebody is offered (`people::expected::Why`): expected at this meeting, or (`met`) one of the
 *  people the user meets most. */
export type ExpectedWhy =
  | { kind: "named" }
  | { kind: "coming" }
  | { kind: "before"; title: string }
  | { kind: "project"; name: string }
  | { kind: "with"; name: string }
  | { kind: "met"; times: number };

/** Somebody to offer as a guest before anything is typed (`people::expected::Expected`). */
export interface ExpectedGuest {
  email: string;
  name: string | null;
  why: ExpectedWhy;
}

/** Somebody at a meeting PM recorded (`people::at_meeting::Attended`). */
export interface Attended {
  name: string;
  /** Their first name and nicknames. */
  called: string[];
  you: boolean;
}

/** The calendar event a recording was of. */
export interface AtMeeting {
  title: string;
  people: Attended[];
}

/** Who a card ticked: someone in People (also one in Trash, who is brought back) or a new guest. */
export type PersonRef = { id: number } | { new: { name: string; email: string } };

/** What a card answered (`people::PROMPT_ANSWERS`). */
export type MeetingAnswer = "logged" | "skipped" | "series_skipped";

/** What answering did (`people::meet::MeetingAnswered`). The card closes on its answer and does not
 *  show these counts. */
export interface MeetingAnswered {
  /** The "met" entry written, when the answer was "logged". */
  interaction: number | null;
  /** People made from guests PM didn't know. */
  created: number;
  /** People brought back from Trash because they were ticked. */
  restored: number;
}

/** What a save answers (`people::PersonSaved`). */
export interface PersonSaved {
  id: number;
  display_name: string;
  updated_at: string;
}

/** Which people the list shows. Everything but "Trash" hides people in Trash. */
export type PeopleFilter =
  | "All"
  | "Starred"
  | "Trash"
  | "Unlabelled"
  | { Label: number }
  /** Anyone who is any of these to you. */
  | { Relations: string[] }
  /** Everyone linked to the project, by its own name. */
  | { Project: string };

/** How the list is ordered. */
export type PeopleSort = "First" | "Last" | "RecentlyMet";

// --- People: possible duplicates and merging (`people::dupes`, `people::merge`) ---

/** Why two people look like one. Mirrors `people::dupes::Reason`, strongest first. */
export type DupeReason = "Email" | "Phone" | "Name" | "Similar";

/** Which single-value fields differ between two people (`people::merge::Differs`). */
export interface MergeDiffers {
  name: boolean;
  birthday: boolean;
  met: boolean;
  notes: boolean;
}

/** Two people who may be one (`people::dupes::DupePair`). `a` is the older record. */
export interface DupePair {
  a: number;
  b: number;
  reasons: DupeReason[];
  differs: MergeDiffers;
  /** A merge of the two loses nothing (the "Nothing differs" group). */
  nothing_differs: boolean;
}

/** One detail on a duplicate card. */
export interface DupeCardDetail {
  kind: PersonDetailKind;
  label: string;
  value: string;
}

/** What a pair shows of one person (`people::dupes::DupeCard`). */
export interface DupeCard {
  id: number;
  uid: string;
  display_name: string;
  birthday: string | null;
  leap_day: LeapDay | null;
  met_where: string;
  met_on: string | null;
  /** The start of the note, or "A long note". */
  note: string;
  details: DupeCardDetail[];
}

/** The finder's snapshot (`people::dupes::DupesReport`). */
export interface DupesReport {
  pairs: DupePair[];
  /** Everyone in `pairs`, once. */
  cards: DupeCard[];
  /** Pairs found that were marked "not the same person". */
  hidden: number;
  /** Groups too big to compare: a report with any is never "clean". */
  skipped: { reason: DupeReason; people: number }[];
  /** The scan stopped at its pair limit: there may be more. */
  cut_short: boolean;
  scanned: number;
  /** The Google contacts a merge of the whole "Nothing differs" group would update: their links on an
   *  account whose sending is on right now, each person once. Counted in Rust. */
  google_links: number;
  /** The same of iCloud contacts. */
  icloud_links: number;
}

/** What a merge would do, counted from the rows (`people::merge::PeopleMergePreview`). Counts are of the
 *  merged record. */
export interface PeopleMergePreview {
  details: number;
  details_dropped: number;
  labels: number;
  timeline: number;
  projects: number;
  sources: number;
  /** The Google contacts the merge would update: links of either person on an account whose sending
   *  is on right now. Counted in Rust. */
  google_links: number;
  /** The same of iCloud contacts. */
  icloud_links: number;
  differs: MergeDiffers;
  lossless: boolean;
}

/** Which person's value a merge keeps: the survivor's (the older record) or the folded one's. */
export type MergeSide = "Survivor" | "Folded";

/** The answers a merge needs, one per field that differs (`people::merge::MergeChoices`). */
export interface MergeChoices {
  name?: MergeSide | null;
  birthday?: MergeSide | null;
  met?: MergeSide | null;
  notes?: MergeSide | "Both" | null;
}

/** What a merge answers (`people::merge::MergeDone`). `undo` is the token for 30 seconds. */
export interface MergeDone {
  survivor: number;
  display_name: string;
  merged: number;
  undo: string | null;
}

/** What the vCard parser says about a file, by kind (`people::vcard::Warning`). Counts of cards or
 *  values, never a value. */
export type PeopleImportWarningKind =
  | "no_name"
  | "bad_encoding"
  | "value_cut"
  | "bad_date"
  | "unfinished_card"
  | "too_many_properties"
  | "too_many_details"
  | "unreadable_line";

/** The import dialog's facts about the chosen file (`people::import::ImportPreview`). Nothing is
 *  written yet; the parse is held in memory under `preview_id` for ten minutes. */
export interface PeopleImportPreview {
  preview_id: string;
  /** The file's name, for "{n} people in {file}". Untrusted text: render it as text only. */
  file_name: string;
  /** People in the file. */
  people: number;
  /** Already in PM (by id). */
  already: number;
  /** Of those, in Trash: they come back. */
  from_trash: number;
  /** New ones that look like people PM has (the same email or phone). */
  look_alike: number;
  /** Cards skipped for having no name, email or phone. */
  no_name: number;
  /** Cards that repeated an earlier card's id. */
  repeated: number;
  /** People whose photo comes along, and people whose photo PM leaves out. */
  photos: number;
  photos_left: number;
  /** False when the file was cut short or hit a limit. */
  complete: boolean;
  warnings: { kind: PeopleImportWarningKind; count: number }[];
  /** Properties set aside, by name. */
  ignored: { name: string; count: number }[];
}

/** What the import dialog sends back (`people::import::ImportOptions`). */
export interface PeopleImportOptions {
  /** A label to put on everyone in the file. */
  label?: string | null;
}

/** What PM knows of a friend in a Snapchat export (`people::from_network::Known`, without its `unsure`). */
export type SnapchatKnown =
  { is: "already" } | { is: "same_name"; who: { id: number; name: string } } | { is: "new" };

/** What a Snapchat export holds (`commands::snapchat::SnapchatPreview`). A row is named by its place. */
export interface SnapchatPreview {
  preview_id: string;
  friends: { name: string; username: string; known: SnapchatKnown }[];
  /** Deleted and blocked people and open requests, who are left out. */
  others: number;
  /** `fresh` are the messages that aren't in PM yet. `first` and `last` are days, `YYYY-MM-DD`. */
  chats: { name: string; messages: number; fresh: number; first: string; last: string }[];
  /** Entries with a place, which the Travel mod reads for itself. */
  places: number;
}

/** The networks whose export is a list of people (`network_export::Network`). */
export type PeopleNetwork = "linkedin" | "instagram";

/** What a LinkedIn or Instagram export holds (`commands::network_export::NetworkPreview`). A row is named by its
 *  place. `unsure` is a name that several contacts have, or several people in the export. */
export interface NetworkPreview {
  preview_id: string;
  people: {
    name: string;
    username: string;
    /** Their job and company, where the file says. */
    about: string;
    follows: "each_other" | "you" | "by_you" | null;
    known: SnapchatKnown | { is: "unsure" };
  }[];
  /** Lines without a name or a link. */
  unread: number;
  /** The person's own jobs and schools are in the file too, and stay out. */
  own: boolean;
}

/** Somebody ticked in an export: which one, and the contact they are, or null for a new person. */
export interface ExportPick {
  n: number;
  onto: number | null;
}

/** What became of one chat of an export (`commands::chat_documents::ChatDone`). */
export type ImportedChat = "added" | "continued" | "nothing_new";

/** Which number of a WhatsApp chat's dates is which (`whatsapp::Order`). */
export type WhatsappOrder = "day" | "month" | "year";

/** One chat exported from WhatsApp (`commands::whatsapp::WhatsappChat`). */
export interface WhatsappChat {
  name: string;
  group: boolean;
  messages: number;
  /** Of them, the ones with a picture or another file, which stays out. */
  with_files: number;
  /** How its dates can be read: one way, or two when nothing in the file settles it. `fresh` are the messages
   *  that aren't in PM yet, `first` and `last` days, `YYYY-MM-DD`. */
  readings: {
    order: WhatsappOrder;
    first: string;
    last: string;
    fresh: number;
    standing: "new" | "goes_on" | "after_a_gap";
  }[];
  /** Who in it may be a contact. `n` is their place in the chat, `shown` what it calls them. */
  people: { n: number; shown: string; who: { id: number; name: string } }[];
}

/** What the chosen WhatsApp files hold (`commands::whatsapp::WhatsappPreview`). */
export interface WhatsappPreview {
  preview_id: string;
  chats: WhatsappChat[];
  /** Files with no chat in them. */
  others: number;
}

/** Why a site said nothing of a link (`saved_links::look::Trouble`). */
export type LinkTrouble = "unreachable" | "not_there" | "refused" | "not_a_page";

/** What PM found out about a link (`commands::saved_links::ReadLink`). Other people's words. */
export interface ReadLink {
  url: string;
  site: "youtube" | "instagram" | "closed" | "page";
  title: string | null;
  by: string | null;
  text: string | null;
  trouble: LinkTrouble | null;
  /** The document that has this link already. */
  saved: { document_id: number; title: string } | null;
}

/** A page the browser's extension handed over (`open_anywhere::handed::Handed`). Any website can make one up:
 *  it only fills in the window. */
export interface HandedPage {
  url: string;
  title: string;
  /** What was marked on the page. */
  text: string;
}

/** A link to save (`commands::saved_links::LinkToSave`). */
export interface LinkToSave {
  url: string;
  title: string;
  by: string;
  note: string;
  text: string;
  from: "paste" | "share" | "browser";
}

/** What became of it (`commands::saved_links::SavedLink`). */
export interface SavedLink {
  document_id: number;
  title: string;
  done: "saved" | "note_added" | "already_there";
}

/** A person PM kept its own values for, and which (`people::import::KeptNote`). */
export interface PeopleImportKept {
  name: string;
  /** "name", "birthday", "where you met", "notes", "how often to be in touch" or "some details (over the limit)". */
  fields: string[];
}

/** What an import did (`people::import::ImportResult`). */
export interface PeopleImportResult {
  added: number;
  /** People already in PM that gained something. */
  updated: number;
  /** People already in PM that gained nothing. */
  unchanged: number;
  /** Names of people who came back from Trash. */
  restored: string[];
  kept: PeopleImportKept[];
  /** Questions now open, where the file and the user changed the same thing ("Changes to check"). Absent
   *  from an import that only fills in. */
  asked?: number;
  /** People in this import who now have a possible duplicate. */
  review: number;
  /** New people with no look-alike: the ones "Also add these people to Google Contacts" adds. */
  google_ids?: number[];
  /** New people left out of that because they look like someone PM has. */
  google_review?: number;
}

/** One person as "Copy as table" gets them (`people::export::TableRow`). */
export interface PeopleTableRow {
  name: string;
  phones: string[];
  emails: string[];
  companies: string[];
  titles: string[];
  addresses: string[];
  /** `YYYY-MM-DD`, or `--MM-DD` when the year is unknown. */
  birthday: string | null;
  labels: string[];
}

/** Who an export covers (`people::export::ExportScope`). */
export type PeopleExportScope = "All" | { Label: number } | { Ids: number[] };

/** What an export wrote (`people::export::ExportDone`). */
export interface PeopleExportDone {
  people: number;
  /** The files written, the vCard first. */
  files: string[];
}

export type OpenPlace = "there" | "here" | "pointer";

/** What was chosen for opening PM from anywhere (Rust `open_anywhere::store::Saved`). */
export interface OpenAnywhereChoice {
  enabled: boolean;
  /** What it opens: `last`, a tab's id, `calendar-window`, `new-document`, or the small
   *  window with some pieces in it (`panel:<pieces>`, `lib/panelParts`). */
  target: string;
  /** Where PM comes up: where its window is, on the desktop in front, or (the small window only) at the
   *  mouse pointer. */
  go: OpenPlace;
  /** The key PM recorded (Windows and macOS). */
  accelerator: string | null;
}

/** The same, with how it is doing (Rust `open_anywhere::OpenAnywhereStatus`). */
export interface OpenAnywhereStatus extends OpenAnywhereChoice {
  /** Where PM can come up on this system. */
  places: OpenPlace[];
  /** Who has the key: the desktop, PM itself, or nobody (only the command works). */
  method: "desktop" | "keys" | "command";
  state: "off" | "waiting" | "ready" | "no_key" | "failed";
  key_label: string;
  /** The desktop has a window for changing the key. */
  can_change: boolean;
  error: string | null;
  /** How to start this PM from a command line, without `--open`. */
  command: string;
  /** On KDE, where the desktop has no name for the Copilot key: whether PM gave it one, and whether that
   *  still waits for the next login. */
  copilot?: { on: boolean; after_login: boolean } | null;
}

// ---- The assistant (#1441): `commands/assistant_bundle.rs` and `assistant/bundle.rs` ----

/** What this computer's person has said about the assistant. */
export interface AssistantSwitches {
  on: boolean;
  contacts: boolean;
  small: AssistantSmall;
}

/** Whose models can be told the person's health figures: a company in the assistant's list, or Ollama's cloud behind
 *  the person's own server. */
export type HealthCompany = CloudProviderId | "ollama";

/** Mirrors `HealthYes` in src-tauri/src/assistant/health_yes.rs. */
export interface HealthYes {
  on: boolean;
  /** The moods they logged too. */
  moods: boolean;
  companies: HealthCompany[];
}

// ---- The day's plan (#1444): `commands/assistant_report.rs`, `assistant/report.rs` ----

/** What kind of finding a row is. */
export type Finding = "clash" | "quiet" | "gap" | "overload" | "resolved";

/** One thing a row is about: where it opens (`lib/targets.ts`), and whether it is over since. */
export interface DayPlanAbout {
  href: string;
  label: string;
  over: boolean;
}

export interface DayPlanRow {
  /** The same for the same point in the next plan. */
  key: string;
  text: string;
  why: string | null;
  finding: Finding | null;
  /** It rests on a fact about the world that nothing in PM says. */
  check: boolean;
  about: DayPlanAbout[];
  over: boolean;
}

export interface DayPlanLists {
  focus: DayPlanRow[];
  findings: DayPlanRow[];
  questions: DayPlanRow[];
}

export interface DayPlan extends DayPlanLists {
  day: string;
  /** It is today's. */
  current: boolean;
  made_at: string;
  /** When PM last looked again and found nothing new. */
  checked_at: string | null;
  model: string;
  local: boolean;
  /** In dollars; null when no price is known. */
  cost_usd: number | null;
}

/** The "Daily plan" part of the Assistant page in Settings. */
export interface DayPlanState {
  /** The hour a day begins at. */
  hour: number;
  limit_usd: number | null;
  /** Mail shows under it, and it may name the mails that have waited longest. */
  mail: boolean;
  spent_usd: number;
  unpriced: number;
  /** What a run now is likely to take; null when no model is set up. */
  estimate: { model: string; local: boolean; usd: number | null; requests: number } | null;
  plan: DayPlan | null;
  /** Why the last try failed. */
  error: string | null;
}

/** One model's answer in developer mode's comparison. */
export interface ComparedPlan {
  model: string;
  local: boolean;
  seconds: number;
  cost_usd: number | null;
  lists: DayPlanLists | null;
  error: string | null;
}

/** What happens with one small change the person asked for: they haven't said yet, it is made at once, or
 *  PM asks every time. */
export type AssistantSmall = "not_said" | "at_once" | "ask";

/** One kind of data a chat may see or not (#1442): `assistant/access.rs`. */
export type ChatArea = "calendar" | "work" | "files" | "people" | "notes" | "learned" | "mail";

/** What holds for every chat: PM asks when a question needs it, or it is always or never allowed. */
export type ChatAccessRule = "ask" | "always" | "never";

export interface ChatAreaState {
  area: ChatArea;
  rule: ChatAccessRule;
  /** This chat's own answer, or null where it was given none. */
  here: boolean | null;
  allowed: boolean;
}

/** "What changed" is one text; "everything" is one for each project. */
export type AssistantMode = "what_changed" | "everything";

/** One section as it went in. Sizes are tokens, counted high. */
export interface AssistantSection {
  kind: string;
  title: string;
  lines: string[];
  tokens: number;
  budget: number;
  left_out: number;
  note: string | null;
}

/** One text for one request. `project` is null for what belongs to none. */
export interface AssistantPart {
  project: string | null;
  sections: AssistantSection[];
  text: string;
  tokens: number;
  room: number;
}

// ---- What other AI apps are doing, a trial in the Developer tab: `assistant/work_log.rs` ----

export type WorkLogPart = "waiting" | "working" | "other" | "quiet" | "finished" | "notes";

export interface WorkLog {
  /** Names the log, for reading it again and for stopping it. */
  file: string;
  /** Null when the document has left PM. */
  document: { id: number; title: string } | null;
  /** The app that did the work, as the document says. */
  app: string | null;
  updated: string | null;
  read_at: string | null;
  /** `since` is a day, there when the line is older than the text. */
  lines: { part: WorkLogPart; text: string; since?: string }[];
  remembered: number;
  remembered_since: string | null;
  /** That the text is old, or doesn't say how old it is. */
  age: string | null;
  /** Why the last try failed. */
  error: string | null;
}

// ---- The documents and folders the user watches (#1513): `assistant/watch.rs` ----

export interface Watch {
  id: number;
  kind: "document" | "folder";
  name: string;
  /** The watched document, while PM has it. */
  document: number | null;
  /** The watched folder, as `source_parent_folder_id` names it. */
  folder: string | null;
  documents: number;
  /** How many of them PM has yet to read. */
  unread: number;
  entries: number;
  /** How many were added in the last seven days. */
  fresh: number;
  read_at: string | null;
  /** Why the last read of one of them failed. */
  error: string | null;
  /** Whether its new entries are filed in projects. */
  sorting: WatchSorting;
}

/** Which column of a list is what (#1706), by the columns' names. */
export interface TrackedMapping {
  title: string;
  status: string | null;
  date: string | null;
  project: string | null;
  /** A status as the list has it, and PM's word for it. */
  statuses: Record<string, MilestoneStatus>;
}

/** A tab of a spreadsheet, for choosing what its columns are. What is in it is outside text. */
export interface TrackedPart {
  part: string;
  rows: number;
  /** PM couldn't read all of it. */
  cut: boolean;
  columns: TrackedColumn[];
  guess: TrackedMapping | null;
  /** PM tracks it already, with these choices. */
  tracked: { id: number; project: string; mapping: TrackedMapping } | null;
}

export interface TrackedColumn {
  name: string;
  examples: string[];
  /** How many cells say something, and how many of them name a day. */
  filled: number;
  dates: number;
  /** Its different values, or none when there are too many for a status. */
  values: { value: string; rows: number; progress: MilestoneStatus }[];
}

/** What a reading came to. */
export interface TrackedTaken {
  made: number;
  changed: number;
  gone: number;
}

/** A list PM tracks, as a project's page shows it. */
export interface TrackedList {
  id: number;
  name: string;
  part: string;
  project: string;
  /** The spreadsheet in PM, while it is there. */
  document: number | null;
  read_at: string | null;
  error: string | null;
  rows: TrackedRow[];
}

/** One of its milestones in this project. */
export interface TrackedRow {
  milestone: number;
  /** The row isn't in the list any more. */
  gone: boolean;
  /** What the row says, where the milestone says something else. */
  status: MilestoneStatus | null;
  due: string | null;
}

/** What PM does with a new entry: nothing, suggest a project and wait for the user, or file it at once. */
export type WatchSorting = "off" | "ask" | "itself";

export interface Watching {
  /** The assistant is on here, so PM reads them by itself. */
  on: boolean;
  watches: Watch[];
}

/** One entry of a watched document: outside text, for plain text only. Empty is "it didn't say". */
export interface WatchedEntry {
  id: number;
  title: string;
  /** `2026-12-30`. */
  day: string | null;
  /** A web address, checked by PM. */
  link: string | null;
  kind: string;
  says: string;
  why: string;
  check: string;
  source: string;
  /** When PM found it new; null for one that was there from the beginning. */
  found_at: string | null;
  /** The title of the document it is in. */
  document: string;
}

// ---- Entries filed in projects (#1513): `assistant/entry_filing.rs` ----

/** An entry and the project it is in, or may belong to. Outside text, like {@link WatchedEntry}. */
export interface EntryFiling extends Omit<WatchedEntry, "document"> {
  /** The name of its document, and the document while PM has it. */
  place: string;
  document: number | null;
  project: string | null;
  /** Why the model thinks so; empty without a suggestion. */
  reason: string;
  /** The user filed it, or said yes. */
  by_person: boolean;
  /** When it was suggested or filed. */
  at: string;
}

/** A name in the work log PM has no project for, with what the log says about it. */
export interface WorkName {
  name: string;
  lines: string[];
}

/** What waits for the user out of the watched documents and the work log. */
export interface EntriesWaiting {
  entries: EntryFiling[];
  names: WorkName[];
  /** The projects to choose from. */
  projects: string[];
}

/** Where the user says an entry belongs; null is nowhere. */
export interface EntryDecision {
  entry: number;
  project: string | null;
}

/** What was filed in a project, and what each work log says about it. */
export interface EntriesInProject {
  entries: EntryFiling[];
  /** One for each app that says something about it. */
  work: {
    app: string | null;
    document: number;
    updated: string | null;
    /** `text` is what stands after the name. */
    lines: { name: string; part: WorkLogPart; text: string; since: string | null }[];
  }[];
  projects: string[];
}

// ---- What the assistant changes (#1445): `assistant/changes.rs` ----

/** What can be emptied on a task. */
export type AssistantClear = "why" | "project" | "do_date" | "deadline";

/** One change, by the ids of PM's own rows. What is left out stays as it is. */
export type AssistantChange =
  | {
      kind: "add_task";
      title: string;
      why: string | null;
      project: string | null;
      milestone_id: number | null;
      do_start: string | null;
      do_end: string | null;
      deadline: string | null;
    }
  | {
      kind: "edit_task";
      id: number;
      title: string | null;
      why: string | null;
      project: string | null;
      do_start: string | null;
      do_end: string | null;
      deadline: string | null;
      clear: AssistantClear[];
    }
  | { kind: "task_status"; id: number; status: TaskStatus }
  | { kind: "delete_task"; id: number }
  | { kind: "add_milestone"; label: string; project: string; date: string | null }
  | { kind: "milestone_label"; id: number; label: string }
  | { kind: "milestone_status"; id: number; status: MilestoneStatus }
  | { kind: "milestone_date"; id: number; date: string }
  | { kind: "quiet_milestone"; id: number }
  | { kind: "resolve_flag"; id: number }
  | { kind: "quiet_flag"; id: number }
  /** Something to remember about the person. */
  | ({ kind: "add_memory" } & NewMemory)
  /** It takes the place of `id`, which stays with the days it held. */
  | ({ kind: "replace_memory"; id: number } & NewMemory)
  | { kind: "edit_memory"; id: number; value: string | null; ends_on: string | null }
  /** A thing of a mod's, which the mod changes after the yes. */
  | { kind: "move_thing"; id: number; day: string }
  | { kind: "pause_thing"; id: number; paused: boolean }
  | EventChange;

/** What a new memory says. */
export interface NewMemory {
  value: string;
  project: string | null;
  condition: string | null;
  what?: MemoryKind | null;
  /** Whom of the contacts it is about; `which`: those the name in it fits, to choose from before the yes. */
  person?: number | null;
  which?: number[];
  starts_on?: string | null;
  ends_on: string | null;
  chat?: number | null;
  message?: number | null;
}

/** What the Calendar tab did with an event because a line in the Focus box asked for it (#1447): only for the
 *  list of what was changed. */
export type EventChange =
  | {
      kind: "move_event";
      /** PM's row of it. */
      event: string;
      from: SeenTimes;
      to: SeenTimes;
      /** Which of a repeating event, where that isn't only this one. */
      scope: Exclude<SeriesScope, "this"> | null;
    }
  /** `uid`: its iCal UID, where the service told one. */
  | { kind: "add_event"; uid: string | null; calendar: string; at: SeenTimes };

/** One thing that is or would be different. */
export interface AssistantField {
  name: string;
  from: string | null;
  to: string | null;
}

/** A question another app on this computer asked the assistant, and what it was told. */
export interface AssistantAppTalk {
  /** What the person called the app. */
  app: string;
  asked_at: string;
  question: string;
  answer: string;
  model: string;
  /** Answered on a server of the person's own. */
  local: boolean;
}

/** The mod that makes a change, and how far that is: null while the person hasn't said yes. `waits` and `off` (the
 *  mod is switched off): it hasn't yet. `moved` and `gone`: the thing was changed or removed in the mod
 *  meanwhile, so nothing was done. */
export interface AssistantCarrier {
  mod: string;
  name: string;
  how: "waits" | "off" | "made" | "moved" | "gone" | null;
}

/** One change, from the day it was suggested until long after it was undone. */
export interface AssistantEntry {
  id: number;
  batch: number;
  origin: {
    from:
      | "focus"
      | "report"
      | "notice"
      | "chat"
      | "app"
      | "pick"
      | "import"
      | "profile"
      /** What PM noticed by itself in what the person typed, in `conversation` or the Focus box. */
      | "noticed"
      | "elsewhere";
    conversation: number | null;
    message: number | null;
  };
  /** What the person typed, what the run is called, or the name of the app. */
  said: string;
  /** "Don't ask again for small things" covers it. */
  small: boolean;
  state: "proposed" | "applied" | "undone" | "rejected";
  change: AssistantChange;
  /** The task, milestone, event or thing to remember it is about. */
  about: string;
  /** The contacts a memory may be about, where its name fits several, each with what tells them apart. The person
   *  says which before their yes. */
  which?: { id: number; name: string; hint: string | null }[];
  project: string | null;
  fields: AssistantField[];
  /** The whole of the thing as it would be, or became; null once deleted. */
  becomes: Record<string, string | number | boolean | null> | null;
  reason: string;
  /** The reason is a model's words. */
  by_model: boolean;
  based_on: string[];
  /** While it waits: what is different since it was suggested. */
  since: AssistantField[];
  /** When it was decided, or suggested while it waits. */
  at: string;
  undone_at: string | null;
  /** Null where PM makes the change itself. */
  carrier: AssistantCarrier | null;
}

/** How one change of a yes, a no or an undo went. `changed`: the thing isn't as it was, so nothing was
 *  done. */
export type AssistantOutcome =
  | { result: "done"; id: number }
  | { result: "changed"; id: number; since: AssistantField[] }
  | { result: "refused"; id: number; why: string }
  /** For the Calendar tab: put `event` back to that time, or ask whether to delete it (null). */
  | { result: "in_calendar"; id: number; event: CalendarEvent; back: SeenTimes | null };

export interface AssistantProposed {
  entries: AssistantEntry[];
  /** How many named something that isn't there, or would change nothing. */
  dropped: number;
  /** After the yes, ask what to do with small ones from now on. */
  offer: boolean;
}

/** What came of a line in the Focus box that asks for a change. Mirrors `Ordered` in
 *  src-tauri/src/commands/assistant_orders.rs. */
export type FocusOrdered =
  | { result: "proposed"; proposed: AssistantProposed }
  /** The line fits several things: the person picks one, which goes back as it came. */
  | { result: "which"; options: { label: string; draft: AssistantDraft }[] }
  /** A new event, and an event (or each the line may mean) at another time: for the Calendar tab to make. */
  | { result: "new_event"; title: string; at: EventAt }
  | { result: "move_event"; events: CalendarEvent[]; at: EventAt }
  | { result: "nothing"; why: string };

/** When an event will be, as far as the line says: `YYYY-MM-DD`, and `HH:MM` on the clock of `zone`, the time
 *  zone the line names (an IANA name), or on the person's own. `zone_unread`: it names one PM can't tell.
 *  Mirrors `At` in src-tauri/src/assistant/events.rs. */
export interface EventAt {
  day: string | null;
  start: string | null;
  end: string | null;
  zone: string | null;
  zone_unread: boolean;
}

/** A change that isn't written down yet. Only handed back. */
export interface AssistantDraft {
  change: AssistantChange;
  reason: string;
  based_on: string[];
}

export interface AssistantLog {
  entries: AssistantEntry[];
  /** How many changes in the whole log can be undone. */
  standing: number;
}

/** One part of PM as its own help and settings list describe it. Mirrors `Part` in
 *  src-tauri/src/assistant/about_pm.rs. */
export interface PmGuidePart {
  name: string;
  text: string;
  /** More words somebody might use for it. */
  words: string;
  /** What a link to it opens (`lib/pmGuide.ts`), and the way there in words. */
  place: string | null;
  way: string | null;
}

/** What PM says about itself, sent along with a question about it. Mirrors `Guide`, there too. */
export interface PmGuide {
  parts: PmGuidePart[];
  tabs: string[];
  hidden_tabs: string[];
  settings: string[];
}

/** What PM has recorded about itself on this computer; mirrors `commands::own_record::OwnRecord`. */
export interface OwnRecord {
  on: boolean;
  /** Whether what the person does is recorded too. `null` until they were asked. */
  actions: boolean | null;
  /** When the oldest run in it began, in unix seconds. */
  since: number | null;
  runs: number;
  /** Runs that stopped without closing. */
  cut: number;
  failures: number;
  slow: number;
  froze: number;
  /** What the person did, and the minutes PM was in use, if they had that recorded. */
  did: number;
  minutes: number;
  /** How many lines the assistant's log holds. */
  asked: number;
}

/** The assistant's log; mirrors `commands::own_record::AskedLog`. */
export interface AskedLog {
  on: boolean;
  /** All there are; `lines` is only the newest. */
  count: number;
  lines: AskedLine[];
}

export interface AskedLine {
  id: number;
  /** Unix seconds, as in each step. */
  at: number;
  line: string;
  steps: { at: number; label: string; said: string }[];
  /** The whole of it as text, to hand over just this one. */
  text: string;
}

/** What the page tells of a line in the Focus box; mirrors `asked::Step::from_page`. */
export type AskedStep = "picked" | "yes" | "no" | "handed" | "failed";

/** One of the person's own places (`your_places.rs`, #1707). Where it is stays in Rust. */
export type OwnPlaceKind = "home" | "work" | "other";
export type OwnPlaceExact = "spot" | "postcode" | "town";
export interface OwnPlace {
  id: number;
  name: string;
  kind: OwnPlaceKind;
  exact: OwnPlaceExact;
  /** In words, once the list of towns is here. */
  town: string | null;
  /** "you", or the id of the mod that offered it. */
  source: string;
  confirmed: boolean;
}

/** What PM found for the words of where a place is. */
export type FoundPlace =
  | { what: "here"; exact: OwnPlaceExact; town: string | null }
  /** A list may say: of this country, or of the world's towns where that is empty. */
  | { what: "needs"; country: string }
  | { what: "unknown" }
  /** A position with no town near it, and the exact spot isn't to be kept. */
  | { what: "no_town" };

/** Where a place is that a mod offers: longitude, then latitude. */
export interface OfferedAt {
  at: readonly [number, number];
  exact: OwnPlaceExact;
}

/** PM's word on a mod's places: one for each, in their order. */
export interface OfferedViews {
  /** The list of the world's towns is here. */
  towns: boolean;
  /** The town it is in, and what the person calls the one they have there already. */
  places: { town: string | null; known: string | null }[];
}

/** One the person ticked, with what they made of it. */
export interface TickedPlace {
  name: string;
  kind: OwnPlaceKind;
  place: OfferedAt;
  spot: boolean;
}

/** A page of Notion named in an outcome (Rust `notion::bring::Named`). */
export interface NotionNamed {
  title: string;
  /** Its document, by its lasting name. */
  doc: string | null;
  why: string | null;
}

/** How far bringing pages over is, and what came of it (Rust `notion::bring::Progress`). */
export interface NotionProgress {
  done: number;
  known: number;
  now: string | null;
  added: number;
  /** In PM already. */
  same: number;
  /** Rows that are only in their database's table. */
  inside: number;
  pictures: number;
  files: number;
  failed: NotionNamed[];
  failed_in_all: number;
  /** Files that pages name and that aren't in the export. */
  missed: number;
  missed_in: NotionNamed[];
}

/** How the last run ended (Rust `notion::run::Outcome`). */
export interface NotionOutcome {
  ended: "done" | "stopped" | "failed" | "closed";
  at: string;
  why: string | null;
  progress: NotionProgress;
}

/** A page at the top of an export (Rust `notion::run::RootRow`). */
export interface NotionRoot {
  /** Its place among all pages, which names it to Rust. */
  n: number;
  title: string;
  database: boolean;
  /** How many documents it and everything in it becomes, and how many of them are in PM. */
  documents: number;
  there: number;
  /** Rows that are only a line in a table. */
  rows: number;
}

/** An export to choose from (Rust `notion::run::Shown`). */
export interface NotionExport {
  id: string;
  pages: NotionRoot[];
  /** Files that no page names. */
  unnamed: number;
}

/** What PM is doing with a Notion export (Rust `notion::run::Status`). */
export interface NotionStatus {
  doing: "nothing" | "reading" | "bringing";
  /** How many of how many pages are read. */
  read: number;
  of: number;
  progress: NotionProgress;
  /** Why the last file couldn't be read. */
  trouble: string | null;
  export: NotionExport | null;
  last: NotionOutcome | null;
  /** Where files go that aren't pictures. */
  folder: string | null;
}
