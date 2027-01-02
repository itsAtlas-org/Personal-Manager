// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Social profiles: the one place that judges what was typed or pasted, builds the link for it, and
// reads the username back out of a link. A social stays an ordinary link row whose label is the
// network's name; what PM stores for a username it recognises is the profile's full https address,
// which every address book keeps as it is.
//
// Strict on purpose: only a network's own hosts and its own username characters ever make a link.
// Anything else stays the text the person typed. `people/social.rs` writes and reads the same forms
// for vCard files, and `socialCases.json` holds the two to them.

import { say } from "../kit/lib/words";

export type Network = "instagram" | "linkedin" | "facebook" | "whatsapp" | "snapchat";

export const NETWORK_NAMES: Record<Network, string> = {
  instagram: say("Instagram"),
  linkedin: "LinkedIn",
  facebook: say("Facebook"),
  whatsapp: "WhatsApp",
  snapchat: say("Snapchat"),
};

/** What "Add a social" offers, in this order. */
export const SOCIAL_SUGGESTIONS = [
  say("Instagram"),
  "LinkedIn",
  say("Facebook"),
  "WhatsApp",
  say("Snapchat"),
  say("Spotify"),
  say("Discord"),
  // Its ID opens nothing outside the app, so the row stays text, to copy.
  "WeChat",
] as const;

/** Labels that put a link row under Social: the ones offered, and the other networks people add by
 *  name or a file or an address book names. The label is all a saved row has to say so (with its
 *  link's host), so a name that isn't here is kept under Links. */
const SOCIAL_LABELS = new Set(
  [
    ...SOCIAL_SUGGESTIONS,
    "X",
    "GitHub",
    "TikTok",
    "YouTube",
    say("Threads"),
    say("Signal"),
    say("Telegram"),
    say("Mastodon"),
    say("Bluesky"),
    say("Reddit"),
    say("Twitch"),
    say("Pinterest"),
  ].map((s) => s.toLowerCase()),
);

const HOSTS: Record<Network, RegExp> = {
  instagram: /^(?:(?:(?:www|m)\.)?instagram\.com|instagr\.am)$/,
  linkedin: /^(?:(?:www|m|[a-z]{2})\.)?linkedin\.com$/,
  facebook:
    /^(?:(?:(?:www|m|mbasic|web|[a-z]{2}(?:-[a-z]{2})?)\.)?facebook\.com|(?:www\.)?fb\.com)$/,
  whatsapp: /^(?:wa\.me|(?:api|web)\.whatsapp\.com)$/,
  snapchat: /^(?:(?:www|web)\.)?snapchat\.com$/,
};
/** Social sites PM has no username form for, by the name a row from one is given. */
const OTHER_SITES: Record<string, RegExp> = {
  Spotify: /^(?:(?:www|open)\.)?spotify\.com$/,
  Discord: /^(?:www\.)?discord\.(?:com|gg)$/,
  X: /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/,
  GitHub: /^(?:www\.)?github\.com$/,
  TikTok: /^(?:(?:www|vm)\.)?tiktok\.com$/,
  YouTube: /^(?:(?:(?:www|m)\.)?youtube\.com|youtu\.be)$/,
  Threads: /^(?:www\.)?threads\.(?:net|com)$/,
  Bluesky: /^(?:www\.)?bsky\.app$/,
  Mastodon: /^(?:mastodon\.(?:social|online)|mstdn\.social)$/,
  Telegram: /^t\.me$/,
  Reddit: /^(?:(?:www|old)\.)?reddit\.com$/,
  Twitch: /^(?:(?:www|m)\.)?twitch\.tv$/,
  Pinterest: /^(?:(?:www|[a-z]{2})\.)?pinterest\.com$/,
};
const otherSite = (host: string) =>
  Object.keys(OTHER_SITES).find((name) => OTHER_SITES[name].test(host)) ?? null;

const NETWORKS = Object.keys(HOSTS) as Network[];

export interface Profile {
  /** What PM shows: the username, or the number with its "+". */
  name: string;
  url: string;
}

/** The value as a web address: written with http(s), or starting with a social network's host. Null
 *  for anything else, and for an address with a space, a backslash, a sign-in part or a port. */
function asUrl(value: string): URL | null {
  const v = value.trim();
  if (v === "" || /[\s\\]/.test(v)) return null;
  const written = /^https?:\/\//i.test(v);
  if (!written) {
    const host = v.split(/[/?#]/)[0].toLowerCase();
    const known = NETWORKS.some((n) => HOSTS[n].test(host)) || otherSite(host) !== null;
    if (!known) return null;
  }
  try {
    const url = new URL(written ? v : `https://${v}`);
    return url.username || url.password || url.port ? null : url;
  } catch {
    return null;
  }
}

const dots = (s: string) => !s.startsWith(".") && !s.endsWith(".") && !s.includes("..");

function instagramName(s: string): Profile | null {
  return /^[a-z0-9._]{1,30}$/i.test(s) && dots(s) && !/^www\./i.test(s)
    ? { name: s, url: `https://www.instagram.com/${s}/` }
    : null;
}

function linkedinName(kind: string, slug: string): Profile | null {
  const least = kind === "in" ? 3 : 1;
  const chars = [...slug].length;
  if (chars < least || chars > 100 || !/^[\p{L}\p{M}\p{N}-]+$/u.test(slug)) return null;
  if (/linkedin/i.test(slug)) return null;
  return {
    name: kind === "in" ? slug : `${kind}/${slug}`,
    url: `https://www.linkedin.com/${kind}/${encodeURIComponent(slug)}/`,
  };
}

const facebookId = (id: string): Profile | null =>
  /^\d{1,30}$/.test(id)
    ? { name: `profile.php?id=${id}`, url: `https://www.facebook.com/profile.php?id=${id}` }
    : null;

/** `least` is 5 for a typed name; an address may hold one of the older, shorter ones. */
function facebookName(s: string, least: number): Profile | null {
  if (s.length < least || s.length > 50 || !/^[a-z0-9.]+$/i.test(s) || !dots(s)) return null;
  if (/\.(com|net)$/i.test(s)) return null;
  return { name: s, url: `https://www.facebook.com/${s}` };
}

function whatsappName(s: string): Profile | null {
  if (!/^[a-z0-9._]{3,35}$/i.test(s) || !/[a-z]/i.test(s) || !dots(s)) return null;
  if (/^www\.|\.(com|net|org|edu|gov|int)$/i.test(s)) return null;
  return { name: s, url: `https://wa.me/${s}` };
}

/** `people/from_snapchat.rs` builds the same link. */
function snapchatName(s: string): Profile | null {
  return /^[a-z0-9][a-z0-9._-]{1,13}[a-z0-9]$/i.test(s)
    ? { name: s, url: `https://www.snapchat.com/add/${s}` }
    : null;
}

const whatsappNumber = (digits: string): Profile | null =>
  /^[1-9]\d{6,14}$/.test(digits) ? { name: `+${digits}`, url: `https://wa.me/${digits}` } : null;

/** Paths of a network's own site that are not somebody's profile. */
const NOT_PROFILES: Partial<Record<Network, RegExp>> = {
  instagram: /^(p|reel|reels|tv|stories|explore|accounts|invites|_n|_u)$/i,
  facebook:
    /^(groups|share|sharer|watch|events|pages|photo|story\.php|reel|people|profile\.php|login)$/i,
};

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The profile a web address on the network's own host points at. */
function fromUrl(network: Network, url: URL): Profile | null {
  const path = url.pathname.split("/").filter(Boolean);
  const only = path.length === 1 && !NOT_PROFILES[network]?.test(path[0]) ? path[0] : null;
  switch (network) {
    case "instagram": {
      const at = path[0] === "_u" && path.length === 2 ? path[1] : only;
      return at === null ? null : instagramName(at);
    }
    case "linkedin": {
      const [kind, slug, locale, ...rest] = path[0] === "mwlite" ? path.slice(1) : path;
      if (!slug || rest.length > 0 || !/^(in|company|school|showcase)$/.test(kind)) return null;
      // A profile in another language carries its code after the name.
      if (locale && !(kind === "in" && /^[a-z]{2}(-[a-z]{2})?$/i.test(locale))) return null;
      return linkedinName(kind, decoded(slug));
    }
    case "facebook":
      if (path.length === 1 && path[0] === "profile.php")
        return facebookId(url.searchParams.get("id") ?? "");
      if (path.length === 3 && path[0] === "people") return facebookId(path[2]);
      return only === null ? null : facebookName(only, 1);
    case "snapchat": {
      const at = path[0] === "add" && path.length === 2 ? path[1] : only;
      return at === null || (at === only && !at.startsWith("@"))
        ? null
        : snapchatName(at.replace(/^@/, ""));
    }
    case "whatsapp": {
      if (url.hostname !== "wa.me") {
        if (path.length !== 1 || path[0] !== "send") return null;
        const phone = url.searchParams.get("phone");
        return phone === null
          ? whatsappName(url.searchParams.get("username") ?? "")
          : whatsappNumber(phone.replace(/\D/g, ""));
      }
      if (only === null || only === "message" || only === "qr") return null;
      return /^\d+$/.test(only) ? whatsappNumber(only) : whatsappName(only);
    }
  }
}

/** The profile a typed or stored value names on a network: a username (with or without its "@"), a
 *  WhatsApp number written with its "+", or a link to the network's own host. Null for the rest. */
export function readProfile(network: Network, input: string): Profile | null {
  const url = asUrl(input);
  if (url) return HOSTS[network].test(url.hostname) ? fromUrl(network, url) : null;
  const text = input.trim().replace(/^@/, "");
  switch (network) {
    case "instagram":
      return instagramName(text);
    case "linkedin": {
      const m = /^(?:(in|company|school|showcase)\/)?([^/]+)\/?$/.exec(text);
      return m ? linkedinName(m[1] ?? "in", m[2]) : null;
    }
    case "facebook": {
      const id = /^profile\.php\?id=(\d+)$/.exec(text);
      return id ? facebookId(id[1]) : facebookName(text, 5);
    }
    case "snapchat":
      return snapchatName(text);
    case "whatsapp":
      return /^\+[\d\s().-]+$/.test(text)
        ? whatsappNumber(text.replace(/\D/g, ""))
        : whatsappName(text);
  }
}

const labelled = (label: string): Network | null =>
  NETWORKS.find((n) => n === label.trim().toLowerCase()) ?? null;

/** The network a row is for: the one its label names, else (for a label that names no other social)
 *  the one its link is on. */
export function networkOf(label: string, value: string): Network | null {
  const named = labelled(label);
  if (named) return named;
  if (SOCIAL_LABELS.has(label.trim().toLowerCase())) return null;
  const host = asUrl(value)?.hostname;
  return host ? (NETWORKS.find((n) => HOSTS[n].test(host)) ?? null) : null;
}

/** Whether a link row belongs under Social rather than Links. */
export function isSocial(label: string, value: string): boolean {
  if (SOCIAL_LABELS.has(label.trim().toLowerCase())) return true;
  return siteName(value) !== null;
}

/** The name of the social site an address is on ("Bluesky"), or null. A social saved with no label
 *  takes it as its label: the label is what says a row is a social, and what the record calls it. */
export function siteName(value: string): string | null {
  const host = asUrl(value)?.hostname;
  if (!host) return null;
  const network = NETWORKS.find((n) => HOSTS[n].test(host));
  return network ? NETWORK_NAMES[network] : otherSite(host);
}

/** What a stored value is shown as: the username where PM can read one, else the value itself. */
export function shownName(network: Network | null, stored: string): string {
  return (network && readProfile(network, stored)?.name) || stored;
}

/** What a link row may open, before `linkTarget` judges it; null to show it as text. A row for a
 *  network PM knows opens only the profile it reads, or another page of that network's own site. */
export function socialAddress(network: Network | null, stored: string): string | null {
  if (!network) {
    // An address on a social site PM knows, written without "https://", gets it, so that it opens.
    // Anything else, and anything already written with it, is returned as it is.
    if (/^https?:\/\//i.test(stored.trim())) return stored;
    return asUrl(stored)?.href ?? stored;
  }
  const profile = readProfile(network, stored);
  if (profile) return profile.url;
  const url = asUrl(stored);
  return url && HOSTS[network].test(url.hostname) ? url.href : null;
}

/** The value to save for a social row. A row left as it was shown keeps its stored text exactly;
 *  one typed or changed becomes the profile's link, or stays as typed when PM can't read one. A row
 *  stored as a bare name or number keeps that form: Google's chat accounts take what is stored as
 *  the username, where a web address would be wrong. */
export function socialValue(label: string, typed: string, stored: string): string {
  const network = networkOf(label, stored || typed);
  if (stored !== "" && typed === shownName(network, stored)) return stored;
  const profile = network && readProfile(network, typed);
  if (!network || !profile) return typed;
  const bare = !asUrl(stored) && readProfile(network, stored) !== null;
  // Only a name that opens the same profile on its own.
  return bare && readProfile(network, profile.name)?.url === profile.url
    ? profile.name
    : profile.url;
}
