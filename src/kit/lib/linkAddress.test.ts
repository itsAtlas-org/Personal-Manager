// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { linkAddress, shownMailAddress } from "./linkAddress";

const shown = (url: string) => {
  const at = linkAddress(url);
  return at && [at.host, at.rest];
};

describe("where a link goes, as it is shown", () => {
  it.each([
    ["https://pier4.example", "pier4.example", ""],
    ["https://pier4.example/berths?day=3#top", "pier4.example", "/berths?day=3#top"],
    ["https://pier4.example:8443/x", "pier4.example:8443", "/x"],
    // Not encrypted on the way.
    ["http://pier4.example/x", "http://pier4.example", "/x"],
    // What stands before an "@" isn't the place.
    ["https://bank.example@evil.example/login", "evil.example", "/login"],
    ["https://bank.example%2Flogin@evil.example/", "evil.example", ""],
    // A Cyrillic "а", and a backslash the browser reads as a slash.
    ["https://b\u0430nk.example/", "xn--bnk-6cd.example", ""],
    ["https://evil.example\\@bank.example/", "evil.example", "/@bank.example/"],
  ])("%s", (url, host, rest) => expect(shown(url)).toEqual([host, rest]));

  it("never hides the end of a long name, which says whose it is", () => {
    const long = `https://www.bank.example.${"login.".repeat(30)}evil.example/account`;
    const at = linkAddress(long);
    expect(at?.host).toHaveLength(72);
    expect(at?.host).toMatch(/^….*\.evil\.example$/);
    expect(at?.rest).toBe("/account");
    expect(shownMailAddress(`${"bank.example".repeat(9)}@evil.example`)).toMatch(
      /^….*@evil\.example$/,
    );
  });

  it("shortens what follows at its end", () => {
    const at = linkAddress(`https://pier4.example/${"a".repeat(400)}`);
    expect(at?.host).toBe("pier4.example");
    expect(at?.rest).toHaveLength(90);
    expect(at?.rest.endsWith("a…")).toBe(true);
  });

  it.each(["mailto:ann@pier4.example", "javascript:alert(1)", "pier4", ""])(
    "%s is no web address",
    (url) => expect(linkAddress(url)).toBeNull(),
  );
});
