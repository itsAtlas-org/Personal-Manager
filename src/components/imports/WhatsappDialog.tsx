// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Documents' "Bring in a WhatsApp chat…": chats that were exported by hand from WhatsApp, and which of them
// become documents. Nothing is written before the last button, and no chat is ticked for the person: it is what
// other people wrote as much as what they did.
//
// Two things PM can't know from the file it asks: whether 03/04 is in March or in April, when nothing in the
// chat settles it, and whether somebody in it is the contact of that name or number.
//
// PM keeps the chats in memory while this is open and forgets them when it closes.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { localFormat } from "../../kit/lib/format";
import { formatDateOnly, formatNumber } from "../../lib/format";
import { addWhatsappChat, discardWhatsappChats, pickWhatsappChats } from "../../lib/ipc";
import { errorWords } from "../../lib/people";
import type { WhatsappChat, WhatsappOrder, WhatsappPreview } from "../../lib/types";
import { say, sayCount, sayWith } from "../../kit/lib/words";
import { Button, Callout, Dialog, Select } from "../ui";
import { Progress } from "../ui/Progress";
import { Section, Ticks, numbered } from "./Ticks";

interface Outcome {
  added: number;
  continued: number;
  /** Chats that were ticked and didn't get in: stopped, or after a failure. */
  left: number;
  wrong: string | null;
}

type Step =
  | { kind: "choosing"; wrong: string | null }
  | { kind: "reading" }
  | { kind: "found"; preview: WhatsappPreview }
  | { kind: "adding"; done: number; all: number }
  | { kind: "done"; outcome: Outcome };

/** Somebody in one of the chats who may be a contact: one row, however many of the chats they are in. */
interface Somebody {
  shown: string;
  contact: string;
  /** Where: the chat's place, and theirs in it. */
  in: { chat: number; n: number }[];
}

export function WhatsappDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ kind: "choosing", wrong: null });
  const [chats, setChats] = useState<ReadonlySet<number>>(new Set());
  /** What the person said about a chat's dates. */
  const [orders, setOrders] = useState<ReadonlyMap<number, WhatsappOrder>>(new Map());
  const [people, setPeople] = useState<ReadonlySet<number>>(new Set());
  const [stopping, setStopping] = useState(false);
  const held = useRef<string | null>(null);
  const gone = useRef(false);
  const stop = useRef(false);
  const busy = useRef(false);

  function forget() {
    const id = held.current;
    held.current = null;
    if (id !== null) discardWhatsappChats(id).catch(() => {});
  }
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stop.current = true;
      // While chats come in, the loop lets go of them at its end.
      if (!busy.current) forget();
    };
  }, []);

  const rows = step.kind === "found" ? step.preview.chats : null;
  const somebody = useMemo(() => everybody(rows ?? []), [rows]);

  async function choose() {
    setStep({ kind: "reading" });
    try {
      const preview = await pickWhatsappChats();
      if (gone.current) {
        if (preview) discardWhatsappChats(preview.preview_id).catch(() => {});
        return;
      }
      if (preview === null) {
        setStep({ kind: "choosing", wrong: null });
        return;
      }
      held.current = preview.preview_id;
      setChats(new Set());
      setOrders(new Map());
      setPeople(new Set());
      setStep({ kind: "found", preview });
    } catch (err) {
      if (!gone.current)
        setStep({ kind: "choosing", wrong: errorWords(err, say("PM couldn't read that file.")) });
    }
  }

  async function add(preview: WhatsappPreview) {
    const wanted = [...chats].sort((a, b) => a - b);
    const known = somebody.filter((_, at) => people.has(at)).flatMap((s) => s.in);
    busy.current = true;
    stop.current = false;
    setStopping(false);
    const outcome: Outcome = { added: 0, continued: 0, left: 0, wrong: null };
    setStep({ kind: "adding", done: 0, all: wanted.length });
    for (const [at, n] of wanted.entries()) {
      if (stop.current) {
        outcome.left = wanted.length - at;
        break;
      }
      try {
        const order = orders.get(n) ?? preview.chats[n].readings[0].order;
        const who = known.filter((k) => k.chat === n).map((k) => k.n);
        const done = await addWhatsappChat(preview.preview_id, n, order, who);
        if (done === "added") outcome.added += 1;
        if (done === "continued") outcome.continued += 1;
      } catch (err) {
        // What stopped this one (no engine, no space) stops the next one too.
        outcome.left = wanted.length - at;
        outcome.wrong = errorWords(err);
        break;
      }
      if (!gone.current) setStep({ kind: "adding", done: at + 1, all: wanted.length });
    }
    busy.current = false;
    forget();
    if (!gone.current) setStep({ kind: "done", outcome });
  }

  const asked = [...chats].some((n) => (rows?.[n]?.readings.length ?? 1) > 1 && !orders.has(n));
  const close = (
    <Button variant="tertiary" onClick={onClose}>
      {say("Cancel")}
    </Button>
  );
  let footer: ReactNode = close;
  if (step.kind === "choosing")
    footer = (
      <>
        {close}
        <Button variant="primary" onClick={() => void choose()}>
          {say("Choose the files")}
        </Button>
      </>
    );
  if (step.kind === "found")
    footer = (
      <>
        {close}
        <Button
          variant="primary"
          disabled={chats.size === 0 || asked}
          onClick={() => void add(step.preview)}
        >
          {chats.size === 0
            ? say("Bring in")
            : say("Bring in {n}", { n: formatNumber(chats.size) })}
        </Button>
      </>
    );
  if (step.kind === "adding")
    footer = (
      <Button
        variant="tertiary"
        disabled={stopping}
        onClick={() => {
          stop.current = true;
          setStopping(true);
        }}
      >
        {stopping ? say("Stopping after this chat…") : say("Stop after this chat")}
      </Button>
    );
  if (step.kind === "done")
    footer = (
      <Button variant="primary" onClick={onClose}>
        {say("Done")}
      </Button>
    );

  return (
    <Dialog
      open
      onClose={() => {
        if (step.kind !== "adding") onClose();
      }}
      title={step.kind === "done" ? say("Import finished") : say("Bring in WhatsApp chats")}
      helpId="documents-whatsapp"
      widthClassName="max-w-xl"
      footer={footer}
    >
      <div className="mt-3 space-y-4 text-sm leading-relaxed text-ink2">
        {step.kind === "choosing" && (
          <>
            {step.wrong !== null && <Callout tone="danger">{step.wrong}</Callout>}
            <HowTo />
          </>
        )}
        {step.kind === "reading" && (
          <p role="status">
            {say("Choose the files in the window that opened. Then PM reads them…")}
          </p>
        )}
        {step.kind === "found" && (
          <>
            <Chats
              preview={step.preview}
              ticked={chats}
              onTick={setChats}
              orders={orders}
              onOrder={(n, order) => setOrders(new Map(orders).set(n, order))}
            />
            <People
              rows={somebody}
              // Only who is in a chat that is ticked.
              chats={chats}
              ticked={people}
              onTick={setPeople}
            />
          </>
        )}
        {step.kind === "adding" && (
          <>
            <p role="status">
              {say("Bringing in chats: {done} of {all}. A long one can take a few minutes.", {
                done: formatNumber(step.done),
                all: formatNumber(step.all),
              })}
            </p>
            <Progress value={step.done / step.all} label={say("Bringing in WhatsApp chats")} />
          </>
        )}
        {step.kind === "done" && <Done outcome={step.outcome} />}
      </div>
    </Dialog>
  );
}

function HowTo() {
  return (
    <>
      <p>
        {say(
          "PM reads the chats on this computer and sends them nowhere. You see what is in them first, and only what you tick is kept.",
        )}
      </p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          {sayWith(
            "On your phone, open the chat in WhatsApp and choose <b>Export chat</b>, without media. On an iPhone it is under the chat's name, on Android in the menu under More.",
            { b: (c) => <strong className="font-semibold text-ink">{c}</strong> },
          )}
        </li>
        <li>{say("Send the file to this computer.")}</li>
        <li>{say("Choose it here. You can choose several at once, and they can stay zipped.")}</li>
      </ol>
      <p className="text-xs text-ink3">
        {say("WhatsApp leaves out the beginning of a very long chat.")}
      </p>
    </>
  );
}

const chatWords = (c: WhatsappChat): string => c.name;

function days(first: string, last: string, write = formatDateOnly): string {
  return first === last
    ? write(first)
    : say("{from} to {to}", { from: write(first), to: write(last) });
}

const inFull = localFormat({ day: "numeric", month: "long", year: "numeric" });
/** With the month's name: 03-04 is what the person is asked about, so it can't be the answer. */
const spelledOut = (day: string): string => inFull(new Date(`${day}T00:00`));

function Chats({
  preview,
  ticked,
  onTick,
  orders,
  onOrder,
}: {
  preview: WhatsappPreview;
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
  orders: ReadonlyMap<number, WhatsappOrder>;
  onOrder: (n: number, order: WhatsappOrder) => void;
}) {
  const rows = useMemo(() => numbered(preview.chats), [preview]);
  const files = preview.chats.reduce((all, c) => all + c.with_files, 0);
  const unsure = rows.filter(([n, c]) => ticked.has(n) && c.readings.length > 1);

  function line(chat: WhatsappChat) {
    const n = preview.chats.indexOf(chat);
    const reading =
      chat.readings.length > 1
        ? chat.readings.find((r) => r.order === orders.get(n))
        : chat.readings[0];
    const about = [sayCount(chat.messages, "{n} message", "{n} messages")];
    if (reading) {
      about.push(days(reading.first, reading.last));
      if (reading.fresh === 0) about.push(say("in PM already"));
      else if (reading.standing === "goes_on")
        about.push(sayCount(reading.fresh, "{n} new since last time", "{n} new since last time"));
      else if (reading.standing === "after_a_gap")
        about.push(say("goes on after a gap in the chat PM has"));
    }
    return {
      title: chat.name,
      about: about.join(" · "),
      off: chat.readings.every((r) => r.fresh === 0),
    };
  }

  return (
    <Section title={say("Chats")}>
      <p>
        {say(
          "A chat you tick becomes a document, with what the others wrote too. PM's AI can read it like your other documents, and so can an online model if you use one.",
        )}
      </p>
      <Ticks
        title={say("In these files")}
        rows={rows}
        ticked={ticked}
        onTick={onTick}
        words={chatWords}
        line={line}
      />
      {(files > 0 || preview.others > 0) && (
        <p className="text-xs text-ink3">
          {[
            ...(files > 0
              ? [
                  sayCount(
                    files,
                    "{n} picture, voice message or other file stays out.",
                    "{n} pictures, voice messages and other files stay out.",
                    { n: formatNumber(files) },
                  ),
                ]
              : []),
            ...(preview.others > 0
              ? [
                  sayCount(
                    preview.others,
                    "{n} file had no chat in it.",
                    "{n} files had no chat in them.",
                  ),
                ]
              : []),
          ].join(" ")}
        </p>
      )}
      {unsure.map(([n, chat]) => (
        <label key={n} className="block space-y-1">
          <span className="block">
            {say("The dates in {name} can be read in two ways. Which days are right?", {
              name: chat.name,
            })}
          </span>
          <Select
            value={orders.get(n) ?? ""}
            onChange={(e) => onOrder(n, e.target.value as WhatsappOrder)}
          >
            <option value="" disabled>
              {say("Choose the right days")}
            </option>
            {chat.readings.map((r) => (
              <option key={r.order} value={r.order}>
                {days(r.first, r.last, spelledOut)}
              </option>
            ))}
          </Select>
        </label>
      ))}
    </Section>
  );
}

function everybody(chats: readonly WhatsappChat[]): Somebody[] {
  const all = new Map<string, Somebody>();
  for (const [chat, { people }] of chats.entries()) {
    for (const { n, shown, who } of people) {
      const key = `${who.id} ${shown}`;
      const row = all.get(key) ?? { shown, contact: who.name, in: [] };
      row.in.push({ chat, n });
      all.set(key, row);
    }
  }
  return [...all.values()];
}

const personWords = (s: Somebody): string => `${s.shown} ${s.contact}`;
const personLine = (s: Somebody) => ({
  title: s.contact,
  about:
    s.shown === s.contact
      ? say("has the same name in the chat")
      : say("is {shown} in the chat", { shown: s.shown }),
});

function People({
  rows,
  chats,
  ticked,
  onTick,
}: {
  rows: readonly Somebody[];
  chats: ReadonlySet<number>;
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
}) {
  const here = numbered(rows).filter(([, s]) => s.in.some((i) => chats.has(i.chat)));
  if (here.length === 0) return null;
  return (
    <Section title={say("People in these chats")}>
      <p>
        {say(
          "Tick who is really your contact. The chat goes on their timeline, and the document has the name you gave them. Nobody is added to People.",
        )}
      </p>
      <Ticks
        title={say("Maybe your contacts")}
        rows={here}
        ticked={ticked}
        onTick={onTick}
        words={personWords}
        line={personLine}
      />
    </Section>
  );
}

function Done({ outcome: { added, continued, left, wrong } }: { outcome: Outcome }) {
  const lines = [
    ...(added > 0
      ? [
          sayCount(
            added,
            "{n} chat is in Documents, under To review.",
            "{n} chats are in Documents, under To review.",
          ),
        ]
      : []),
    ...(continued > 0
      ? [sayCount(continued, "{n} chat got its new messages.", "{n} chats got their new messages.")]
      : []),
    ...(left > 0
      ? [
          sayCount(
            left,
            "{n} chat isn't in PM. Choose the file again to carry on.",
            "{n} chats aren't in PM. Choose the files again to carry on.",
          ),
        ]
      : []),
  ];
  return (
    <>
      {wrong !== null && <Callout tone="danger">{wrong}</Callout>}
      <div role="status" className="space-y-1">
        {lines.length === 0 ? (
          <p>{say("There was nothing new to bring in.")}</p>
        ) : (
          lines.map((text) => <p key={text}>{text}</p>)
        )}
      </div>
    </>
  );
}
