// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: link two computers, compare the ways of connecting, compare the document libraries, type
// together.

import type { Engine, Note, Policy, Report, Status, WayId } from "./engine";
import { LIB_IDS, type LibId } from "./libs";
import { LiveDocs, type OpenClash } from "./live";
import { DocMeasure, ranked, type LibResult } from "./measure";
import { pack, unpack } from "./wire";
import * as words from "./words";

const TEXT = [
  "Our garden plan",
  "We start early in spring with seeds and small pots.",
  "The budget is 500 pounds for soil, tools and plants.",
  "We meet on Friday at six.",
  "Type anywhere. The other person sees it at once.",
];

type Child = Node | string | null | false;
/** `el("button.main", { onclick }, "Go")`. */
function el(what: string, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const [tag, ...classes] = what.split(".");
  const node = document.createElement(tag);
  node.className = classes.join(" ");
  Object.assign(node, props);
  node.append(...children.filter((c) => c !== null && c !== false));
  return node;
}

export function start(root: HTMLElement, engine: Engine): void {
  let policy: Policy = "direct_only";
  let isHost = false;
  let status: Status | null = null;
  let offline = false;
  let step: WayId | LibId | null = null;
  let report: Report | null = null;
  let results: LibResult[] | null = null;
  let measuring = false;
  let fault = "";
  let tab: LibId = "yjs";

  const carrier = {
    send: (channel: "live" | "bulk", body: Uint8Array) => engine.sendDoc(channel, body),
    onMessage: () => {},
  };
  const places = Object.fromEntries(
    LIB_IDS.map((id) => [id, el("div.editor", { hidden: id !== tab })]),
  ) as Record<LibId, HTMLElement>;
  const live = new LiveDocs(
    carrier,
    (id) => places[id],
    () => paint(),
  );
  const measure = new DocMeasure(carrier);

  engine.onDoc((body) => {
    const message = unpack(body);
    if (!message) return;
    if (message.kind === "results") {
      results = message.note as LibResult[];
      measuring = false;
      step = null;
      paint();
    } else if (message.kind.startsWith("m-")) void measure.hear(message);
    else void live.hear(message);
  });

  engine.onNote((note: Note) => {
    if (note.type === "status") {
      status = note.status;
      live.setOpen(status.phase === "open");
    } else if (note.type === "paired") {
      number.textContent = note.check_number;
      started();
    } else if (note.type === "step") {
      if (note.way) measuring = true;
      step = note.way;
    } else if (note.type === "report") {
      report = note.report;
      fault = "";
      void compareDocs();
    } else {
      fault = `The comparison stopped: ${note.text}`;
      measuring = false;
      step = null;
    }
    paint();
  });

  /** The side that made the code leads here too. */
  async function compareDocs(): Promise<void> {
    if (!isHost) return paint();
    if (status?.phase !== "open") {
      measuring = false;
      return paint();
    }
    measuring = true;
    results = await measure.run((lib) => {
      step = lib;
      paint();
    });
    measuring = false;
    step = null;
    await engine.sendDoc("bulk", pack({ kind: "results", note: results })).catch(() => {});
    paint();
  }

  // ---- Before the two are linked

  const problem = el("p.problem", { hidden: true });
  const wait = el("p.quiet", { hidden: true });
  const codeBox = el("textarea.code", { rows: 4, spellcheck: false }) as HTMLTextAreaElement;
  const made = el("div.made", { hidden: true });
  const makeButton = el(
    "button.main",
    { onclick: () => void make() },
    "Make a code",
  ) as HTMLButtonElement;
  const joinButton = el(
    "button.main",
    { onclick: () => void join() },
    "Connect",
  ) as HTMLButtonElement;
  const choice = el(
    "fieldset.choice",
    {},
    el("legend", {}, "If no direct connection is possible"),
    option(
      "direct_only",
      "Send nothing, and keep trying",
      "Like a VPN's kill switch. This is the default.",
    ),
    option(
      "relay_allowed",
      "Go through the public helper",
      "Still encrypted. It only happens if both of you choose this.",
    ),
  );
  function option(value: Policy, title: string, text: string): HTMLElement {
    const input = el("input", {
      type: "radio",
      name: "policy",
      checked: value === policy,
      onchange: () => {
        policy = value;
        if (status) void engine.setPolicy(value);
      },
    });
    return el("label", {}, input, el("span", {}, el("b", {}, title), el("small", {}, text)));
  }

  const first = el(
    "section.first",
    {},
    el(
      "p.lead",
      {},
      "This joins two computers directly and finds out what works best between them. One of you makes a code and sends it to the other.",
    ),
    el(
      "div.pair",
      {},
      el(
        "div.card",
        {},
        el("h2", {}, "Make a code"),
        el("p", {}, "Then send it to the other person in any chat. It works once, for a day."),
        makeButton,
        made,
      ),
      el("div.card", {}, el("h2", {}, "I have a code"), codeBox, joinButton),
    ),
    wait,
    problem,
  );

  async function begin(text: string, work: () => Promise<void>): Promise<void> {
    problem.hidden = true;
    wait.hidden = false;
    wait.textContent = text;
    makeButton.disabled = joinButton.disabled = true;
    try {
      await work();
    } catch (error) {
      problem.hidden = false;
      problem.textContent = String(error);
      wait.hidden = true;
      makeButton.disabled = joinButton.disabled = false;
    }
  }

  const make = () =>
    begin("Looking at your network…", async () => {
      isHost = true;
      if (!live.has("yjs")) await live.begin(TEXT);
      const code = await engine.host(policy);
      const shown = el("textarea.code", {
        rows: 4,
        readOnly: true,
        value: code,
      }) as HTMLTextAreaElement;
      const copy = el("button", { onclick: () => void copied() }, "Copy");
      const copied = async () => {
        shown.select();
        await navigator.clipboard.writeText(code).catch(() => document.execCommand("copy"));
        copy.textContent = "Copied";
      };
      made.replaceChildren(shown, copy);
      made.hidden = false;
      makeButton.hidden = true;
      wait.textContent = "Waiting for the other person. Keep this app open.";
    });

  const join = () =>
    begin("Connecting…", async () => {
      isHost = false;
      await engine.join(codeBox.value.trim(), policy);
      wait.textContent = "Calling the other computer. Its app has to be open.";
    });

  // ---- Once they are

  const number = el("b.number");
  const title = el("h2");
  const text = el("p.quiet");
  const light = el("span.light");
  const ping = fact("Ping");
  const helper = fact("Through the helper");
  const openFor = fact("Connected for");
  const drops = fact("Drops");
  const offlineButton = el("button", {
    onclick: () => {
      offline = !offline;
      void engine.setOffline(offline);
      paint();
    },
  }) as HTMLButtonElement;
  const again = el(
    "button",
    { onclick: () => void engine.measure() },
    "Compare again",
  ) as HTMLButtonElement;
  const saved = el("p.quiet.saved");
  const save = el(
    "button",
    {
      onclick: async () => {
        const now = await engine.now();
        const all = {
          made: new Date().toISOString(),
          report,
          documents: results,
          best: verdict(),
          now,
        };
        saved.textContent = await engine
          .save(JSON.stringify(all, null, 2))
          .then((path) => `Saved as ${path}`)
          .catch(String);
      },
    },
    "Save the results",
  ) as HTMLButtonElement;
  const wayTable = el("div.table");
  const docTable = el("div.table");
  const wayNote = el("div.notes");
  const docNote = el("p.quiet");
  const clashBox = el("div.clashes");
  const tabs = LIB_IDS.map((id) =>
    el("button.tab", { onclick: () => ((tab = id), paint()) }, words.LIB_NAMES[id]),
  );

  const linked = el(
    "section.linked",
    { hidden: true },
    el(
      "div.card.status",
      {},
      el("div.now", {}, light, el("div", {}, title, text)),
      el("div.facts", {}, ping.box, helper.box, openFor.box, drops.box),
      el("div.row", {}, offlineButton, again, save),
      saved,
      el("p.quiet", {}, "Both of you should see the same number: ", number),
    ),
    el("div.card", {}, el("h2", {}, "Ways of connecting"), wayTable, wayNote),
    el("div.card", {}, el("h2", {}, "Keeping one document the same"), docTable, docNote),
    el(
      "div.card",
      {},
      el("h2", {}, "Type together"),
      el(
        "p.quiet",
        {},
        "Each tab is the same text, kept in step by another library. To see a clash: both go offline, change the same line, then come back.",
      ),
      el("div.row.tabs", {}, ...tabs),
      clashBox,
      ...LIB_IDS.map((id) => places[id]),
    ),
  );

  function fact(name: string) {
    const value = el("b", {}, "–");
    return { box: el("div.fact", {}, el("small", {}, name), value), value };
  }

  function started(): void {
    first.hidden = true;
    linked.hidden = false;
  }

  function verdict() {
    return {
      way: report ? words.bestWay(report.ways) : null,
      library: results ? (ranked(results)[0]?.lib ?? null) : null,
    };
  }

  function table(
    box: HTMLElement,
    head: string[],
    rows: { best: boolean; cells: Child[] }[],
  ): void {
    box.replaceChildren(
      el(
        "table",
        {},
        el("thead", {}, el("tr", {}, ...head.map((h) => el("th", {}, h)))),
        el(
          "tbody",
          {},
          ...rows.map((row) =>
            el(row.best ? "tr.best" : "tr", {}, ...row.cells.map((c) => el("td", {}, c))),
          ),
        ),
      ),
    );
  }
  const named = (name: string, about: string, best: boolean) =>
    el("div", {}, el("b", {}, name), best && el("span.tag", {}, "Best"), el("small", {}, about));

  function paint(): void {
    if (!status) return;
    const said = words.phaseWords(status);
    title.textContent = said.title;
    text.textContent = said.text;
    light.dataset.phase = status.phase;
    if (!linked.hidden || status.phase === "stopped") wait.hidden = true;
    if (status.phase === "stopped") {
      problem.hidden = false;
      problem.textContent = `${said.text} Close the app and open it again to start over.`;
    }
    offlineButton.textContent = offline ? "Go online" : "Go offline";
    offlineButton.disabled = measuring;
    again.disabled = measuring || status.phase !== "open";
    save.disabled = measuring || !report;
    (choice as HTMLFieldSetElement).disabled = measuring;
    for (const [n, id] of LIB_IDS.entries()) {
      tabs[n].classList.toggle("on", id === tab);
      places[id].hidden = id !== tab;
    }
    const best = verdict();

    if (report) {
      table(
        wayTable,
        ["", "Connected in", "Ping", "Slowest pings", "Speed out / in"],
        report.ways.map((r) => ({
          best: r.way === best.way,
          cells: [
            named(words.WAYS[r.way].name, words.WAYS[r.way].about, r.way === best.way),
            r.measured ? words.seconds(r.connect_ms) : words.faultWords(r),
            words.ms(r.measured?.ping_usual),
            words.ms(r.measured?.ping_slow),
            r.measured
              ? `${words.speed(r.measured.mbps_out)} / ${words.speed(r.measured.mbps_in)}`
              : "–",
          ],
        })),
      );
      const passed = report.host.relayed + report.guest.relayed;
      wayNote.replaceChildren(
        ...[
          ...words.networkWords(report),
          report.policy === "direct_only"
            ? passed
              ? `Something is wrong: ${words.size(passed)} went through the helper during a direct connection.`
              : "During the direct connection, nothing went through the helper."
            : "Going through the helper was allowed.",
        ].map((line) => el("p.quiet", {}, line)),
      );
    } else {
      wayTable.replaceChildren();
      wayNote.replaceChildren(
        el(
          "p.quiet",
          {},
          step && step in words.WAYS ? "" : "This starts by itself once you have met.",
        ),
      );
    }
    if (step && step in words.WAYS)
      wayNote.replaceChildren(
        el(
          "p.busy",
          {},
          `Trying ${words.WAYS[step as WayId].name}. Each way takes up to a minute.`,
        ),
      );
    if (fault) wayNote.append(el("p.problem", {}, fault));

    if (results) {
      const order = ranked(results);
      table(
        docTable,
        [
          "",
          "A key there and back",
          "Work for one key here / there",
          "Sent for one key",
          "After a time apart",
          "Stored",
          "Opens in",
        ],
        results.map((r) => {
          const times = order.find((o) => o.lib === r.lib)?.times;
          const isBest = r.lib === best.library;
          return {
            best: isBest,
            cells: [
              named(
                words.LIB_NAMES[r.lib],
                r.fault
                  ? `Didn't finish: ${r.fault}`
                  : !r.same
                    ? r.sameText
                      ? "Out: same words on both sides, but bold in different places"
                      : "Out: the two documents ended up different"
                    : isBest
                      ? "Fastest and smallest over all"
                      : `${times?.toFixed(1)} times the cost of the best`,
                isBest,
              ),
              words.ms(r.keyUsual),
              `${words.ms(r.workHere)} / ${words.ms(r.workThere)}`,
              words.size(r.keyBytes),
              `${words.size(r.apartBytes)}, ${words.ms(r.apartMs)}`,
              words.size(r.storedBytes),
              words.ms(r.openMs),
            ],
          };
        }),
      );
    }
    docNote.className = step && !(step in words.WAYS) ? "busy" : "quiet";
    docNote.textContent =
      step && !(step in words.WAYS)
        ? `Typing by itself with ${words.LIB_NAMES[step as LibId]}. Keep this window in front.`
        : results
          ? "The same typing went through each of them: one of you, both at once, and both while apart."
          : report && !measuring
            ? isHost
              ? "This needs an open connection. Press Compare again once there is one."
              : "The other computer starts this."
            : "This follows after the connections.";

    clashBox.replaceChildren(...live.found.filter((c) => c.lib === tab).map(clashCard));
  }

  function clashCard(clash: OpenClash): HTMLElement {
    const say = (t: string | null) => t ?? "(removed)";
    if (clash.settled)
      return el(
        "div.clash.settled",
        {},
        el(
          "p",
          {},
          `${clash.settled.here ? "You" : "The other person"} chose: `,
          el("b", {}, say(clash.settled.text)),
        ),
      );
    const joined = live.joined(clash)?.text;
    const line = (name: string, value: string | null, button?: HTMLElement) =>
      el("div.line", {}, el("small", {}, name), el("span", {}, say(value)), button ?? null);
    return el(
      "div.clash",
      {},
      el("b", {}, "You both changed this line while you were apart"),
      line("Before", clash.was),
      line(
        "Yours",
        clash.mine,
        el("button", { onclick: () => live.settle(clash, clash.mine) }, "Keep yours"),
      ),
      line(
        "Theirs",
        clash.theirs,
        el("button", { onclick: () => live.settle(clash, clash.theirs) }, "Keep theirs"),
      ),
      joined !== undefined &&
        line(
          `${words.LIB_NAMES[clash.lib]} made of it`,
          joined,
          el("button", { onclick: () => live.settle(clash, undefined) }, "Leave it"),
        ),
    );
  }

  setInterval(async () => {
    if (!status) return;
    const now = await engine.now().catch(() => null);
    if (!now) return;
    ping.value.textContent = now.status.phase === "open" ? words.ms(now.rtt_ms) : "–";
    helper.value.textContent =
      now.status.policy === "relay_allowed"
        ? "allowed"
        : now.relayed
          ? words.size(now.relayed)
          : "nothing";
    openFor.value.textContent = `${Math.round(now.held.minutes_open)} of ${Math.round(now.held.minutes)} min`;
    drops.value.textContent = now.held.drops
      ? `${now.held.drops}, back in ${now.held.return_usual?.toFixed(1) ?? "–"} s`
      : "none";
  }, 1000);

  root.replaceChildren(
    el(
      "header",
      {},
      el("h1", {}, "PM link test"),
      el("p.quiet", {}, "Nothing is stored. Closing the app ends the link."),
    ),
    first,
    linked,
    choice,
  );
}
