// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who is offered a release (#1737). The publish job asks this with the tag, and marks an alpha as a
// pre-release on GitHub.
//
// PM's update check reads `releases/latest`, which passes over a pre-release. So:
//   - a beta, and anything later without a suffix, is an ordinary release: everybody is offered it;
//   - an alpha after 4.0.0-beta is a pre-release: only who switched on "Tell me about alpha releases"
//     (Settings > General) is offered it, from a PM that has the switch;
//   - an alpha before 4.0.0-beta is an ordinary release, as they all were: there is no beta yet that the
//     others could be offered instead, and the PMs that are out there have no switch.
//
// Usage: node scripts/release-channel.mjs v4.1.0-alpha   →  prints "alpha" or "everybody"

import { pathToFileURL } from "node:url";

import { parseSemver, semverCmp } from "./semver.mjs";

/** The first beta. The alphas after it are for who asks for them. */
export const FIRST_BETA = "4.0.0-beta";

/** "alpha" or "everybody", for a tag or a version. */
export function channelOf(tag) {
  const version = tag.replace(/^v/, "");
  const alpha = /^alpha(\.|\d|$)/.test(parseSemver(version).pre);
  return alpha && semverCmp(version, FIRST_BETA) > 0 ? "alpha" : "everybody";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = process.argv[2];
  if (!tag) throw new Error("usage: node scripts/release-channel.mjs <tag>");
  console.log(channelOf(tag));
}
