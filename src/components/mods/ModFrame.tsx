// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mod's sealed frame under the band PM draws for it (Mods spec §1.4).
//
// - The band shows the mod's name as React text and its tier badge. It sits above the frame and
//   outside it, so nothing the mod draws can cover it, and a mod's page can't pass itself off as a PM
//   dialog. It carries no links. Its one button, "About this mod", is PM's and appears only when the
//   mod wrote help or a description: it opens ModAbout over the frame (B7), under a copy of this
//   band, and the frame keeps running beneath it.
// - The frame is `<iframe src sandbox="allow-scripts" allow="">` and nothing more: the ESLint fence
//   allows an iframe only here and only in that shape (INVARIANTS.md I-24). Its `src` is the one-time
//   entry URL `mod_frame_open` mints, set once; a new session gets a new element (keyed by session).
// - A second `load` means the frame navigated. PM closes the session and drops the frame: main's
//   frame-src allows every mod's path, and a frame that could load another page could load another
//   mod's code under this one's grants.
// - The load count isn't the wall that keeps another document out of the frame, since a page that
//   navigates away before its own `load` hands "first load" to the next one, and the port to
//   whichever document connects first. What decides which documents can get in at all is in Rust
//   and the engine: main's frame-src names only the mod origins (WebKit enforces it on a frame's own
//   navigation, measured; the sealed-frame job measures data: and blob: on every engine), the
//   navigation guard admits a pmmod page only as a pending entry URL (WebKit), the scheme renders a
//   page only for its one-time token, and the sinkhole (Linux, Windows) or the content rule list
//   (macOS) takes every web URL off the network. So the next document can only be about:blank or
//   the engine's own error page, and neither runs anyone's script.
// - The bridge is modBridge.ts. The mod is the session's: PM calls under the session it opened for
//   this frame, never anything a message names.
// - A frame that floods (one call more than MAX_IN_FLIGHT waiting, or a burst past the flood gate)
//   has its port closed and its session ended, and PM says so where the frame was.
// - The backend answers each call with a value, a refusal (`MOD-####`), or a page action it has
//   authorised, which PM performs here from what only the page holds (`theme.get`: PM's live theme;
//   `ui.openDocument`: PM's own document reader, on a document the backend found readable;
//   `secrets.set`: PM's key field, `notify`: a notice strip, `ui.openTaskEditor`: PM's task editor,
//   `ui.openMapData`: PM's "Map data" window and `ui.openPerson`: PM's People tab on somebody, all drawn
//   by whatever provides `ModPageHooksContext`, and an answer of PM's own failure when nothing does). The
//   action and its arguments come from the backend, never from the frame. The vectors and the map's
//   squares come back as bytes, which are transferred to the frame, not copied.
// - Events (spec §1.5): `mod_frame_open` is given a channel, and Rust keeps it with the session and
//   sends only what the mod's grants allow, so this page forwards every event it receives and
//   decides nothing. They wait in an `EventPump` until the frame's port exists, then go over it in
//   order; the frame's `{ ack }` is relayed to Rust, which is what bounds a slow frame. `theme.changed`
//   starts here: PM's theme snapshot is the page's, so when it changes each frame's session is
//   posted it (`modThemeChanged`) and Rust tells the frame, if its mod may hear it. `map.showPlace` starts
//   here too: a press of "Show on map" on a record in People opened this tab, and waits outside
//   (showPlace.ts) until this frame has asked for its port. Rust sends nothing to a frame that hasn't loaded,
//   so that is the first moment it can be told. It is handed over once (`modShowPlace`).
// - A height request is a number PM clamps. Nothing a mod sends ever becomes an attribute, a class, a
//   style string or markup.
// - FIRST USE (spec §1.5). A call the backend refuses with MOD-2002 and a `permission` is a mod using
//   something it declared and the person hasn't answered. The call is HELD (it still counts as in
//   flight, so a mod can't pile up more than MAX_IN_FLIGHT of them) while PM asks in its own dialog
//   (ModPermissionPrompt); the answer is recorded through `mod_permission_decide`, and after an Allow
//   the call is made once more under the same session. A No tells the mod it isn't granted; "Not now"
//   gives it the backend's MOD-2002 as it was and is remembered for this session, so a mod that calls
//   in a loop gets one question, not one per call. Only the backend's own reply can start a question:
//   a frame's `refuse` message is a refusal the page sends back to it and never asks anything.
//
// - A QUESTION OF PM'S OWN (K1, K5). A call the backend answers MOD-2003 waits for the person's yes: the
//   reply carries `{token, summary}`, which are the page's and never the frame's. PM asks in
//   ModConfirmDialog (one at a time per frame; Escape and closing mean Decline), sends the answer to
//   `mod_confirm` with the token, and relays what Rust answers as the frame's answer. The frame is told
//   nothing of the question while it is open. Every way the session ends (a pause, a close, a flood
//   stop, this frame's unmount) takes the dialog down with it and answers nothing: Rust has already
//   revoked the token.
// - MOD-5007 (the document engine isn't set up): the frame is told as it is, and PM shows its own strip
//   with a "Set it up" button that takes the person to the Documents tab. PM provisions nothing for a mod.
// - SUSPEND (K5). A frame's `{ flushed: true }` answer to `lifecycle.suspend` is relayed to Rust
//   (`mod_frame_flushed`), which is what a waiting pause, update, uninstall, vault switch, lock, quit or
//   tab switch is waiting on; Rust holds the deadline. This component only relays it: whoever retires
//   the frame (ModTabHost for a tab switch) keeps it mounted until the wait is over.
// - While mounted it keeps the frozen-page watchdog's heartbeat going (`modWatchdog.ts`).
// - ModTab (the mod's tab) and FocusModPanel (a panel that opens its mod in place) mount it, and only while
//   the mod's row says it can run and the Mods notice is accepted on this computer (ModsDisclaimerGate;
//   nothing else may mount it). The frame's
//   session ends when the frame unmounts (a tab switch, the lock, a pause that changes the row) and
//   when the backend says `session.closed`: the owner is told through `onClosed` and decides what
//   replaces the frame. A store that closes under a mounted frame sends no goodbye, so the owner
//   unmounts it (ModTab does, on the vault fault).

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  modCall,
  modSaveFile,
  modSavePicture,
  modConfirm,
  modEventsAck,
  modFrameClose,
  modFrameFlushed,
  modFrameOpen,
  modPermissionDecide,
  modHandEvents,
  modShowPlace,
  modThemeChanged,
} from "../../lib/ipc";
import { MOD_TAB_HELP_ID } from "../../lib/nav";
import { failureText, type AiOwnKey, type ModHelpEntry } from "../../lib/modsTypes";
import { frameMounted } from "../../lib/modWatchdog";
import { useTopmostModalDialog } from "../../lib/useDialogLayer";
import { useReader } from "../../lib/reader";
import type { HeldPress } from "../../lib/heldPress";
import { useTheme } from "../../theme";
import { Button } from "../ui/Button";
import { Callout } from "../ui/Callout";
import { cn } from "../ui/cn";
import { ModAbout } from "./ModAbout";
import { ModConfirmDialog } from "./ModConfirmDialog";
import {
  ModPageHooksContext,
  readMapArea,
  readMapCountry,
  readNotice,
  readPerson,
  readSecretAsk,
  readBookingsHad,
  readDocumentsWanted,
  readPeopleWanted,
  readFileToSave,
  readPicture,
  readPlacesOffered,
  readTaskEditorRequest,
  type ModPageHooks,
  type ModSource,
} from "./modPageHooks";
import { ModPermissionPrompt } from "./ModPermissionPrompt";
import { hasAbout } from "./modText";
import { FrameVoice } from "./frameVoice";
import { TierBadge } from "./TierBadge";
import {
  EventPump,
  FOCUS_HEIGHT,
  FloodGate,
  INTERNAL_MESSAGE,
  MAX_IN_FLIGHT,
  MOD_ERRORS,
  PageRefusal,
  PORT_MESSAGE,
  callError,
  callResult,
  errorText,
  isConnectRequest,
  readEvent,
  readPortMessage,
  readReply,
  refusal,
  type BackendReply,
  type PageAction,
} from "./modBridge";
import { confirmationOf, type Confirmation } from "./modConfirmReply";
import { themeSnapshot, type ModThemeAxes } from "./modTheme";
import { said } from "../../lib/said";
import { say } from "../../kit/lib/words";

/** A mod's trust tier (spec §1.1), as the backend names it. */
export type ModTier = "first" | "second" | "third";

export interface ModFrameProps {
  /** The installed mod's id, from PM's own list. */
  modId: string;
  /** The mod's name, shown in the band as text. */
  name: string;
  tier: ModTier;
  /** The backend ended this frame's session (`session.closed`), with its reason (`paused`,
   *  `uninstalled`, `replaced`, or null when it sent none PM reads). Called once the goodbye has
   *  been forwarded to the frame; the frame stays on screen until the owner replaces it. */
  onClosed?: (reason: string | null) => void;
  /** What the mod's maker wrote about it (the manifest's description and help). When there is
   *  something to show, the band offers "About this mod". */
  about?: { description: string; help: readonly ModHelpEntry[]; credit?: string };
  /** A press for this frame ("Show on map", "Add to"), until `onHeldTaken` says it was handed over. */
  held?: HeldPress | null;
  onHeldTaken?: (press: HeldPress) => void;
  /** The frame stands in the mod's panel on Focus, opened by this line of its own, and not in its tab. */
  onFocus?: { line: string };
}

export function ModFrame(props: ModFrameProps) {
  // Another mod is another frame: remount, so no session, state or element carries over.
  return <SealedFrame key={props.modId} {...props} />;
}

/** How long a page on Focus takes to have what it shows, from the first height it says. */
const OPENING_MS = 1500;

/** Why PM stopped a frame. */
type StopReason = "navigated" | "flooded";

const STOPPED: Record<StopReason, string> = {
  navigated: say("This mod reloaded itself and was stopped."),
  flooded: say("This mod sent PM too many requests at once and was stopped."),
};

type Phase =
  | { kind: "opening" }
  | { kind: "open"; session: string; entryUrl: string }
  | { kind: "stopped"; reason: StopReason }
  | { kind: "failed"; message: string };

/** One session's live state. Kept out of React state so every handler sees a change at once. */
interface Live {
  session: string;
  loads: number;
  port: MessagePort | null;
  inFlight: number;
  ended: boolean;
  /** The backend has said this session is over (`mod.paused` / `session.closed`). Unlike `ended` the
   *  port stays open, so the goodbye itself still reaches the frame, but no answer is performed. */
  over: boolean;
  /** Every message with an id (and every ack) spends a token; a frame that runs it dry is flooding. */
  flood: FloodGate;
  /** The backend's events for this session, held until the port exists and sent over it after. */
  events: EventPump;
  /** What PM listens to for a text box of this frame's. */
  voice: FrameVoice;
}

/** A new session's live state. Its events post to its port through [`reply`], which does nothing
 *  once the session has ended. */
function newLive(session: string, frame: () => Element | null): Live {
  const live: Live = {
    session,
    loads: 0,
    port: null,
    inFlight: 0,
    ended: false,
    over: false,
    flood: new FloodGate(performance.now()),
    events: new EventPump((event) => reply(live, event)),
    voice: new FrameVoice(session, frame),
  };
  return live;
}

/** A rejection's text, for the "couldn't start" note (PM's own backend message). */
function reasonOf(e: unknown): string {
  return errorText(
    typeof e === "string" ? e : e instanceof Error ? e.message : say("PM refused that call."),
  );
}

/** Closing is idempotent and best-effort: a session whose frame is gone has nobody left to call it,
 *  since only PM's page knows it. */
function closeQuietly(session: string) {
  modFrameClose(session).catch(() => {});
}

function endSession(live: Live) {
  if (live.ended) return;
  live.ended = true;
  live.port?.close();
  live.port = null;
  live.voice.close();
  closeQuietly(live.session);
}

/** Post `message` to the frame's port, moving each of `transfer` (the vectors' buffer, a square's)
 *  rather than copying it. */
function reply(live: Live, message: unknown, transfer: Transferable[] = []) {
  if (live.ended || !live.port) return;
  try {
    live.port.postMessage(message, transfer);
  } catch {
    // Every answer is plain JSON, or views over a buffer PM owns, from the backend or the page, so
    // this can't fail to clone; if it ever did, the frame's call simply goes unanswered.
  }
}

/** What the page can do for a page action: PM's live theme, and its own reader. */
interface PageContext {
  theme: ModThemeAxes;
  openDocument: (id: number) => void;
  /** The mod this frame is, as PM's own list has it: what a key field or a notice names. */
  source: ModSource;
  /** What draws `secrets.set`'s field and `notify`'s strip (`modPageHooks.ts`). */
  hooks: ModPageHooks;
  /** Where this frame stands, for `ui.where`. */
  onFocus: { line: string } | undefined;
  /** A call was answered MOD-5007: PM shows its own "Set it up". */
  onEngineMissing: () => void;
}

/** Whether the system's window for saving something of a mod's is open. */
let saving = false;

/** What the page answers for an action the backend authorised, or a promise of it. The arguments are the
 *  backend's (it checked them), but they cross IPC as JSON, so each action reads its own as untrusted. */
function performPageAction(
  action: PageAction,
  args: unknown,
  ctx: PageContext,
  { session, voice }: Live,
): unknown {
  switch (action) {
    case "theme.get":
      return themeSnapshot(document.documentElement, ctx.theme);
    case "ui.where":
      return ctx.onFocus ? { on: "focus", line: ctx.onFocus.line } : { on: "tab", line: null };
    case "ui.openDocument": {
      const id = (args as { id?: unknown } | null)?.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
        throw new Error("ui.openDocument: not a document id");
      }
      ctx.openDocument(id);
      return null;
    }
    case "secrets.set": {
      // PM's own field for one of the mod's declared slots. The mod is told only whether PM held a
      // key when it asked; the key never comes back to a frame.
      const ask = readSecretAsk(args);
      if (!ctx.hooks.askSecret) throw new Error("secrets.set: nothing to show the field with");
      ctx.hooks.askSecret(ctx.source, ask);
      return { set: ask.set };
    }
    case "notify": {
      const notice = readNotice(args);
      if (!ctx.hooks.showNotice) throw new Error("notify: nothing to show the strip with");
      ctx.hooks.showNotice(ctx.source, notice);
      return null;
    }
    case "ui.openTaskEditor": {
      // PM's own editor, opened at once: the call does not wait for it to close (the frame re-reads on
      // `tasks.changed`). Only the page knows whether one is already open.
      const request = readTaskEditorRequest(args);
      if (!ctx.hooks.openTaskEditor) {
        throw new Error("ui.openTaskEditor: nothing to open the editor with");
      }
      if (!ctx.hooks.openTaskEditor(ctx.source, request)) {
        throw new PageRefusal("rateLimited", say("PM already has a task open for this mod."));
      }
      return { opened: true };
    }
    case "ui.openMapData": {
      // PM's own window, which lives on when this tab closes. One already open simply stays open. Only
      // the page knows what else is open.
      const country = readMapCountry(args);
      const area = country === undefined ? readMapArea(args) : undefined;
      if (!ctx.hooks.openMapData)
        throw new Error("ui.openMapData: nothing to open the window with");
      const opened =
        country === undefined
          ? ctx.hooks.openMapData(ctx.source, area)
          : ctx.hooks.openMapData(ctx.source, undefined, country);
      if (!opened) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the Map data window now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "ui.openPerson": {
      // PM's own People tab. A pin can outlive its person, and the mod isn't told whether this one did.
      const person = readPerson(args);
      if (!ctx.hooks.openPerson) throw new Error("ui.openPerson: nothing to open People with");
      ctx.hooks.openPerson(person);
      return { opened: true };
    }
    case "ui.openCalendarSync": {
      // PM's own window too. The mod isn't told what is chosen there but by `calendar.sync.get`.
      if (!ctx.hooks.openCalendarSync) {
        throw new Error("ui.openCalendarSync: nothing to open the window with");
      }
      if (!ctx.hooks.openCalendarSync(ctx.source)) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the Google Calendar window now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "ui.pickCalendarEvents": {
      // PM's own list. What is ticked in it goes from the backend to this session's frame, so nothing of the
      // calendar passes through here.
      if (!ctx.hooks.pickCalendarEvents) {
        throw new Error("ui.pickCalendarEvents: nothing to open the list with");
      }
      if (!ctx.hooks.pickCalendarEvents(ctx.source, session)) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the list of repeating events now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "ui.pickBookings": {
      // As above: PM's own list, and what is ticked in it goes from the backend to this session's frame. What
      // the mod has already goes to that list alone.
      if (!ctx.hooks.pickBookings) {
        throw new Error("ui.pickBookings: nothing to open the list with");
      }
      if (!ctx.hooks.pickBookings(ctx.source, session, readBookingsHad(args))) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the list of flights and stays now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "ui.pickDocuments": {
      // The same for documents. What they are wanted for goes to PM's list alone.
      if (!ctx.hooks.pickDocuments) {
        throw new Error("ui.pickDocuments: nothing to open the list with");
      }
      if (!ctx.hooks.pickDocuments(ctx.source, session, readDocumentsWanted(args))) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the list of your documents now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "ui.pickDocumentText": {
      // The same list for one document. Its text goes from the backend to this session's frame.
      if (!ctx.hooks.pickDocumentText) {
        throw new Error("ui.pickDocumentText: nothing to open the list with");
      }
      if (!ctx.hooks.pickDocumentText(ctx.source, session, readDocumentsWanted(args))) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the list of your documents now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "ui.pickPeople": {
      // PM's own list of people. Who is at the event is shown there, and the mod isn't told.
      if (!ctx.hooks.pickPeople) {
        throw new Error("ui.pickPeople: nothing to open the list with");
      }
      if (!ctx.hooks.pickPeople(ctx.source, session, readPeopleWanted(args))) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the list of people now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "places.offer": {
      // PM's own list of them, for the person to tick. What comes of it the mod isn't told.
      if (!ctx.hooks.offerPlaces) {
        throw new Error("places.offer: nothing to open the list with");
      }
      if (!ctx.hooks.offerPlaces(ctx.source, session, readPlacesOffered(args))) {
        throw new PageRefusal(
          "rateLimited",
          say("PM can't open the list of places now: something else is open."),
        );
      }
      return { opened: true };
    }
    case "ui.savePicture": {
      // The system's own window for saving, one at a time. The frame hears how it ended, not where the picture went.
      const { name, png } = readPicture(args);
      return saveOne(() => modSavePicture(name, png));
    }
    case "ui.saveFile": {
      const { name, json } = readFileToSave(args);
      return saveOne(() => modSaveFile(name, json));
    }
    case "voice.start":
      return voice.start(args);
    case "voice.stop":
      return voice.stop(args);
  }
}

/** Have the system ask where something goes, unless it is asking already. */
function saveOne(save: () => Promise<boolean>): Promise<{ saved: boolean }> {
  if (saving) {
    throw new PageRefusal("rateLimited", say("Something else is being saved. Finish that first."));
  }
  saving = true;
  return save()
    .then(
      (saved) => ({ saved }),
      (e: unknown) => {
        throw new PageRefusal("internal", String(e));
      },
    )
    .finally(() => (saving = false));
}

/** Send the frame the backend's answer to call `id`, performing it first when it is a page action. */
function answerCall(live: Live, id: number, backend: BackendReply, ctx: PageContext) {
  // The backend stops a call in flight when its session ends (a pause, an uninstall, the lock, a
  // vault switch, the flood stop), but only up to its own answer: a page action authorised before
  // the end would still open the reader here, for a frame PM has already stopped. Nothing is done
  // for a session that is over.
  if (live.ended || live.over) return;
  switch (backend.kind) {
    case "value":
      reply(live, callResult(id, backend.value));
      return;
    case "error":
      if (backend.error.code === MOD_ERRORS.engineNotReady) ctx.onEngineMissing();
      reply(live, callError(id, backend.error));
      return;
    case "binary":
      // The views share one buffer, which moves to the frame: PM keeps no copy of the vectors.
      reply(live, callResult(id, backend.vectors), [backend.buffer]);
      return;
    case "square":
      reply(live, callResult(id, { status: "ok", data: backend.data }), [backend.data]);
      return;
    case "page": {
      const did = (result: unknown) => reply(live, callResult(id, result));
      // A refusal the page itself makes (an editor already open) is the frame's to read; anything
      // else is PM's own failure.
      const refused = (e: unknown) =>
        reply(
          live,
          callError(
            id,
            e instanceof PageRefusal
              ? refusal(e.code, e.message)
              : refusal("internal", INTERNAL_MESSAGE),
          ),
        );
      try {
        const result = performPageAction(backend.action, backend.args, ctx, live);
        if (result instanceof Promise) result.then(did, refused);
        else did(result);
      } catch (e) {
        refused(e);
      }
      return;
    }
  }
}

/** How a first-use question ended: recorded yes, recorded no, left unanswered, or moot because the
 *  session ended while it was open. */
type Outcome = "allowed" | "denied" | "later" | "gone";

/** The permission a MOD-2002 reply asks about, if it is one worth asking about: the backend names a
 *  permission by its id, so anything else (no id, a malformed one) goes to the mod as it is. */
function permissionToAsk(reply: BackendReply): string | null {
  if (reply.kind !== "error" || reply.error.code !== MOD_ERRORS.needsPrompt) return null;
  const permission = reply.error.permission;
  return typeof permission === "string" && /^[a-z][a-z0-9._-]{0,63}$/.test(permission)
    ? permission
    : null;
}

/** How PM's own yes/no ended: the person's answer, or `gone` when the session ended while it was open
 *  (Rust has revoked the token; nothing more is sent), or `busy` when a question is already open. */
type ConfirmChoice = "accept" | "decline" | "gone" | "busy";

/** What a call may ask the page to put to the person. */
interface Prompts {
  /** The first-use question for a permission. */
  ask: (permission: string) => Promise<Outcome>;
  /** PM's yes/no for a MOD-2003. The dialog stays up, waiting, until [`Prompts.closeConfirm`]. */
  confirm: (question: Confirmation) => Promise<ConfirmChoice>;
  closeConfirm: () => void;
}

/** One call from the frame, start to answer: the backend's reply, and for a first-use refusal the
 *  question, held until the person answers, then a single retry after a yes; and for a MOD-2003 PM's
 *  own yes/no, whose answer Rust acts on. */
async function runCall(
  live: Live,
  message: { id: number; method: string; args: string },
  page: { current: PageContext },
  prompts: Prompts,
): Promise<void> {
  const { ask } = prompts;
  // The question a MOD-2003 carries is read from the raw reply (`modConfirmReply.ts`): it is the page's
  // and is never part of what the frame is answered.
  let confirm: Confirmation | null = null;
  const call = async () => {
    const raw = await modCall(live.session, message.method, message.args);
    confirm = confirmationOf(raw);
    return readReply(raw, said);
  };
  let backend = await call();
  const permission = permissionToAsk(backend);
  if (permission !== null) {
    const outcome = await ask(permission);
    // The session ended while the question was open: nothing is sent to a frame PM has stopped.
    if (outcome === "gone" || live.ended || live.over) return;
    if (outcome === "allowed") backend = await call();
    else if (outcome === "denied") {
      backend = {
        kind: "error",
        error: refusal("notGranted", say("That permission is off for this mod.")),
      };
    }
    // "later": the backend's own MOD-2002 stands.
  }
  const question: Confirmation | null = confirm;
  if (backend.kind === "error" && question) {
    const { token } = question;
    const choice = await prompts.confirm(question);
    // The session ended while the question was open: Rust revoked the token with it, and nothing is
    // sent to a frame PM has stopped.
    if (choice === "gone" || live.ended || live.over) return;
    try {
      // A second question while one is open is never drawn: its token is burnt with a no.
      backend = readReply(await modConfirm(token, choice === "accept"), said);
    } finally {
      if (choice !== "busy") prompts.closeConfirm();
    }
  }
  answerCall(live, message.id, backend, page.current);
}

/** The reason a `session.closed` carries, as a short string; null for anything else. The backend
 *  writes it, but it crossed IPC as JSON, so it is read as untrusted. */
function closeReason(payload: unknown): string | null {
  const reason = (payload as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" && reason.length <= 32 ? reason : null;
}

function SealedFrame({
  modId,
  name,
  tier,
  onClosed,
  about,
  held = null,
  onHeldTaken,
  onFocus,
}: ModFrameProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "opening" });
  /** The session whose frame has its port: from then on it can be told things. */
  const [connected, setConnected] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const aboutButton = useRef<HTMLButtonElement>(null);
  const canAbout = about !== undefined && hasAbout(about.description, about.help);
  const closeAbout = useCallback(() => setAboutOpen(false), []);
  // Focus goes back to the button that opened the panel once the panel is gone (and only then: not
  // on first render, and not when the mod stops offering it).
  const aboutWasOpen = useRef(false);
  useEffect(() => {
    if (aboutOpen) aboutWasOpen.current = true;
    else if (aboutWasOpen.current) {
      aboutWasOpen.current = false;
      aboutButton.current?.focus();
    }
  }, [aboutOpen]);
  const onClosedRef = useRef(onClosed);
  useLayoutEffect(() => {
    onClosedRef.current = onClosed;
  });
  const [asked, setHeight] = useState<number | null>(null);
  const height = onFocus ? Math.min(asked ?? FOCUS_HEIGHT.start, FOCUS_HEIGHT.most) : asked;
  const frameRef = useRef<HTMLIFrameElement>(null);
  // On Focus the page is long, and what just grew may reach below the window: it is seen whole while it opens, which
  // takes a page a step or two ("Opening…", then what it has), and after that only while the person is in it.
  const opening = useRef(0);
  useEffect(() => {
    const frame = frameRef.current;
    if (!onFocus || asked === null || frame === null) return;
    opening.current ||= Date.now() + OPENING_MS;
    if (Date.now() < opening.current || document.activeElement === frame) {
      frame.scrollIntoView?.({ block: "nearest" });
    }
  }, [onFocus, asked]);
  const liveRef = useRef<Live | null>(null);

  // First-use questions (see the header). `asking` is what is on screen, oldest first; the calls
  // held for each permission wait in `waitingRef` and are all released by its one answer. `snoozed`
  // holds the permissions left unanswered this session, which are not asked about again.
  const [asking, setAsking] = useState<string[]>([]);
  const [deciding, setDeciding] = useState(false);
  const [decideError, setDecideError] = useState<string | null>(null);
  const waitingRef = useRef(new Map<string, Array<(outcome: Outcome) => void>>());
  const snoozedRef = useRef(new Set<string>());

  const settle = useCallback((permission: string, outcome: Outcome) => {
    const waiters = waitingRef.current.get(permission) ?? [];
    waitingRef.current.delete(permission);
    if (outcome === "later") snoozedRef.current.add(permission);
    setAsking((queue) => queue.filter((p) => p !== permission));
    setDeciding(false);
    setDecideError(null);
    for (const release of waiters) release(outcome);
  }, []);

  // PM's own yes/no for a MOD-2003 (see the header): at most one at a time per frame. `confirmRef`
  // is the call waiting on it; `confirming` is what is on screen.
  const [confirming, setConfirming] = useState<{
    summary: string;
    working: boolean;
    /** The modal dialog that was topmost when the question came, which it stacks inside (see below). */
    over: HTMLElement | null;
  } | null>(null);
  const confirmRef = useRef<((choice: ConfirmChoice) => void) | null>(null);
  // With another modal dialog up (Settings, the command palette), the question is drawn INSIDE it, as
  // the link notice is: the lower dialog then has something nested in it, so it is no longer the
  // topmost, ignores Escape and Tab, and stays inert until the question is answered. Only read while
  // no question is open, or PM's own dialog would find itself as the one to go inside.
  const topmost = useTopmostModalDialog();
  const topmostBefore = useRef(topmost);
  if (confirming === null) topmostBefore.current = topmost;
  const confirm = useCallback(
    (question: Confirmation) =>
      new Promise<ConfirmChoice>((resolve) => {
        // Rust allows one outstanding question per session, so a second is a double dispatch: it is
        // never drawn, and its token is burnt with a no.
        if (confirmRef.current) {
          resolve("busy");
          return;
        }
        confirmRef.current = resolve;
        setConfirming({ summary: question.summary, working: false, over: topmostBefore.current });
      }),
    [],
  );
  const closeConfirm = useCallback(() => {
    confirmRef.current = null;
    setConfirming(null);
  }, []);
  const dropConfirm = useCallback(() => {
    const waiting = confirmRef.current;
    confirmRef.current = null;
    setConfirming(null);
    waiting?.("gone");
  }, []);
  function answerConfirm(accept: boolean) {
    const waiting = confirmRef.current;
    if (!waiting || confirming?.working) return;
    setConfirming((c) => (c ? { ...c, working: true } : c));
    waiting(accept ? "accept" : "decline");
  }
  // A MOD-5007 was answered: PM's own strip offers the way to the engine's setup.
  /** A press of "Add to" came to nothing: said in PM's strip. */
  const [notHanded, setNotHanded] = useState(false);
  const [engineMissing, setEngineMissing] = useState(false);

  /** The session is over (or the frame was stopped): every held call is released unanswered and the
   *  question comes down. */
  const dropQuestions = useCallback(() => {
    const held = [...waitingRef.current.values()].flat();
    waitingRef.current.clear();
    setAsking([]);
    setDeciding(false);
    setDecideError(null);
    for (const release of held) release("gone");
    dropConfirm();
  }, [dropConfirm]);
  useEffect(() => dropQuestions, [dropQuestions]);

  const ask = useCallback((permission: string): Promise<Outcome> => {
    if (snoozedRef.current.has(permission)) return Promise.resolve("later");
    return new Promise((resolve) => {
      const waiting = waitingRef.current.get(permission);
      if (waiting) {
        waiting.push(resolve);
        return;
      }
      waitingRef.current.set(permission, [resolve]);
      setAsking((queue) => [...queue, permission]);
    });
  }, []);

  async function answerQuestion(allow: boolean, capUsd?: number, ownKey?: AiOwnKey) {
    const permission = asking[0];
    if (permission === undefined || deciding) return;
    setDeciding(true);
    setDecideError(null);
    try {
      // The money prompt's monthly limit rides with the yes, written in the same transaction.
      // So does the answer about the person's own key, with what the question showed.
      if (ownKey) {
        const { provider, terms } = ownKey;
        await modPermissionDecide(modId, permission, allow, capUsd, { provider, terms });
      } else if (capUsd === undefined) await modPermissionDecide(modId, permission, allow);
      else await modPermissionDecide(modId, permission, allow, capUsd);
    } catch (e) {
      // Nothing was recorded: the question stays, with the backend's reason, and can be tried again
      // or left ("Not now").
      setDeciding(false);
      setDecideError(failureText(e, say("PM couldn't save that.")));
      return;
    }
    // A no that was only about the key leaves the AI allowed: the held call runs again, and PM's
    // own refusal says why if nothing else can answer it.
    settle(permission, allow || ownKey?.aiAllowed ? "allowed" : "denied");
  }
  // What a page action reads: the theme on screen when the answer is made, not when the frame's
  // listener was set up, and the app's own document reader.
  const theme = useTheme();
  // The reader is the app's own (the Map opens it the same way), reached through the provider
  // that wraps every view.
  const { openReaderById } = useReader();
  const hooks = useContext(ModPageHooksContext);
  const source: ModSource = { modId, name, tier };
  const onEngineMissing = useCallback(() => setEngineMissing(true), []);
  const pageRef = useRef<PageContext>({
    theme,
    openDocument: openReaderById,
    source,
    hooks,
    onFocus,
    onEngineMissing,
  });
  useLayoutEffect(() => {
    pageRef.current = {
      theme,
      openDocument: openReaderById,
      source,
      hooks,
      onFocus,
      onEngineMissing,
    };
  });

  // While this frame is mounted the page proves to PM that it is alive (the frozen-page watchdog: a
  // mod that starves this page's thread is paused, and the page reloaded). From the mount, before the
  // session exists, so PM's clock starts with a real heartbeat.
  useEffect(() => frameMounted(), []);

  // One session per mount. Under StrictMode's mount-unmount-mount the first open may resolve after its
  // cleanup ran; that session is closed the moment it arrives.
  useEffect(() => {
    let cancelled = false;
    // This open's session, once it exists. Events can't arrive before it does (Rust sends none until
    // the frame's page was served, which is after this resolves), and are dropped if they somehow do.
    let mine: Live | null = null;
    modFrameOpen(modId, (message) => {
      if (!mine) return;
      // Forwarded first, so the frame hears its goodbye; then nothing more is performed for it.
      mine.events.push(message);
      const event = readEvent(message);
      const name = event?.event;
      if (name === "mod.paused" || name === "session.closed") {
        mine.over = true;
        // A question about a call of a session that is over has nothing left to decide.
        dropQuestions();
      }
      if (name === "lifecycle.suspend") mine.voice.goes();
      if (name === "session.closed") onClosedRef.current?.(closeReason(event?.payload));
    }).then(
      (opened) => {
        if (cancelled) {
          closeQuietly(opened.session);
          return;
        }
        mine = newLive(opened.session, () => frameRef.current);
        liveRef.current = mine;
        setPhase({ kind: "open", session: opened.session, entryUrl: opened.entryUrl });
      },
      (e: unknown) => {
        if (!cancelled) setPhase({ kind: "failed", message: reasonOf(e) });
      },
    );
    return () => {
      cancelled = true;
      const live = liveRef.current;
      liveRef.current = null;
      if (live) endSession(live);
    };
  }, [modId, dropQuestions]);

  // A layout effect: it runs in the same task as the commit that mounts the frame, so the listener is
  // in place before the frame's first message (a task of its own) can arrive.
  const open = phase.kind === "open";
  useLayoutEffect(() => {
    if (!open) return;

    // The port closes, the session ends (Rust refuses whatever it still had in flight), and the frame
    // is replaced by PM's note.
    const stopFlooding = (live: Live) => {
      endSession(live);
      if (liveRef.current === live) liveRef.current = null;
      dropQuestions();
      setPhase({ kind: "stopped", reason: "flooded" });
    };

    const onPortMessage = (live: Live, data: unknown) => {
      if (live.ended) return;
      const message = readPortMessage(data);
      switch (message.kind) {
        case "resize":
          setHeight(message.height);
          return;
        case "ack":
          // Relayed as it is: Rust clamps it to what it sent. It costs a token like a call, so a
          // frame can't make PM's IPC its own by acknowledging in a loop.
          if (!live.flood.take(performance.now())) {
            stopFlooding(live);
            return;
          }
          modEventsAck(live.session, message.seq).catch(() => {});
          return;
        case "flushed":
          // The answer to `lifecycle.suspend`: paid for like any message, then relayed. Rust counts it
          // only for a session it asked, and holds the deadline whoever is waiting (the page's retire
          // of a tab, a pause, an uninstall, a quit). It waits only for a frame whose mod's manifest
          // says `"answersSuspend": true`, and one of those that never sends it is waited for until
          // that deadline and no longer; any other frame is not waited for at all (suspend.rs).
          if (!live.flood.take(performance.now())) {
            stopFlooding(live);
            return;
          }
          modFrameFlushed(live.session).catch(() => {});
          return;
        case "refuse":
          if (!live.flood.take(performance.now())) {
            stopFlooding(live);
            return;
          }
          reply(live, callError(message.id, message.error));
          return;
        case "call": {
          if (live.inFlight >= MAX_IN_FLIGHT || !live.flood.take(performance.now())) {
            stopFlooding(live);
            return;
          }
          live.inFlight += 1;
          void runCall(live, message, pageRef, { ask, confirm, closeConfirm })
            // The backend answers every refusal as a reply; a rejection is the IPC itself
            // failing, and its text is PM's, not the mod's to read.
            .catch(() => reply(live, callError(message.id, refusal("internal", INTERNAL_MESSAGE))))
            .finally(() => {
              live.inFlight -= 1;
            });
          return;
        }
        case "drop":
          return;
      }
    };

    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      // Only the frame PM mounted, and only while its origin is opaque, as every sealed frame's is: a
      // frame whose origin isn't "null" has lost its sandbox, and PM doesn't talk to it.
      if (!frame || event.source !== frame || event.origin !== "null") return;
      if (!isConnectRequest(event.data)) return;
      const live = liveRef.current;
      if (!live || live.ended || live.port) return;
      const channel = new MessageChannel();
      live.port = channel.port1;
      channel.port1.onmessage = (e: MessageEvent) => onPortMessage(live, e.data);
      frame.postMessage(PORT_MESSAGE, "*", [channel.port2]);
      // The events that came before the port, in order, then everything after.
      live.events.connect();
      setConnected(live.session);
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [open, ask, confirm, closeConfirm, dropQuestions]);

  // `theme.changed`: whenever PM's theme snapshot differs from the last one this frame was given, post
  // it for this frame's session (Rust decides whether its mod may hear it). The theme provider applies
  // its custom properties to the root in an effect of its own, which runs after this component's, so
  // the snapshot is taken when the root actually changes (a mutation observer) or, for an axis that
  // moved without the root's attributes doing so, a task after the render.
  const session = phase.kind === "open" ? phase.session : null;
  const themeCheck = useRef<() => void>(() => {});
  useEffect(() => {
    if (!session) return;
    const root = document.documentElement;
    // The baseline is what the frame can read for itself (`theme.get`) when the session starts.
    let last = JSON.stringify(themeSnapshot(root, pageRef.current.theme));
    const check = () => {
      const live = liveRef.current;
      if (!live || live.ended || live.session !== session) return;
      const snapshot = themeSnapshot(root, pageRef.current.theme);
      const text = JSON.stringify(snapshot);
      if (text === last) return;
      last = text;
      modThemeChanged(session, snapshot).catch(() => {});
    };
    themeCheck.current = check;
    const observer = new MutationObserver(check);
    observer.observe(root, { attributes: true });
    return () => {
      themeCheck.current = () => {};
      observer.disconnect();
    };
  }, [session]);
  const { mode, system, accent, colorblind, depth, reduceMotion } = theme;
  useEffect(() => {
    // A task after this render, so the provider's own effect has applied the root by then.
    const timer = setTimeout(() => themeCheck.current(), 0);
    return () => clearTimeout(timer);
  }, [session, mode, system, accent, colorblind, depth, reduceMotion]);

  // `map.showPlace`, or a picked event (`calendar.picked`): once this frame is there to hear it, and once only.
  useEffect(() => {
    const live = liveRef.current;
    if (!held || !live || live.ended || live.over || connected !== live.session) return;
    // The button that was pressed went with its record, and the keyboard with it. A frame may not be able to
    // take the keyboard by itself, so it is given it, unless the person has it somewhere else by now.
    if (document.activeElement === document.body) frameRef.current?.focus();
    if ("place" in held) modShowPlace(live.session, held.place).catch(() => {});
    else {
      const { calendarId, id } = held.event;
      const refused = () => {
        if (liveRef.current === live && !live.ended) setNotHanded(true);
      };
      setNotHanded(false);
      modHandEvents(live.session, calendarId, [id]).then((told) => told || refused(), refused);
    }
    onHeldTaken?.(held);
  }, [held, connected, onHeldTaken]);

  // PM listens for a text box in the frame, and the user went on in PM around it: the frame hears nothing of
  // that. The keyboard going into the frame isn't it.
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (e.target !== frameRef.current) liveRef.current?.voice.leftFrame();
    };
    const names = ["pointerdown", "keydown", "focusin"] as const;
    names.forEach((name) => window.addEventListener(name, outside, true));
    return () => names.forEach((name) => window.removeEventListener(name, outside, true));
  }, [open]);

  const onLoad = () => {
    const live = liveRef.current;
    if (!live || live.ended) return;
    live.loads += 1;
    if (live.loads > 1) {
      endSession(live);
      liveRef.current = null;
      dropQuestions();
      setPhase({ kind: "stopped", reason: "navigated" });
    }
  };

  return (
    // `data-help` is on the section because help mode can't see inside the frame: hovering the
    // page lands on the iframe element, and its nearest ancestor with one speaks for it.
    <section
      className="relative flex h-full min-h-0 flex-col"
      aria-label={say("Mod: {name}", { name })}
      data-help={MOD_TAB_HELP_ID}
    >
      {/* On Focus the panel around it says whose it is. */}
      {!onFocus && (
        <ModBand
          name={name}
          tier={tier}
          onAbout={canAbout ? () => setAboutOpen(true) : undefined}
          aboutRef={aboutButton}
        />
      )}
      {phase.kind === "open" && (
        <iframe
          key={phase.session}
          ref={frameRef}
          src={phase.entryUrl}
          sandbox="allow-scripts"
          allow=""
          title={name}
          className={cn(
            "block w-full scroll-my-3 border-0",
            height === null ? "min-h-0 flex-1" : "flex-none",
          )}
          style={height === null ? undefined : { height }}
          onLoad={onLoad}
        />
      )}
      {phase.kind === "open" && engineMissing && (
        // PM's own strip, and its own words: the mod's only part is that it called something that
        // needs the engine. PM sets nothing up for a mod; the person does, where PM sets it up.
        <Callout variant="strip" size="md" className="flex flex-none items-center gap-3">
          <span className="min-w-0 flex-1">
            {say("This mod needs PM's document engine, which isn't set up yet.")}
          </span>
          {hooks.openEngineSetup && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setEngineMissing(false);
                hooks.openEngineSetup?.();
              }}
            >
              {say("Set it up")}
            </Button>
          )}
          <Button variant="tertiary" size="sm" onClick={() => setEngineMissing(false)}>
            {say("Dismiss")}
          </Button>
        </Callout>
      )}
      {phase.kind === "open" && notHanded && (
        <Callout variant="strip" size="md" live className="flex flex-none items-center gap-3">
          <span className="min-w-0 flex-1">
            {say(
              "PM couldn't add that event. It may have no days left to come, or be gone from the calendar.",
            )}
          </span>
          <Button variant="tertiary" size="sm" onClick={() => setNotHanded(false)}>
            {say("Dismiss")}
          </Button>
        </Callout>
      )}
      {phase.kind === "open" &&
        confirming &&
        (() => {
          const dialog = (
            <ModConfirmDialog
              name={name}
              tier={tier}
              summary={confirming.summary}
              working={confirming.working}
              onAnswer={answerConfirm}
            />
          );
          // The dialog it stacks over may have closed since: then it is simply drawn here.
          return confirming.over?.isConnected ? createPortal(dialog, confirming.over) : dialog;
        })()}
      {phase.kind === "open" && asking.length > 0 && (
        <ModPermissionPrompt
          key={asking[0]}
          modId={modId}
          name={name}
          tier={tier}
          permission={asking[0]}
          working={deciding}
          error={decideError}
          onAnswer={(allow, capUsd, ownKey) => void answerQuestion(allow, capUsd, ownKey)}
          onLater={() => settle(asking[0], "later")}
        />
      )}
      {phase.kind === "opening" && (
        <p className="px-4 py-3 text-sm text-ink3">{say("Starting the mod…")}</p>
      )}
      {phase.kind === "stopped" && (
        <Callout tone="warning" live className="m-4">
          {STOPPED[phase.reason]}
        </Callout>
      )}
      {phase.kind === "failed" && (
        <Callout className="m-4">
          {say("PM couldn't start this mod: {message}", { message: phase.message })}
        </Callout>
      )}
      {aboutOpen && canAbout && (
        // Over the whole section, band included, so the iframe can't show through or take a click;
        // the band is drawn again so the panel still sits under PM's own name-and-tier strip.
        <div className="absolute inset-0 z-10 flex min-h-0 flex-col bg-bg">
          <ModBand name={name} tier={tier} heading={false} />
          <ModAbout
            description={about.description}
            help={about.help}
            credit={about.credit}
            onClose={closeAbout}
          />
        </div>
      )}
    </section>
  );
}

/** The band above every mod frame: PM's own drawing, never the mod's. It is also the page's title: the
 *  mod's name at the size of PM's own page titles, so a mod doesn't draw its name a second time under
 *  it. The name and tier are the row's, and the band is a sibling of the frame, so nothing in the
 *  frame can cover or imitate it. `heading` is false for the copy the About panel draws, so the page
 *  has one `h1`. */
function ModBand({
  name,
  tier,
  onAbout,
  aboutRef,
  heading = true,
}: {
  name: string;
  tier: ModTier;
  onAbout?: () => void;
  aboutRef?: React.Ref<HTMLButtonElement>;
  heading?: boolean;
}) {
  const Name = heading ? "h1" : "p";
  return (
    <div className="flex min-w-0 flex-none items-center gap-2 border-b border-border bg-panel px-6 py-1 text-xs">
      {/* The one thing that tells a mod's page from PM's own, whose titles look the same: a mod can be
          named "Documents" or "Settings". So it is not the faint text it was, and the tier badge
          beside it is the other half of the same sign. */}
      <span className="flex-none font-medium text-ink2">{say("Mod")}</span>
      <Name className="min-w-0 truncate font-head text-sm font-semibold text-ink" title={name}>
        {name}
      </Name>
      <TierBadge tier={tier} />
      {onAbout && (
        <Button ref={aboutRef} variant="secondary" size="sm" className="ml-auto" onClick={onAbout}>
          {say("About this mod")}
        </Button>
      )}
    </div>
  );
}
