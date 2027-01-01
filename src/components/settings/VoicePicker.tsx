// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Choosing one of a company's voices in Settings → Voice: what kind of voice, and a preview of each. At
// ElevenLabs there are the account's own ones and its library, where people share thousands.

import { useEffect, useRef, useState, type ReactNode } from "react";

import { addLibraryVoice, voiceLibrary } from "../../lib/ipc";
import type { Sample } from "../../lib/talk/sample";
import {
  factsOf,
  fits,
  inVoice,
  KINDS,
  languageOptions,
  optionsFor,
  ownLanguage,
  speaks,
  withChosen,
  type Kind,
  type Option,
  type Wish,
} from "../../lib/talk/voices";
import type {
  VoiceOnline,
  VoiceOnlineChoice,
  VoiceOnlineModel,
  VoiceTrying,
} from "../../lib/types";
import { say } from "../../kit/lib/words";
import { Button, Callout, IconButton, Input, SegmentedControl, Select } from "../ui";
import { ListFailed } from "./OnlineModels";
import { ModelChoice, type Choice } from "./VoiceParts";

/** So many are shown at once. */
const SHOWN = 30;
/** Nobody has stopped typing before. */
const TYPING = 350;

const ANY: Record<Kind | "language", { label: string; any: string }> = {
  gender: { label: say("Kind of voice"), any: say("Any voice") },
  age: { label: say("Age"), any: say("Any age") },
  accent: { label: say("Accent"), any: say("Any accent") },
  style: { label: say("How it sounds"), any: say("Any sound") },
  goodFor: { label: say("Made for"), any: say("Made for anything") },
  language: { label: say("Language"), any: say("Any language") },
};

interface Props {
  model: VoiceOnlineModel;
  /** Null before the first one. */
  chosen: VoiceOnlineChoice | null;
  onChoose: (voice: VoiceOnlineChoice) => void;
  sample: Sample;
  /** How one of them is heard. Null where it can't be. */
  preview: (voice: VoiceOnline) => VoiceTrying | null;
  /** What a preview costs, and where the voices are from. */
  children?: ReactNode;
}

/** The voices of `model`, which are all there. */
export function VoicePicker({ model, chosen, onChoose, ...rest }: Props) {
  const [wish, setWish] = useState<Wish>({});
  const [most, setMost] = useState(SHOWN);
  const found = model.voices
    .filter((v) => fits(v, wish))
    // Those at home in the app's language first, and the others as the company has them.
    .sort((a, b) => Number(speaks(b)) - Number(speaks(a)));
  return (
    <>
      <Filters
        wish={wish}
        onWish={(next) => {
          setWish(next);
          setMost(SHOWN);
        }}
        options={(kind) => optionsFor(kind, model.voices)}
        languages={model.voices.flatMap((v) => v.languages)}
        // A handful is seen at a glance.
        hidden={model.voices.length < 6}
      />
      <Voices
        {...rest}
        role="radiogroup"
        voices={found.slice(0, most)}
        row={(v) => ({
          choice: {
            group: "voice-aloud-voice",
            chosen: v.id === chosen?.voice,
            onChoose: () => onChoose(inVoice(model, v)),
          },
        })}
        onMore={found.length > most ? () => setMost(most + SHOWN) : undefined}
      />
    </>
  );
}

/** Choosing a voice of the library, which puts it among the account's own first. It goes on while the user looks at
 *  the other list, and a voice they choose meanwhile stays chosen. */
function useAdding(
  model: VoiceOnlineModel,
  onChoose: (voice: VoiceOnlineChoice) => void,
  onAdded: () => void,
) {
  const [adding, setAdding] = useState<VoiceOnline | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  /** The ids in the account of those that were added, by the ones they have in the library. */
  const [added, setAdded] = useState<Record<string, string>>({});
  const choices = useRef(0);
  const choose = (voice: VoiceOnlineChoice) => {
    choices.current += 1;
    setTrouble(null);
    onChoose(voice);
  };
  /** The id it has in the account, if it is there. */
  const ownId = (voice: VoiceOnline) =>
    added[voice.id] ?? model.voices.find((v) => v.id === voice.id)?.id;
  const use = async (voice: VoiceOnline) => {
    if (adding) return;
    const own = ownId(voice);
    if (own) return choose(inVoice(model, { ...voice, id: own }));
    const mine = (choices.current += 1);
    setTrouble(null);
    setAdding(voice);
    try {
      const id = await addLibraryVoice(voice.owner!, voice.id, voice.name);
      setAdded((before) => ({ ...before, [voice.id]: id }));
      if (choices.current === mine) onChoose(inVoice(model, { ...voice, id }));
      onAdded();
    } catch (e) {
      setTrouble(String(e));
    } finally {
      setAdding(null);
    }
  };
  return { adding, trouble, choose, use, ownId };
}

/** The voices of ElevenLabs: the account's, and the library. */
export function ElevenLabsPicker({ onAdded, onChoose, ...props }: Props & { onAdded: () => void }) {
  const { model, chosen } = props;
  const none = model.voices.length === 0;
  const [where, setWhere] = useState<"own" | "library">(none ? "library" : "own");
  const { adding, trouble, choose, use, ownId } = useAdding(model, onChoose, onAdded);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pt-1">
        <SegmentedControl
          ariaLabel={say("Where to look for a voice")}
          value={where}
          onChange={setWhere}
          options={[
            { value: "own", label: say("Your voices") },
            { value: "library", label: say("ElevenLabs’ library") },
          ]}
        />
        {/* It may be on neither list, or not among those that were looked for. */}
        <span role="status" className="text-xs text-ink3">
          {adding
            ? say("Adding {name}…", { name: adding.name })
            : chosen && say("In use: {name}", { name: chosen.name })}
        </span>
      </div>
      {trouble && (
        <Callout tone="danger" size="sm" role="alert">
          {trouble}
        </Callout>
      )}
      {where === "library" ? (
        <LibraryPicker
          {...props}
          adding={adding}
          isChosen={(v) => chosen !== null && ownId(v) === chosen.voice}
          onUse={(v) => void use(v)}
        />
      ) : none ? (
        <p className="px-2 py-1.5 text-xs text-ink3">
          {say("Your account has no voice yet. Add one from the library.")}
        </p>
      ) : (
        <VoicePicker {...props} onChoose={choose} />
      )}
    </>
  );
}

/** What the library answers to `wish`, a page after the other. */
function useLibrary(wish: Wish) {
  const [page, setPage] = useState(0);
  const [found, setFound] = useState<{ voices: VoiceOnline[]; more: boolean; page: number } | null>(
    null,
  );
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const sought = JSON.stringify(wish);
  const [asked, setAsked] = useState(sought);
  // Another wish begins with its first page.
  if (asked !== sought) {
    setAsked(sought);
    setPage(0);
    setFound(null);
    setFailed(null);
  }
  const last = useRef(sought);
  useEffect(() => {
    let late = false;
    const ask = () =>
      voiceLibrary({ ...(JSON.parse(sought) as Wish), page }).then(
        ({ voices, more }) => {
          if (late) return;
          setFailed(null);
          setFound((before) => {
            const there = page === 0 ? [] : (before?.voices ?? []);
            const known = new Set(there.map((v) => v.id));
            return { voices: [...there, ...voices.filter((v) => !known.has(v.id))], more, page };
          });
        },
        (e: unknown) => late || setFailed(String(e)),
      );
    const wait = setTimeout(() => void ask(), last.current === sought ? 0 : TYPING);
    last.current = sought;
    return () => {
      late = true;
      clearTimeout(wait);
    };
  }, [sought, page, tries]);
  const here = found?.page === page;
  return {
    found,
    failed,
    again: () => {
      setFailed(null);
      setTries(tries + 1);
    },
    // One page is asked for at a time, and one that didn't come is asked for again.
    more: found?.more && here ? () => setPage(page + 1) : undefined,
    coming: found !== null && !here && !failed,
  };
}

function LibraryPicker({
  model,
  adding,
  isChosen,
  onUse,
  sample,
  preview,
  children,
}: Omit<Props, "chosen" | "onChoose"> & {
  /** The one that is being put among the account's own. */
  adding: VoiceOnline | null;
  isChosen: (voice: VoiceOnline) => boolean;
  onUse: (voice: VoiceOnline) => void;
}) {
  const [wish, setWish] = useState<Wish>({ language: ownLanguage() });
  const { found, failed, again, more, coming } = useLibrary(wish);
  return (
    <>
      <Filters
        wish={wish}
        onWish={setWish}
        options={(kind) => optionsFor(kind, found?.voices ?? [], true)}
        languages={model.languages}
      />
      <p className="px-2 pt-1 text-xs text-ink4">
        {say(
          "“Use” adds the voice to your account at ElevenLabs. It stays there when you choose another.",
        )}
      </p>
      {!found && !failed && <Loading />}
      {found && (
        <Voices
          // Not for choosing with the arrow keys: each one would be added on the way.
          role="group"
          voices={found.voices}
          row={(v) => {
            const inUse = isChosen(v);
            return {
              button: (
                <Button
                  variant={inUse ? "tertiary" : "secondary"}
                  size="xs"
                  aria-label={inUse ? undefined : say("Use {name}", { name: v.name })}
                  aria-disabled={inUse || undefined}
                  aria-busy={adding?.id === v.id || undefined}
                  disabled={adding !== null && adding.id !== v.id}
                  onClick={() => inUse || onUse(v)}
                >
                  {inUse ? say("In use") : say("Use")}
                </Button>
              ),
            };
          }}
          onMore={more}
          coming={coming}
          sample={sample}
          preview={preview}
        >
          {children}
        </Voices>
      )}
      {failed && <ListFailed why={failed} onAgain={again} />}
    </>
  );
}

const Loading = () => (
  <p role="status" className="px-2 py-1.5 text-xs text-ink3">
    {say("Loading…")}
  </p>
);

function Filters({
  wish,
  onWish,
  options,
  languages,
  hidden = false,
}: {
  wish: Wish;
  onWish: (wish: Wish) => void;
  options: (kind: Kind) => Option[];
  languages: string[];
  hidden?: boolean;
}) {
  if (hidden) return null;
  const filters = [...KINDS, "language" as const].map((what): [Kind | "language", Option[]] => [
    what,
    withChosen(what, what === "language" ? languageOptions(languages) : options(what), wish[what]),
  ]);
  const set = (what: keyof Wish, value: string) => {
    const next = { ...wish };
    if (value) next[what] = value;
    else delete next[what];
    onWish(next);
  };
  return (
    <div role="search" className="flex flex-wrap items-center gap-2 px-2 pt-2">
      <Input
        type="search"
        className="max-w-48 basis-40 !py-1 text-xs"
        aria-label={say("Search the voices")}
        placeholder={say("Search")}
        value={wish.search ?? ""}
        onChange={(e) => set("search", e.target.value)}
      />
      {filters
        // One that all of them share, or none has, would filter nothing.
        .filter(([what, offered]) => offered.length > 1 || wish[what])
        .map(([what, offered]) => (
          <Select
            key={what}
            compact
            aria-label={ANY[what].label}
            value={wish[what] ?? ""}
            onChange={(e) => set(what, e.target.value)}
          >
            <option value="">{ANY[what].any}</option>
            {offered.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        ))}
      {Object.keys(wish).length > 0 && (
        <Button variant="tertiary" size="xs" onClick={() => onWish({})}>
          {say("Clear")}
        </Button>
      )}
    </div>
  );
}

function Voices({
  voices,
  role,
  row,
  onMore,
  coming = false,
  sample,
  preview,
  children,
}: {
  voices: VoiceOnline[];
  role: "radiogroup" | "group";
  /** How one is chosen. */
  row: (voice: VoiceOnline) => { choice?: Choice; button?: ReactNode };
  onMore?: () => void;
  /** More are on their way. */
  coming?: boolean;
} & Pick<Props, "sample" | "preview" | "children">) {
  const { on, failed, stop } = sample;
  // Nobody can stop one that is no longer here.
  const playing = voices.find((v) => v.id === on)?.id;
  useEffect(() => {
    if (playing !== undefined) return () => stop(playing);
  }, [playing, stop]);
  return (
    <>
      {voices.some((v) => v.id === failed?.name) && (
        <Callout tone="warning" size="sm" role="alert">
          {failed!.why}
        </Callout>
      )}
      <div
        role={role}
        aria-label={say("Voices")}
        className="mt-1 max-h-80 overflow-y-auto"
        data-help="settings-voice-aloud-voices"
      >
        {voices.map((v) => {
          const trying = preview(v);
          const here = on === v.id;
          const { choice, button } = row(v);
          return (
            <ModelChoice
              key={v.id}
              id={v.id}
              name={v.name}
              facts={factsOf(v)}
              about={
                v.about && (
                  <span className="line-clamp-2" title={v.about}>
                    {v.about}
                  </span>
                )
              }
              choice={choice}
              buttons={
                (trying || button) && (
                  <>
                    {trying && (
                      <IconButton
                        label={here ? say("Stop") : say("Hear {name}", { name: v.name })}
                        variant={here ? "pressed" : "ghost"}
                        aria-busy={(here && !sample.heard) || undefined}
                        onClick={() => (here ? stop() : sample.play(v.id, trying))}
                      >
                        {here ? <StopIcon /> : <PlayIcon />}
                      </IconButton>
                    )}
                    {button}
                  </>
                )
              }
            />
          );
        })}
        {voices.length === 0 && (
          <p role="status" className="px-2 py-1.5 text-xs text-ink3">
            {say("No voice is like that. Try fewer filters.")}
          </p>
        )}
        {(onMore || coming) && (
          <Button
            variant="tertiary"
            size="sm"
            aria-busy={coming || undefined}
            onClick={() => coming || onMore?.()}
          >
            {coming ? say("Loading…") : say("Show more voices")}
          </Button>
        )}
      </div>
      {children}
    </>
  );
}

const PlayIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="h-4 w-4">
    <path d="M7 4.5v15l12-7.5z" />
  </svg>
);

const StopIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="h-4 w-4">
    <path d="M6 6h12v12H6z" />
  </svg>
);
