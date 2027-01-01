// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mail as its sender made it, on a sheet of white paper whatever PM looks like: senders write for one.
//
// It is drawn element by element from a tree that Rust made (mail/page.rs), never as HTML (INVARIANTS.md
// I-23, I-47), inside a shadow root, so PM's styles don't reach into the mail and the mail's don't reach
// out. The box round it cuts off whatever would hang over its edge. A link opens in the browser, and the
// line below says where it goes as soon as it is pointed at.

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import { openLink } from "../../lib/linkFailure";
import { knownTag, linkOf, propsOf } from "../../lib/mailPage";
import type { MailNode } from "../../lib/types";
import { cn } from "../ui";
import { say } from "../../kit/lib/words";
import { linkAddress } from "../../kit/lib/linkAddress";
import { linkWarning, openLinkMenu } from "./linkMenu";
import { LookalikesHere } from "./useLookalikes";

/** The pictures there are so far, by number. Read by each picture itself, so that one more doesn't draw
 *  a long mail again. */
const Pictures = createContext<Readonly<Record<string, string>>>({});

function MailPicture({ number, ...props }: { number: number }) {
  const at = useContext(Pictures)[number];
  const alt = (props as { alt?: string }).alt ?? "";
  return <img {...props} alt={alt} src={at} draggable={false} />;
}

function draw(nodes: readonly MailNode[]): ReactNode[] {
  return nodes.map((node, i) => {
    if (typeof node === "string") return node;
    if (!knownTag(node.tag)) return null;
    const props = propsOf(node);
    if (node.tag === "img") {
      return node.picture === undefined ? null : (
        <MailPicture key={i} number={node.picture} {...props} />
      );
    }
    // Any of the known tags: they take the same few props.
    const Tag = node.tag as "div";
    return node.inside ? (
      <Tag key={i} {...props}>
        {draw(node.inside)}
      </Tag>
    ) : (
      <Tag key={i} {...props} />
    );
  });
}

/** How a mail that says nothing looks. Its own style sheet comes after. */
const PAPER = `
.pm-mail-paper { color: #1f2328; background: #fff; padding: 16px; font: 15px/1.5 system-ui, sans-serif;
  overflow-wrap: break-word; color-scheme: light; box-sizing: border-box; min-width: 100%; }
a { color: #0b57d0; }
a:focus-visible { outline: 2px solid #0b57d0; outline-offset: 2px; }
:where(img) { max-width: 100%; }
:where(img[src]:not(td img)) { height: auto; }
/* A percentage would let the column shrink to nothing: a wide one makes the mail smaller instead. */
:where(td img) { max-width: 700px; }
img:not([src]) { background: #f1f3f4; outline: 1px dashed #c4c7c5; outline-offset: -1px; font-size: 12px;
  color: #5f6368; }
img:not([src])[width] { contain: inline-size; }
blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 2px solid #d0d7de; }
pre { white-space: pre-wrap; }
table { font-size: inherit; }
`;

/** The smallest a wide mail is made to fit. Below that it scrolls sideways. */
const SMALLEST = 0.55;

interface Props {
  nodes: readonly MailNode[];
  sheet: string;
  pictures: Readonly<Record<string, string>>;
}

export function MailPage({ nodes, sheet, pictures }: Props) {
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const paper = useRef<HTMLDivElement>(null);
  const [link, setLink] = useState<{ to: string; words: string } | null>(null);
  const found = useContext(LookalikesHere);
  const drawn = useMemo(() => draw(nodes), [nodes]);

  const host = useCallback((el: HTMLDivElement | null) => {
    box.current = el;
    if (el) setRoot(el.shadowRoot ?? el.attachShadow({ mode: "open" }));
  }, []);

  // A mail wider than the column is made smaller until it fits, as a phone does it.
  const fit = useCallback(() => {
    const [outer, inner] = [box.current, paper.current];
    if (!outer || !inner) return;
    inner.style.setProperty("zoom", "1");
    const [there, needs] = [outer.clientWidth, outer.scrollWidth];
    if (there > 0 && needs > there + 1) {
      inner.style.setProperty("zoom", String(Math.max(SMALLEST, there / needs)));
    }
  }, []);
  useLayoutEffect(fit, [fit, root, drawn, sheet, pictures]);
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === "undefined") return;
    let wide = box.current.clientWidth;
    const watch = new ResizeObserver(() => {
      const now = box.current?.clientWidth ?? wide;
      // Only its width: the fit itself changes the height.
      if (now !== wide) {
        wide = now;
        fit();
      }
    });
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [fit]);

  const under = (e: SyntheticEvent) => (e.target as Element).closest?.("a") ?? null;
  const pointed = (e: SyntheticEvent) => {
    const a = under(e);
    const to = linkOf(a?.getAttribute("href"));
    setLink(a && to ? { to, words: a.textContent ?? "" } : null);
  };
  const open = (e: SyntheticEvent) => {
    const a = under(e);
    if (!a) return;
    // Nothing in a mail moves PM's own window.
    e.preventDefault();
    const to = linkOf(a.getAttribute("href"));
    if (to) openLink(to);
  };

  const menu = (e: MouseEvent) => openLinkMenu(e, found);

  const at = link && linkAddress(link.to);
  const warning = link && linkWarning(link.words, link.to, found);
  return (
    <div>
      <div
        ref={host}
        role="document"
        aria-label={say("The mail")}
        data-testid="mail-page"
        onContextMenu={menu}
        className="relative isolate overflow-x-auto overflow-y-hidden rounded-lg border border-ink4 bg-white"
        // What a mail asks for on a phone goes by the width of this box ("@container", mail/page.rs).
        style={{ contain: "content", containerType: "inline-size" }}
      >
        {root &&
          createPortal(
            <Pictures.Provider value={pictures}>
              <style>{PAPER}</style>
              {sheet && <style>{sheet}</style>}
              {/* The links in it are what is pressed; this only hears of it. */}
              <div
                ref={paper}
                className="pm-mail-paper"
                onClick={open}
                onAuxClick={(e) => (e.button === 1 ? open(e) : undefined)}
                onContextMenu={menu}
                onMouseOver={pointed}
                onMouseLeave={() => setLink(null)}
                onFocus={pointed}
                onBlur={() => setLink(null)}
              >
                {drawn}
              </div>
            </Pictures.Provider>,
            root,
          )}
      </div>
      {/* Over the page's end only while it says something: a see-through look would show an empty bar. */}
      <p
        className={cn("sticky bottom-0 min-h-5 truncate py-0.5 text-xs text-ink3", link && "bg-bg")}
      >
        {link && (
          <>
            {warning && <strong className="text-ink">{warning} </strong>}
            {at ? (
              <>
                <strong className="font-semibold text-ink">{at.host}</strong>
                {at.rest}
              </>
            ) : (
              link.to
            )}
          </>
        )}
      </p>
    </div>
  );
}
