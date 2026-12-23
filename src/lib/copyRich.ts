// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Put HTML and plain text on the clipboard together. Call it straight from a click, with the text
// already in hand: WebKit (macOS, Linux) lets a page write the clipboard only while it is handling
// one, and an await before this would end that.

/** The long-standing way, which all three of PM's web engines take: answer the `copy` event with
 *  both forms. WebKit only sends it when something is selected, so something is. */
function copyByEvent(html: string, text: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  const holder = document.createElement("span");
  holder.textContent = "table";
  holder.style.cssText =
    "position:fixed;left:-9999px;top:0;user-select:text;-webkit-user-select:text";
  document.body.append(holder);
  const selection = window.getSelection();
  const before = selection
    ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i))
    : [];
  const range = document.createRange();
  range.selectNodeContents(holder);
  selection?.removeAllRanges();
  selection?.addRange(range);
  let answered = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.clipboardData.setData("text/html", html);
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
    e.stopImmediatePropagation();
    answered = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    return document.execCommand("copy") && answered;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy, true);
    selection?.removeAllRanges();
    for (const r of before) selection?.addRange(r);
    holder.remove();
  }
}

/** Whether both forms reached the clipboard. */
export async function copyRich(html: string, text: string): Promise<boolean> {
  if (copyByEvent(html, text)) return true;
  try {
    // The clipboard's `write`, not the document's: nothing is parsed into the page.
    // eslint-disable-next-line no-restricted-syntax
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}
