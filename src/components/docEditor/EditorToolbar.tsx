// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's toolbar: one Tab stop, the arrow keys inside it, and each button's name, key
// and pressed state from one table.

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import type { FormatKey, FormatState } from "../../lib/docEditor/editing";
import { IS_MAC, MOD, SHIFT } from "../../lib/setupGuide";
import { HIGHLIGHT, shownColour } from "../../lib/textColour";
import {
  BulletIcon,
  ClearFormatIcon,
  IconButton,
  LinkIcon,
  NumberIcon,
  Popover,
  Tooltip,
} from "../ui";
import {
  CheckboxIcon,
  CodeBlockIcon,
  CodeIcon,
  FindIcon,
  HighlightIcon,
  IndentIcon,
  OutdentIcon,
  QuoteIcon,
  RedoIcon,
  RuleIcon,
  SideIcon,
  PictureIcon,
  TableIcon,
  TextColourIcon,
  UndoIcon,
} from "./icons";
import { TableSize } from "./TableSize";
import { say, sayAs } from "../../kit/lib/words";

/** The buttons that open a menu of choices. */
export type ToolbarMenu = "styles" | "colour" | "highlight" | "side";
export type ToolbarKey = FormatKey | ToolbarMenu | "link" | "table" | "picture" | "find";
const MENUS = new Set<ToolbarKey>(["styles", "colour", "highlight", "side"]);

interface ToolbarButton {
  key: ToolbarKey;
  label: string;
  /** One that shows what is chosen is drawn from it. */
  icon: ReactNode | ((now: FormatState) => ReactNode);
  /** As shown ("Ctrl+B") and as `aria-keyshortcuts` says it ("Control+B"). */
  hint?: string;
  keys?: string;
  /** It is on or off, rather than something it does. */
  toggle?: boolean;
}

const ALT = IS_MAC ? "⌥" : "Alt+";
const ARIA = IS_MAC ? say("Meta") : say("Control");
const mod = (key: string) => ({ hint: `${MOD}${key}`, keys: `${ARIA}+${key}` });
const modShift = (key: string) => ({
  hint: `${MOD}${SHIFT}${key}`,
  keys: `${ARIA}+Shift+${key}`,
});
const modAlt = (key: string) => ({ hint: `${MOD}${ALT}${key}`, keys: `${ARIA}+Alt+${key}` });

const letter = (text: string, className: string) => (
  <span className={`text-[0.75rem] leading-none ${className}`}>{text}</span>
);

const small = (text: string, beside: string, Where: "sub" | "sup") => (
  <span className="text-[0.75rem] leading-none">
    {text}
    <Where className="text-[0.5rem]">{beside}</Where>
  </span>
);

/** The colour of the words there, as the page draws it. */
const wordsBar = (colour: string | null): string =>
  (colour && colour !== "none" && shownColour(colour)) || "currentColor";

const GROUPS: readonly (readonly ToolbarButton[])[] = [
  [
    { key: "undo", label: say("Undo"), icon: <UndoIcon />, ...mod("Z") },
    { key: "redo", label: say("Redo"), icon: <RedoIcon />, ...modShift("Z") },
  ],
  [
    {
      key: "h1",
      label: say("Large heading"),
      icon: letter("H1", "font-semibold"),
      toggle: true,
      ...modAlt("1"),
    },
    {
      key: "h2",
      label: say("Medium heading"),
      icon: letter("H2", "font-semibold"),
      toggle: true,
      ...modAlt("2"),
    },
    {
      key: "h3",
      label: say("Small heading"),
      icon: letter("H3", "font-semibold"),
      toggle: true,
      ...modAlt("3"),
    },
    {
      key: "styles",
      label: say("More text styles"),
      icon: ({ pressed }) => {
        const level = (["h4", "h5", "h6"] as const).find((k) => pressed[k]);
        return letter(level ? `${level.toUpperCase()} ▾` : "▾", "font-semibold");
      },
    },
  ],
  [
    { key: "bold", label: say("Bold"), icon: letter("B", "font-bold"), toggle: true, ...mod("B") },
    {
      key: "italic",
      label: say("Italic"),
      icon: letter("I", "font-serif italic"),
      toggle: true,
      ...mod("I"),
    },
    {
      key: "underline",
      label: say("Underline"),
      icon: letter("U", "underline underline-offset-2"),
      toggle: true,
      ...mod("U"),
    },
    {
      key: "strike",
      label: say("Strikethrough"),
      icon: letter("S", "line-through"),
      toggle: true,
      ...modShift("X"),
    },
    {
      key: "colour",
      label: say("Text colour"),
      icon: ({ colour }) => <TextColourIcon colour={wordsBar(colour)} />,
    },
    {
      key: "highlight",
      label: say("Highlight"),
      icon: ({ highlight }) => (
        <HighlightIcon colour={highlight === "none" ? "currentColor" : (highlight ?? HIGHLIGHT)} />
      ),
    },
    {
      key: "sub",
      label: say("Subscript"),
      icon: small("x", "2", "sub"),
      toggle: true,
      ...mod(","),
    },
    {
      key: "sup",
      label: say("Superscript"),
      icon: small("x", "2", "sup"),
      toggle: true,
      ...mod("."),
    },
    { key: "code", label: say("Code"), icon: <CodeIcon />, toggle: true, ...mod("E") },
    { key: "link", label: sayAs("a web address", "Link"), icon: <LinkIcon />, ...mod("K") },
    { key: "clear", label: say("Clear formatting"), icon: <ClearFormatIcon />, ...mod("\\") },
  ],
  [
    {
      key: "side",
      label: say("Align"),
      icon: ({ pressed }) => (
        <SideIcon
          side={(["center", "right", "justify"] as const).find((k) => pressed[k]) ?? "left"}
        />
      ),
    },
    {
      key: "bullet",
      label: say("Bulleted list"),
      icon: <BulletIcon />,
      toggle: true,
      ...modShift("8"),
    },
    {
      key: "number",
      label: say("Numbered list"),
      icon: <NumberIcon />,
      toggle: true,
      ...modShift("7"),
    },
    {
      key: "checkbox",
      label: say("Checklist"),
      icon: <CheckboxIcon />,
      toggle: true,
      ...modShift("9"),
    },
    { key: "outdent", label: say("Move item out"), icon: <OutdentIcon />, ...mod("[") },
    { key: "indent", label: say("Move item in"), icon: <IndentIcon />, ...mod("]") },
  ],
  [
    { key: "quote", label: say("Quote"), icon: <QuoteIcon />, toggle: true },
    { key: "codeBlock", label: say("Code block"), icon: <CodeBlockIcon />, toggle: true },
    { key: "table", label: say("Table"), icon: <TableIcon /> },
    { key: "picture", label: say("Picture"), icon: <PictureIcon /> },
    { key: "rule", label: say("Line across"), icon: <RuleIcon /> },
  ],
  [{ key: "find", label: say("Find and replace"), icon: <FindIcon />, ...mod("F") }],
];
/** A menu can be opened where this can be done. */
const CAN: Record<ToolbarMenu, FormatKey> = {
  styles: "h1",
  colour: "underline",
  highlight: "underline",
  side: "left",
};
/** What there is to press in a file that can't have formatting. */
const WORDS_ONLY = GROUPS.filter(([first]) => first.key === "undo" || first.key === "find");
/** What a short note is written with. Everything else still works by its keys, or pasted. */
const NOTE_KEYS = new Set<ToolbarKey>([
  ...(["h2", "bold", "italic", "underline", "strike", "highlight", "link", "clear"] as const),
  ...(["bullet", "number", "checkbox"] as const),
]);
const NOTE = GROUPS.map((g) => g.filter((b) => NOTE_KEYS.has(b.key))).filter((g) => g.length > 0);
const SETS = { all: GROUPS, words: WORDS_ONLY, note: NOTE } as const;

const WITHOUT_PICTURES = GROUPS.map((group) => group.filter((b) => b.key !== "picture"));

export interface ToolbarHandle {
  focus: () => void;
}

interface Props {
  /** All of it, what there is in a plain text file (nothing in it is formatting), or a note's. */
  set: keyof typeof SETS;
  /** The document can hold pictures. */
  pictures: boolean;
  /** What the place the cursor is in has, and what can be done there. */
  now: FormatState;
  /** The link panel is open. */
  linking: boolean;
  /** Find and replace is open. */
  finding: boolean;
  /** (Table is only pressed inside one: anywhere else it asks for a size.) */
  onPress: (key: ToolbarKey, button: HTMLElement) => void;
  onTable: (cols: number, rows: number) => void;
  /** Escape: back to the text. */
  onLeave: () => void;
  ref?: Ref<ToolbarHandle>;
}

export function EditorToolbar(props: Props) {
  const { set, pictures, now, linking, finding, onPress, onTable, onLeave, ref } = props;
  const groups = set === "all" && !pictures ? WITHOUT_PICTURES : SETS[set];
  const ofDocument = set !== "note";
  const [sizing, setSizing] = useState(false);
  const [stop, setStop] = useState<ToolbarKey>(groups[0][0].key);
  const buttons = useRef(new Map<ToolbarKey, HTMLButtonElement>());

  useImperativeHandle(ref, () => ({ focus: () => buttons.current.get(stop)?.focus() }));

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    // The table's squares are drawn elsewhere on the page and have keys of their own.
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (e.key === "Escape") {
      // Out of the toolbar, not out of the document.
      e.preventDefault();
      onLeave();
      return;
    }
    const order = groups.flat().map((b) => b.key);
    const at = order.findIndex((k) => buttons.current.get(k) === e.target);
    if (at < 0) return;
    const n = order.length;
    const to = { ArrowRight: (at + 1) % n, ArrowLeft: (at + n - 1) % n, Home: 0, End: n - 1 }[
      e.key as "ArrowRight" | "ArrowLeft" | "Home" | "End"
    ];
    if (to == null) return;
    e.preventDefault();
    setStop(order[to]);
    buttons.current.get(order[to])?.focus();
  }

  return (
    <div
      role="toolbar"
      aria-label={say("Formatting")}
      data-help={ofDocument ? "document-editor-format" : undefined}
      className="flex flex-wrap items-center gap-y-1"
      onKeyDown={onKeyDown}
    >
      {groups.map((group, g) => (
        <div
          key={group[0].key}
          className={
            g === 0
              ? "flex items-center gap-px"
              : "ml-1 flex items-center gap-px border-l border-border2 pl-1"
          }
        >
          {group.map((b) => {
            const isTable = b.key === "table";
            const isLink = b.key === "link";
            const isFind = b.key === "find";
            const isMenu = MENUS.has(b.key);
            const on = isLink
              ? linking || now.link
              : isTable
                ? now.inTable
                : isFind
                  ? finding
                  : b.key === "styles"
                    ? now.pressed.h4 || now.pressed.h5 || now.pressed.h6
                    : !isMenu && now.pressed[b.key as FormatKey];
            // An open link panel can be put away wherever the cursor is.
            const off = isLink
              ? !now.canLink && !linking
              : isTable || isFind || b.key === "picture"
                ? false
                : !now.enabled[CAN[b.key as ToolbarMenu] ?? (b.key as FormatKey)];
            const label = isTable && now.inTable ? say("Table: rows and columns") : b.label;
            const button = (
              <Tooltip key={b.key} label={b.hint ? `${label} · ${b.hint}` : label}>
                <IconButton
                  ref={(el) => {
                    if (el) buttons.current.set(b.key, el);
                    else buttons.current.delete(b.key);
                  }}
                  label={label}
                  // The tooltip says it; a native one would show beside it.
                  title=""
                  variant={on ? "pressed" : "ghost"}
                  aria-pressed={b.toggle ? on : undefined}
                  aria-expanded={
                    isLink
                      ? linking
                      : isFind
                        ? finding
                        : isTable && !now.inTable
                          ? sizing
                          : undefined
                  }
                  aria-haspopup={isMenu || (isTable && now.inTable) ? "menu" : undefined}
                  aria-keyshortcuts={b.keys}
                  // Not `disabled`: the arrow keys must be able to stop on it and move on.
                  aria-disabled={off || undefined}
                  // The look of a disabled one, hover included; and room round the letters, which
                  // grow with Text size where the button's own floor doesn't.
                  className="px-1 aria-disabled:cursor-not-allowed aria-disabled:text-faint aria-disabled:hover:text-faint"
                  tabIndex={b.key === stop ? 0 : -1}
                  // The cursor stays in the text, so the button acts on what is selected there.
                  onMouseDown={(e) => e.preventDefault()}
                  onFocus={() => setStop(b.key)}
                  onClick={(e) => {
                    if (off) return;
                    if (isTable && !now.inTable) setSizing(!sizing);
                    else onPress(b.key, e.currentTarget);
                  }}
                >
                  {typeof b.icon === "function" ? b.icon(now) : b.icon}
                </IconButton>
              </Tooltip>
            );
            if (!isTable) return button;
            return (
              <Popover
                key={b.key}
                open={sizing && !now.inTable}
                onOpenChange={setSizing}
                side="top"
                escapeClipping
                withinDialog
                rootClassName="flex"
                panelClassName="min-w-0 p-2"
                ariaLabel={say("Add a table")}
                trigger={() => button}
              >
                <TableSize
                  onPick={(cols, rows) => {
                    setSizing(false);
                    onTable(cols, rows);
                  }}
                />
              </Popover>
            );
          })}
        </div>
      ))}
    </div>
  );
}
