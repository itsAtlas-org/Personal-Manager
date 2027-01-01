// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An engine that joins two tabs of one browser, for work on the page alone: `npm run pretend`.
// Its numbers are made up.

import type { Engine, Held, Note, Policy, Report, Status, WayId } from "./engine";

const DELAY = 60;

export function pretendEngine(): Engine {
  const wire = new BroadcastChannel("pm-link-trial");
  let note: (note: Note) => void = () => {};
  let doc: (body: Uint8Array) => void = () => {};
  let [host, met, offline, otherOffline] = [false, false, false, false];
  let [policy, other]: Policy[] = ["direct_only", "direct_only"];
  const began = Date.now();

  const status = (): Status => {
    const open = met && !offline && !otherOffline;
    return {
      phase: offline ? "paused" : open ? "open" : "looking",
      route: open ? "direct" : null,
      family: open ? "v6" : null,
      why: offline || open ? null : otherOffline ? "other_paused" : "other_away",
      policy: open ? (policy === other ? policy : "direct_only") : null,
    };
  };
  const held = (): Held => ({
    minutes: (Date.now() - began) / 60_000,
    minutes_open: met ? (Date.now() - began) / 60_000 : 0,
    longest_minutes: 0,
    drops: 0,
    return_usual: null,
    return_worst: null,
    reasons: [],
    ping_usual: 122,
  });
  const say = (message: unknown) => setTimeout(() => wire.postMessage(message), DELAY);
  const tell = () => note({ type: "status", status: status() });
  const meet = () => {
    met = true;
    note({ type: "paired", check_number: "402 917" });
    tell();
    if (host) setTimeout(() => void run(), 400);
  };
  const network = {
    online: true,
    udp: true,
    ipv4: true,
    ipv6: true,
    changing_doors: false,
    relay: "pretend",
    relay_ms: 20,
    addresses: 3,
  };
  const run = async () => {
    const ways: WayId[] = ["iroh", "iroh_alone", "iroh_alone_turned", "web_rtc"];
    for (const way of ways) {
      note({ type: "step", way });
      say({ step: way });
      await new Promise((done) => setTimeout(done, 300));
    }
    const side = { system: "pretend", network, relayed: 0, first_ms: 1900 };
    const report: Report = {
      host: side,
      guest: { ...side, network: { ...network, ipv6: false } },
      policy: "direct_only",
      status: status(),
      held: held(),
      ways: ways.map((way, n) => ({
        way,
        connect_ms: n === 1 || n === 2 ? null : 1900 + n * 500,
        measured:
          n === 1 || n === 2
            ? null
            : {
                ping_best: 118,
                ping_usual: 122 + n,
                ping_slow: 140 + n * 9,
                mbps_out: 38,
                mbps_in: 51,
              },
        fault: n === 1 || n === 2 ? "timed out" : null,
      })),
    };
    note({ type: "step", way: null });
    note({ type: "report", report });
    say({ report });
  };

  wire.onmessage = ({ data }) => {
    if (data.hello && host && !met) {
      say({ welcome: true });
      meet();
    } else if (data.welcome && !host) meet();
    else if (data.doc) {
      if (status().phase === "open") doc(data.doc as Uint8Array);
    } else if ("offline" in data) {
      otherOffline = data.offline as boolean;
      tell();
    } else if (data.policy) other = data.policy as Policy;
    else if (data.step) note({ type: "step", way: data.step as WayId });
    else if (data.report) {
      note({ type: "step", way: null });
      note({ type: "report", report: data.report as Report });
    } else if (data.measure && host) void run();
  };

  return {
    async host(wish) {
      [host, policy] = [true, wish];
      tell();
      return "PMLINK1-AEBAGBAFAYDQQCIKBMGA2DQPCAIREEYUCULBOGAZDINRYHI6D4QCCIRDEQSSMJZIFEVCWLBNFYXTAMJSGM2DKNRXHA4TUOZ4HU";
    },
    async join(_code, wish) {
      policy = wish;
      tell();
      say({ hello: true });
    },
    onNote: (hear) => void (note = hear),
    onDoc: (hear) => void (doc = hear),
    async sendDoc(_channel, body) {
      if (status().phase !== "open") throw new Error("closed");
      say({ doc: body.slice() });
    },
    async measure() {
      if (host) void run();
      else say({ measure: true });
    },
    async setPolicy(wish) {
      policy = wish;
      say({ policy: wish });
    },
    async setOffline(wish) {
      offline = wish;
      tell();
      say({ offline: wish });
    },
    now: async () => ({ status: status(), rtt_ms: met ? 122 : null, relayed: 0, held: held() }),
    save: async () => "/pretend/PM link test.json",
  };
}
