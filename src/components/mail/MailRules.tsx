// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The rules for mail (#1495): the list of them, and the form one is made in. The person says it in their own
// words, PM fills the form in, and before the yes it shows which of their mails the rule would have caught.

import { useEffect, useId, useState } from "react";
import {
  deleteMailRule,
  mailRuleFromWords,
  mailRules,
  mailRuleWouldCatch,
  makeMailFolder,
  makeMailTag,
  saveMailRule,
  turnMailRule,
} from "../../lib/ipc";
import { formatWhen } from "../../lib/format";
import { archiveOf, filingFolders, partyName } from "../../lib/mail";
import {
  draftOf,
  emptyRule,
  filledIn,
  forAccount,
  formOf,
  saysWhat,
  saysWhich,
  whatWords,
  whenOf,
  whichWords,
  type RuleForm,
  type RulePlace,
} from "../../lib/mailRules";
import type { MailAccount, MailFiled, MailRule, MailRuleCaught, MailTag } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { Button, Callout, Dialog, Input, Select, Skeleton, Toggle } from "../ui";
import { FolderPick } from "./FolderPick";

const RUNS = "Rules run in PM, while it is open.";

interface Props {
  accounts: readonly MailAccount[];
  tags: readonly MailTag[];
  onClose: () => void;
  /** A tag or a folder was made, or a rule changed what mail is where. */
  onChanged: () => void;
  /** A rule was carried out on the mail that was there. */
  onDid: (done: MailFiled, folder: string | null, archived: boolean) => void;
}

export function MailRules({ accounts, tags, onClose, onChanged, onDid }: Props) {
  const [rules, setRules] = useState<MailRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<RuleForm | null>(null);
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
      title={form === null ? "Rules" : form.id === null ? "New rule" : "Change the rule"}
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
                  ? "Say what should happen to which mail, and PM does it with every new one."
                  : RUNS}
              </p>
              <Button variant="primary" size="sm" onClick={fresh}>
                New rule
              </Button>
            </div>
            <ul aria-label="Your rules" className="m-0 flex list-none flex-col p-0">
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
          </>
        )}
      </div>
    </Dialog>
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
  const trouble = rule.lost ? "Its folder or tag is gone. Give it another one." : rule.trouble;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p id={id} className="break-words text-sm font-medium text-ink">
          {which}
        </p>
        <p className="break-words text-sm text-ink2">{whatWords(rule, account, p.tags)}</p>
        <p className="text-xs text-ink3">
          {[
            p.named && account?.address,
            rule.caught > 0
              ? `${rule.caught} so far${rule.last_at ? `, last ${formatWhen(rule.last_at)}` : ""}`
              : "Nothing yet",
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
              Delete it
            </Button>
            <Button size="sm" variant="tertiary" onClick={() => setSure(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="tertiary" aria-describedby={id} onClick={p.onEdit}>
              Change
            </Button>
            <Button
              size="sm"
              variant="tertiary"
              aria-describedby={id}
              onClick={() => setSure(true)}
            >
              Delete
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
  const put = (some: Partial<RuleForm>) => setForm((f) => ({ ...f, ...some }));

  // What it would have caught, a moment after the last change.
  const when = whenOf(form);
  const which = saysWhich(when);
  const asks = JSON.stringify([form.sourceId, when]);
  useEffect(() => {
    let over = false;
    const timer = window.setTimeout(() => {
      const [sourceId, looksFor] = JSON.parse(asks) as [string, typeof when];
      if (!saysWhich(looksFor)) return setCaught(null);
      mailRuleWouldCatch(sourceId, looksFor)
        .then((c) => !over && setCaught(c))
        .catch(() => !over && setCaught(null));
    }, 250);
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [asks]);

  const readWords = () =>
    void run("words", async () => {
      const words = await mailRuleFromWords(form.said);
      setForm((f) => filledIn(f, words, account, p.tags));
      setLeftOut(words.left_out);
    });

  const keep = () =>
    void run("keep", async () => {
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
      const { filed } = await saveMailRule(form.id, draft, now && inbox > 0);
      p.onKept(filed, folder?.name ?? null, form.place === "archive");
    });

  const inbox = (which && caught?.inbox) || 0;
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
          In your own words
          <Input
            autoFocus
            value={form.said}
            maxLength={500}
            placeholder="Put receipts in Receipts and mark them as read"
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
          {busy === "words" ? "Reading…" : "Fill in the rule"}
        </Button>
      </div>
      {leftOut !== "" && <Callout>Not in the rule: {leftOut}</Callout>}
      {p.accounts.length > 1 && (
        <label className="flex flex-col gap-1 text-xs text-ink3">
          For mail to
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
        <legend className="mb-2 text-sm font-medium text-ink">Which mail</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {line("From", "from", "Corner Shop, shop.example")}
          {line("Subject has", "subject", "receipt, invoice")}
          {line("To", "to", "Any address")}
          <div className="flex flex-col justify-end gap-1">
            {tick("Newsletters", form.newsletters, (newsletters) => put({ newsletters }))}
            {tick("With files", form.files, (files) => put({ files }))}
          </div>
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-medium text-ink">What happens to it</legend>
        {!canFile && (
          <p className="text-xs text-ink3">
            {account?.provider === "outlook"
              ? "PM can’t move Outlook mail yet, so a rule can only put a tag on it."
              : "To move this account’s mail or mark it as read, turn on filing for it first: the button is under any open mail."}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Select
            aria-label="Where it goes"
            value={form.place}
            disabled={!canFile}
            onChange={(e) => put({ place: e.target.value as RulePlace })}
          >
            <option value="inbox">Stays in the inbox</option>
            {archiveOf(account) && <option value="archive">Is archived</option>}
            <option value="folder">Goes to a folder</option>
          </Select>
          {form.place === "folder" && (
            <FolderPick
              label={
                form.folder === null
                  ? "Pick a folder"
                  : form.folder.id === null
                    ? `New folder ${form.folder.name}`
                    : form.folder.name
              }
              ariaLabel={form.folder ? `Folder: ${form.folder.name}` : undefined}
              folders={filingFolders(account)}
              onPick={(folder) => put({ folder })}
              onMake={async (name) => {
                const id = await makeMailFolder(form.sourceId, name);
                p.onMade();
                return id;
              }}
            />
          )}
          {tick("Mark as read", form.read, (read) => put({ read }), !canFile)}
          {(p.tags.length > 0 || form.tag !== null) && (
            <Select
              aria-label="Tag"
              value={form.tag === null ? "" : (form.tag.id ?? "new")}
              onChange={(e) =>
                put({ tag: p.tags.find((t) => String(t.id) === e.target.value) ?? null })
              }
            >
              <option value="">No tag</option>
              {form.tag?.id === null && <option value="new">New tag {form.tag.name}</option>}
              {p.tags.map((t) => (
                <option key={t.id} value={t.id}>
                  Tag {t.name}
                </option>
              ))}
            </Select>
          )}
        </div>
      </fieldset>
      {which && caught !== null && (
        <section aria-labelledby={`${ids}-caught`} className="flex flex-col gap-2">
          <h2 id={`${ids}-caught`} role="status" className="text-sm font-medium text-ink">
            {caught.count === 0
              ? "None of the mail you have fits."
              : `It would have caught ${caught.count} of your mails${
                  caught.count > caught.some.length ? ". The newest" : ""
                }:`}
          </h2>
          {caught.some.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {caught.some.map((m) => (
                <li key={m.id} className="flex min-w-0 gap-2 text-xs text-ink2">
                  <span className="w-32 shrink-0 truncate">{partyName(m.from)}</span>
                  <span className="min-w-0 flex-1 truncate">{m.subject || "(no subject)"}</span>
                  <span className="shrink-0 text-ink3">{formatWhen(m.received_at)}</span>
                </li>
              ))}
            </ul>
          )}
          {inbox > 0 &&
            tick(
              inbox === 1
                ? "Do it with the one in the inbox now"
                : `Do it with the ${inbox} in the inbox now`,
              now,
              setNow,
            )}
        </section>
      )}
      {error !== null && <Callout>{error}</Callout>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="mr-auto text-xs text-ink3">{RUNS}</span>
        <Button type="button" variant="tertiary" onClick={p.onBack}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={busy !== null || !which || !saysWhat(form)}
        >
          {busy === "keep" ? "Saving…" : form.id === null ? "Make the rule" : "Keep the change"}
        </Button>
      </div>
    </form>
  );
}
