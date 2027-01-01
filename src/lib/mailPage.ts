// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mail as its sender made it, on the page's side: the tree Rust made of it (mail/page.rs) turned into
// what React draws. Rust has already left out everything that isn't on its lists. The lists here are the
// second lock: a tag or an attribute this file doesn't know is not drawn, whatever the tree says.

import type { CSSProperties } from "react";
import type { MailElement, MailNode } from "./types";
import { say } from "../kit/lib/words";

/** The tags that are drawn. */
const TAGS: ReadonlySet<string> = new Set(
  "a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn dir div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s samp section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr".split(
    " ",
  ),
);

export const knownTag = (tag: string) => TAGS.has(tag);

/** Their attributes, by the name React has for each. */
const ATTRS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    align: "align",
    alt: "alt",
    bgcolor: "bgcolor",
    border: "border",
    cellpadding: "cellPadding",
    cellspacing: "cellSpacing",
    class: "className",
    color: "color",
    colspan: "colSpan",
    dir: "dir",
    face: "face",
    height: "height",
    id: "id",
    lang: "lang",
    nowrap: "nowrap",
    rowspan: "rowSpan",
    size: "size",
    start: "start",
    title: say("title"),
    type: "type",
    valign: "valign",
    width: "width",
  }),
);

/** A link's address, if PM opens such a one. */
export const linkOf = (to: string | null | undefined): string | null =>
  to && /^(https?:\/\/|mailto:)/i.test(to) ? to : null;

/** The address a mail link writes to, without what it would fill in ("?subject="). */
export function mailAddressOf(to: string | null | undefined): string | null {
  const address = /^mailto:([^?#]+)/i.exec(to ?? "")?.[1];
  if (!address) return null;
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

/** What React is given for an element, less what is in it. */
export function propsOf(element: MailElement): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [name, value] of element.attrs ?? []) {
    const known = ATTRS.get(name);
    if (known) props[known] = value;
    const to = name === "href" && element.tag === "a" ? linkOf(value) : null;
    if (to) Object.assign(props, { href: to, target: "_blank", rel: "noreferrer" });
  }
  if (element.style) props.style = styleOf(element.style);
  return props;
}

function styleOf(style: readonly (readonly [string, string])[]): CSSProperties {
  return Object.fromEntries(
    style.map(([name, value]) => [
      name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()),
      value,
    ]),
  );
}

const hostOf = (address: string): string | null => {
  try {
    return new URL(address).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
};

/** Whose site a web or mail link goes to, as a browser writes it. */
export function siteOf(to: string | null | undefined): string | null {
  const address = mailAddressOf(to);
  return address
    ? siteOfAddress(address)
    : /^https?:/i.test(to ?? "")
      ? hostOf(to as string)
      : null;
}

/** Whose site a mail address is at. */
export const siteOfAddress = (address: string): string | null =>
  address.includes("@") ? hostOf(`https://${address.slice(address.lastIndexOf("@") + 1)}`) : null;

/** Where the links in a mail's page go, each once, in their order. */
export function linksIn(nodes: readonly MailNode[]): string[] {
  const all = new Set<string>();
  const look = (node: MailNode) => {
    if (typeof node === "string") return;
    const to = node.tag === "a" && node.attrs?.find(([name]) => name === "href")?.[1];
    if (to && linkOf(to)) all.add(to);
    node.inside?.forEach(look);
  };
  nodes.forEach(look);
  return [...all];
}

/** Whether a link's words name a web address that isn't where it goes. */
export function misleads(words: string, to: string): boolean {
  const said = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/?#:]\S*)?$/i.exec(words.trim());
  const goes = hostOf(to);
  if (!said || !goes || /^mailto:/i.test(to)) return false;
  const names = said[1].replace(/^www\./i, "").toLowerCase();
  return goes !== names && !goes.endsWith(`.${names}`);
}

/** Do `work` for each of `list`, `at` at a time, until `stopped`. */
export async function inTurn<T>(
  list: readonly T[],
  at: number,
  work: (item: T) => Promise<void>,
  stopped: () => boolean,
): Promise<void> {
  const left = [...list];
  const hand = async () => {
    while (left.length > 0 && !stopped()) await work(left.shift() as T);
  };
  await Promise.all(Array.from({ length: Math.min(at, left.length) }, hand));
}
