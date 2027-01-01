// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  isSocial,
  networkOf,
  readProfile,
  shownName,
  siteName,
  socialAddress,
  socialValue,
  type Network,
} from "./social";
import cases from "./socialCases.json";

const read = (network: Network, input: string) => readProfile(network, input)?.name ?? null;

describe("social profiles", () => {
  // `people/social.rs` reads the same file, so a vCard and the page agree on every form.
  it.each(cases)("builds and reads back %s %s", (network, name, url) => {
    expect(readProfile(network as Network, name)).toEqual({ name, url });
    expect(readProfile(network as Network, url)).toEqual({ name, url });
  });

  it.each([
    ["ada.example", "ada.example"],
    ["@ada_99", "ada_99"],
    ["https://www.snapchat.com/add/ada.example?share_id=x", "ada.example"],
    ["snapchat.com/@ada.example", "ada.example"],
    ["https://www.snapchat.com/discover", null],
    ["https://www.snapchat.com/spotlight/abc", null],
    ["ab", null],
    ["ada example", null],
    ["https://snapchat.com.evil.example/add/ada", null],
  ])("reads %s as the Snapchat username %s", (input, name) => {
    expect(readProfile("snapchat", input)).toEqual(
      name === null ? null : { name, url: `https://www.snapchat.com/add/${name}` },
    );
  });

  it("takes a username with or without its @", () => {
    expect(read("instagram", "@ada.example")).toBe("ada.example");
  });

  it.each([
    ["instagram", "instagram.com/ada/?igsh=abc", "ada"],
    ["instagram", "http://instagr.am/ada", "ada"],
    ["instagram", "https://m.instagram.com/_u/ada", "ada"],
    ["linkedin", "https://uk.linkedin.com/in/ada-example/fr?trk=x#top", "ada-example"],
    ["linkedin", "linkedin.com/company/example-co/", "company/example-co"],
    ["facebook", "https://en-gb.facebook.com/ada.example?ref=1", "ada.example"],
    ["facebook", "fb.com/ada", "ada"],
    [
      "facebook",
      "https://www.facebook.com/people/Ada/100000000000001/",
      "profile.php?id=100000000000001",
    ],
    ["whatsapp", "https://api.whatsapp.com/send/?phone=442079460000", "+442079460000"],
    ["whatsapp", "api.whatsapp.com/send?username=ada_example&type=username", "ada_example"],
    ["whatsapp", "+44 (20) 7946-0000", "+442079460000"],
  ] as const)("reads a pasted %s address %s", (network, input, name) => {
    expect(read(network, input)).toBe(name);
  });

  it.each([
    // Another site, or one made to look like the network's.
    ["instagram", "https://evil.example/ada"],
    ["instagram", "https://instagram.com.evil.example/ada"],
    ["instagram", "https://instagram.com@evil.example/ada"],
    ["instagram", "https://evil.example\\@instagram.com/ada"],
    ["instagram", "javascript:alert(1)"],
    ["instagram", "https://ada@instagram.com/ada"],
    ["instagram", "https://instagram.com:8080/ada"],
    // Pages that are not a person.
    ["instagram", "https://instagram.com/explore"],
    ["facebook", "https://facebook.com/watch"],
    ["instagram", "https://instagram.com/p/abc123/"],
    ["instagram", "https://instagram.com/ada/followers"],
    ["facebook", "https://facebook.com/groups/ada"],
    ["facebook", "https://facebook.com/share/abc"],
    ["whatsapp", "https://wa.me/message/ABC"],
    ["whatsapp", "https://chat.whatsapp.com/ABC"],
    // Not the network's username characters.
    ["instagram", "ada example"],
    ["instagram", "ada..example"],
    ["instagram", "ada."],
    ["linkedin", "ad"],
    ["linkedin", "ada/../example"],
    ["facebook", "ada"],
    ["facebook", "ada_example"],
    ["whatsapp", "ab"],
    ["whatsapp", "12345"],
    ["whatsapp", "020 7946 0000"],
    ["whatsapp", "ada.com"],
    ["whatsapp", "www.ada"],
  ] as const)("reads no %s profile in %s", (network, input) => {
    expect(readProfile(network, input)).toBeNull();
  });

  it("opens only the profile, or another page of the network's own site", () => {
    expect(socialAddress("instagram", "ada")).toBe("https://www.instagram.com/ada/");
    expect(socialAddress("facebook", "https://www.facebook.com/share/abc")).toBe(
      "https://www.facebook.com/share/abc",
    );
    expect(socialAddress("instagram", "https://evil.example/ada")).toBeNull();
    expect(socialAddress("instagram", "ada on insta")).toBeNull();
    // A network PM builds no links for is left as any other link.
    expect(socialAddress(null, "https://example.org/ada")).toBe("https://example.org/ada");
  });

  it.each([
    ["https://bsky.app/profile/ada.example", "Bluesky"],
    ["bsky.app/profile/ada.example", "Bluesky"],
    ["https://mastodon.social/@ada", "Mastodon"],
    ["https://twitter.com/ada", "X"],
    ["instagram.com/ada", "Instagram"],
    ["https://bsky.app.evil.example/ada", null],
    ["https://ada.example", null],
    ["ada", null],
  ])("names the site of %s", (value, name) => {
    expect(siteName(value)).toBe(name);
    expect(isSocial("", value)).toBe(name !== null);
  });

  it("knows a social row by its label, else by its host", () => {
    expect(networkOf("instagram", "ada")).toBe("instagram");
    expect(networkOf("Website", "https://linkedin.com/in/ada")).toBe("linkedin");
    expect(networkOf("Spotify", "https://instagram.com/ada")).toBeNull();
    expect(isSocial("Discord", "ada#1")).toBe(true);
    expect(isSocial("", "open.spotify.com/user/ada")).toBe(true);
    expect(isSocial("Website", "https://example.org")).toBe(false);
  });

  it("gives an address on a site it knows its https, and leaves anything else alone", () => {
    expect(socialAddress(null, "open.spotify.com/user/ada")).toBe(
      "https://open.spotify.com/user/ada",
    );
    for (const stored of [
      "ada",
      "@ada",
      "javascript:alert(1)",
      "evil.example/ada",
      "http://GitHub.com/Ada",
    ]) {
      expect(socialAddress(null, stored), stored).toBe(stored);
    }
  });

  it("keeps a row's stored text until it is changed", () => {
    const stored = "http://instagram.com/ada?igsh=1";
    expect(shownName("instagram", stored)).toBe("ada");
    expect(socialValue("Instagram", "ada", stored)).toBe(stored);
    expect(socialValue("Instagram", "bea", stored)).toBe("https://www.instagram.com/bea/");
    // Relabelled, the same name is the other network's.
    expect(socialValue("LinkedIn", "ada", stored)).toBe("https://www.linkedin.com/in/ada/");
    // Under a label of the person's own the link it had stays.
    expect(socialValue("Band", "ada", stored)).toBe(stored);
    expect(socialValue("Instagram", "ada on insta", "")).toBe("ada on insta");
  });

  // Google's chat accounts take the stored value as the username.
  it("keeps a bare name or number bare when it is changed", () => {
    expect(socialValue("WhatsApp", "sam_new", "sam_example")).toBe("sam_new");
    expect(socialValue("WhatsApp", "+44 20 7946 0001", "+442079460000")).toBe("+442079460001");
    expect(socialValue("Instagram", "@bea", "ada")).toBe("bea");
    expect(socialValue("Instagram", "instagram.com/bea", "ada")).toBe("bea");
    // A short older name from a link would not be read back bare, so the link stays.
    expect(socialValue("Facebook", "facebook.com/bea", "ada.example")).toBe(
      "https://www.facebook.com/bea",
    );
    // What was never a username has no form to keep.
    expect(socialValue("Instagram", "bea", "ada on insta")).toBe("https://www.instagram.com/bea/");
  });

  it("keeps a network people add by name under Social", () => {
    for (const label of ["Signal", "Telegram", "Snapchat", "Mastodon", "Bluesky", "WeChat"]) {
      expect(isSocial(label, "ada.example"), label).toBe(true);
    }
  });
});
