// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Save to PM": hands the page in front, or a link on it, to the PM on this computer, when the person presses
// the button, its key or the line in the right-click menu. It sends nothing over the internet and reads a page
// only then: its address, its title and the text that is marked.

import { addressFor } from "./address.js";

/** Runs in the page. */
const marked = () => String(getSelection() ?? "");

/** What is marked on the page, or nothing where the browser lets no extension look. */
async function markedIn(tab) {
  try {
    const [found] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: marked,
    });
    return found?.result ?? "";
  } catch {
    return "";
  }
}

/** Show on the button that this can't be saved. */
async function refuse(tab) {
  await chrome.action.setBadgeText({ tabId: tab.id, text: "–" });
  await chrome.action.setTitle({ tabId: tab.id, title: chrome.i18n.getMessage("not_a_page") });
}

export async function hand(tab, page) {
  const address = addressFor(page);
  if (address === null) return refuse(tab);
  // An address of another program: the browser asks whether to open PM, and the page stays as it is.
  await chrome.tabs.update(tab.id, { url: address });
}

export const savePage = async (tab) =>
  hand(tab, { url: tab.url, title: tab.title, text: await markedIn(tab) });

chrome.action.onClicked.addListener(savePage);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    const line = (id, contexts) =>
      chrome.contextMenus.create({ id, contexts, title: chrome.i18n.getMessage(id) });
    line("save", ["page", "selection"]);
    line("save_link", ["link"]);
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  // `linkText` is only known to Firefox.
  if (info.menuItemId === "save_link")
    void hand(tab, { url: info.linkUrl, title: info.linkText ?? "" });
  else void savePage(tab);
});
