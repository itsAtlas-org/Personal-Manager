// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The browser extension (extension/): what it hands to PM, and that it asks for no more than it needs.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { addressFor, titleOf } from "../extension/address.js";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const read = (path) => JSON.parse(readFileSync(join(folder, path), "utf8"));

/** What PM reads out of an address. */
const said = (address) => Object.fromEntries(new URL(address).searchParams);

it("hands over a page's address, its title and what is marked", () => {
  const address = addressFor({
    url: "https://www.youtube.com/watch?v=aBc&t=9",
    title: "(3) Ada & Ben: 50% + more - YouTube",
    text: " First cut\n\nthe branch 🌱 ",
  });
  expect(address).toMatch(/^atlas-pm:save\?url=/);
  expect(said(address)).toEqual({
    url: "https://www.youtube.com/watch?v=aBc&t=9",
    title: "Ada & Ben: 50% + more",
    text: "First cut\n\nthe branch 🌱",
  });
  expect(titleOf("(3) ways - YouTube", "https://example.org/")).toBe("(3) ways - YouTube");
});

it("leaves out what there is nothing of, and hands over only pages on the web", () => {
  expect(addressFor({ url: "https://example.org/a" })).toBe(
    "atlas-pm:save?url=https%3A%2F%2Fexample.org%2Fa",
  );
  for (const url of [undefined, "about:blank", "chrome://settings", "file:///home/a.txt"])
    expect(addressFor({ url })).toBeNull();
});

it("never makes an address longer than a system passes on, and cuts no letter in two", () => {
  const address = addressFor({
    url: "https://example.org/a",
    title: "ü".repeat(900),
    text: "🌱".repeat(900),
  });
  expect(address.length).toBeLessThanOrEqual(2000);
  const { title, text } = said(address);
  expect(title).toBe("ü".repeat(50));
  expect(text).toMatch(/^🌱+$/u);
  expect(() => addressFor({ url: "https://example.org/a", text: "\ud83c" })).not.toThrow();
  expect(addressFor({ url: `https://example.org/${"a".repeat(2000)}` })).toBeNull();
});

it("may look at a page only when it is pressed, and at no site by itself", () => {
  const manifest = read("manifest.json");
  expect(manifest.permissions).toEqual(["activeTab", "scripting", "contextMenus"]);
  for (const wider of ["host_permissions", "optional_host_permissions", "content_scripts"])
    expect(manifest).not.toHaveProperty(wider);
  const code = readFileSync(join(folder, "background.js"), "utf8");
  expect(code).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|sendBeacon/);
});

it("says the same things in every language", () => {
  const names = Object.keys(read("_locales/en/messages.json"));
  for (const language of readdirSync(join(folder, "_locales"))) {
    const words = read(`_locales/${language}/messages.json`);
    expect(Object.keys(words)).toEqual(names);
    for (const { message } of Object.values(words)) expect(message).toBeTruthy();
  }
});
