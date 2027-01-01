// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE single sanitization boundary for rendering ingested content as Markdown. (A Google event's
// formatted description has its own narrower one, `RichDescription` over
// `src/lib/calendarEdit/descriptionHtml.ts`, C19.)
//
// Until this component, PM rendered every model/ingested string as escaped plain text
// (`whitespace-pre-wrap`), so raw HTML in content was inert. Rendering vault content AS Markdown is the
// first untrusted-content render surface in the app, so every rendered-ingested-content flow MUST pass
// through here. It is deliberately strict and reusable: later HTML-heavy sources (Gmail/Outlook, Notion,
// web-article capture) inherit the same boundary by rendering through `<Markdown>` rather than rolling
// their own parser.
//
// Three layers of defence:
//   1. No raw-HTML passthrough — we do NOT add `rehype-raw`, so any literal HTML in the source is
//      dropped rather than parsed (react-markdown's default). The few tags the document editor writes
//      (`markdownTags.ts`: `<u>`, `<mark>`, a colour, …) are matched letter for letter in the Markdown's
//      own tree, and any other stays dropped.
//   2. `rehype-sanitize` runs LAST with a GitHub-flavoured allowlist schema — it strips any unsafe
//      element/attribute/URL protocol that slipped through, including `javascript:`/`data:` hrefs.
//   3. `urlTransform` (`safeUrl`) gates every link URL to an http/https/mailto allowlist as the
//      hast tree is turned into React elements — i.e. AFTER layer 2, not before it — and gives an
//      image no source at all, which `MarkdownImage` then renders as its alt text. The one exception is a
//      picture of PM's own in a document that is being read (`picture`), named by its file in the vault.
//
// Rendered links carry `target="_blank"`, and the shared `useExternalLinks` hook — mounted by BOTH
// webview roots (App and PopoverRoot) — routes their clicks to the OS browser through the
// http(s)-guarded `open_url`. That hook only guards a real click on a link that HAS a scheme, though.
// `safeUrl` is what neutralises a hostile href: it runs LAST, after the sanitizer (react-markdown
// applies `urlTransform` post-`processor.run`, not before it), so it — not the sanitizer's protocol
// allowlist — is the final word on a URL, and it is the only layer that can see the SCHEMELESS case
// (`//host`), which a protocol allowlist passes for want of a colon.

import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeExternalLinks from "rehype-external-links";

import { remarkPlainLines } from "./markdownPlainLines";
import { remarkTextTags } from "./markdownTags";
import { altAndWidth, type Picture, pictureAt } from "./pictures";
import { TARGET_PREFIX } from "./targets";
import { hexColour, highlightVars, textColourVars } from "./textColour";

// Taken from react-markdown's own props rather than importing `unified` directly: `unified` is a
// transitive dependency, not a declared one, so a type imported from it rides on hoisting.
type RehypePlugins = NonNullable<React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>;
type RemarkPlugins = NonNullable<React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"]>;

// Extend the default (safe) schema in exactly two places: `a` gets `target`/`rel`, so the
// external-links plugin's output survives sanitization, and the text tags of `markdownTags.ts` get `u`
// and `mark` as elements and a colour, which has to be `#rrggbb`, on `mark` and `span`. Everything else
// stays at the conservative default allowlist, including the one class a `ul` may carry (the library's own
// `contains-task-list`, by pinned literal value). Exported for the T-07 unit test, which locks the
// allowlist against a regression that widens it further.
const COLOUR: [string, RegExp] = ["dataColour", /^#[0-9a-f]{6}$/];
export const SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "u", "mark"],
  attributes: {
    ...defaultSchema.attributes,
    a: [...(defaultSchema.attributes?.a ?? []), "target", "rel"],
    mark: [COLOUR],
    span: [COLOUR],
  },
};

// Relative/in-page targets are safe; absolute URLs must match the protocol allowlist or are dropped.
// Exported for the T-07 unit test — this is the pure function that neutralises a hostile `javascript:`
// (or any non-allowlisted) href to an empty string.
//
// `key` is the attribute react-markdown is filling. A `src` (an image's) is always emptied: Markdown
// that PM renders is other people's — an ingested document, a model's answer, a calendar feed's
// description — and a remote image in it is a read receipt and an IP beacon each time it is shown,
// which a prompt-injected answer can also use to carry text out in its URL. The CSP's
// `img-src 'self' data: blob:` refuses that request today; this keeps PM from depending on the CSP
// for it.
const ABSOLUTE_ALLOWED = /^(https?:|mailto:)/i;
export function safeUrl(url: string, key?: string): string {
  if (key === "src") return "";
  // A protocol-relative target carries no scheme, so neither the allowlist below nor the sanitizer's
  // protocol check (which bails out "allowed" when there is no colon) ever sees one — yet the browser
  // resolves it against the PAGE's protocol, i.e. straight off-origin: `//evil.example/x` from
  // `http://tauri.localhost` is `http://evil.example/x`. This MUST precede the `/`-prefix allowance
  // below, which would otherwise read it as same-origin-relative and hand it back verbatim.
  // `\` rides along as cheap defence because Chromium's URL parser treats `/\` exactly like `//` for
  // http(s) — it is NOT a case that can arrive from Markdown, since remark percent-encodes link
  // destinations, so `/\evil.example` reaches here as `/%5Cevil.example` and stays same-origin.
  if (/^[/\\][/\\]/.test(url)) return "";
  if (url.startsWith("#") || url.startsWith("/") || url.startsWith("./") || url.startsWith("../")) {
    return url;
  }
  return ABSOLUTE_ALLOWED.test(url) ? url : "";
}

// The rehype pipeline, hoisted out of the JSX so its SHAPE can be asserted rather than only its
// behaviour (H6). ORDER is the security property: `rehypeSanitize` must be LAST, after every plugin
// that can introduce nodes, or whatever a later plugin emits reaches the DOM unsanitised. Nothing
// here may parse raw HTML — adding `rehype-raw` is the one-line change this array exists to make
// visible. The unit test pins the length too, so adding a plugin is a deliberate act that has to
// state where it sits relative to the sanitizer.
export const REHYPE_PLUGINS: RehypePlugins = [
  [rehypeExternalLinks, { target: "_blank", rel: ["noreferrer"], protocols: ["http", "https"] }],
  [rehypeSanitize, SCHEMA],
];

// The remark side. Both arrays are module-level constants so a re-render hands react-markdown the
// same identity rather than a fresh array every time. Every surface renders other people's Markdown
// and keeps rendering it exactly as the parser reads it: a `-` or `+` bullet is an ordinary list item
// (the Pinboard's own dash points are drawn by the Pinboard mod's editor, not here). Unlike the
// rehype array, order here carries no security property: remark plugins run on mdast, upstream of
// the entire rehype chain and therefore of the sanitizer.
export const REMARK_PLUGINS: RemarkPlugins = [remarkGfm, remarkTextTags];

// `remarkPlainLines` is opt-in, for an event's description (see `markdownPlainLines`).
export const REMARK_PLUGINS_PLAIN_LINES: RemarkPlugins = [
  remarkGfm,
  remarkTextTags,
  remarkPlainLines,
];

/**
 * An image in rendered Markdown, which never has a source (`safeUrl`): it shows as its alt text in
 * brackets, as `[chart]`, so the reader knows something was there, and as nothing when it has none,
 * rather than as a broken-image box.
 */
function MarkdownImage({ alt }: { alt?: string }) {
  const words = altAndWidth(alt ?? "").alt;
  return words ? <span className="pm-markdown-image">[{words}]</span> : null;
}

/** `safeUrl`, which leaves one kind of image its source: a name in the vault's own folder of pictures. It is
 *  never given to the browser as an address. */
const withPictures = (url: string, key: string): string =>
  key === "src" && pictureAt(url) ? url : safeUrl(url, key);

type DrawPicture = React.ComponentType<Picture>;

const drawing = new Map<DrawPicture, React.ComponentType<{ src?: string; alt?: string }>>();

/** An image drawn by `Draw` when it is one of PM's own, and as any other when it isn't. The same component
 *  each time, or a page that renders again would fetch its pictures again. */
function imagesWith(Draw: DrawPicture) {
  let made = drawing.get(Draw);
  if (!made) {
    made = function DocumentImage({ src, alt = "" }) {
      const name = pictureAt(src ?? "");
      return name ? <Draw name={name} {...altAndWidth(alt)} /> : <MarkdownImage alt={alt} />;
    };
    drawing.set(Draw, made);
  }
  return made;
}

/** A link drawn as its text and nothing else: no `href`, no `target`, nothing to click. */
function InertLink({ children }: { children?: React.ReactNode }) {
  return <span>{children}</span>;
}

/** A link to one of PM's own things (`lib/targets.ts`) as it is, and any other as its text. */
function PmLink({
  href,
  title,
  children,
}: {
  href?: string;
  title?: string;
  children?: React.ReactNode;
}) {
  if (!href?.startsWith(TARGET_PREFIX)) return <InertLink>{children}</InertLink>;
  return (
    <a href={href} title={title}>
      {children}
    </a>
  );
}

interface Coloured {
  "data-colour"?: string;
  children?: React.ReactNode;
}

/** Highlighted words. Drawn in the colour they say, with black or white on it (`textColour.ts`). */
function MarkdownMark({ "data-colour": colour, children }: Coloured) {
  return (
    <mark className="pm-highlight" style={highlightVars(colour ? hexColour(colour) : null)}>
      {children}
    </mark>
  );
}

/** Words with a colour of their own, as it can be read on this page. */
function MarkdownColour({ "data-colour": colour, children }: Coloured) {
  const hex = colour && hexColour(colour);
  if (!hex) return <span>{children}</span>;
  return (
    <span className="pm-text-colour" style={textColourVars(hex)}>
      {children}
    </span>
  );
}

const COMPONENTS = { img: MarkdownImage, mark: MarkdownMark, span: MarkdownColour };
// Module-level for the same reason as the plugin arrays: a stable identity across renders.
const COMPONENTS_NO_LINKS = { ...COMPONENTS, a: InertLink };
const COMPONENTS_PM_LINKS = { ...COMPONENTS, a: PmLink };

/**
 * Render user-authored Markdown through the app's single sanitizing boundary. Element styling lives in
 * the `.pm-markdown` block in `src/index.css` (bound to design tokens — no typography plugin), so this
 * component stays purely about the parse+sanitize pipeline.
 *
 * `plainLines` reads plain typed lines as such (see `remarkPlainLines`): an event's description.
 * `links={false}` draws every link as its text only. For words a third party wrote that PM shows in
 * its own voice (a mod's help): a link there would be a button PM seems to vouch for, and a click
 * goes to the OS browser. `links="pm"` keeps those to PM's own things and draws the rest as text: for an
 * answer written from everything PM holds, where an address could carry some of it out with a click.
 * `picture` draws PM's own pictures, in a document that is being read. Everywhere else they are their words.
 */
export function Markdown({
  children,
  plainLines = false,
  links = true,
  picture,
}: {
  children: string;
  plainLines?: boolean;
  links?: boolean | "pm";
  picture?: DrawPicture;
}) {
  const plain = links === "pm" ? COMPONENTS_PM_LINKS : links ? COMPONENTS : COMPONENTS_NO_LINKS;
  const components = useMemo(
    () => (picture ? { ...plain, img: imagesWith(picture) } : plain),
    [plain, picture],
  );
  return (
    <div className="pm-markdown">
      <ReactMarkdown
        remarkPlugins={plainLines ? REMARK_PLUGINS_PLAIN_LINES : REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        urlTransform={picture ? withPictures : safeUrl}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
