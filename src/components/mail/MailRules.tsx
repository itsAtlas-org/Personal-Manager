// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The rules for mail (#1495): the list of them, and the form one is made in. The person says it in their own
// words, PM fills the form in, and before the yes it shows which of their mails the rule would have caught.
// A rule runs in Gmail or Outlook itself where that is possible and the person doesn't want it otherwise; the
// rules they made there without PM are listed to read.

import { useEffect, useId, useState } from "react";
import {
  deleteMailRule,
  linkGoogleMail,
  linkOutlookMail,
  mailRuleFromWords,
  mailRules,
  mailRulesThere,
  mailRuleWouldCatch,
  makeMailFolder,
  makeMailTag,
  saveMailRule,
  turnMailRule,
} from "../../lib/ipc";
import { formatWhen } from "../../lib/format";
import { archiveOf, filingFolders, MAIL_PROVIDER, partyName } from "../../lib/mail";
import {
  canMove,
  draftOf,
  emptyRule,
  filledIn,
  fitted,
  forAccount,
  formOf,
  onlyInPm,
  runsThere,
  saysWhat,
  saysWhich,
  whatWords,
  whenOf,
  whereWords,
  whichWords,
  type RuleForm,
  type RulePlace,
} from "../../lib/mailRules";
import type {
  MailAccount,
  MailFiled,
  MailRule,
  MailRuleCaught,
  MailRuleThere,
  MailTag,
} from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { Button, Callout, Dialog, Input, Select, Skeleton, Toggle } from "../ui";
import { FolderPick } from "./FolderPick";
import { say, sayAs } from "../../kit/lib/words";

/** Who asks the person whether PM may make rules there. */
const ASKS = { gmail: "Google", outlook: "Microsoft", icloud: "Apple", server: "" };

interface Props {
  accounts: readonly MailAccount[];
  tags: readonly MailTag[];
  /** One to begin with, for the person to look over. */
  first?: RuleForm | null;
  onClose: () => void;
  /** A tag or a folder was made, or a rule changed what mail is where. */
  onChanged: () => void;
  /** A rule was carried out on the mail that was there. */
  onDid: (done: MailFiled, folder: string | null, archived: boolean) => void;
}

export function MailRules({ accounts, tags, first, onClose, onChanged, onDid }: Props) {
  const [rules, setRules] = useState<MailRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<RuleForm | null>(first ?? null);
  const [theirs, setTheirs] = useState<Record<string, MailRuleThere[] | string>>({});
  const accountOf = (id: string) => accounts.find((a) => a.source_id === id);

  async function read() {
    try {
      setRules(await mailRules());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }
  useEffect(() => void read(), []);

  // What the accounts have of their own, once each. PM's list again after it: a rule that was deleted at its
  // provider is off by then.
  const asked = accounts
    .filter((a) => a.can_rule && !a.needs_reconnect)
    .map((a) => a.source_id)
    .join("\n");
  useEffect(() => {
    let over = false;
    for (const id of asked.split("\n").filter(Boolean))
      void mailRulesThere(id)
        .catch(String)
        .then((found) => {
          if (over) return;
          setTheirs((now) => ({ ...now, [id]: found }));
          void read();
        });
    return () => void (over = true);
  }, [asked]);

  async function change(what: Promise<void>) {
    try {
      await what;
      await read();
    } catch (e) {
      setError(String(e));
    }
  }

  const fresh = () => accounts[0] && setForm(emptyRule(accounts[0].source_id));

  return (
    <Dialog
      open
      chrome="bar"
      title={
        form === null ? say("Rules") : form.id === null ? say("New rule") : say("Change the rule")
      }
      widthClassName="max-w-2xl"
      helpId="mail-rules"
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        {error !== null && <Callout>{error}</Callout>}
        {form !== null ? (
          <Form
            key={form.id ?? "new"}
            first={form}
            accounts={accounts}
            tags={tags}
            onBack={() => setForm(null)}
            onMade={onChanged}
            onKept={(done, folder, archived) => {
              if (done) {
                onDid(done, folder, archived);
                onClose();
                return;
              }
              onChanged();
              setForm(null);
              void read();
            }}
          />
        ) : rules === null ? (
          error === null && <Skeleton className="h-10 w-full" />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-ink2">
                {rules.length === 0
                  ? say("Say what should happen to which mail, and it happens to every new one.")
                  : say("What happens to new mail.")}
              </p>
              <Button variant="primary" size="sm" onClick={fresh}>
                {say("New rule")}
              </Button>
            </div>
            <ul aria-label={say("Your rules")} className="m-0 flex list-none flex-col p-0">
              {rules.map((rule) => (
                <Row
                  key={rule.id}
                  rule={rule}
                  account={accountOf(rule.source_id)}
                  named={accounts.length > 1}
                  tags={tags}
                  onTurn={(on) => void change(turnMailRule(rule.id, on))}
                  onEdit={() => setForm(formOf(rule, accountOf(rule.source_id), tags))}
                  onDelete={() => void change(deleteMailRule(rule.id))}
                />
              ))}
            </ul>
            {accounts.map((a) => (
              <Theirs key={a.source_id} account={a} found={theirs[a.source_id]} />
            ))}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** What the person made in Gmail or Outlook without PM. */
function Theirs({ account, found }: { account: MailAccount; found?: MailRuleThere[] | string }) {
  const id = useId();
  const provider = MAIL_PROVIDER[account.provider];
  if (found === undefined || found.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 border-t border-border pt-4">
      <h2 id={id} className="text-sm font-medium text-ink">
        {say("Made in {provider}", { provider })}{" "}
        <span className="font-normal text-ink3">{account.address}</span>
      </h2>
      {typeof found === "string" ? (
        <Callout>{found}</Callout>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {found.map((rule) => (
              <li key={rule.id} className="break-words text-sm text-ink2">
                {rule.name !== "" && <span className="font-medium text-ink">{rule.name}: </span>}
                {say("{which}. {what}", { which: rule.which, what: rule.what })}
                {!rule.on && <span className="text-ink3"> {say("(off)")}</span>}
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink3">
            {say("Change these in {provider}’s own settings.", { provider })}
          </p>
        </>
      )}
    </section>
  );
}

function Row(p: {
  rule: MailRule;
  account: MailAccount | undefined;
  /** Say which account it is for. */
  named: boolean;
  tags: readonly MailTag[];
  onTurn: (on: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { rule, account } = p;
  const [sure, setSure] = useState(false);
  const id = useId();
  const which = whichWords(rule.when);
  const trouble = rule.lost ? say("Its folder or tag is gone. Give it another one.") : rule.trouble;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p id={id} className="break-words text-sm font-medium text-ink">
          {which}
        </p>
        <p className="break-words text-sm text-ink2">{whatWords(rule, account, p.tags)}</p>
        <p className="text-xs text-ink3">
          {[
            whereWords(rule.at_provider, account),
            p.named && account?.address,
            rule.caught > 0
              ? rule.last_at
                ? say("{caught} so far, last {lastAt}", {
                    caught: rule.caught,
                    lastAt: formatWhen(rule.last_at),
                  })
                : say("{caught} so far", { caught: rule.caught })
              : !rule.at_provider && say("Nothing yet"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {trouble && <Callout className="mt-2">{trouble}</Callout>}
      </div>
      <div className="flex items-center gap-1">
        {sure ? (
          <>
            <Button size="sm" variant="danger" onClick={p.onDelete}>
              {say("Delete it")}
            </Button>
            <Button size="sm" variant="tertiary" onClick={() => setSure(false)}>
              {say("Keep it")}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="tertiary" aria-describedby={id} onClick={p.onEdit}>
              {say("Change")}
            </Button>
            <Button
              size="sm"
              variant="tertiary"
              aria-describedby={id}
              onClick={() => setSure(true)}
            >
              {say("Delete")}
            </Button>
          </>
        )}
        <Toggle checked={rule.on} onChange={p.onTurn} aria-labelledby={id} />
      </div>
    </li>
  );
}

function Form(p: {
  first: RuleForm;
  accounts: readonly MailAccount[];
  tags: readonly MailTag[];
  onBack: () => void;
  onMade: () => void;
  onKept: (done: MailFiled | null, folder: string | null, archived: boolean) => void;
}) {
  const [form, setForm] = useState(p.first);
  const [leftOut, setLeftOut] = useState("");
  const [caught, setCaught] = useState<MailRuleCaught | null>(null);
  const [now, setNow] = useState(false);
  const { busy, error, run } = useBusyRun();
  const ids = useId();
  const account = p.accounts.find((a) => a.source_id === form.sourceId);
  const canFile = account?.can_file ?? false;
  const provider = account ? MAIL_PROVIDER[account.provider] : "";
  const moves = canMove(form, account);
  const inPm = onlyInPm(form, account);
  const there = runsThere(form, account);
  const asks = there && !account?.can_rule && account ? ASKS[account.provider] : null;
  const put = (some: Partial<RuleForm>) => setForm((f) => fitted({ ...f, ...some }, account));

  // What it would have caught, a moment after the last change.
  const when = whenOf(form);
  const which = saysWhich(when);
  const looks = JSON.stringify([form.sourceId, when, there]);
  useEffect(() => {
    let over = false;
    const timer = window.setTimeout(() => {
      const [sourceId, looksFor, atProvider] = JSON.parse(looks) as [string, typeof when, boolean];
      if (!saysWhich(looksFor)) return setCaught(null);
      mailRuleWouldCatch(sourceId, looksFor, atProvider)
        .then((c) => !over && setCaught(c))
        .catch(() => !over && setCaught(null));
    }, 250);
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [looks]);

  const readWords = () =>
    void run("words", async () => {
      const words = await mailRuleFromWords(form.said);
      const next = filledIn(form, words, account, p.tags);
      setForm(next);
      const lost = [
        words.left_out,
        words.folder !== "" && next.place === "folder" && next.folder === null
          ? say("There is no folder called {folder}.", { folder: words.folder })
          : "",
      ];
      setLeftOut(lost.filter(Boolean).join(" "));
    });

  const keep = () =>
    void run("keep", async () => {
      if (asks && account) {
        if (account.provider === "gmail")
          await linkGoogleMail({ reconnect: account.owner, rules: true });
        else await linkOutlookMail(account.owner, false, true);
        p.onMade();
      }
      let folder = form.place === "folder" ? form.folder : null;
      if (folder && folder.id === null) {
        folder = { ...folder, id: await makeMailFolder(form.sourceId, folder.name) };
        put({ folder });
      }
      let tag = form.tag;
      if (tag && tag.id === null) {
        tag = await makeMailTag(tag.name);
        put({ tag });
      }
      const draft = draftOf(form, account, folder?.id ?? null, tag?.id ?? null);
      const { filed } = await saveMailRule(form.id, draft, now && atOnce);
      p.onKept(filed, folder?.name ?? null, form.place === "archive");
    });

  const inbox = (which && caught?.inbox) || 0;
  // That is PM's work, wherever the rule runs.
  const atOnce = inbox > 0 && (canFile || (form.place === "inbox" && !form.read));
  const line = (label: string, key: "from" | "to" | "subject", example: string) => (
    <label className="flex flex-col gap-1 text-xs text-ink3">
      {label}
      <Input
        value={form[key]}
        placeholder={example}
        onChange={(e) => put({ [key]: e.target.value })}
      />
    </label>
  );
  const tick = (label: string, on: boolean, set: (on: boolean) => void, disabled = false) => (
    <label className="flex items-center gap-2 text-sm text-ink2">
      <input
        type="checkbox"
        checked={on}
        disabled={disabled}
        onChange={(e) => set(e.target.checked)}
        className="accent-accent"
      />
      {label}
    </label>
  );

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        keep();
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-72 flex-col gap-1 text-xs text-ink3">
          {say("In your own words")}
          <Input
            autoFocus
            value={form.said}
            maxLength={500}
            placeholder={say("Put receipts in Receipts and mark them as read")}
            onChange={(e) => put({ said: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (form.said.trim() && busy === null) readWords();
            }}
          />
        </label>
        <Button
          type="button"
          size="sm"
          disabled={busy !== null || form.said.trim() === ""}
          onClick={readWords}
        >
          {busy === "words" ? say("Reading…") : say("Fill in the rule")}
        </Button>
      </div>
      {leftOut !== "" && <Callout>{say("Not in the rule: {leftOut}", { leftOut })}</Callout>}
      {p.accounts.length > 1 && (
        <label className="flex flex-col gap-1 text-xs text-ink3">
          {say("For mail to")}
          <Select
            value={form.sourceId}
            onChange={(e) => {
              const next = p.accounts.find((a) => a.source_id === e.target.value);
              if (next) setForm((f) => forAccount(f, next));
            }}
          >
            {p.accounts.map((a) => (
              <option key={a.source_id} value={a.source_id}>
                {a.address}
              </option>
            ))}
          </Select>
        </label>
      )}
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-medium text-ink">{say("Which mail")}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {line(sayAs("who sent it", "From"), "from", say("Corner Shop, shop.example"))}
          {line(say("Subject has"), "subject", "receipt, invoice")}
          {line("To", "to", say("Any address"))}
          <div className="flex flex-col justify-end gap-1">
            {tick(say("Newsletters"), form.newsletters, (newsletters) => put({ newsletters }))}
            {tick(say("With files"), form.files, (files) => put({ files }))}
          </div>
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-medium text-ink">{say("What happens to it")}</legend>
        {!moves && (
          <p className="text-xs text-ink3">
            {account?.provider === "outlook"
              ? say(
                  "PM can’t move Outlook mail yet, so a rule that runs in PM can only put a tag on it.",
                )
              : account?.provider === "server"
                ? say(
                    "This mailbox’s server can’t move mail in one step, so a rule can only put a tag on it.",
                  )
                : say(
                    "To move this account’s mail or mark it as read from PM, turn on filing for it first: the button is under any open mail.",
                  )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Select
            aria-label={say("Where it goes")}
            value={form.place}
            disabled={!moves}
            onChange={(e) => put({ place: e.target.value as RulePlace })}
          >
            <option value="inbox">{say("Stays in the inbox")}</option>
            {archiveOf(account) && <option value="archive">{say("Is archived")}</option>}
            <option value="folder">{say("Goes to a folder")}</option>
          </Select>
          {form.place === "folder" && (
            <FolderPick
              label={
                form.folder === null
                  ? say("Pick a folder")
                  : form.folder.id === null
                    ? say("New folder {name}", { name: form.folder.name })
                    : form.folder.name
              }
              ariaLabel={
                form.folder ? say("Folder: {name}", { name: form.folder.name }) : undefined
              }
              folders={filingFolders(account)}
              onPick={(folder) => put({ folder })}
              onMake={
                canFile
                  ? async (name) => {
                      const id = await makeMailFolder(form.sourceId, name);
                      p.onMade();
                      return id;
                    }
                  : undefined
              }
            />
          )}
          {tick(say("Mark as read"), form.read, (read) => put({ read }), !moves)}
          {(p.tags.length > 0 || form.tag !== null) && (
            <Select
              aria-label={say("Tag")}
              value={form.tag === null ? "" : (form.tag.id ?? "new")}
              onChange={(e) =>
                put({ tag: p.tags.find((t) => String(t.id) === e.target.value) ?? null })
              }
            >
              <option value="">{say("No tag")}</option>
              {form.tag?.id === null && (
                <option value="new">{say("New tag {name}", { name: form.tag.name })}</option>
              )}
              {p.tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {say("Tag {name}", { name: t.name })}
                </option>
              ))}
            </Select>
          )}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1">
        <h2 id={`${ids}-runs`} className="text-sm font-medium text-ink">
          {say("Where it runs")}
        </h2>
        {inPm === null ? (
          <Select
            aria-labelledby={`${ids}-runs`}
            aria-describedby={asks ? `${ids}-asks` : undefined}
            value={there ? "there" : "pm"}
            onChange={(e) => put({ atProvider: e.target.value === "there" })}
          >
            <option value="there">
              {say("In {provider}, also while PM is closed", { provider })}
            </option>
            <option value="pm">{say("In PM, while it is open")}</option>
          </Select>
        ) : (
          <p className="text-sm text-ink2">{say("In PM, while it is open. {inPm}", { inPm })}</p>
        )}
        {asks && (
          <p id={`${ids}-asks`} className="text-xs text-ink3">
            {say("{asks} asks you to allow it once.", { asks })}
          </p>
        )}
      </div>
      {which && caught !== null && (
        <section aria-labelledby={`${ids}-caught`} className="flex flex-col gap-2">
          <h2 id={`${ids}-caught`} role="status" className="text-sm font-medium text-ink">
            {caught.count === 0
              ? say("None of the mail you have fits.")
              : caught.count > caught.some.length
                ? say("It would have caught {count} of your mails. The newest:", {
                    count: caught.count,
                  })
                : say("It would have caught {count} of your mails:", { count: caught.count })}
          </h2>
          {caught.some.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {caught.some.map((m) => (
                <li key={m.id} className="flex min-w-0 gap-2 text-xs text-ink2">
                  <span className="w-32 shrink-0 truncate">{partyName(m.from)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {m.subject || say("(no subject)")}
                  </span>
                  <span className="shrink-0 text-ink3">{formatWhen(m.received_at)}</span>
                </li>
              ))}
            </ul>
          )}
          {atOnce &&
            tick(
              inbox === 1
                ? say("Do it with the one in the inbox now")
                : say("Do it with the {inbox} in the inbox now", { inbox }),
              now,
              setNow,
            )}
        </section>
      )}
      {error !== null && <Callout>{error}</Callout>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button type="button" variant="tertiary" onClick={p.onBack}>
          {say("Cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={busy !== null || !which || !saysWhat(form)}
        >
          {busy === "keep"
            ? asks
              ? say("Waiting for {asks}…", { asks })
              : say("Saving…")
            : form.id === null
              ? say("Make the rule")
              : say("Keep the change")}
        </Button>
      </div>
    </form>
  );
}
