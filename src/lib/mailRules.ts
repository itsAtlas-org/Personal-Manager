// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Rules for mail (#1495) as the page fills them in and says them. Which mail a rule is for is worked out in
// Rust; nothing here looks at a mail.

import { archiveOf, filingFolders } from "./mail";
import type {
  MailAccount,
  MailRule,
  MailRuleDraft,
  MailRuleWhen,
  MailRuleWords,
  MailTag,
} from "./types";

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
});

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
export function forAccount(form: RuleForm, account: MailAccount): RuleForm {
  const files = account.can_file;
  const place = files && (form.place !== "archive" || archiveOf(account)) ? form.place : "inbox";
  return {
    ...form,
    sourceId: account.source_id,
    place,
    folder: place === "folder" && form.folder ? folderCalled(account, form.folder.name) : null,
    read: files && form.read,
  };
}

/** What a model read out of the person's words, filled in. */
export function filledIn(
  form: RuleForm,
  words: MailRuleWords,
  account: MailAccount | undefined,
  tags: readonly MailTag[],
): RuleForm {
  const files = account?.can_file ?? false;
  const line = (terms: string[]) => terms.map((t) => t.replace(/,/g, " ")).join(", ");
  return {
    ...form,
    from: line(words.from),
    to: line(words.to),
    subject: line(words.subject),
    files: words.files,
    newsletters: words.newsletters,
    place: !files ? "inbox" : words.folder ? "folder" : words.archive ? "archive" : "inbox",
    folder: files && words.folder ? folderCalled(account, words.folder) : null,
    read: files && words.read,
    tag: words.tag
      ? (tags.find((t) => same(t.name, words.tag)) ?? { id: null, name: words.tag })
      : null,
  };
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
  };
}

const either = (all: readonly string[]) =>
  all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} or ${all[all.length - 1]}`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Which mail, in words: "From Corner Shop, with receipt or invoice in the subject". */
export function whichWords(when: MailRuleWhen): string {
  const parts = [
    when.newsletters && "newsletters",
    when.from.length > 0 && `from ${either(when.from)}`,
    when.to.length > 0 && `to ${either(when.to)}`,
    when.subject.length > 0 && `with ${either(when.subject)} in the subject`,
    when.files && "with files",
  ].filter((p): p is string => typeof p === "string");
  return capital(parts.join(", "));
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
    folder && (folder.id === archiveOf(account)?.id ? "archived" : `goes to ${folder.name}`),
    rule.does.read && "marked as read",
    tag && `tagged ${tag.name}`,
  ].filter((p): p is string => typeof p === "string");
  return capital(parts.join(", "));
}
