// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Finds the texts of PM in its code: the ones that go through `say` and its kin (src/kit/lib/words.ts),
// which are the keys of the translations, and the ones that should and don't: `just words-mark <file>` writes
// those anew with the `text` that `look` gives back.
// What a text is, is worked out from where it stands (between tags, in a `label`, ...) and from its type:
// a word TypeScript knows as one of a fixed few ("primary") is never one.

import { readFileSync } from "node:fs";
import { dirname, relative, sep } from "node:path";
import ts from "typescript";

export const SAYERS = new Set(["say", "sayAs", "sayToFind", "sayCount", "sayWith", "sayCountWith"]);

const WORDS_FILE = "src/kit/lib/words.ts";

/** Attributes and properties whose value a person reads. */
const SHOWN =
  /^(aria-label|ariaLabel|aria-description|aria-roledescription|aria-valuetext|title|label|labels|placeholder|alt|hint|body|text|description|note|heading|headline|subtitle|summary|detail|details|message|why|reason|tooltip|caption|sub|confirm|confirmLabel|cancelLabel|confirmBody|actionLabel|emptyText|empty|question|explain|say|said|words|word|line|lines|lead|intro|means|short|long|one|other|many|action|button|what|name|unit|badge|tag|chip|status|warning|error|ok|yes|no|on|off|discard|back|verb|noun|tabName|tab|step|steps|value|then|now|before|after|done|doing|todo|good|bad|tip|content|copy|blurb|about|saying)$/;
/** The same, where even one small word is certainly a text. */
const SURELY =
  /^(aria-label|ariaLabel|aria-description|aria-valuetext|title|label|placeholder|alt|hint|heading|tooltip|caption|subtitle|description)$/;
const NEVER =
  /^(className|class|id|type|role|href|src|key|htmlFor|for|style|d|viewBox|transform|points|fill|stroke|variant|size|tone|as|lang|dir|rel|target|method|autoComplete|inputMode|helpId|help|kind|code|icon|testId|keywords|pattern|accept|to|from|event|command|cmd|path|url|anchor|section|color|colour|font|system|accent|mode|cls|classes|inputClassName|buttonClassName|wrapClassName|containerClassName|test|expected|regex)$/;

const INLINE = new Set(
  "strong em b i u a code kbd span br button sup sub abbr time mark small wbr".split(" "),
);
const TAG_NAMES = { strong: "b", em: "i", a: "link" };

/** Names stay as they are in every language, so a text that is only one isn't a text. */
const NAMES =
  /\b(Google Calendar|Google Contacts|Microsoft Teams|Microsoft 365|Google Drive|Proton Drive|llama-server|Google Meet|Google Health|Health Connect|Google Fit|Fitbit|Strava|Daylio|Whoop|ElevenLabs|OpenRouter|SharePoint|llama\.cpp|Anthropic|LM Studio|Microsoft|DeepSeek|Fastmail|OneDrive|Parakeet|Android|Mistral|Outlook|Whisper|Windows|CalDAV|Claude|Gemini|GitHub|Google|Ollama|OpenAI|Proton|iCloud|iPhone|Apple|Gmail|Linux|Notion|Yahoo|macOS|Groq|IMAP|JSON|API|CSV|PDF|URL|xAI|PM)\b/g;
const letters = (s) => (s.match(/\p{L}/gu) ?? []).length;
const UNITS = /\b(px|em|rem|ms|dppx|cqw|kbd|KB|MB|GB|TB)\b/g;
const hasWords = (s) => /\p{L}{2}/u.test(s.replace(NAMES, " ").replace(UNITS, " "));

/** Whether a string in the code reads like something PM says. */
export function prose(text) {
  const s = text.trim();
  if (!hasWords(s) || /var\(--|color-mix\(|dppx/.test(s)) return false;
  if (/^[\w.-]+:\/\/|^[/.#]|[{}<=]|;(?! )|\S>|>\S|^\w+\(|\\|^--|::/.test(s)) return false;
  const words = s.split(/\s+/);
  if (words.length === 1) return /^[A-Z][a-z’']{2,}(-[a-z]+)*[.…!?:]?$/.test(s);
  // A list of classes, of attributes or of keys.
  if (
    words.some(
      (w) =>
        /^[a-z-]+:[a-z[]|\[|^-?[a-z]+(-[a-z0-9.]+){1,}$|^\d*\.?\d+px$/.test(w) &&
        !/^[a-z]+-[a-z]+[,.]?$/.test(w),
    )
  )
    return false;
  if (words.filter((w) => /^[a-z]+-[a-z0-9]+$/.test(w)).length > words.length / 3) return false;
  if (/^[A-Z“"‘'(]/.test(s)) return true;
  return words.length > 2 && words.every((w) => /^[\p{L}\d’'“”"‘(),.:;…!?%&+–—/-]+$/u.test(w));
}

const isStr = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
const isText = (n) => isStr(n) || ts.isTemplateExpression(n);

/** `"One sentence. " + "And another."`: the parts, from left to right, or null. */
function chain(n) {
  if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.PlusToken) return null;
  const parts = [];
  const flat = (x) => {
    if (ts.isParenthesizedExpression(x) && chain(x.expression)) return flat(x.expression);
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      flat(x.left);
      flat(x.right);
    } else parts.push(x);
  };
  flat(n);
  const texts = parts.filter(isText);
  // `"a" + b` with `b` a value; a list of words for a machine, split after, isn't prose anyway.
  return texts.length && (isText(parts[0]) || isText(parts[1])) ? parts : null;
}

const templateText = (n) =>
  chain(n)
    ? chain(n)
        .map((p) => (isText(p) ? templateText(p) : "\u0000"))
        .join("")
    : isStr(n)
      ? n.text
      : n.head.text + n.templateSpans.map((s) => "\u0000" + s.literal.text).join("");

/** A program over some files, with their types. */
export function program(files, configFile = "tsconfig.json") {
  const config = ts.readConfigFile(configFile, ts.sys.readFile).config;
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, ".");
  return ts.createProgram({
    rootNames: [...files, "src/vite-env.d.ts"],
    options: { ...options, noEmit: true },
  });
}

const callee = (call) => {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return "";
};

/** Up through what only chooses or groups, to what the value is for. */
function use(node) {
  let at = node;
  for (;;) {
    const p = at.parent;
    if (
      ts.isParenthesizedExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isSatisfiesExpression(p) ||
      (ts.isConditionalExpression(p) && p.condition !== at) ||
      (ts.isBinaryExpression(p) && ["||", "??"].includes(p.operatorToken.getText())) ||
      (ts.isBinaryExpression(p) && p.operatorToken.getText() === "&&" && p.right === at)
    ) {
      at = p;
    } else return { at, parent: p };
  }
}

function isFixedWord(checker, node) {
  const type = checker.getContextualType(node);
  if (!type) return false;
  const parts = type.isUnion() ? type.types : [type];
  const strings = parts.filter((t) => t.flags & ts.TypeFlags.StringLike);
  return strings.length > 0 && strings.every((t) => t.flags & ts.TypeFlags.StringLiteral);
}

const nameOf = (n) =>
  !n
    ? ""
    : ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isJsxNamespacedName?.(n)
      ? (n.text ?? n.getText())
      : "";

/** "yes", "maybe" or "no": whether a person reads this string. */
export function shown(checker, node) {
  const text = templateText(node);
  if (!hasWords(text.replaceAll("\u0000", " "))) return "no";
  const { at, parent: p } = use(node);
  const reads = prose(text.replaceAll("\u0000", "X"));
  const fixed = () => isFixedWord(checker, node);

  if (ts.isJsxExpression(p)) {
    if (!ts.isJsxAttribute(p.parent)) return "yes";
    return byName(nameOf(p.parent.name));
  }
  if (ts.isJsxAttribute(p)) return byName(nameOf(p.name));
  if (ts.isPropertyAssignment(p)) {
    if (p.name === at) return "no";
    const name = nameOf(p.name);
    // A table by id has the ids for names: `system: "Computer"`.
    if (NEVER.test(name))
      return fixed() || !reads ? "no" : /\s/.test(text.trim()) ? "yes" : "maybe";
    return byName(name);
  }
  if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
    if (p.expression === at) return "no";
    const name = callee(p);
    if (SAYERS.has(name)) return "no";
    // What a screen reader says of an element that is made by hand: `el.setAttribute("aria-label", "Projects")`.
    if (name === "setAttribute" && p.arguments[1] === at) return byName(nameOf(p.arguments[0]));
    if (ts.isPropertyAccessExpression(p.expression)) {
      const on = p.expression.expression.getText();
      if (/^console$|^performance$|localStorage|sessionStorage|classList|searchParams/.test(on))
        return "no";
      if (
        /^(includes|startsWith|endsWith|split|indexOf|lastIndexOf|replace|replaceAll|test|match|get|set|has|add|delete|getItem|setItem|matches|closest|querySelector|querySelectorAll|getElementById|getAttribute|setAttribute|removeAttribute|setProperty|getPropertyValue|addEventListener|removeEventListener|getElementsByClassName|createElement|appendChild|dispatchEvent|trim|padStart|padEnd|localeCompare|call|emit)$/.test(
          name,
        )
      )
        return "no";
      if (name === "join") return hasWords(text) ? "maybe" : "no";
    }
    if (
      /^(invoke|listen|cn|clsx|require|fetch|RegExp|Event|CustomEvent|URL|Worker|Symbol|assertNever|on[A-Z]\w*)$/.test(
        name,
      ) &&
      !reads
    )
      return "no";
    if (/^(invoke|listen|cn|clsx|require|RegExp|Event|CustomEvent|URL|Symbol)$/.test(name))
      return "no";
    if (fixed()) return "no";
    return reads ? "yes" : "no";
  }
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.getText();
    if (/^[!=]==?$|^in$/.test(op)) return "no";
    if (op === "+" || op === "+=") return reads || /\s/.test(text.trim()) ? "maybe" : "no";
    if (op === "=") return fixed() ? "no" : reads ? "yes" : "no";
    return "no";
  }
  if (
    ts.isCaseClause(p) ||
    ts.isLiteralTypeNode(p) ||
    ts.isImportDeclaration(p) ||
    ts.isExportDeclaration(p) ||
    ts.isExternalModuleReference(p) ||
    ts.isElementAccessExpression(p) ||
    ts.isEnumMember(p) ||
    ts.isExpressionStatement(p) ||
    ts.isTaggedTemplateExpression(p) ||
    ts.isTypeNode(p) ||
    ts.isTypeOfExpression(p) ||
    ts.isComputedPropertyName(p)
  )
    return "no";
  if (ts.isTemplateSpan(p))
    return fixed()
      ? "no"
      : reads
        ? "yes"
        : /^\s*[a-z’'(),.\s]+$/.test(text) && letters(text) > 1
          ? "maybe"
          : "no";
  if (
    ts.isVariableDeclaration(p) &&
    /class|css|style|selector|query|key|id|regex/i.test(nameOf(p.name)) &&
    !/^[A-Z“].*\s/.test(text)
  )
    return "no";
  if (fixed()) return "no";
  if (reads) return "yes";
  // A small word a function gives back, or in a table: "busy", "to do".
  if (/^[a-z’' ,.-]+$/.test(text) && /\s/.test(text.trim()) && !/[a-z]-[a-z]/.test(text))
    return "maybe";
  return "no";

  function byName(name) {
    // An ARIA role is a small word and an address has no spaces; a component's own can be a text.
    if (name === "role" && /^[A-Z]/.test(text)) return "yes";
    if (name === "to" && /^[a-z]+ .*[a-z]/i.test(text)) return "yes";
    if (NEVER.test(name) || name.startsWith("data-")) return "no";
    if (fixed()) return "no";
    if (SURELY.test(name)) return "yes";
    if (SHOWN.test(name)) return reads || /\s/.test(text.trim()) ? "yes" : "maybe";
    return reads ? "yes" : "no";
  }
}

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  rarr: "→",
  larr: "←",
  times: "×",
  thinsp: "\u2009",
  shy: "\u00ad",
};
const decode = (s) =>
  s.replace(/&(#x?[\da-f]+|\w+);/gi, (whole, e) => {
    if (e[0] === "#")
      return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    if (!(e in ENTITIES)) throw new Error(`unknown entity ${whole}`);
    return ENTITIES[e];
  });

/** JSX's own rule for the white space around lines. */
function jsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  let out = "";
  const last = lines.reduce((at, l, i) => (/[^ \t]/.test(l) ? i : at), 0);
  lines.forEach((line, i) => {
    let s = line.replace(/\t/g, " ");
    if (i !== 0) s = s.replace(/^ +/, "");
    if (i !== lines.length - 1) s = s.replace(/ +$/, "");
    if (s) out += i === last ? s : s + " ";
  });
  return decode(out);
}

const quote = (s) =>
  JSON.stringify(s)
    .replace(/\u00a0/g, "\\u00a0")
    .replace(/\u00ad/g, "\\u00ad");
const escapeHoles = (s) => s;

/** Everything about one file: the keys in it, what isn't said yet, and the file with that said. */
export function look(prog, file, { skip = () => false } = {}) {
  const sf = prog.getSourceFile(file);
  const checker = prog.getTypeChecker();
  const source = sf.text;
  const keys = [];
  const left = [];
  const maybe = [];
  const problems = [];
  const used = new Set();
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const edits = [];

  // --- the texts said already -------------------------------------------------------------------------
  const readKeys = (n) => {
    // `{name}` between two tags, where `name` is one of "All" | "Starred": a name in the code, on the page.
    if (
      ts.isJsxExpression(n) &&
      n.expression &&
      !ts.isStringLiteralLike(n.expression) &&
      (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))
    ) {
      const type = checker.getTypeAtLocation(n.expression);
      const words = (type.isUnion() ? type.types : [])
        .filter((t) => t.isStringLiteral() && /^[A-Za-z]{2}[a-z ]*$/.test(t.value))
        .map((t) => t.value);
      if (words.length)
        left.push({ line: lineOf(n), text: `${n.getText(sf)}: ${words.sort().join(", ")}` });
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && SAYERS.has(n.expression.text)) {
      const name = n.expression.text;
      const at =
        name === "sayCount" || name === "sayCountWith" ? [1, 2] : name === "sayAs" ? [0, 1] : [0];
      const args = at.map((i) => n.arguments[i]);
      if (args.some((a) => !a || !isStr(a))) {
        if (!skip(n))
          problems.push({ line: lineOf(n), why: `${name} takes the text itself, not a value` });
      } else {
        const text = args.map((a) => a.text);
        const key = name === "sayAs" ? text.join("::") : text.join("|");
        keys.push({ key, line: lineOf(n), call: name });
      }
      // What fills a place is shown too: `{mode}` with "light" or "dark" would stay English.
      const filled = n.arguments.at(-1);
      if (filled && ts.isObjectLiteralExpression(filled))
        for (const p of filled.properties) {
          const value = ts.isPropertyAssignment(p)
            ? checker.getTypeAtLocation(p.initializer)
            : ts.isShorthandPropertyAssignment(p) &&
              checker.getTypeOfSymbolAtLocation(checker.getShorthandAssignmentValueSymbol(p), p);
          const words = (value ? (value.isUnion() ? value.types : [value]) : [])
            .filter((t) => t.isStringLiteral() && /^[a-z]{2}[a-z ]*$/.test(t.value))
            .map((t) => t.value);
          if (words.length)
            left.push({
              line: lineOf(p),
              text: `{${p.name.getText(sf)}}: ${words.sort().join(", ")}`,
            });
        }
    }
    ts.forEachChild(n, readKeys);
  };
  readKeys(sf);

  // --- the ones that aren't ---------------------------------------------------------------------------
  const isJsx = (n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);
  const holdsJsx = (n) => isJsx(n) || !!ts.forEachChild(n, (c) => holdsJsx(c) || undefined);
  const unwrapParens = (n) => (ts.isParenthesizedExpression(n) ? unwrapParens(n.expression) : n);

  function holdsNode(n) {
    if (holdsJsx(n)) return true;
    const t = checker.getTypeAtLocation(n);
    const parts = t.isUnion() ? t.types : [t];
    const plain =
      ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.Undefined |
      ts.TypeFlags.Null |
      ts.TypeFlags.Void;
    return !parts.every((x) => x.flags & plain);
  }

  /** A template or a string as pieces: `{text}` and `{expr}`. */
  function pieces(n) {
    n = unwrapParens(n);
    if (isStr(n)) return [{ text: n.text }];
    if (chain(n)) return chain(n).flatMap((p) => (isText(p) ? pieces(p) : exprPieces(p)));
    if (ts.isTemplateExpression(n)) {
      const out = [{ text: n.head.text }];
      for (const s of n.templateSpans)
        out.push(...exprPieces(s.expression), { text: s.literal.text });
      return out.filter((p) => p.text !== "");
    }
    return [{ expr: n }];
  }

  const isOne = (c) => {
    c = unwrapParens(c);
    if (!ts.isBinaryExpression(c)) return null;
    const op = c.operatorToken.getText();
    const right = c.right.getText(sf);
    if (right === "1" && /^===?$/.test(op)) return { of: c.left, not: false };
    if (right === "1" && (/^!==?$/.test(op) || op === ">")) return { of: c.left, not: true };
    return null;
  };

  /** What stands in a hole: a choice between texts is a choice between sentences. */
  function exprPieces(e) {
    const n = unwrapParens(e);
    if (isStr(n)) return [{ text: n.text }];
    if (ts.isConditionalExpression(n)) {
      const a = unwrapParens(n.whenTrue);
      const b = unwrapParens(n.whenFalse);
      const simple = (x) => isStr(x) || ((ts.isTemplateExpression(x) || chain(x)) && !holdsJsx(x));
      if (
        (simple(a) || simple(b)) &&
        !holdsJsx(n) &&
        [a, b].some((x) => simple(x) && letters(templateText(x)) > 0)
      ) {
        const one = isOne(n.condition);
        const yes = simple(a) ? pieces(a) : exprPieces(a);
        const no = simple(b) ? pieces(b) : exprPieces(b);
        if (one) return [{ one: one.not ? no : yes, other: one.not ? yes : no, count: one.of }];
        return [{ yes, no, cond: n.condition }];
      }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.getText() === "&&") {
      const b = unwrapParens(n.right);
      if ((isText(b) || chain(b)) && letters(templateText(b)) > 0)
        return [{ yes: pieces(b), no: [], cond: n.left }];
      const inner = ts.isConditionalExpression(b) ? exprPieces(b) : [];
      if (inner.some((q) => q.yes || q.one)) return [{ yes: inner, no: [], cond: n.left }];
    }
    if (ts.isTemplateExpression(n) || chain(n)) return pieces(n);
    return [{ expr: n }];
  }

  const tagName = (n) =>
    ts.isJsxFragment(n) ? "" : (ts.isJsxElement(n) ? n.openingElement : n).tagName.getText(sf);

  function jsxPieces(children) {
    const out = [];
    for (const c of children) {
      if (ts.isJsxText(c)) {
        const text = jsxText(c.text === undefined ? c.getFullText(sf) : source.slice(c.pos, c.end));
        if (text) out.push({ text, node: c });
      } else if (ts.isJsxExpression(c)) {
        if (!c.expression) out.push({ gap: true, node: c });
        else out.push(...exprPieces(c.expression).map((p) => ({ ...p, node: c })));
      } else out.push({ el: c, node: c });
    }
    return out;
  }

  /** What is in an element, with the choices in it that are made already. */
  const kidsOf = (p) => p.kids ?? jsxPieces(p.el.children);
  const textIn = (p) => p.text !== undefined && hasWords(p.text);
  const choice = (p) => p.one !== undefined || p.yes !== undefined;

  /** The children of an element in runs: each run is one sentence, or something left as it is. */
  function runs(children) {
    const list = jsxPieces(children);
    const joins = (p, i) => {
      if (p.text !== undefined) return true;
      if (p.gap) return false;
      if (choice(p)) return true;
      if (p.expr) return !holdsJsx(p.expr);
      const tag = tagName(p.el);
      if (ts.isJsxFragment(p.el)) return false;
      if (tag === "br") return true;
      const before = list[i - 1];
      const after = list[i + 1];
      const inWords = (q) => q && q.text !== undefined && letters(q.text) > 0;
      if (INLINE.has(tag)) {
        // `block` and `flex` spans are lines of their own.
        const cls = /className="([^"]*)"/.exec(p.el.getText(sf).split(">")[0])?.[1] ?? "";
        if (
          tag !== "strong" &&
          tag !== "em" &&
          /\b(block|flex|grid|absolute|sr-only|shrink-0|truncate|ml-auto)\b/.test(cls)
        )
          return false;
        return !!(inWords(before) || inWords(after));
      }
      return !!(inWords(before) && inWords(after));
    };
    const out = [];
    let run = [];
    const close = () => {
      if (run.length) out.push(run);
      run = [];
    };
    list.forEach((p, i) => {
      if (joins(p, i)) run.push(p);
      else {
        close();
        out.push([{ ...p, alone: true }]);
      }
    });
    close();
    // Choices that stand side by side with no word around them are texts of their own.
    const apart = out.flatMap((r) => {
      const around = r.some((p) => p.expr || p.el || (p.text !== undefined && letters(p.text) > 0));
      const nodes = [...new Set(r.map((p) => p.node))];
      return around || nodes.length < 2 ? [r] : nodes.map((n) => r.filter((p) => p.node === n));
    });
    return apart.map((r) => ({
      items: r,
      words: !r[0].alone && r.some((p) => textIn(p) || choice(p)),
    }));
  }

  // --- writing one out --------------------------------------------------------------------------------
  function holeName(expr, taken, i) {
    const n = unwrapParens(expr);
    let name = "";
    if (ts.isIdentifier(n)) name = n.text;
    else if (ts.isPropertyAccessExpression(n)) name = n.name.text;
    else if (ts.isNonNullExpression(n)) return holeName(n.expression, taken, i);
    else if (ts.isCallExpression(n)) {
      const inner = n.arguments.find((a) => ts.isIdentifier(a) || ts.isPropertyAccessExpression(a));
      name =
        ts.isPropertyAccessExpression(n.expression) &&
        /^(toLocaleString|trim|toFixed|toString|toLowerCase)$/.test(n.expression.name.text)
          ? holeName(n.expression.expression, new Set(), 0)
          : inner
            ? holeName(inner, new Set(), 0)
            : callee(n);
    } else if (ts.isElementAccessExpression(n)) name = holeName(n.argumentExpression, new Set(), 0);
    if (/^toLocale\w*Time\w*$/.test(name)) name = "time";
    if (/^toLocale\w*Date\w*$/.test(name)) name = "date";
    if (name === "length" && ts.isPropertyAccessExpression(n)) name = "n";
    if (/[a-z]_[a-z]/.test(name)) name = name.replace(/_+([a-z0-9])/g, (_, c) => c.toUpperCase());
    name = name.replace(/[^A-Za-z0-9]/g, "");
    if (!name || /^\d/.test(name)) name = "x";
    if (/^[A-Z_]+$/.test(name)) name = name.toLowerCase();
    let unique = name;
    for (let k = 2; taken.has(unique); k++) unique = name + k;
    return unique;
  }

  const same = (a, b) => a.getText(sf) === b.getText(sf);

  /** One sentence as code. `items` hold no choice any more but for the plural of one count. */
  function call(items, count) {
    const values = new Map(); // name -> code
    const byText = new Map();
    let elements = false;
    const nameFor = (expr) => {
      const code = expr.getText(sf);
      if (count && same(expr, count)) return "n";
      if (byText.has(code)) return byText.get(code);
      const taken = new Set([...values.keys(), ...(count ? ["n"] : [])]);
      const name = holeName(expr, taken, values.size);
      byText.set(code, name);
      if (holdsNode(expr)) elements = true;
      values.set(name, out(expr));
      return name;
    };
    const write = (list, which) =>
      list
        .map((p) => {
          if (p.text !== undefined) return escapeHoles(p.text);
          if (p.one) return write(p[which], which);
          if (p.expr) return `{${nameFor(p.expr)}}`;
          if (p.el) {
            elements = true;
            const tag = tagName(p.el);
            const base = TAG_NAMES[tag] ?? tag.split(".").pop().toLowerCase();
            const code = p.el.getText(sf);
            let name = byText.get(code);
            const hollow = ts.isJsxSelfClosingElement(p.el);
            if (!name) {
              name = base;
              for (let k = 2; values.has(name); k++) name = base + k;
              byText.set(code, name);
              if (hollow) values.set(name, out(p.el));
              else {
                const open = p.el.openingElement;
                values.set(name, null);
                values.set(name, `(c) => ${outNode(open)}{c}${p.el.closingElement.getText(sf)}`);
              }
            }
            if (hollow) return `<${name}/>`;
            return `<${name}>${write(kidsOf(p), which)}</${name}>`;
          }
          return "";
        })
        .join("");
    const other = write(items, "other");
    const one = count ? write(items, "one") : null;
    const fields = [...values].map(([k, v]) => (k === v ? k : `${k}: ${v}`));
    const object = fields.length ? `, { ${fields.join(", ")} }` : "";
    const fn = count ? (elements ? "sayCountWith" : "sayCount") : elements ? "sayWith" : "say";
    used.add(fn);
    return count
      ? `${fn}(${count.getText(sf)}, ${quote(one)}, ${quote(other)}${object})`
      : `${fn}(${quote(other)}${object})`;
  }

  const deep = (list) =>
    list.flatMap((p) => [p, ...(p.el && !ts.isJsxSelfClosingElement(p.el) ? deep(kidsOf(p)) : [])]);

  /** What `other` is once `cond` is known to hold or not: true, false, or null where that isn't said. */
  function follows(cond, holds, other) {
    const a = unwrapParens(cond);
    const b = unwrapParens(other);
    if (same(a, b)) return holds;
    const equal = (n) => {
      if (!ts.isBinaryExpression(n) || !/^[!=]==$/.test(n.operatorToken.getText())) return null;
      return { left: n.left, right: n.right.getText(sf), is: n.operatorToken.getText() === "===" };
    };
    const [x, y] = [equal(a), equal(b)];
    if (!x || !y || !same(x.left, y.left)) return null;
    if (x.right === y.right) return (x.is === holds) === y.is;
    return x.is === holds ? !y.is : null;
  }

  /** Sentences by every choice in them. */
  function sentences(items, where, depth = 0) {
    const p = deep(items).find((q) => q.yes !== undefined);
    if (p) {
      if (depth >= 4) {
        problems.push({
          line: lineOf(where),
          why: "too many choices in one sentence: write it by hand",
        });
        return null;
      }
      // Another choice in the sentence that this one answers isn't asked again.
      const settle = (list, holds) =>
        list.flatMap((q) => {
          if (q.el && !ts.isJsxSelfClosingElement(q.el))
            return [{ ...q, kids: settle(kidsOf(q), holds) }];
          const answer = q.yes === undefined ? null : follows(p.cond, holds, q.cond);
          return answer === null ? [q] : settle(answer ? q.yes : q.no, holds);
        });
      const a = sentences(settle(items, true), where, depth + 1);
      const b = sentences(settle(items, false), where, depth + 1);
      if (a === null || b === null) return null;
      return `${out(p.cond)} ? ${a} : ${b.includes(" ? ") && !b.startsWith("(") ? b : b}`;
    }
    const counts = [];
    for (const p of deep(items))
      if (p.one && !counts.some((c) => same(c, p.count))) counts.push(p.count);
    if (counts.length > 1) {
      problems.push({ line: lineOf(where), why: "two counts in one sentence: write it by hand" });
      return null;
    }
    // A plural inside a branch of a plural is flat already; a sentence with no words needs no words.
    const merged = [];
    for (const p of items) {
      const last = merged[merged.length - 1];
      if (p.text !== undefined && last?.text !== undefined)
        merged[merged.length - 1] = { ...last, text: last.text + p.text };
      else merged.push(p);
    }
    if (merged.length === 0) return '""';
    if (!deep(merged).some((p) => textIn(p) || p.one)) {
      if (merged.length === 1 && merged[0].text !== undefined) return quote(merged[0].text);
      if (merged.length === 1 && merged[0].expr) return out(merged[0].expr);
      if (merged.some((p) => p.el)) return null;
      // Between tags, `a && b` that is false shows nothing; in a template it would say "false".
      if (ts.isJsxExpression(where) || ts.isJsxText(where))
        return `<>${merged.map((p) => (p.expr ? `{${out(p.expr)}}` : `{${quote(p.text)}}`)).join("")}</>`;
      return "`" + merged.map((p) => (p.expr ? "${" + out(p.expr) + "}" : p.text)).join("") + "`";
    }
    const first = merged[0];
    const lastP = merged[merged.length - 1];
    let before = "";
    let after = "";
    if (first.text !== undefined) {
      before = /^\s*/.exec(first.text)[0];
      merged[0] = { ...first, text: first.text.slice(before.length) };
    }
    const end = merged[merged.length - 1];
    if (lastP.text !== undefined && end.text !== undefined) {
      after = /\s*$/.exec(end.text)[0];
      merged[merged.length - 1] = {
        ...end,
        text: end.text.slice(0, end.text.length - after.length),
      };
    }
    const said = call(
      merged.filter((p) => p.text !== ""),
      counts[0],
    );
    if (!before && !after) return said;
    if (/^say(Count)?With/.test(said))
      return `<>${before ? '{" "}' : ""}{${said}}${after ? '{" "}' : ""}</>`;
    return "`" + (before ? " " : "") + "${" + said + "}" + (after ? " " : "") + "`";
  }

  /** A node's own source with everything in it said. */
  function out(node) {
    return outRange(node.getStart(sf), node.end, collect(node));
  }
  const outNode = out;
  function outRange(from, to, changes) {
    let text = "";
    let at = from;
    for (const e of changes.sort((a, b) => a.from - b.from)) {
      if (e.from < at) continue;
      text += source.slice(at, e.from) + e.text;
      at = e.to;
    }
    return text + source.slice(at, to);
  }

  /** Every change inside a node. */
  function collect(node) {
    const found = [];
    const visit = (n) => {
      if (ts.isImportDeclaration(n) || ts.isTypeNode(n) || skip(n)) return;
      if (ts.isCallExpression(n) && SAYERS.has(callee(n))) {
        n.arguments.forEach(
          (a) =>
            !isText(a) && !(chain(a) && SAYERS.has(callee(n)) && a === n.arguments[0]) && visit(a),
        );
        return;
      }
      if (ts.isJsxElement(n) && /^(style|script|pre|code|kbd)$/.test(tagName(n))) {
        return;
      }
      if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
        if (ts.isJsxElement(n)) visit(n.openingElement);
        for (const r of runs(n.children)) {
          if (!r.words) {
            for (const p of r.items) if (p.node && !ts.isJsxText(p.node)) visit(p.node);
            continue;
          }
          const nodes = [...new Set(r.items.map((p) => p.node))];
          const written = sentences(r.items, nodes[0]);
          left.push({
            line: lineOf(nodes[0]),
            text: r.items
              .map((p) => p.text ?? "{}")
              .join("")
              .trim()
              .slice(0, 90),
          });
          if (written === null) {
            for (const p of r.items) if (p.node && !ts.isJsxText(p.node)) visit(p.node);
            continue;
          }
          const a = nodes[0];
          const z = nodes[nodes.length - 1];
          const lead = /^\s*/.exec(source.slice(a.pos, a.end))[0];
          const space = r.items[0].text !== undefined && /^\s/.test(r.items[0].text) ? '{" "}' : "";
          const gap =
            r.items[r.items.length - 1].text !== undefined &&
            /\s$/.test(r.items[r.items.length - 1].text)
              ? '{" "}'
              : "";
          let code = `{${written}}`;
          const plain = /^\{` ?\$\{((?:.|\n)*)\} ?`\}$/.exec(code);
          if (plain && !written.includes(" ? ")) code = `${space}{${plain[1]}}${gap}`;
          const frag = /^\{<>(?:\{" "\})?((?:.|\n)*?)(?:\{" "\})?<\/>\}$/.exec(code);
          if (frag && !written.includes(" ? ")) code = `${space}${frag[1]}${gap}`;
          found.push({ from: a.pos + (ts.isJsxText(a) ? lead.length : 0), to: z.end, text: code });
        }
        return;
      }
      const joined = chain(n);
      // Of a chain that nobody reads the parts may still be texts: a page's address and its name.
      if (joined && !prose(templateText(n).replaceAll("\u0000", "X"))) {
        ts.forEachChild(n, visit);
        return;
      }
      if (isText(n) || joined) {
        let yes = shown(checker, n);
        // `${n} ${n === 1 ? "file" : "files"}` has its only words in a choice.
        if (yes === "no" && ts.isTemplateExpression(n) && !isFixedWord(checker, n)) {
          const inside = pieces(n);
          const attribute = use(n).parent;
          const named =
            ts.isJsxAttribute(attribute) ||
            (ts.isJsxExpression(attribute) && ts.isJsxAttribute(attribute.parent))
              ? nameOf((ts.isJsxAttribute(attribute) ? attribute : attribute.parent).name)
              : "";
          if (
            inside.some(
              (p) =>
                p.one &&
                hasWords(p.other.map((q) => q.text ?? "").join("")) &&
                !/^[a-z]+-|-$|["<]/.test(templateText(n)),
            ) &&
            !NEVER.test(named)
          )
            yes = "yes";
          else if (inside.some((p) => p.yes) && SURELY.test(named)) yes = "yes";
        }
        if (yes === "maybe")
          maybe.push({
            line: lineOf(n),
            text: templateText(n).replaceAll("\u0000", "{}").slice(0, 90),
          });
        if (yes === "yes") {
          const written = sentences(pieces(n), n);
          left.push({
            line: lineOf(n),
            text: templateText(n).replaceAll("\u0000", "{}").slice(0, 90),
          });
          if (written !== null) {
            const attribute = ts.isJsxAttribute(n.parent);
            const text = attribute
              ? `{${written}}`
              : written.includes(" ? ") &&
                  !written.startsWith("say") &&
                  !ts.isJsxExpression(n.parent)
                ? `(${written})`
                : written;
            found.push({ from: n.getStart(sf), to: n.end, text });
            return;
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    if (isText(node) || isJsx(node) || chain(node)) visit(node);
    else ts.forEachChild(node, visit);
    return found;
  }

  edits.push(...collect(sf));
  let text = outRange(0, source.length, edits);
  if (used.size) text = addImport(text, file, used);
  // The same place is looked at once for itself and once for what holds it.
  const once = (list) => [
    ...new Map(list.map((x) => [`${x.line} ${x.text ?? x.why}`, x])).values(),
  ];
  return {
    keys,
    left: once(left),
    maybe: once(maybe),
    problems: once(problems),
    text,
    changed: edits.length > 0,
  };
}

function addImport(text, file, names) {
  let to = relative(dirname(file), WORDS_FILE).split(sep).join("/").replace(/\.ts$/, "");
  if (!to.startsWith(".")) to = `./${to}`;
  // A file without React, such as a worker's, has them from plainWords.
  const either = [to, to.replace(/words$/, "plainWords")];
  const have = [...text.matchAll(/import \{([^}]*)\} from "([^"\n]*)";/g)].find((m) =>
    either.includes(m[2]),
  );
  if (have) {
    const all = new Set([
      ...have[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      ...names,
    ]);
    return text.replace(
      have[0],
      () => `import { ${[...all].sort().join(", ")} } from "${have[2]}";`,
    );
  }
  const line = `import { ${[...names].sort().join(", ")} } from "${to}";\n`;
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const imports = sf.statements.filter(ts.isImportDeclaration);
  if (imports.length) {
    const end = imports[imports.length - 1].end;
    return text.slice(0, end) + "\n" + line.trimEnd() + text.slice(end);
  }
  const first = sf.statements[0]?.getFullStart() ?? 0;
  const head = /^(\s*\/\/[^\n]*\n)+/.exec(text)?.[0].length ?? first;
  return text.slice(0, head) + "\n" + line + text.slice(head);
}

export const readSource = (file) => readFileSync(file, "utf8");

/** Whether a text that stands where a person would read it is no text after all: the outline of an icon, a
 *  media query, a font, keys, a pattern, or what PM tells a mod's author. */
export const isNoText = (text) =>
  /^[Mm]\d|^\((min|max|prefers)-|^'[\w ]+',|^(Control|Alt|Meta)\+|\(\?:|^[A-Z]{2,3}\||^(\w+\.\w+|unhandled [\w ]+): /.test(
    text,
  );
