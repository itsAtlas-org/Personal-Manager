// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { CITE_HREF_PREFIX, citationTarget, linkCitations, readCitations } from "./chatMarkdown";

const cited = (content: string, count: number) => readCitations(content, count).cited;

describe("readCitations", () => {
  it("names each cited source once, in number order, keeping its number", () => {
    expect(cited("Third [3], then first [1], then third again [3].", 6)).toEqual([1, 3]);
    expect(cited("Both [1][2].", 3)).toEqual([1, 2]);
    expect(cited("I am a large language model.", 6)).toEqual([]);
    expect(cited("Cited [1] but nothing was retrieved.", 0)).toEqual([]);
  });

  it("reads a group or a range, and links each number inside its brackets", () => {
    expect(readCitations("Both [1, 3].", 3)).toEqual({
      text: "Both \\[[1](#pm-cite-1), [3](#pm-cite-3)\\].",
      cited: [1, 3],
    });
    expect(cited("All [1-3].", 4)).toEqual([1, 2, 3]);
    expect(cited("All [2–4].", 4)).toEqual([2, 3, 4]);
    expect(linkCitations("All [1-3].", 4)).toBe("All \\[[1](#pm-cite-1)-[3](#pm-cite-3)\\].");
  });

  it("ignores numbers beyond the list, on their own or in a group", () => {
    expect(readCitations("See [7].", 2)).toEqual({ text: "See [7].", cited: [] });
    expect(readCitations("See [2, 9].", 2)).toEqual({
      text: "See \\[[2](#pm-cite-2), 9\\].",
      cited: [2],
    });
    expect(readCitations("Years [2019, 2024].", 6).text).toBe("Years [2019, 2024].");
    expect(cited("Scored [1-10].", 6)).toEqual([]);
  });

  it("reads an interval or a date as text, not a citation", () => {
    for (const text of ["in [0, 1]", "since [2024-12]", "down [3-1]"]) {
      expect(readCitations(text, 6), text).toEqual({ text, cited: [] });
    }
  });

  it("counts nothing inside code", () => {
    for (const text of [
      "```\nxs[1]\n```",
      "~~~\n```\nxs[1]\n~~~",
      "````md\n```\nxs[1]\n```\n````",
      "> ```\n> xs[1]\n> ```",
      "- ```js\n  xs[1]\n  ```",
      "Code:\n\n    xs[1]\n\n    ys[1]",
      // Indented code needs no blank line under a block that has ended.
      "## Example\n    xs[1]",
      "Example\n---\n    xs[1]",
      "- - -\n\n    xs[1]",
      "```\na\n```\n    xs[1]",
      "use `xs[1]` here",
      "a span ``with ` inside [1]`` here",
      "a span `over two\nlines [1]` here",
    ]) {
      expect(readCitations(text, 1), text).toEqual({ text, cited: [] });
    }
  });

  it("still counts what follows code, or only looks like it", () => {
    for (const text of [
      "```inline fence``` then [1]",
      "> ```\n> unclosed quote\n\nafter [1]",
      "- a point\n\n    carried on [1]",
      "A paragraph\n    wrapped [1]",
      "one stray ` backtick\n- then [1] ` another",
      "an escaped \\` then [1] `",
    ]) {
      expect(cited(text, 1), text).toEqual([1]);
    }
  });

  it("leaves escaped brackets and the model's own web links as they are", () => {
    for (const text of [
      "written \\[1]",
      "[1](https://example.org/a)",
      "[1](mailto:a@example.org)",
    ]) {
      expect(readCitations(text, 2), text).toEqual({ text, cited: [] });
    }
  });

  it("keeps a marker after an exclamation mark a link, not an image", () => {
    expect(linkCitations("Done![1]", 1)).toBe("Done\\![[1]](#pm-cite-1)");
    expect(cited("Done\\![1]", 1)).toEqual([1]);
  });

  it("counts only whole markers in a reply that stops half way", () => {
    expect(cited("One [1] and two [2", 2)).toEqual([1]);
  });
});

describe("linkCitations", () => {
  it("rewrites an in-range marker to an in-page link keeping the literal label", () => {
    expect(linkCitations("As shown [1].", 2)).toBe("As shown [[1]](#pm-cite-1).");
  });

  it("leaves an out-of-range marker as plain text", () => {
    // The model sometimes cites a source that didn't survive the confidence gate.
    expect(linkCitations("As shown [3].", 2)).toBe("As shown [3].");
    expect(linkCitations("As shown [0].", 2)).toBe("As shown [0].");
  });

  it("rewrites every marker in a multi-line answer", () => {
    expect(linkCitations("- one [1]\n- two [2]", 2)).toBe(
      "- one [[1]](#pm-cite-1)\n- two [[2]](#pm-cite-2)",
    );
  });

  it("leaves markers inside a fenced code block alone", () => {
    const src = "before [1]\n```\nconst a = xs[1];\n```\nafter [1]";
    expect(linkCitations(src, 1)).toBe(
      "before [[1]](#pm-cite-1)\n```\nconst a = xs[1];\n```\nafter [[1]](#pm-cite-1)",
    );
  });

  it("handles a tilde fence and an unclosed fence", () => {
    expect(linkCitations("~~~\nxs[1]\n~~~\n[1]", 1)).toBe("~~~\nxs[1]\n~~~\n[[1]](#pm-cite-1)");
    // An unterminated fence mid-stream must not start linking code as citations.
    expect(linkCitations("[1]\n```\nxs[1]", 1)).toBe("[[1]](#pm-cite-1)\n```\nxs[1]");
  });

  it("leaves markers inside an inline code span alone", () => {
    expect(linkCitations("use `xs[1]` then see [1]", 1)).toBe(
      "use `xs[1]` then see [[1]](#pm-cite-1)",
    );
  });

  it("is a no-op when there is nothing to link", () => {
    expect(linkCitations("plain answer", 3)).toBe("plain answer");
    expect(linkCitations("cited [1] but ungrounded", 0)).toBe("cited [1] but ungrounded");
    expect(linkCitations("", 2)).toBe("");
  });

  it("does not disturb other markdown", () => {
    const src = "**bold** and _em_ and [a link](https://example.com) and [1]";
    expect(linkCitations(src, 1)).toBe(
      "**bold** and _em_ and [a link](https://example.com) and [[1]](#pm-cite-1)",
    );
  });
});

describe("citationTarget", () => {
  it("reads the source number out of one of our hrefs", () => {
    expect(citationTarget(`${CITE_HREF_PREFIX}2`, 3)).toBe(2);
  });

  it("rejects anything that isn't an in-range citation href", () => {
    expect(citationTarget("https://example.com", 3)).toBeNull();
    expect(citationTarget("#heading", 3)).toBeNull();
    expect(citationTarget(null, 3)).toBeNull();
    expect(citationTarget(undefined, 3)).toBeNull();
    // Out of range: a model-authored `#pm-cite-99` must not scroll to a source that isn't there.
    expect(citationTarget(`${CITE_HREF_PREFIX}99`, 3)).toBeNull();
    expect(citationTarget(`${CITE_HREF_PREFIX}x`, 3)).toBeNull();
  });
});
