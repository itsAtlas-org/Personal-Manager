// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Rules for mail (#1495) as the page fills them in and says them. Which mail a rule is for is worked out in
// Rust; nothing here looks at a mail.

import { archiveOf, filingFolders, MAIL_PROVIDER } from "./mail";
import type {
  MailAccount,
  MailRule,
  MailRuleDraft,
  MailRuleWhen,
  MailRuleWords,
  MailTag,
} from "./types";
import { say, sayAs, sayCommas, sayEither } from "../kit/lib/words";

/** Where a rule leaves the mail. */
export type RulePlace = "inbox" | "archive" | "folder";

/** A folder or tag that is there, or one to make when the rule is kept. */
export interface Named {
  id: number | null;
  name: string;
}

/** A rule while it is being written: the lists of words are lines with commas. */
export interface RuleForm {
  id: number | null;
  sourceId: string;
  said: string;
  from: string;
  to: string;
  subject: string;
  files: boolean;
  newsletters: boolean;
  place: RulePlace;
  folder: Named | null;
  read: boolean;
  tag: Named | null;
  /** The person wants it in Gmail or Outlook itself. Whether it can be is `runsThere`'s to say. */
  atProvider: boolean;
}

export const emptyRule = (sourceId: string): RuleForm => ({
  id: null,
  sourceId,
  said: "",
  from: "",
  to: "",
  subject: "",
  files: false,
  newsletters: false,
  place: "inbox",
  folder: null,
  read: false,
  tag: null,
  atProvider: true,
});

/** Why a rule can only run in PM, or null when its account's provider can run it. As Rust's `only_in_pm`. */
export function onlyInPm(form: RuleForm, account: MailAccount | undefined): string | null {
  if (!account || account.provider === "icloud")
    return say("iCloud doesn’t let PM make rules there.");
  if (account.provider === "server") return say("PM can’t make rules on this mail’s server.");
  if (form.tag !== null) return say("Tags are PM’s own.");
  if (account.provider === "gmail" && form.newsletters)
    return say("Gmail’s own rules don’t know newsletters.");
  return null;
}

export const runsThere = (form: RuleForm, account: MailAccount | undefined) =>
  form.atProvider && onlyInPm(form, account) === null;

/** Whether the rule can move mail and mark it read: its provider can, and PM where filing is on. */
export const canMove = (form: RuleForm, account: MailAccount | undefined) =>
  (account?.can_file ?? false) || runsThere(form, account);

/** The form without what can't be done where the rule runs. */
export function fitted(form: RuleForm, account: MailAccount | undefined): RuleForm {
  if (!canMove(form, account)) return { ...form, place: "inbox", folder: null, read: false };
  if (form.place === "archive" && !archiveOf(account)) return { ...form, place: "inbox" };
  // PM can make a folder only where it can file.
  if (form.folder?.id === null && !account?.can_file) return { ...form, folder: null };
  return form;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A folder of this name: the whole of it, or the last part, as people say it. */
function folderCalled(account: MailAccount | undefined, name: string): Named {
  const folders = filingFolders(account);
  const found =
    folders.find((f) => same(f.name, name)) ??
    folders.find((f) => same(f.name.split("/").pop() ?? "", name));
  return found ? { id: found.id, name: found.name } : { id: null, name };
}

/** The same rule for another account's mail: its folder is the one of that name there. */
export const forAccount = (form: RuleForm, account: MailAccount): RuleForm =>
  fitted(
    {
      ...form,
      sourceId: account.source_id,
      folder: form.folder && folderCalled(account, form.folder.name),
    },
    account,
  );

/** What a model read out of the person's words, filled in. */
export function filledIn(
  form: RuleForm,
  words: MailRuleWords,
  account: MailAccount | undefined,
  tags: readonly MailTag[],
): RuleForm {
  const line = (terms: string[]) => terms.map((t) => t.replace(/,/g, " ")).join(", ");
  return fitted(
    {
      ...form,
      from: line(words.from),
      to: line(words.to),
      subject: line(words.subject),
      files: words.files,
      newsletters: words.newsletters,
      place: words.folder ? "folder" : words.archive ? "archive" : "inbox",
      folder: words.folder ? folderCalled(account, words.folder) : null,
      read: words.read,
      tag: words.tag
        ? (tags.find((t) => same(t.name, words.tag)) ?? { id: null, name: words.tag })
        : null,
    },
    account,
  );
}

/** A rule to change. */
export function formOf(
  rule: MailRule,
  account: MailAccount | undefined,
  tags: readonly MailTag[],
): RuleForm {
  const folder = account?.folders.find((f) => f.id === rule.does.folder);
  const archived = folder !== undefined && folder.id === archiveOf(account)?.id;
  const tag = tags.find((t) => t.id === rule.does.tag);
  return {
    id: rule.id,
    sourceId: rule.source_id,
    said: rule.said,
    from: rule.when.from.join(", "),
    to: rule.when.to.join(", "),
    subject: rule.when.subject.join(", "),
    files: rule.when.files,
    newsletters: rule.when.newsletters,
    place: archived ? "archive" : folder || rule.lost ? "folder" : "inbox",
    folder: folder && !archived ? { id: folder.id, name: folder.name } : null,
    read: rule.does.read,
    tag: tag ?? null,
    atProvider: rule.at_provider,
  };
}

const terms = (line: string) =>
  line
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

export const whenOf = (form: RuleForm): MailRuleWhen => ({
  from: terms(form.from),
  to: terms(form.to),
  subject: terms(form.subject),
  files: form.files,
  newsletters: form.newsletters,
});

/** Whether it says which mail. */
export const saysWhich = (when: MailRuleWhen) =>
  when.files || when.newsletters || when.from.length + when.to.length + when.subject.length > 0;

/** Whether it says what happens. */
export const saysWhat = (form: RuleForm) =>
  form.read ||
  form.tag !== null ||
  form.place === "archive" ||
  (form.place === "folder" && form.folder !== null);

/** The rule to keep, once its folder and its tag are there. */
export function draftOf(
  form: RuleForm,
  account: MailAccount | undefined,
  folder: number | null,
  tag: number | null,
): MailRuleDraft {
  return {
    source_id: form.sourceId,
    said: form.said.trim(),
    when: whenOf(form),
    does: {
      folder:
        form.place === "archive"
          ? (archiveOf(account)?.id ?? null)
          : form.place === "folder"
            ? folder
            : null,
      read: form.read,
      tag,
    },
    at_provider: runsThere(form, account),
  };
}

const either = sayEither;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Which mail, in words: "From Corner Shop, with receipt or invoice in the subject". */
export function whichWords(when: MailRuleWhen): string {
  const parts = [
    when.newsletters && say("newsletters"),
    when.from.length > 0 && sayAs("a sender", "from {who}", { who: either(when.from) }),
    when.to.length > 0 && sayAs("a recipient", "to {who}", { who: either(when.to) }),
    when.subject.length > 0 &&
      say("with {subject} in the subject", { subject: either(when.subject) }),
    when.files && say("with files"),
  ].filter((p): p is string => typeof p === "string");
  return capital(sayCommas(parts));
}

/** What happens to it: "Goes to Receipts, marked as read". */
export function whatWords(
  rule: Pick<MailRule, "does">,
  account: MailAccount | undefined,
  tags: readonly MailTag[],
): string {
  const folder = account?.folders.find((f) => f.id === rule.does.folder);
  const tag = tags.find((t) => t.id === rule.does.tag);
  const parts = [
    folder &&
      (folder.id === archiveOf(account)?.id
        ? say("archived")
        : say("goes to {name}", { name: folder.name })),
    rule.does.read && say("marked as read"),
    tag && say("tagged {name}", { name: tag.name }),
  ].filter((p): p is string => typeof p === "string");
  return capital(sayCommas(parts));
}

/** Where a rule runs: "Runs in Gmail". */
export const whereWords = (there: boolean, account: MailAccount | undefined) =>
  there && account
    ? say("Runs in {provider}", { provider: MAIL_PROVIDER[account.provider] })
    : say("Runs in PM");
