// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Goes through the page in a browser, with the engine of made-up.js: `npm run test:page`, with Chrome, or with another one
// that CHROMIUM names.
import { own, says } from "../ui/cards.js";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
let server;
let browser;
let url;
before(async () => {
  server = await preview({
    root: at(".."),
    configFile: at("../vite.config.js"),
    preview: { port: 0 },
    build: { outDir: at("../dist") },
    logLevel: "error",
  });
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: "chrome" },
  );
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const PIXEL = { width: 448, height: 920 };
/** A note as the engine has it: a card of the Pinboard. `card` holds what the page has no name for. */
const asCard = ({ card, ...n }) => {
  const { in: held, ...rest } = Object.fromEntries(Object.entries(says(n)).filter((x) => x[1]));
  return {
    id: n.id,
    in: held ?? null,
    card: { kind: n.k === "folder" ? "folder" : "note", ...rest, ...card },
    at: new Date(n.at ?? Date.now()).toISOString(),
    own: own(n),
  };
};
/** A page that is set up, with what `ui` says kept on the phone. Fails the test on any error in it. */
const RULE = {
  id: 1,
  source_id: "gmail:sam.hart@gmail.com",
  said: "",
  when: {
    from: ["Corner Shop"],
    to: [],
    subject: ["receipt", "invoice"],
    files: false,
    newsletters: false,
  },
  does: { folder: 8, read: true, tag: null },
  on: true,
  caught: 12,
  last_at: "2030-02-03T10:00:00Z",
  trouble: null,
  lost: false,
  at_provider: false,
};

async function open(t, { ui = {}, size = PIXEL, made = {}, notes = [], calm = false } = {}) {
  const context = await browser.newContext({
    viewport: size,
    hasTouch: true,
    isMobile: true,
    reducedMotion: calm ? "reduce" : null,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const wrong = [];
  page.on("pageerror", (e) => wrong.push(e.stack));
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && wrong.push(m.text()));
  t.after(async () => {
    await context.close();
    assert.deepEqual(wrong, []);
  });
  const kept = ui ? { ui: JSON.stringify({ ready: 1, hint: 1, ...ui }) } : {};
  const cards = notes.map(asCard);
  await page.addInitScript(`window.madeUp = ${JSON.stringify({ kept, cards, ...made })}`);
  await page.addInitScript({ path: at("made-up.js") });
  await page.goto(url);
  await page.waitForFunction(() => window.pm?.S.scr && document.querySelector("#base > *"));
  await page.waitForTimeout(150);
  const cdp = await context.newCDPSession(page);
  const send = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  return Object.assign(page, {
    press: (what) =>
      page.evaluate((w) => window.pm.press(w), what).then(() => page.waitForTimeout(60)),
    S: (f) => page.evaluate(f),
    asked: (name) =>
      page.evaluate((n) => window.asked.filter((x) => x[0] === n).map((x) => x[1]), name),
    /** Fingers along `path`, a list of positions of all of them. */
    async finger(path, { hold = 0, pause = 16, end = "touchEnd" } = {}) {
      await send("touchStart", path[0]);
      if (hold) await page.waitForTimeout(hold);
      for (const points of path.slice(1)) {
        await send("touchMove", points);
        await page.waitForTimeout(pause);
      }
      if (end) await send(end, []);
      await page.waitForTimeout(400);
    },
  });
}
const line = (from, to, n = 8) =>
  Array.from({ length: n + 1 }, (_, i) => [from.map((v, k) => v + ((to[k] - v) * i) / n)]);
const middle = async (page, sel) => {
  const b = await page.locator(sel).first().boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const said = (page) => page.locator("#toast").innerText();

describe("the page", { concurrency: 4 }, () => {
  it("sets itself up, with a sign-in at Google", async (t) => {
    const p = await open(t, { ui: null, made: { empty: true } });
    await p.tap("text=Set it up");
    // The look comes first, so that the accounts already wear it.
    await p.tap("text=Front Page");
    await p.tap("text=Continue");
    await p.tap("text=Google >> xpath=ancestor::div[2] >> button");
    await p.waitForSelector("text=Your Google project");
    await p.fill(
      "#gid",
      '{"installed":{"client_id":"1-a.apps.googleusercontent.com","client_secret":"made-up"}}',
    );
    await p.tap("text=Go on to Google");
    await p.waitForSelector("text=kim@example.com is signed in");
    assert.deepEqual(await p.asked("set_google_client"), [
      { clientId: "1-a.apps.googleusercontent.com", clientSecret: "made-up" },
    ]);
    assert.ok(
      (await p.asked("phone")).some(
        (x) => x.ask === "open" && x.args.url.includes("accounts.google.com"),
      ),
    );
    await p.tap("text=Another Google account >> xpath=ancestor::div[2] >> button");
    await p.waitForTimeout(700);
    await p.tap("text=Continue");
    // What it asks before it opens can be chosen here, and Back leads on with the setup.
    await p.tap("text=Security");
    assert.equal(await p.S(() => window.pm.S.scr), "Security");
    await p.press("back");
    await p.tap('button:text-is("Open PM")');
    await p.waitForTimeout(500);
    const ui = await p.evaluate(() =>
      JSON.parse(window.asked.findLast((x) => x[0] === "phone_keep")[1].value),
    );
    assert.equal(ui.look, "front");
    assert.equal(ui.ready, 1);
    assert.equal((await p.asked("phone")).filter((x) => x.ask === "notify").length, 1);
    assert.equal(await p.S(() => window.pm.S.scr), "Focus");
  });

  it("takes Google's file, and refuses another one", async (t) => {
    const p = await open(t, { made: { empty: true } });
    await p.press("Google");
    const give = (text) =>
      p.setInputFiles("[data-project]", {
        name: "client.json",
        mimeType: "application/json",
        buffer: Buffer.from(text),
      });
    await give('{"some":"thing"}');
    await p.waitForSelector("text=That isn’t the file of a Google client");
    await give(
      '{"installed":{"client_id":"1-a.apps.googleusercontent.com","client_secret":"made-up"}}',
    );
    await p.waitForFunction(() => document.querySelector("#gse").value === "made-up");
    assert.equal(await p.inputValue("#gid"), "1-a.apps.googleusercontent.com");
  });

  it("files, archives and takes back with a swipe", async (t) => {
    const p = await open(t);
    await p.press("Main");
    const first = await p.locator("[data-mail]").first().getAttribute("data-mail");
    const [x, y] = await middle(p, "[data-mail]");
    await p.finger(line([x - 60, y], [x + 120, y + 4]));
    assert.match(await said(p), /Moved to Family/);
    assert.equal(await p.locator(`[data-mail="${first}"]`).count(), 0);
    assert.equal((await p.asked("file_mail")).length, 1);
    await p.tap("text=Undo");
    await p.waitForTimeout(200);
    assert.equal(await p.locator("[data-mail]").first().getAttribute("data-mail"), first);
    assert.equal((await p.asked("undo_mail_filing")).length, 1);
    await p.finger(line([x + 60, y], [x - 120, y]));
    assert.match(await said(p), /Archived/);
    // A short one springs back and opens nothing.
    const now = await p.locator("[data-mail]").first().getAttribute("data-mail");
    await p.finger(line([x, y], [x + 40, y]));
    assert.equal(await p.locator("[data-mail]").first().getAttribute("data-mail"), now);
    assert.equal(await p.S(() => window.pm.S.scr), "Main");
    assert.equal(await p.locator(".under").count(), 0);
  });

  it("looks for new mail when the list is pulled down, and only from its top", async (t) => {
    const p = await open(t);
    await p.press("Main");
    const looks = async () => (await p.asked("sync_mailbox")).length;
    const before = await looks();
    const [x, y] = await middle(p, "[data-slot=mails]");
    await p.finger(line([x, y], [x, y + 50]));
    assert.equal(await looks(), before);
    await p.finger(line([x, y], [x + 4, y + 190]));
    assert.equal(await p.locator("[data-slot=mails]").evaluate((e) => e.scrollTop), 0);
    // It turns all the way round, from where the finger left it, and doesn't jump back.
    const [from, to] = await p.S(() => {
      const icon = document.querySelector(".pulled.busy svg");
      const [round] = icon.getAnimations();
      const at = (ms) => {
        round.currentTime = ms;
        return Number.parseFloat(getComputedStyle(icon).rotate);
      };
      round.pause();
      const both = [at(0), at(899.99)];
      round.play();
      return both;
    });
    assert.ok(from > 100 && Math.abs(to - from - 360) < 1, `from ${from} to ${to}`);
    await p.waitForFunction(() => !document.querySelector(".pulled"));
    assert.equal(await looks(), before + 2);
    assert.equal(await p.S(() => window.pm.S.scr), "Main");
    await p.locator("[data-slot=mails]").evaluate((e) => e.scrollTo(0, 900));
    await p.finger(line([x, y], [x, y + 190]));
    assert.equal(await looks(), before + 2);
  });

  it("counts what is unread anew once a mail was read", async (t) => {
    const p = await open(t);
    await p.press("Main");
    assert.doesNotMatch(await p.innerText("#base"), /unread/);
    const many = async () => {
      await p.press("Boxes");
      const text = await p.locator('#over [data-go="!box:all"]').innerText();
      await p.press("back");
      return +/\d+/.exec(text)?.[0];
    };
    const before = await many();
    assert.ok(before > 1);
    await p.press("Read:1");
    await p.waitForSelector("[data-slot=paper] > *");
    await p.press("back");
    assert.equal(await many(), before - 1);
    await p.press("!swap:1");
    assert.equal(await many(), before);
  });

  it("lets a message be pushed away, and brings back one that wasn't", async (t) => {
    const p = await open(t);
    for (const [dx, dy] of [
      [170, 4],
      [-170, 4],
      [3, 90],
    ]) {
      await p.press("!lock");
      assert.match(await said(p), /Choose first/);
      const [x, y] = await middle(p, "#toast > *");
      await p.finger(line([x, y], [x + 30, y]));
      assert.match(await said(p), /Choose first/);
      await p.finger(line([x, y], [x + dx, y + dy]));
      assert.equal(await p.locator("#toast > *").count(), 0);
      assert.equal(await p.locator("#toast").evaluate((e) => e.style.transform), "");
      await p.press("back");
    }
  });

  it("spares the battery: nothing moves, trembles or looks often", async (t) => {
    const p = await open(t);
    await p.press("ThreeDays");
    await p.press("Menu");
    await p.locator('[data-tg="saver"]').tap();
    assert.equal(await p.S(() => window.pm.S.on.saver), 1);
    await p.press("Main");
    const moves = await p.S(() =>
      [...document.querySelectorAll("#phone *")].filter(
        (e) => getComputedStyle(e).animationName !== "none",
      ),
    );
    assert.equal(moves.length, 0);
    const [x, y] = await middle(p, "[data-mail]");
    await p.finger(line([x - 60, y], [x + 120, y + 4]));
    assert.match(await said(p), /Moved to Family/);
    const asked = await p.asked("phone");
    assert.equal(asked.filter((a) => a.ask === "buzz").length, 0);
  });

  it("reads on through a long list and keeps its place", async (t) => {
    const p = await open(t);
    await p.press("Main");
    const list = p.locator("[data-slot=mails]");
    await list.evaluate((e) => e.scrollTo(0, 1e6));
    await p.waitForTimeout(300);
    assert.equal(await p.locator("[data-mail]").count(), 90);
    await list.evaluate((e) => e.scrollTo(0, 2500));
    await p.waitForTimeout(100);
    await p.press("Read:30");
    await p.waitForSelector("[data-slot=paper] > *");
    assert.equal(await p.S(() => window.pm.back()), true);
    await p.waitForTimeout(300);
    assert.ok(Math.abs((await list.evaluate((e) => e.scrollTop)) - 2500) < 60);
    assert.equal(await p.S(() => window.pm.S.scr), "Main");
  });

  it("answers a mail, and asks before it goes out", async (t) => {
    const p = await open(t);
    await p.press("Main");
    await p.press("Read:1");
    await p.waitForSelector("[data-slot=paper] > *");
    await p.tap('[aria-label="Reply"]');
    await p.waitForSelector("#body");
    await p.fill("#body", "Thank you, Tom.");
    await p.tap("text=Send");
    await p.waitForSelector("text=Send to Tom");
    assert.equal((await p.asked("send_mail_draft")).length, 0);
    assert.equal((await p.asked("save_mail_draft")).at(-1).edit.text, "Thank you, Tom.");
    await p.tap("text=Send to Tom");
    await p.waitForSelector("text=Sent to Tom Reyes");
    assert.equal(await p.S(() => window.pm.S.scr), "Read");
  });

  it("says which sites in a mail look like another, and asks before it opens one", async (t) => {
    const p = await open(t, { made: { like: { "sail.example": "sailing.test" } } });
    await p.press("Main");
    await p.press("Read:3");
    await p.waitForSelector("[data-slot=paper] > *");
    // The sender's site is the link's too, and is told of once.
    assert.equal(
      await p.locator('[aria-label="Look twice"]').innerText(),
      "Look twice\n\nThis mail came from sail.example. That looks like sailing.test, but isn’t.",
    );
    assert.deepEqual(await p.asked("mail_lookalikes"), [{ hosts: ["sail.example"] }]);
    await p.tap("text=Follow it");
    assert.match(await said(p), /sail\.example looks like sailing\.test, but isn’t/);
    // Nothing was found in another one.
    await p.press("Read:1");
    await p.waitForSelector("[data-slot=paper] > *");
    assert.equal(await p.locator('[aria-label="Look twice"]').count(), 0);
  });

  it("adds a person and a file, and keeps a draft that is left with Back", async (t) => {
    const p = await open(t);
    await p.press("Write");
    await p.waitForSelector("#body");
    await p.press("People:to");
    await p.fill("#who", "ann");
    await p.waitForTimeout(100);
    await p.tap("text=Ann Reed");
    await p.tap('[aria-label="Attach a file"]');
    await p.waitForSelector("text=Plan.pdf");
    await p.fill("#subj", "Porto");
    assert.equal(await p.S(() => window.pm.back()), true);
    await p.waitForTimeout(200);
    assert.match(await said(p), /Kept in Drafts/);
    await p.press("Drafts");
    assert.match(await p.locator("#base").innerText(), /To Ann Reed/);
  });

  it("makes an event from words", async (t) => {
    const p = await open(t);
    await p.press("NewEvent");
    await p.fill("[data-in='ev.txt']", "Dinner with Ann at Harbour Baths tomorrow 19:30");
    await p.waitForTimeout(80);
    await p.tap("text=Save");
    await p.waitForSelector("#toast >> text=Saved");
    const [made] = await p.asked("create_calendar_event");
    assert.equal(made.draft.location, "Harbour Baths");
    assert.equal(made.draft.time.start_time, "19:30");
  });

  for (const [name, made] of [
    ["with events", {}],
    ["with none", { empty: true }],
  ])
    it(`swipes a day on, squeezes the hours to a whole day, and leaves nothing under it, ${name}`, async (t) => {
      const p = await open(t, { made });
      await p.press("ThreeDays");
      const day = await p.S(() => window.pm.S.day);
      await p.finger(line([350, 500], [215, 500], 10));
      await p.waitForTimeout(700);
      assert.equal(await p.S(() => window.pm.S.day), day + 1);
      const pinch = Array.from({ length: 12 }, (_, i) => [
        [220, 300 + i * 14],
        [240, 640 - i * 14],
      ]);
      await p.finger(pinch);
      await p.finger(pinch);
      const [room, all] = await p.locator(".cal").evaluate((e) => [e.clientHeight, e.scrollHeight]);
      assert.ok(all - room <= 1, `${all} in ${room}`);
      await p.press("Main");
      await p.press("Day");
      assert.equal(await p.S(() => window.pm.S.day), day + 1);
      assert.equal(
        await p.locator(".cal").evaluate((e) => Math.round(e.scrollLeft / 135) >= 0),
        true,
      );
    });

  it("draws an event with a held finger, and moves one", async (t) => {
    const p = await open(t);
    await p.press("ThreeDays");
    await p.locator(".cal").evaluate((e) => e.scrollTo(e.scrollLeft, 14 * 44));
    await p.waitForTimeout(400);
    // The second day, from about three o'clock on.
    await p.finger(line([250, 330], [250, 418]), { hold: 420 });
    const make = await p.S(() => window.pm.S.make);
    assert.ok(make.e - make.s >= 1.75 && make.e - make.s <= 2.5, JSON.stringify(make));
    await p.waitForSelector(".sheet");
    assert.equal(await p.S(() => window.pm.back()), true);
    await p.waitForTimeout(100);
    assert.equal(await p.locator(".ghost").count(), 0);
    const id = await p.S(() => window.pm.find("Drawings with Priya"));
    const [x, y] = await middle(p, `[data-ev="${id}"]`);
    await p.finger(line([x, y], [x + 135, y + 44]), { hold: 420 });
    const [moved] = await p.asked("reschedule_calendar_event");
    assert.ok(moved, "nothing was moved");
    assert.equal(moved.request.to.start_time, "12:00");
    assert.match(await said(p), /Moved to/);
    await p.tap("text=Undo");
    await p.waitForSelector("text=As it was before");
  });

  it("answers an invitation and deletes an event, with a way back", async (t) => {
    const p = await open(t);
    const id = await p.S(() => window.pm.find("Call with Tom"));
    await p.press(`Event:${id}`);
    await p.tap("text=Maybe");
    await p.waitForSelector("text=They’ll see a maybe");
    assert.equal((await p.asked("respond_to_calendar_event"))[0].eventId, id);
    await p.press(`!evdel:${id}`);
    await p.waitForSelector("text=Event deleted");
    await p.tap("text=Undo");
    await p.waitForSelector("text=It stays");
    assert.equal(await p.S(() => window.pm.find("Call with Tom")), id);
  });

  it("keeps every word of a note that is spoken with pauses", async (t) => {
    const p = await open(t);
    await p.press("Speak:board");
    await p.waitForFunction(() => window.voice);
    await p.evaluate(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 20));
      for (const [kind, text] of [
        ["partial", "buy brass"],
        ["piece", "Buy brass cleats"],
        ["ready", ""],
        ["partial", "and ask"],
        ["piece", "and ask Ben about paint"],
      ]) {
        window.voice(kind, text);
        await wait();
      }
    });
    await p.tap('[aria-label="Done, keep it"]');
    await p.waitForSelector("text=Kept on the Pinboard");
    const { card } = (await p.asked("phone_card")).at(-1);
    assert.match(card.text, /^Buy brass cleats and ask Ben about paint\.?$/i);
    // And again, straight after.
    await p.press("Speak:board");
    assert.match(await p.locator("#sp-w").innerText(), /Say it/);
  });

  it("writes a note, makes it a list, ticks it, and forgets an empty one", async (t) => {
    const p = await open(t);
    await p.press("!newnote");
    assert.equal(await p.S(() => window.pm.back()), true);
    await p.waitForTimeout(100);
    assert.equal(await p.S(() => window.pm.S.notes.length), 0);
    await p.press("!newnote");
    await p.fill("[data-in='note.txt']", "Milk\nBread");
    await p.press("!aslist");
    await p.locator("[data-tick]").first().check();
    await p.fill("#add", "Butter");
    await p.press("!additem");
    await p.waitForTimeout(700);
    const note = await p.evaluate(() => window.pm.S.notes[0]);
    assert.deepEqual(note.items, [
      ["Milk", 1],
      ["Bread", 0],
      ["Butter", 0],
    ]);
  });

  /** The picture of `PMLINK1-MADEUPCODE234567`, each line a number. */
  const CODE =
    "13tri7 u681t yjg4d yjujh yi5wd u5n41 13umpr k1ekg u6f9q vjge5 wxm78 pylsy o8sel 11guey wf76c v7x8q yavwb k0rgx 13tzrt u4jdh yhud2 yit05 yhzxh u5bkc 13u8h7".split(
      " ",
    );
  it("links with the computer: the code, the six digits, and how the two are doing", async (t) => {
    const p = await open(t, { made: { camera: "yes" } });
    await p.press("Menu");
    await p.tap("text=Link with your computer");
    await p.tap("text=Scan the code");
    await p.waitForFunction(() => document.querySelector("video")?.videoWidth);
    await p.evaluate((rows) => window.holdUp(rows), CODE);
    await p.waitForSelector("text=Looking for your computer");
    assert.deepEqual(await p.asked("linked_join"), [{ code: "PMLINK1-MADEUPCODE234567" }]);
    assert.equal(await p.S(() => window.film.active), false, "the camera is still on");
    await p.waitForSelector("text=314 159");
    assert.equal(await p.S(() => window.pm.S.scr), "Link");
    await p.tap("text=They are the same");
    await p.waitForSelector("text=Everything is up to date");

    // PM goes out of sight, and comes back.
    const hide = (on) =>
      p.evaluate((on) => {
        Object.defineProperty(document, "hidden", { value: on, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }, on);
    await hide(true);
    await hide(false);
    assert.deepEqual(await p.asked("phone_rest"), [{ on: true }, { on: false }]);
    // Unless it stays connected.
    await p.locator("[data-tg=always]").check();
    await p.waitForTimeout(60);
    await hide(true);
    await hide(false);
    assert.deepEqual((await p.asked("phone_rest")).slice(2), [{ on: false }]);
    const keeps = async () =>
      (await p.asked("phone")).filter((x) => x.ask === "link").map((x) => x.args.on);
    assert.deepEqual(await keeps(), [true]);

    await p.press("LinkGone:aa");
    await p.locator("#over").getByText("Remove", { exact: true }).tap();
    await p.waitForSelector("text=Scan the code");
    assert.deepEqual(await keeps(), [true, false]);
  });

  it("says why the camera doesn't start, and takes the code as text", async (t) => {
    const p = await open(t, { made: { camera: "no", meets: 1e6 } });
    await p.press("Link");
    await p.press("!scan");
    await p.waitForSelector("text=PM may not use the camera");
    await p.tap("text=Type or paste it");
    await p.fill("#lcode", "hello");
    await p.press("!linkjoin");
    assert.match(await said(p), /isn’t a code/);
    await p.fill("#lcode", "PMLINK1-MADEUPCODE234567");
    await p.press("!linkjoin");
    await p.waitForSelector("text=Looking for your computer");
    await p.tap("text=Stop");
    await p.waitForSelector("text=Scan the code");
    // What the computer did while nobody looked.
    await p.evaluate(() => {
      window.pm.S.link = {
        ...window.pm.S.link,
        ended: "Study",
        joined: [{ name: "Tablet", with: "Study" }],
      };
      window.pm.draw();
    });
    assert.match(await p.innerText("#base"), /Study ended the link[\s\S]*Tablet, was linked/);
    await p.press("!linkread");
    await p.waitForTimeout(60);
    assert.doesNotMatch(await p.innerText("#base"), /ended the link/);
  });

  it("says what to try when the two don't connect, and gives a report", async (t) => {
    const one = { link: "aa", stage: "linked", name: "Study", phase: "met", why: "no_direct_path" };
    const p = await open(t, {
      made: { link: { links: [one], here: { vpn: true, mesh: false, drops: 0 } } },
    });
    await p.press("Link");
    const now = async (x, here) => {
      await p.evaluate(
        ([x, here]) => {
          Object.assign(window.pm.S.link.links[0], x);
          Object.assign(window.pm.S.link.here, here);
          window.pm.draw();
        },
        [x, here],
      );
      return await p.innerText("#base");
    };
    assert.match(
      await now({}, {}),
      /A VPN is on here[\s\S]*Meshnet or Tailscale, on both[\s\S]*Allow the long way/,
    );
    assert.match(await now({}, { mesh: true }), /A private network such as Meshnet is on here/);
    assert.match(await now({}, { vpn: false, mesh: false }), /Some mobile networks/);
    assert.match(
      await now({ phase: "looking", why: "other_away" }, {}),
      /awake and online, with PM open/,
    );
    assert.match(await now({ why: "helper_unreachable" }, {}), /Try another network/);
    const fine = { phase: "open", why: null, route: "direct", up_to_date: true };
    assert.doesNotMatch(await now(fine, {}), /What you can try/);
    assert.match(await now(fine, { drops: 4 }), /lost 4 times in the last half hour/);

    await p.tap("text=What happened lately");
    await p.waitForSelector("text=connected, directly over IPv4");
    await p.S(() => (window.android.share = ({ text }) => void (window.shared = text)));
    await p.tap("text=Send or copy it");
    await p.waitForFunction(() => window.shared);
    assert.match(await p.S(() => window.shared), /VPN on, private network off/);
  });

  it("makes a list of what was clearly spoken as one", async (t) => {
    const p = await open(t);
    await p.press("Speak:board");
    await p.waitForFunction(() => window.voice);
    await p.S(() => window.voice("piece", "Here's a shopping list. Eggs, um, oat milk and bread"));
    await p.tap('[aria-label="Done, keep it"]');
    await p.waitForSelector("text=Kept on the Pinboard as a list");
    const { card } = (await p.asked("phone_card")).at(-1);
    assert.equal(card.title, "Shopping list");
    assert.equal(card.text, "[] Eggs\n[] Oat milk\n[] Bread");
  });

  it("shows the laptop's cards, and changes only what was changed here", async (t) => {
    const at = Date.now() - 60000;
    const notes = [
      { id: "n1", k: "text", txt: "# Boat\n**Paint** it\n[x] Sand\n| a | b |\n|---|---|", at },
      { id: "n2", k: "list", items: [["Milk", 1]], c: "sage", at: at - 1 },
      { id: "n3", card: { kind: "tasklist", project: "Boat" }, k: "text", txt: "", at: at - 2 },
      { id: "n4", card: { kind: "timeline", project: "Boat" }, k: "text", txt: "", at: at - 3 },
      {
        id: "n5",
        card: { kind: "timeline", title: "Trips", items: [{ date: "2031-05-02", label: "Oslo" }] },
        k: "text",
        txt: "",
        at: at - 4,
      },
    ];
    const made = {
      milestones: [{ project_name: "Boat", due_date: "2031-06-03", label: "Launch" }],
    };
    const p = await open(t, { notes, made });
    await p.press("Notes");
    const card = (id) => p.locator(`[data-card][data-key="${id}"]`);
    assert.match(await card("n1").innerText(), /^Boat\s+Paint it\s+Sand\s+a · b/);
    assert.match(await card("n3").innerText(), /^Boat\s+No tasks/);
    assert.match(await card("n4").innerText(), /3 Jun 2031\s+Launch/);
    assert.match(await card("n5").innerText(), /^Trips\s[\s\S]*Oslo/);

    // The laptop names a note while its words are changed here: both stay.
    await p.press("Note:n1");
    await p.fill("[data-in='note.txt']", "Paint it blue");
    await p.S(() => {
      const x = window.board.get("n1");
      x.card.title = "From the laptop";
      window.board.set("n6", {
        id: "n6",
        in: null,
        card: { kind: "note", text: "New" },
        at: "2031-01-01T00:00:00Z",
        own: null,
      });
      window.board.delete("n2");
      window.tell("phone://board");
    });
    await p.waitForTimeout(800);
    assert.deepEqual(await p.asked("phone_card"), [
      { id: "n1", card: { text: "Paint it blue" }, own: null },
    ]);
    assert.deepEqual(
      await p.S(() => window.pm.S.notes.map((n) => [n.id, n.h ?? n.txt ?? ""]).slice(0, 2)),
      [
        ["n6", "New"],
        ["n1", "From the laptop"],
      ],
    );
    assert.equal(await p.S(() => window.board.has("n2")), false);

    // Deleted and taken back, a card is the whole card again.
    await p.press("!notedel:n3");
    await p.waitForTimeout(100);
    assert.equal(await p.S(() => window.board.has("n3")), false);
    await p.tap("#toast >> text=Undo");
    await p.waitForTimeout(100);
    assert.deepEqual(await p.S(() => window.board.get("n3").card), {
      kind: "tasklist",
      project: "Boat",
    });
  });

  it("carries a button of the bar to another place", async (t) => {
    const p = await open(t);
    const [x, y] = await middle(p, 'nav [data-k="Mail"]');
    await p.finger(line([x, y], [40, y]), { hold: 620 });
    assert.deepEqual(await p.S(() => window.pm.S.bar), [
      "Mail",
      "Focus",
      "Calendar",
      "Pinboard",
      "Menu",
    ]);
    assert.equal(await p.S(() => window.pm.S.sheet?.[0]), "BarPick");
    await p.tap('[data-bar="Pinboard"]');
    assert.deepEqual(await p.S(() => window.pm.S.bar), ["Mail", "Focus", "Calendar", "Menu"]);
    await p.tap('[data-bar="Focus"]');
    await p.tap('[data-bar="Calendar"]');
    assert.equal(await p.S(() => window.pm.S.bar.length), 3);
    assert.equal(await p.locator('[data-bar="Calendar"]').isChecked(), true);
  });

  it("shows the first swipe's colour on the mail that is swiped", async (t) => {
    const p = await open(t);
    await p.press("Main");
    for (const nth of [2, 0]) {
      const row = p.locator("[data-mail]").nth(nth);
      const b = await row.boundingBox();
      const y = b.y + b.height / 2;
      await p.finger(line([150, y], [240, y], 6), { end: "" });
      const u = await p.locator(".under").boundingBox();
      assert.ok(Math.abs(u.y - b.y) < 2 && Math.abs(u.height - b.height) < 2, `${u.y} at ${b.y}`);
      await p.finger([[[240, y]], [[150, y]]]);
    }
  });

  it("shows folders inside their folder, with their own names", async (t) => {
    const p = await open(t);
    await p.press("Main");
    await p.press("Boxes");
    const sheet = p.locator(".sheet");
    await sheet.getByText("House", { exact: true }).waitFor();
    assert.equal(await sheet.getByText("Boat yard", { exact: true }).count(), 0);
    await sheet.locator('[aria-label*="House"][data-go^="!fold"]').tap();
    await sheet.getByText("Boat yard", { exact: true }).tap();
    assert.match(
      await p.locator("#base header, #base .bar, #base").first().innerText(),
      /Boat yard/,
    );
    // Filing shows where a folder is.
    await p.press("MoveTo:1");
    await sheet.getByText("Boat yard", { exact: true }).waitFor();
  });

  it("carries a note to another place, and into the bin", async (t) => {
    const notes = ["One", "Two", "Three", "Four", "Five"].map((txt, i) => ({
      id: `n${i}`,
      k: "text",
      c: "none",
      txt,
      at: Date.now() - i * 60000,
    }));
    const p = await open(t, { notes });
    await p.press("Notes");
    const order = () => p.S(() => window.pm.S.notes.map((n) => n.txt).join(" "));
    assert.equal(await order(), "One Two Three Four Five");
    const from = await middle(p, '[data-card][data-key="n0"]');
    const to = await middle(p, '[data-card][data-key="n4"]');
    await p.finger(line(from, [to[0], to[1] + 12], 14), { hold: 480, pause: 40 });
    assert.equal(await order(), "Two Three Four Five One");
    assert.equal(await p.S(() => window.pm.S.scr), "Notes");
    assert.equal(await p.locator(".throw").count(), 0);
    // Its time stays, because its words didn't change, and the place is kept.
    const [moved, ...more] = await p.asked("phone_card");
    assert.deepEqual([moved.id, moved.card, more], ["n0", null, []]);
    assert.ok(moved.own.pos < notes[4].at);
    assert.equal(await p.S(() => window.pm.S.notes.at(-1).at), notes[0].at);
    const two = await middle(p, '[data-card][data-key="n1"]');
    await p.finger(line(two, [224, 880], 10), { hold: 480 });
    assert.match(await said(p), /Note deleted/);
    assert.equal(await order(), "Three Four Five One");
    await p.tap("text=Undo");
    assert.equal(await order(), "Two Three Four Five One");
    // A tap still opens one, and a quick finger only scrolls.
    await p.locator('[data-card][data-key="n2"]').tap();
    assert.equal(await p.S(() => window.pm.S.scr), "Note");
  });

  it("keeps the view when white space over the days is touched, and all 24 hours in sight", async (t) => {
    const p = await open(t, { ui: { look: "sky" } });
    await p.press("ThreeDays");
    const strip = await p.locator(".cal .top").first().boundingBox();
    const name = await p.locator(".cal .top .name").first().boundingBox();
    await p.touchscreen.tap(name.x + name.width / 2, strip.y + strip.height - 3);
    await p.waitForTimeout(120);
    assert.equal(await p.S(() => window.pm.S.scr), "ThreeDays");
    await p.press("Month");
    await p.press("!hours:0");
    await p.waitForTimeout(300);
    assert.equal(await p.S(() => window.pm.S.scr), "ThreeDays");
    const [end, bar] = await p.evaluate(() => {
      const cal = document.querySelector(".cal");
      const px =
        parseFloat(cal.style.getPropertyValue("--h")) * 24 +
        parseFloat(getComputedStyle(cal).getPropertyValue("--top"));
      return [
        cal.getBoundingClientRect().top + px - cal.scrollTop,
        document.querySelector("nav").getBoundingClientRect().top,
      ];
    });
    assert.ok(end <= bar + 1 && end > 500, `the day ends at ${end}, the bar begins at ${bar}`);
    assert.doesNotMatch(await p.locator("#base").innerText(), /Week \d/);
    await p.locator(".cal .top .name").first().tap();
    assert.equal(await p.S(() => window.pm.S.scr), "Day");
  });

  it("looks for changes in the calendar every ten seconds while it is on screen", async (t) => {
    const p = await open(t);
    const looks = async () => (await p.asked("check_google_calendars")).length;
    await p.press("Main");
    const before = await looks();
    await p.waitForTimeout(10800);
    assert.equal(await looks(), before);
    await p.press("ThreeDays");
    await p.waitForTimeout(10800);
    assert.equal(await looks(), before + 1);
  });

  it("has only what isn't elsewhere in the menu", async (t) => {
    const p = await open(t);
    await p.press("Menu");
    const words = await p.locator(".sheet").innerText();
    assert.doesNotMatch(words, /Look|Bottom bar/);
    assert.match(words, /Lock now[\s\S]*Settings/);
    await p.press("Settings");
    const all = await p.locator("#base").innerText();
    assert.match(all, /Look/);
    assert.match(all, /Bottom bar/);
  });

  it("pulls a sheet down, and Back closes one thing at a time", async (t) => {
    const p = await open(t);
    await p.press("Main");
    await p.press("Read:1");
    await p.press("MailMore:1");
    const [x, y] = await middle(p, ".sheet h1");
    await p.finger(line([x, y], [x, y + 200]));
    assert.equal(await p.locator(".sheet").count(), 0);
    await p.press("MoveTo:1");
    assert.equal(await p.S(() => window.pm.back()), true);
    await p.waitForTimeout(80);
    assert.equal(await p.S(() => window.pm.S.scr), "Read");
    assert.equal(await p.locator(".sheet").count(), 0);
    assert.equal(await p.S(() => window.pm.back()), true);
    await p.waitForTimeout(80);
    assert.equal(await p.S(() => window.pm.S.scr), "Main");
    // Nothing is left to go back to: Android puts PM aside.
    assert.equal(await p.S(() => window.pm.back()), false);
  });

  /** PM leaves the screen, or comes back to it. */
  const away = (p, hidden) =>
    p.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  /** Android's question waits until the test answers it. */
  const asking = (p) =>
    p.evaluate(() => {
      window.android.prove = () =>
        new Promise((yes, no) => {
          window.known = () => yes();
          window.notnow = () => no("Cancelled");
        });
    });
  const proofs = async (p) => (await p.asked("phone")).filter((x) => x.ask === "prove").length;

  it("asks by itself who is there, once each time it comes up", async (t) => {
    const p = await open(t, { ui: { on: { lock: 1 } } });
    // The made-up phone knows the face at once.
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
    assert.equal(await proofs(p), 1);
    await asking(p);
    await away(p, true);
    await p.evaluate(() => (window.pm.S.again = 0));
    await p.waitForTimeout(1600);
    await away(p, true);
    await away(p, false);
    await p.waitForFunction(() => window.known);
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    assert.equal(await proofs(p), 2);
    await p.waitForTimeout(500);
    // Put away: the locked screen stays, and nothing asks again until the button or the next time.
    await p.evaluate(() => window.notnow());
    await p.waitForTimeout(900);
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    assert.equal(await proofs(p), 2);
    await p.tap('[aria-label="Unlock with your fingerprint or face"]');
    await p.waitForTimeout(60);
    assert.equal(await proofs(p), 3);
    // Left with the question open: a new one comes with PM.
    await away(p, true);
    await away(p, false);
    await p.waitForTimeout(60);
    assert.equal(await proofs(p), 4);
    await p.evaluate(() => window.known());
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
  });

  it("keeps PM out of the pictures of open apps while it has a lock", async (t) => {
    const p = await open(t);
    const last = async () =>
      (await p.asked("phone")).filter((x) => x.ask === "bars").at(-1).args.cover;
    assert.equal(await last(), false);
    await p.press("Security");
    await p.tap('[data-tg="lock"]');
    await p.waitForTimeout(200);
    assert.equal(await last(), true);
  });

  it("doesn’t ask by itself after “Lock now”", async (t) => {
    const p = await open(t, { ui: { on: { lock: 1 } } });
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
    await asking(p);
    await p.press("!lock");
    await p.waitForTimeout(300);
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    assert.equal(await proofs(p), 1);
  });

  it("stays locked for everything but a spoken note", async (t) => {
    // Android's question comes by itself and is put away.
    const p = await open(t, { ui: { on: { lock: 1 } }, made: { putaway: 2 } });
    await p.waitForTimeout(600);
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    for (const what of ["Main", "Read:1", "Settings", "Menu", "Notes"]) await p.press(what);
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    assert.equal(await p.locator(".sheet").count(), 0);
    await p.evaluate(() =>
      window.outside({ kind: "mail", account: "sam.hart@gmail.com", id: "1f" }),
    );
    await p.tap("text=Speak a note without unlocking");
    await p.waitForFunction(() => window.voice);
    await p.evaluate(() => window.voice("piece", "Call Ann"));
    await p.tap('[aria-label="Make it a list"]');
    await p.waitForTimeout(800);
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    assert.equal(await p.S(() => window.pm.S.notes.length), 1);
    await p.press("back");
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    // The mail its notification named opens once it is unlocked.
    await p.tap('[aria-label="Unlock with your fingerprint or face"]');
    await p.waitForFunction(() => window.pm.S.scr === "Read");
    assert.equal(await p.S(() => window.pm.S.arg), "2");
    // PM asked right after the note was spoken, and nobody proved who they are: it waits for a press.
    assert.equal((await p.asked("phone_card")).at(-1).own.wait, 1);
    await p.press("Notes");
    await p.tap('[data-go^="Note:"]');
    assert.match(await p.innerText("#base"), /Spoken while PM was locked/);
    await p.tap("text=It’s mine");
    await p.waitForFunction(() => !window.pm.S.notes[0].wait);
    assert.doesNotMatch(await p.innerText("#base"), /Spoken while PM was locked/);
    await p.waitForTimeout(100);
    assert.equal((await p.asked("phone_card")).at(-1).own.wait, undefined);
  });

  it("throws away what somebody else said into the locked phone", async (t) => {
    const p = await open(t, { ui: { on: { lock: 1 } }, made: { putaway: 2 } });
    await p.waitForTimeout(600);
    await p.tap("text=Speak a note without unlocking");
    await p.waitForFunction(() => window.voice);
    await p.evaluate(() => window.voice("piece", "Pay the stranger"));
    await p.press("!spoken:yes");
    await p.waitForTimeout(800);
    await p.tap('[aria-label="Unlock with your fingerprint or face"]');
    await p.waitForFunction(() => !window.pm.S.locked);
    await p.press("Sort");
    assert.match(await p.innerText("#base"), /Spoken while PM was locked/);
    const id = await p.S(() => window.pm.S.notes[0].id);
    await p.press(`!sort:${id}:bin`);
    assert.equal(await p.S(() => window.pm.S.notes.length), 0);
    // Brought back, it still waits.
    await p.tap("text=Undo");
    assert.equal(await p.S(() => window.pm.S.notes[0].wait), 1);
    await p.press(`!sort:${id}:keep`);
    assert.equal(await p.S(() => window.pm.S.notes[0].wait), undefined);
  });

  it("locks what lies under a note that is being spoken", async (t) => {
    const p = await open(t, { ui: { on: { lock: 1 } } });
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
    await p.press("Read:1");
    await p.press("Speak:board");
    await p.waitForFunction(() => window.voice);
    await p.evaluate(() => window.voice("piece", "Call Ann"));
    // PM goes away and comes back while somebody speaks.
    await p.evaluate(() => (window.pm.S.again = 0));
    await p.waitForTimeout(1600);
    await away(p, true);
    await away(p, false);
    await p.waitForTimeout(300);
    assert.equal(await p.S(() => window.pm.S.scr), "Speak");
    assert.match(await p.locator("#sp-w").innerText(), /Call Ann/);
    await p.press("Main");
    assert.equal(await p.S(() => window.pm.S.scr), "Speak");
    await p.press("!spoken:yes");
    // PM asks at once who that was. Whoever proves it has nothing more to press.
    await p.waitForFunction(() => window.pm.S.scr === "Read");
    assert.equal(await p.S(() => window.pm.S.notes.length), 1);
    assert.equal(await p.S(() => window.pm.S.notes[0].wait), undefined);
    assert.equal(await p.S(() => window.pm.S.arg), "1");
  });

  it("leaves no empty note behind the lock", async (t) => {
    const p = await open(t, { ui: { on: { lock: 1 } }, made: { putaway: 1 } });
    await p.waitForTimeout(600);
    await p.tap("text=Speak a note without unlocking");
    await p.waitForFunction(() => window.voice);
    assert.equal(await p.locator('[aria-label="Type instead"]').count(), 0);
    await p.press("!spoken:type");
    await p.waitForFunction(() => window.pm.S.scr === "Unlock");
    assert.equal(await p.S(() => window.pm.S.notes.length), 0);
  });

  it("deletes a mail into the bin, and brings it back", async (t) => {
    const p = await open(t, { ui: { sw: { r: "file", l: "bin" } } });
    await p.press("Main");
    const n = await p.S(() => document.querySelectorAll("[data-mail]").length);
    await p.press("Read:1");
    await p.tap('[aria-label="Delete"]');
    // The next one opens, as after filing.
    await p.waitForFunction(() => window.pm.S.arg === "2");
    assert.deepEqual(await p.asked("bin_mail"), [{ mails: [1] }]);
    await p.press("Main");
    assert.equal(await p.locator('[data-mail="1"]').count(), 0);
    await p.tap("text=Undo");
    await p.waitForFunction(() => window.asked.some((x) => x[0] === "undo_mail_filing"));
    await p.waitForSelector('[data-mail="1"]');
    // The same with a finger.
    const box = await p.locator('[data-mail="1"]').boundingBox();
    const y = box.y + box.height / 2;
    await p.finger([[[400, y]], [[330, y]], [[240, y]], [[120, y]], [[60, y]]]);
    await p.waitForFunction(() => window.asked.filter((x) => x[0] === "bin_mail").length === 2);
    assert.equal(await p.S(() => document.querySelectorAll("[data-mail]").length), n - 1);
    // What was deleted is for the provider's own app, or PM on the laptop.
    await p.press("Folders");
    assert.doesNotMatch(await p.locator("#over").innerText(), /\b(Bin|Trash)\b/);
  });

  it("says so when Android lets no notification through", async (t) => {
    const p = await open(t);
    await p.S(() => {
      window.android.notify = () => ({ notify: false });
      const { status } = window.android;
      window.android.status = () => ({ ...status(), notify: false, unlimited: false });
    });
    await p.press("Notifs");
    await p.locator('[data-tg="al-mail"]').tap();
    await p.waitForFunction(() => window.pm.S.sheet?.[0] === "Quiet");
    // The question about the battery would only hide it.
    assert.equal((await p.asked("phone")).filter((x) => x.ask === "unlimited").length, 0);
    await p.tap("text=Open Android’s settings");
    assert.equal((await p.asked("phone")).filter((x) => x.ask === "settings").length, 1);
  });

  it("takes a password, asks for it, and can lose it", async (t) => {
    const p = await open(t);
    const scr = () => p.S(() => window.pm.S.scr);
    const type = async (words) => {
      await p.fill("#code", words);
      await p.press("!codego");
    };
    await p.press("Settings");
    await p.tap("text=Security");
    await p.tap("text=Password");
    await type("abc");
    assert.match(await p.locator("#base").innerText(), /shorter than four/);
    await type("harbour");
    await type("harbor");
    assert.match(await p.locator("#base").innerText(), /Those two differ/);
    await type("harbour");
    await type("harbour");
    assert.equal(await scr(), "Security");
    assert.equal(await p.S(() => window.pm.S.on.code), "password");
    // What was typed is nowhere in what the page keeps.
    await p.waitForTimeout(400);
    assert.doesNotMatch(JSON.stringify(await p.asked("phone_keep")), /harbour/);
    await p.press("!lock");
    assert.equal(await scr(), "Unlock");
    for (let k = 0; k < 4; k++) await type("wrong");
    assert.match(await p.locator("#base").innerText(), /isn’t the password/);
    await type("wrong");
    assert.match(await p.locator("#base").innerText(), /Again in \d+ seconds/);
    assert.equal(await p.locator("#code").count(), 0);
    assert.equal(await scr(), "Unlock");
    await p.press("!forgot");
    assert.equal(await scr(), "Security");
    assert.equal(await p.S(() => window.pm.S.on.code), "");
  });

  it("takes a pattern that a finger draws", async (t) => {
    const p = await open(t);
    const draw = async (dots) => {
      // The pad comes up on a sheet: a finger that starts before it stands still draws beside the dots.
      const pad = p.locator("[data-pad]");
      let b, before;
      do {
        before = b;
        await p.waitForTimeout(80);
        b = await pad.boundingBox();
      } while (b.y !== before?.y);
      const at = (n) => [
        b.x + (b.width * (((n - 1) % 3) * 2 + 1)) / 6,
        b.y + (b.height * (Math.floor((n - 1) / 3) * 2 + 1)) / 6,
      ];
      await p.finger(dots.map((n) => [at(n)]));
      await p.waitForTimeout(120);
    };
    await p.press("Security");
    await p.tap("text=Pattern");
    await draw([1, 2]);
    assert.match(await p.locator("#base").innerText(), /fewer than four/);
    // From 1 straight to 3 goes over 2.
    await draw([1, 3, 9, 7]);
    await draw([1, 2, 3, 6, 9, 8, 7]);
    assert.equal(await p.S(() => window.pm.S.on.code), "pattern");
    const set = (await p.asked("phone")).filter((x) => x.ask === "code");
    assert.deepEqual(
      set.map((x) => x.args),
      [{ kind: "pattern", code: "1236987", old: "" }],
    );
    await p.press("!lock");
    await draw([1, 5, 9, 6]);
    assert.equal(await p.S(() => window.pm.S.scr), "Unlock");
    await draw([1, 2, 3, 6, 9, 8, 7]);
    assert.equal(await p.S(() => window.pm.S.scr), "Security");
    // Away with it: only with the pattern itself.
    await p.press("Code:off");
    await draw([1, 2, 3, 6, 9, 8, 7]);
    assert.equal(await p.S(() => window.pm.S.on.code), "");
  });

  it("offers only what the phone has", async (t) => {
    const p = await open(t);
    const show = async (has) => {
      await p.S(`window.android.status = () => (${JSON.stringify(has)})`);
      await p.press("Security");
      await p.waitForTimeout(80);
      return p.locator("#base").innerText();
    };
    const none = await show({ lock: false, finger: false, face: false, enrolled: false, code: "" });
    assert.doesNotMatch(none, /Fingerprint|Face|screen lock/);
    assert.match(none, /Password[\s\S]*Pattern/);
    const pin = await show({ lock: true, finger: true, face: false, enrolled: false, code: "" });
    assert.match(pin, /Fingerprint\s+Set one up in Android first[\s\S]*The phone’s screen lock/);
    const face = await show({ lock: true, finger: false, face: true, enrolled: true, code: "" });
    assert.match(face, /Face/);
    assert.doesNotMatch(face, /Fingerprint/);
  });

  it("reminds when the event says, else when its calendar says", async (t) => {
    const p = await open(t);
    const before = (list, title) => {
      const start = new Date();
      const [days, hour] = {
        "Pick up the parcel": [1, 13],
        "Workshop <b>&amp;</b> lunch": [2, 10],
      }[title];
      start.setDate(start.getDate() + days);
      start.setHours(hour, 0, 0, 0);
      return list
        .filter((x) => x.title === title && Math.abs(x.at - start) < 864e5)
        .map((x) => (start - x.at) / 6e4);
    };
    const last = async () =>
      (await p.asked("phone")).filter((x) => x.ask === "remind").at(-1).args.list;
    await p.waitForFunction(() =>
      window.asked.some((x) => x[1].ask === "remind" && x[1].args.list.length > 1),
    );
    assert.deepEqual(before(await last(), "Pick up the parcel"), [60, 10]);
    assert.deepEqual(before(await last(), "Workshop <b>&amp;</b> lunch"), [15]);
    // Another one goes to the event itself, so that every calendar shows it.
    const id = await p.S(() => window.pm.find("Pick up the parcel", 1));
    await p.press(`Remind:${id}`);
    await p.press(`!rem:${id}:30`);
    await p.waitForFunction(() => window.asked.some((x) => x[0] === "update_calendar_event"));
    await p.waitForTimeout(300);
    assert.deepEqual(before(await last(), "Pick up the parcel"), [30]);
  });

  it("takes what another app shares", async (t) => {
    const p = await open(t);
    await p.evaluate(() =>
      window.outside({
        kind: "share",
        text: "https://example.com/cleats",
        title: "Brass <b>cleats",
      }),
    );
    await p.waitForSelector("text=Save to PM");
    assert.match(await p.locator(".sheet").innerText(), /Brass <b>cleats/);
    await p.tap("text=New note");
    await p.waitForTimeout(100);
    assert.equal(await p.evaluate(() => window.pm.S.notes[0].h), "Brass <b>cleats");
  });

  it("keeps a shared link for the computer, and says what became of it", async (t) => {
    const p = await open(t, {
      made: { link: { links: [{ link: "aa", stage: "linked", name: "Study", phase: "looking" }] } },
    });
    await p.evaluate(() =>
      window.outside({
        kind: "share",
        text: "Look: https://youtu.be/aBc-123_xYz",
        title: "Brass <b>cleats",
      }),
    );
    await p.waitForSelector("text=Save to PM");
    await p.fill("#share", "For the shed");
    await p.tap("text=Save the link");
    await p.waitForSelector("text=It goes to your computer when the two next meet");
    assert.deepEqual(await p.asked("phone_link_keep"), [
      { url: "https://youtu.be/aBc-123_xYz", title: "Brass <b>cleats", note: "For the shed" },
    ]);
    await p.press("Links");
    assert.match(
      await p.innerText("#base"),
      /Brass <b>cleats[\s\S]*For the shed[\s\S]*Goes to your computer/,
    );
    await p.S(() => {
      window.pm.S.links[0].saved = true;
      window.pm.draw();
    });
    assert.match(await p.innerText("#base"), /In your computer’s documents/);
    await p.fill("#link", "https://example.com/boats");
    await p.tap("#base >> text=Save >> nth=-1");
    await p.waitForSelector("#base >> text=example.com/boats");
    await p.press("!linkforget:l2");
    await p.waitForSelector("#toast >> text=Deleted");
    assert.equal(await p.S(() => window.pm.S.links.length), 1);
  });

  it("adds a task, ticks it, and takes that back", async (t) => {
    const p = await open(t);
    await p.press("Task");
    await p.fill("[data-in='task.t']", "Order the brass cleats");
    await p.tap("text=Save");
    await p.waitForSelector("#toast >> text=Added to your tasks");
    assert.equal((await p.asked("add_task"))[0].title, "Order the brass cleats");
    await p.tap('#base [aria-label="Order the brass cleats"]');
    await p.waitForSelector("#toast >> text=Done");
    await p.tap("text=Undo");
    await p.waitForTimeout(100);
    assert.deepEqual(
      (await p.asked("change_task_status")).map((x) => x.status),
      ["done", "todo"],
    );
  });

  it("opens the whole of a task: its project, its milestone and its dates", async (t) => {
    const p = await open(t);
    await p.press("Focus");
    await p.tap("text=Buy brass cleats");
    await p.tap("text=No project");
    await p.tap('#over >> text="Harbour room"');
    assert.equal(await p.S(() => window.pm.S.sheet), null);
    // Of its milestones only those that are still to come, and the date comes along.
    await p.press("TaskStone");
    assert.doesNotMatch(await p.locator("#over").innerText(), /Measure it/);
    await p.tap('#over >> text="Paint the walls"');
    assert.match(await p.locator("#base").innerText(), /Due with its milestone/);
    await p.fill("#tetxt", "Buy six brass cleats");
    await p.tap("text=Save");
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
    const [first] = await p.asked("update_task");
    assert.deepEqual(
      [first.id, first.title, first.project, first.milestoneId, first.deadlineFrom, first.deadline],
      [3, "Buy six brass cleats", "Harbour room", 2, "milestone", null],
    );
    // A day picked by hand takes the milestone's place, and another project takes the milestone away.
    await p.tap("text=Buy six brass cleats");
    await p.tap("text=Due with its milestone");
    await p.tap('#over [data-go^="!pickedday"] >> nth=40');
    assert.equal(await p.S(() => window.pm.S.te.from), "date");
    await p.press("!teproject:Porto");
    assert.equal(await p.S(() => window.pm.S.te.stone), null);
    await p.tap('[aria-label="Set aside"]');
    await p.tap("text=Save");
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
    assert.equal((await p.asked("update_task")).at(-1).parked, true);
    assert.equal(await p.locator("text=Buy six brass cleats").count(), 0);
    await p.tap("text=1 set aside");
    assert.equal(await p.locator("text=Buy six brass cleats").count(), 1);
  });

  it("adds a task from a few words on, and brings a deleted one back", async (t) => {
    const p = await open(t);
    await p.press("Task");
    await p.fill("#ttxt", "Call the harbour office");
    await p.tap("#over >> text=Tomorrow");
    await p.tap("#over >> text=More");
    assert.equal(await p.inputValue("#tetxt"), "Call the harbour office");
    await p.tap("text=Save");
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
    const [made] = await p.asked("add_task");
    const day = await p.S(() => new Date(Date.now() + 864e5).toLocaleDateString("sv"));
    assert.deepEqual([made.doStart, made.doEnd, made.deadline], [day, day, null]);
    assert.equal(await p.S(() => window.pm.S.task.t), "");
    await p.tap("text=Send the contract back");
    await p.tap("text=Delete it");
    await p.waitForFunction(() => window.pm.S.scr === "Focus");
    assert.equal(await p.locator("text=Send the contract back").count(), 0);
    await p.tap("text=Undo");
    await p.waitForSelector("text=Send the contract back");
    assert.equal((await p.asked("add_task")).at(-1).project, "Harbour room");
  });

  it("shows the projects as the desktop does, and keeps up their milestones", async (t) => {
    const p = await open(t);
    await p.press("Projects");
    const list = () =>
      p.S(() => [...document.querySelectorAll("#base [data-key^=p]")].map((x) => x.dataset.key));
    assert.deepEqual(await list(), ["pHarbour%20room", "pNew%20sails%3A%202027", "pPorto"]);
    await p.tap("text=Archive (1)");
    assert.equal((await list()).length, 4);
    await p.tap("text=New sails: 2027");
    assert.match(await p.locator("#base").innerText(), /Blocked, Waits for Harbour room/);
    await p.press("back");
    await p.tap("text=Harbour room");
    await p.waitForSelector("text=Walk through the room");
    await p.tap("text=Low");
    await p.waitForFunction(() => window.asked.some((x) => x[0] === "set_project_metadata"));
    assert.equal((await p.asked("set_project_metadata"))[0].importance, "low");
    // Ticked, and taken back.
    await p.tap('[aria-label="Sign the contract"]');
    await p.tap("text=Undo");
    await p.waitForFunction(
      () => window.asked.filter((x) => x[0] === "set_milestone_state").length === 2,
    );
    assert.deepEqual(
      (await p.asked("set_milestone_state")).map((x) => x.met),
      [true, false],
    );
    // A new one, without a name: PM's word for it is what is stored.
    await p.press("Stone:new");
    await p.press("!pickday:ms");
    await p.tap('#over [data-go^="!pickedday"] >> nth=45');
    await p.tap("text=Save");
    await p.waitForFunction(() => window.pm.S.scr === "Project");
    const [made] = await p.asked("add_milestone");
    assert.deepEqual([made.project, made.label], ["Harbour room", "deadline"]);
    assert.match(made.dueDate, /^\d{4}-\d\d-\d\d$/);
    // Gone, and back again.
    await p.tap("text=Paint the walls");
    await p.tap("text=Nearly");
    await p.tap("text=Save");
    await p.waitForFunction(() => window.asked.some((x) => x[0] === "set_milestone_status"));
    await p.waitForFunction(() => window.pm.S.scr === "Project");
    await p.tap("text=Paint the walls");
    await p.tap("text=Delete it");
    await p.waitForFunction(() => window.pm.S.scr === "Project");
    assert.equal(await p.locator("text=Paint the walls").count(), 0);
    await p.tap("text=Undo");
    await p.waitForSelector("text=Paint the walls");
    assert.equal((await p.asked("set_milestone_status")).at(-1).status, "almost_done");
  });

  it("adds a project, and puts one in the archive", async (t) => {
    const p = await open(t);
    await p.press("NewProject");
    await p.fill("#pname", "Regatta: spring");
    await p.tap("#over >> text=Add");
    await p.waitForFunction(() => window.pm.S.scr === "Project");
    assert.match(await p.locator("#base h1").first().innerText(), /Regatta: spring/);
    // A name that is there already opens that one.
    await p.press("NewProject");
    await p.fill("#pname", "porto");
    await p.tap("#over >> text=Add");
    await p.waitForFunction(() => window.pm.S.arg === "Porto");
    assert.equal((await p.asked("set_project_metadata")).length, 1);
    await p.press("ProjectMore:Porto");
    await p.tap("text=Put it in the archive");
    await p.waitForSelector("text=Archived");
    await p.tap("text=Undo");
    await p.waitForSelector("text=On track");
  });

  it("tidies the inbox, a pile at a time, and makes a rule of it", async (t) => {
    const p = await open(t, { ui: { tab: "all" } });
    await p.press("Main");
    await p.press("Boxes");
    await p.tap("text=Tidy up the inbox");
    await p.waitForSelector("text=Nothing here to tidy.");
    await p.tap("text=All of it");
    await p.waitForSelector("#base [data-key^=p]");
    const piles = () => p.locator("#base [data-key^=p]").count();
    const before = await piles();
    // Into one, where a mail stays behind and another folder is chosen.
    await p.locator("#base [data-key^=p] button").first().tap();
    const rows = p.locator("#base input[data-pile]");
    await rows.first().waitFor();
    const all = await rows.count();
    await rows.first().tap();
    await p.waitForSelector(`text="Move ${all - 1}"`);
    // What to press stays in sight under a long list.
    assert.ok(
      await p.S(
        () =>
          document.querySelector("#base [data-go^='!tidyleave']").getBoundingClientRect().bottom <=
          innerHeight,
      ),
    );
    await p.tap("#base [data-go^=PileTo]");
    await p.fill("#over input", "Boat papers");
    await p.tap("text=New folder “Boat papers”");
    await p.waitForSelector("#base >> text=Boat papers");
    assert.equal((await p.asked("move_mail_pile")).length, 0);
    await p.tap(`text="Move ${all - 1}"`);
    await p.waitForSelector(`text=${all - 1} mail`);
    const [{ yes }] = await p.asked("move_mail_pile");
    assert.equal(yes.mails.length, all - 1);
    assert.equal(yes.source_id, "gmail:sam.hart@gmail.com");
    // From now on by itself.
    await p.tap("text=New mail too");
    await p.waitForSelector("text=New mail goes to Boat papers too");
    const [{ rule }] = await p.asked("save_mail_rule");
    assert.deepEqual(rule.does, { folder: yes.folder, read: false, tag: null });
    assert.equal(rule.when.from.length, 1);
    assert.equal(rule.at_provider, false);
    await p.press("Rules");
    await p.waitForSelector("text=Goes to Boat papers");
    await p.tap("#base input[data-rule]");
    await p.waitForFunction(() => window.asked.some((x) => x[0] === "turn_mail_rule"));
    assert.deepEqual(await p.asked("turn_mail_rule"), [{ id: 1, on: false }]);
    await p.press("Rule:1");
    await p.tap("text=Delete the rule");
    await p.waitForSelector("text=No rules yet.");
    await p.tap("text=Undo");
    await p.waitForSelector("text=Goes to Boat papers");
    // One that is left is out of the way until it is asked for.
    await p.press("back");
    const now = await piles();
    assert.ok(now >= before - 1);
    await p.locator("#base [data-key^=p] button").first().tap();
    await p.tap("text=Leave them");
    await p.waitForSelector("text=Show the 1 you left");
    assert.equal(await piles(), now - 1);
    await p.tap("text=Show the 1 you left");
    await p.tap("text=Show again");
    await p.waitForFunction(
      () => window.asked.filter((x) => x[0] === "leave_mail_pile").length === 2,
    );
  });
  it("tells the home screen what is coming, in PM's look, and only while it is there", async (t) => {
    const p = await open(t, { made: { home: { today: true } }, ui: { mode: "Phone" } });
    const told = async (q, ask) =>
      (await q.asked("phone")).filter((x) => x.ask === ask).map((x) => x.args);
    const last = async () => (await told(p, "home")).at(-1);
    await p.waitForFunction(() => window.asked.some((x) => x[1]?.ask === "home"));
    await p.waitForTimeout(300);
    const { list, light, dark } = await last();
    assert.ok(list.length > 2);
    assert.ok(list.every((x) => x.to > Date.now() && /^#[0-9a-f]{6}$/i.test(x.color)));
    assert.ok(
      list.every((x, i) => !i || x.from >= list[i - 1].from || list[i - 1].text.startsWith("All")),
      JSON.stringify(list),
    );
    assert.notEqual(light.bg, dark.bg);
    // Without names it only says that there is something.
    await p.press("Home");
    await p.tap('[data-tg="home-names"]');
    await p.waitForFunction(() => window.pm.S.on["home-names"] === 0);
    await p.waitForTimeout(100);
    const quiet = (await last()).list;
    assert.equal(quiet.length, list.length);
    assert.ok(quiet.every((x) => x.title === "Busy" && !/Priya|Room/.test(x.text)));
    await p.tap('[data-go="!pin:quick"]');
    assert.deepEqual(await told(p, "pin"), [{ what: "quick" }]);
    const none = await open(t);
    await none.waitForTimeout(300);
    assert.deepEqual(await told(none, "home"), []);
  });
  it("begins what the home screen was pressed for", async (t) => {
    const p = await open(t);
    const at = (what) =>
      p
        .evaluate((w) => window.outside({ kind: "do", what: w }), what)
        .then(() => p.waitForTimeout(120))
        .then(() => p.S(() => [window.pm.S.scr, window.pm.S.sheet?.[0]]));
    assert.deepEqual(await at("task"), ["Focus", "Task"]);
    assert.equal((await at("note"))[0], "Note");
    assert.equal((await at("event"))[0], "NewEvent");
    assert.equal((await at("speak"))[0], "Speak");
  });
  it("listens at once in front of the lock, and asks for a finger only to go further", async (t) => {
    const made = { putaway: 1, why: "speak" };
    const p = await open(t, { ui: { on: { lock: 1 } }, made });
    const proved = async () => (await p.asked("phone")).filter((x) => x.ask === "prove").length;
    await p.waitForTimeout(600);
    assert.equal(await proved(), 0);
    await p.S(() => window.outside({ kind: "do", what: "speak" }));
    await p.waitForFunction(() => window.pm.S.scr === "Speak" && window.voice);
    assert.ok(await p.S(() => !!window.pm.S.locked));
    await p.press("!spoken:type");
    // Anything else waits until PM is open.
    await p.waitForFunction(() => window.pm.S.scr === "Unlock");
    await p.S(() => window.outside({ kind: "do", what: "task" }));
    await p.waitForTimeout(100);
    assert.equal(await p.S(() => window.pm.S.sheet?.[0]), undefined);
  });
  it("says on Focus how much mail waits, and since when", async (t) => {
    const p = await open(t);
    await p.press("Focus");
    const words = () => p.locator("#base").innerText();
    assert.match(await words(), /7 new\s+Waiting mail\s+2 waiting on you/);
    const rows = p.locator("#base [data-key^=w]");
    assert.equal(await rows.count(), 2);
    assert.match(await rows.first().innerText(), /since/);
    // The one that has waited longest is first.
    assert.equal(await rows.first().getAttribute("data-key"), "w4");
    await rows.first().locator('[aria-label^="Not waiting"]').tap();
    await p.waitForFunction(() =>
      /1 waiting on you/.test(document.querySelector("#base").innerText),
    );
    assert.equal(await rows.count(), 1);
    await p.tap("text=Undo");
    await p.waitForFunction(() =>
      /2 waiting on you/.test(document.querySelector("#base").innerText),
    );
    assert.deepEqual(
      (await p.asked("put_mail_waiting")).map((x) => [x.id, x.waiting]),
      [
        [4, false],
        [4, true],
      ],
    );
    await p.tap("text=2 waiting on you");
    await p.waitForFunction(() => window.pm.S.scr === "Main" && window.pm.S.box === "you");
  });
  it("hides a part of Focus that is held, and carries one to another place", async (t) => {
    const p = await open(t);
    await p.waitForSelector("text=Waiting mail");
    const held = async (sel) => {
      await p.locator(sel).scrollIntoViewIfNeeded();
      const b = await p.locator(sel).boundingBox();
      await p.finger([[[b.x + 30, b.y + 20]]], { hold: 620 });
    };
    await held('[data-key="fwaiting"]');
    await p.tap("text=Hide “Waiting mail”");
    const base = () => p.innerText("#base");
    assert.doesNotMatch(await base(), /Waiting mail/);
    assert.match(await base(), /Mail\s+7 new/);
    await p.tap("text=Undo");
    assert.match(await base(), /Waiting mail/);

    // Its first task isn't ticked or opened by a finger that stays on it.
    await held('[data-key="ftasks"]');
    assert.equal(await p.S(() => window.pm.S.scr), "Focus");
    await p.waitForTimeout(300);
    const row = p.locator('#over [data-row="tasks"] [data-grip]');
    const [x, y] = await middle(p, '#over [data-row="tasks"] [data-grip]');
    const [, top] = await middle(p, '#over [data-row="next"] [data-grip]');
    assert.equal(await row.count(), 1);
    await p.finger(line([x, y], [x, top]));
    assert.deepEqual((await p.S(() => window.pm.S.focus)).slice(0, 2), ["tasks", "next"]);
    await p.tap('[data-tg="focus.waiting"]');
    await p.press("back");
    assert.match(await base(), /^[\s\S]*Tasks[\s\S]*(Until|Next, )/);
    assert.doesNotMatch(await base(), /Waiting mail/);
    // It is kept, and Settings says what is missing.
    await p.waitForTimeout(400);
    const kept = JSON.parse((await p.asked("phone_keep")).at(-1).value);
    assert.equal(kept.unfocus.waiting, 1);
    await p.press("Settings");
    assert.match(await base(), /Without Waiting mail/);

    await p.press("Focus");
    await p.evaluate(() => {
      for (const k of ["next", "ask", "plan", "after", "tasks", "projects", "mail"])
        window.pm.DO.focushide(k);
    });
    await p.press("FocusPick");
    await p.press("back");
    assert.match(await base(), /Choose what stands here/);
  });

  it("finds things everywhere", async (t) => {
    const p = await open(t, {
      notes: [{ id: "a1", k: "text", txt: "Paint for the drawings", c: "sage" }],
    });
    await p.press("Search");
    await p.locator("#q").pressSequentially("drawings", { delay: 15 });
    await p.waitForSelector("text=Second round of");
    const text = await p.locator("#base").innerText();
    assert.match(text, /Drawings with Priya/i);
    assert.match(text, /Paint for the/);
    assert.equal(await p.inputValue("#q"), "drawings");
  });

  it("reads Health Connect once it is allowed, and forgets it again", async (t) => {
    const p = await open(t);
    await p.press("Health");
    assert.match(await p.innerText("#base"), /PM’s assistant and other AI don’t see it/);
    await p.press("!healthon");
    await p.waitForFunction(() => /The day so far/.test(document.querySelector("#base").innerText));
    const text = await p.innerText("#base");
    assert.match(text, /Outside your usual range\s+Time asleep\s*6 h 15 min/);
    assert.match(text, /23:30 to 06:45/);
    assert.match(text, /3,120\s*Steps\s+usually [\d,]+ in a whole day/);
    assert.match(text, /Running\s+Yesterday, 17:30\s+45 min, 7.2 km/);
    assert.match(text, /Round the lake/);
    assert.match(text, /Steps went up/);
    assert.match(text, /Let PM read more\s+From Health Connect: body fat, VO2 max/);

    // The day before, and back to the newest.
    await p.press("!hday:-1");
    assert.match(await p.innerText("#base"), /Yesterday, [\s\S]*The day\s/);
    await p.press("!hday:0");
    assert.match(await p.innerText("#base"), /Today, /);

    // One figure along its days, with its average, and one day of it.
    await p.press("HealthOf:sleep");
    assert.match(await p.innerText("#base"), /Average of a night\s+7 h \d+ min/);
    assert.match(await p.innerText("#base"), /To bed, on average\s+2\d:\d\d/);
    await p.locator('[data-go="!hpick:13"]').first().click();
    assert.match(await p.innerText("#base"), /6 h 15 min[\s\S]*23:30 to 06:45/);
    await p.press("!hspan:months");
    assert.match(await p.innerText("#base"), /Average of a night/);
    await p.press("back");
    assert.equal(await p.evaluate(() => window.pm.S.scr), "Health");
    await p.press("HealthOff");
    await p.press("!healthoff");
    assert.match(await p.innerText("#base"), /Choose what PM may read/);
    assert.equal(await p.evaluate(() => window.pm.S.on.health), 0);

    // Nothing allowed: no data, and the way to Health Connect's own page.
    await p.evaluate(() => (window.android.healthask = () => ({ health: [] })));
    await p.press("!healthon");
    await p.waitForFunction(() =>
      /may read nothing yet/.test(document.querySelector("#over").innerText),
    );
    assert.equal(await p.evaluate(() => window.pm.S.on.health), 0);

    // An older phone.
    await p.evaluate(() => {
      const { status } = window.android;
      window.android.status = () => ({ ...status(), health: null });
    });
    await p.press("back");
    await p.press("Health");
    await p.waitForFunction(() =>
      /from Android 14 on/.test(document.querySelector("#base").innerText),
    );
  });

  it("lists the contacts, calls them, writes to them and changes them", async (t) => {
    const p = await open(t);
    await p.press("Contacts");
    await p.waitForSelector("text=Priya Nair");
    const text = await p.innerText("#base");
    assert.match(text, /Starred\s+PN\s+Priya Nair/);
    assert.match(text, /\bE\s+[\s\S]*Élodie Marchand/);

    // By a name without its accent, and by a number however it is written.
    for (const [words, name] of [
      ["elod", "Élodie Marchand"],
      ["0117 4960", "Bay Dental"],
      ["020 7946", "Priya Nair"],
    ]) {
      await p.fill("#pq", words);
      await p.waitForFunction((name) => {
        const rows = [...document.querySelectorAll('[data-go^="Person:"]')];
        return rows.length === 1 && rows[0].innerText.includes(name);
      }, name);
    }
    await p.fill("#pq", "");

    await p.press("Person:1");
    await p.waitForSelector("text=Illustrator, Harbour House");
    const one = await p.innerText("#base");
    assert.match(one, /4 March 1988, \d\d years old/);
    assert.match(one, /From Google/);
    // Two numbers: which one. The phone's own dialler gets it, plain.
    await p.evaluate(() => {
      window.opened = [];
      window.android.open = (x) => void window.opened.push(x.url);
    });
    await p.press("Which:ring");
    assert.match(await p.innerText("#over"), /\+44 7700 900123[\s\S]*020 7946 0101/);
    await p.locator('#over [data-go^="!ring:"]').first().click();
    await p.locator('#base [data-go^="!text:"]').nth(1).click();
    await p.locator('#base [data-go^="!where:"]').click();
    await p.waitForFunction(() => window.opened.length === 3);
    assert.deepEqual(await p.evaluate(() => window.opened), [
      "tel:%2B447700900123",
      "smsto:02079460101",
      "geo:0,0?q=12%20Example%20Lane%2C%20Bristol%2C%20BS1%204XX",
    ]);

    // Who is on WhatsApp, Signal or Telegram: asked first, then only the numbers of this person.
    await p.evaluate(() => {
      const { chats } = window.android;
      window.looked = [];
      window.android.chats = (x) => (window.looked.push(x.numbers), chats(x));
      window.android.chat = (x) => void window.opened.push(x.row);
    });
    assert.doesNotMatch(await p.innerText("#base"), /Signal\s+\+44/);
    await p.press("Chats");
    assert.match(await p.innerText("#over"), /PM can’t read the messages/);
    assert.deepEqual(await p.evaluate(() => window.looked), []);
    await p.press("!chatson");
    await p.waitForSelector('#base [data-go="!chat:12"]');
    const on = await p.innerText("#base");
    assert.match(
      on,
      /WhatsApp\s+\+44 7700 900123\s+Signal\s+\+44 7700 900123\s+WhatsApp\s+020 7946/,
    );
    assert.deepEqual(await p.evaluate(() => window.looked), [["+447700900123", "02079460101"]]);
    await p.press("!chat:12");
    assert.equal(await p.evaluate(() => window.opened.at(-1)), 12);

    // Another number, and everything that can't be typed here stays.
    await p.press("PersonEdit:1");
    await p.fill("#pe-family", "Nair-Becker");
    await p.fill("#pe-phone1", "020 7946 0102");
    await p.press("!perow:email");
    await p.fill("#pe-email1", "priya@example.net");
    await p.press("!pesave");
    await p.waitForSelector("text=Priya Nair-Becker");
    const now = await p.innerText("#base");
    assert.match(now, /020 7946 0102/);
    assert.match(now, /priya@example.net/);
    assert.match(now, /Illustrator, Harbour House/);
    assert.match(now, /Allergic to nuts/);
    assert.match(now, /Tom Becker\s+Partner/);
    assert.doesNotMatch(now, /0101/);

    await p.press("Chats");
    await p.press("!chatsoff");
    assert.doesNotMatch(await p.innerText("#base"), /WhatsApp/);
    await p.press("!star");
    await p.press("back");
    assert.doesNotMatch(await p.innerText("#base"), /Starred/);

    await p.press("PersonEdit:new");
    await p.press("!pesave");
    assert.match(await p.innerText("#toast"), /Write a name first/);
    await p.fill("#pe-given", "Wanda");
    await p.press("!pesave");
    await p.waitForFunction(() => window.pm.S.scr === "Person");
    assert.match(await p.innerText("#base"), /Wanda[\s\S]*Only in PM/);
    await p.press("back");
    assert.equal(await p.evaluate(() => window.pm.S.scr), "Contacts");

    await p.press("Person:1");
    await p.waitForSelector("text=Priya Nair-Becker");
    await p.locator('#base [data-go^="!mailto:"]').first().click();
    await p.waitForFunction(() => window.pm.S.scr === "Write");
    assert.match(await p.innerText("#base"), /Priya Nair-Becker/);
  });

  it("looks for nobody in the phone's contacts when Android says no", async (t) => {
    const p = await open(t, { made: { chats: "no" } });
    await p.evaluate(() => (window.android.chats = () => window.pm.S.broken()));
    await p.press("Contacts");
    await p.press("Person:1");
    await p.waitForSelector("text=See who is there");
    await p.press("Chats");
    await p.press("!chatson");
    assert.match(await p.innerText("#over"), /PM may not look yet/);
    await p.press("back");
    await p.press("Settings");
    assert.match(await p.innerText("#base"), /Android doesn’t let PM look/);
    // And it isn't offered again to somebody who doesn't want it.
    await p.press("Chats");
    await p.press("!chatsoff");
    await p.press("Person:1");
    await p.waitForSelector("text=Illustrator, Harbour House");
    assert.doesNotMatch(await p.innerText("#base"), /WhatsApp/);
  });

  const AI = { key: ["anthropic"] };
  it("gets its AI from one company, with a key that was checked", async (t) => {
    const p = await open(t);
    assert.doesNotMatch(await p.innerText("#base"), /Ask, or say what to do/);
    await p.press("Assistant");
    await p.tap('[data-tg="as.on"]');
    await p.tap("text=Its AI");
    await p.tap("text=Gemini");
    assert.match(await p.innerText("#over"), /PM takes only a paid key/);
    await p.fill("#aikey", "free-key");
    await p.tap("text=Save the key");
    await p.waitForSelector("text=This is a free key");
    // One that Google may train on isn't kept.
    assert.deepEqual(await p.asked("clear_direct_key"), [{ provider: "gemini" }]);
    await p.press("back");

    await p.tap("text=Claude");
    await p.fill("#aikey", "wrong");
    await p.tap("text=Save the key");
    await p.waitForSelector("text=Anthropic says this key isn’t right");
    await p.fill("#aikey", "  good-key ");
    await p.tap("text=Save the key");
    await p.waitForFunction(() => window.pm.S.as.ai?.id === "anthropic" && !window.pm.S.sheet);
    assert.equal((await p.asked("save_direct_key")).at(-1).key, "good-key");
    // Nobody else gets the question when that company is busy.
    assert.deepEqual(
      (await p.asked("route_remove")).map((x) => x.key),
      ["openrouter:maker/model-one"],
    );
    assert.equal(await p.S(() => window.pm.S.form.ai), "");
    await p.press("!aimodels");
    await p.tap("text=Anthropic Small");
    await p.waitForFunction(() => window.pm.S.as.ai.model === "claude-made-up-small");
    await p.press("AiLimit");
    await p.tap("text=$2");
    assert.deepEqual(await p.asked("set_daily_limit"), [{ provider: "anthropic", usd: 2 }]);

    await p.press("Assistant");
    await p.tap('[data-tg="as.health"]');
    await p.waitForFunction(() => window.pm.S.as.health.companies.includes("anthropic"));
    await p.tap('[data-tg="as.mail:sam.hart@gmail.com"]');
    await p.waitForTimeout(50);
    assert.deepEqual(await p.asked("let_assistant_read_mail"), [
      { sourceId: "gmail:sam.hart@gmail.com", reads: true },
    ]);
    await p.press("AiKey:anthropic");
    await p.tap("text=Take its key off this phone");
    await p.waitForFunction(() => !window.pm.S.as.ai);
    await p.press("Talk");
    assert.match(await p.innerText("#base"), /Choose where it gets its AI/);
  });

  const STUDY = { link: "aa", stage: "linked", name: "Study", phase: "open", route: "direct" };
  it("asks the model on the person's computer, and a company only if they want that", async (t) => {
    const link = { links: [{ ...STUDY, lends: "made-up:30b" }] };
    const p = await open(t, { made: { ai: AI, link } });
    await p.press("Assistant");
    await p.tap("text=Its AI");
    await p.tap("text=Your computer");
    assert.match(await p.innerText("#over"), /no company gets your question/);
    await p.tap("text=Use your computer");
    await p.waitForFunction(() => window.pm.S.as.ai?.id === "local" && !window.pm.S.sheet);
    assert.deepEqual(await p.asked("phone_borrow_model"), [{ on: true }]);
    // At first nobody else is asked.
    assert.equal(await p.S(() => window.pm.S.as.behind), null);
    assert.match(await p.innerText("#base"), /Your computer, made-up:30b/);
    assert.doesNotMatch(await p.innerText("#base"), /Most it may spend/);

    await p.press("AiMine");
    await p.tap("text=Ask Anthropic instead");
    await p.waitForFunction(() => window.pm.S.as.behind === "anthropic");
    const list = (p) =>
      p.S(async () =>
        (await window.__TAURI__.core.invoke("route_status")).assistant.entries.map(
          (x) => x.provider,
        ),
      );
    assert.deepEqual(await list(p), ["local", "anthropic"]);
    await p.press("back");
    assert.match(await p.innerText("#base"), /When it isn’t connected, to Anthropic/);
    // The computer goes: it says so, and who answers meanwhile.
    await p.S(() => {
      Object.assign(window.pm.S.link.links[0], {
        phase: "looking",
        why: "other_away",
        lends: null,
      });
      window.pm.draw();
    });
    assert.match(
      await p.innerText("#base"),
      /isn’t answering right now\. Anthropic does meanwhile/,
    );
    // Its key goes, and with it the company.
    await p.S(() => void (window.pm.S.link.links[0].lends = "made-up:30b"));
    await p.press("AiKey:anthropic");
    await p.tap("text=Take its key off this phone");
    await p.waitForFunction(() => !window.pm.S.as.behind && !window.pm.S.as.keys.anthropic);
    assert.deepEqual(await list(p), ["local"]);
  });

  it("says under each answer who gave it, and why the computer didn't", async (t) => {
    const talk = [
      {
        id: 1,
        asked_at: new Date().toISOString(),
        question: "And now?",
        answer: "Rest.",
        model: "made-up:30b",
        local: true,
        open: true,
      },
    ];
    const p = await open(t, { made: { ai: { ...AI, talk } } });
    await p.press("Talk");
    assert.match(await p.innerText("#base"), /Rest\.\s+Your computer, made-up:30b/);
    await p.S(() => {
      const { invoke } = window.__TAURI__.core;
      window.__TAURI__.core.invoke = (name, x) =>
        name === "ask_in_focus"
          ? Promise.reject(
              "the local model server returned an error (Your computer isn't connected to this phone right now.)",
            )
          : invoke(name, x);
    });
    await p.fill("#astxt", "What is first?");
    await p.press("!assend");
    await p.waitForSelector("text=/^Your computer isn't connected to this phone right now\\.$/");
    assert.equal(await p.inputValue("#astxt"), "What is first?");
  });

  it("answers from what PM holds, and its links lead there", async (t) => {
    const says =
      '**First** [Send the contract back](#pm-open/task/1 "Open") by 2030-01-14 [T1].\n\n- <img src=x onerror=alert(1)>\n- [away](https://example.com)';
    const p = await open(t, { made: { ai: { ...AI, says, slow: 20 } } });
    await p.tap("text=Ask, or say what to do");
    await p.waitForFunction(() => document.activeElement.id === "astxt");
    await p.keyboard.type("What is first today?");
    await p.keyboard.press("Enter");
    await p.waitForSelector("[aria-busy]");
    await p.waitForSelector('[data-go="TaskEdit:1"]');
    await p.waitForFunction(() => window.pm.S.as.talk.running === null);
    await p.waitForSelector("text=away");
    const text = await p.innerText("#base");
    assert.match(text, /What is first today\?[\s\S]*First Send the contract back by 14 Jan/);
    assert.match(text, /<img src=x/);
    assert.equal(await p.locator("#base img, #base a").count(), 0);
    await p.tap('[data-go="TaskEdit:1"]');
    assert.equal(await p.S(() => window.pm.S.scr), "TaskEdit");
    await p.press("back");
    await p.press("!asfresh");
    assert.equal((await p.asked("put_focus_answer_away")).length, 1);

    // Stopped on the way, the line is there to be changed.
    await p.fill("#astxt", "And then?");
    await p.press("!assend");
    await p.waitForSelector("[aria-busy]");
    await p.tap('[aria-label="Stop"]');
    await p.waitForSelector("text=Stopped.");
    assert.equal(await p.inputValue("#astxt"), "And then?");

    // A question about PM itself leads to the place.
    await p.S(() => (window.route = (text) => ({ kind: "about_pm", text, idea: false })));
    await p.fill("#astxt", "Where is the lock?");
    await p.press("!assend");
    await p.tap('[data-go="Security"]');
    assert.equal(await p.S(() => window.pm.S.scr), "Security");
  });

  it("looks on the web only when it is told to, with exactly the line", async (t) => {
    const p = await open(t, { made: { ai: AI } });
    await p.S(() => {
      window.android.open = ({ url }) => void (window.opened = url);
      window.route = (text) => ({ kind: "choose", text, world: text, web: "line" });
    });
    await p.press("Talk");
    await p.fill("#astxt", "Tides in Porto");
    await p.press("!assend");
    await p.waitForSelector("text=Where should PM look?");
    assert.equal(await p.S(() => window.opened), undefined);
    await p.tap("text=Search the web");
    await p.waitForFunction(() => window.opened);
    assert.equal(await p.S(() => window.opened), "https://duckduckgo.com/?q=Tides%20in%20Porto");
    assert.deepEqual(await p.asked("ask_in_focus"), []);
  });

  it("changes a task after a yes, and takes it back", async (t) => {
    const p = await open(t, { made: { ai: AI } });
    await p.S(() => {
      const day = (n) => {
        const x = new Date();
        x.setDate(x.getDate() + n);
        return x.toLocaleDateString("sv");
      };
      window.route = (text) => ({ kind: "change", text, flag: null });
      window.change = (_, draft) =>
        draft
          ? {
              result: "proposed",
              proposed: {
                entries: [
                  window.entry(7, { kind: "edit_task", id: 1 }, "Send the contract back", [
                    { name: "do_start", from: day(0), to: day(1) },
                  ]),
                ],
                dropped: 0,
                offer: true,
              },
            }
          : {
              result: "which",
              options: [
                { label: "Send the contract back", draft: { a: 1 } },
                { label: "Buy brass cleats", draft: { a: 2 } },
              ],
            };
      window.since = true;
    });
    await p.press("Talk");
    await p.fill("#astxt", "Move it to tomorrow");
    await p.press("!assend");
    await p.tap("text=Send the contract back");
    await p.waitForSelector("text=Do on: today, now tomorrow");
    assert.deepEqual((await p.asked("pick_focus_change"))[0].draft, { a: 1 });
    await p.tap('[data-go="!aschange:yes"]');
    // Somebody changed it meanwhile.
    await p.waitForSelector("text=It has changed since");
    await p.tap("text=Do it anyway");
    await p.waitForSelector("text=Don’t ask again");
    assert.deepEqual(
      (await p.asked("decide_assistant_changes")).map((x) => x.anyway),
      [false, true],
    );
    await p.tap("text=Don’t ask again");
    await p.waitForFunction(() => window.pm.S.as.sw.small === "at_once");
    await p.press("Changed");
    await p.waitForSelector("text=Moved Send the contract back");
    await p.tap("text=Undo");
    await p.waitForFunction(() => window.pm.S.as.log.entries[0].state === "undone");
    assert.deepEqual(await p.asked("undo_assistant_changes"), [{ ids: [7], anyway: false }]);
  });

  it("moves an event after a yes, and opens a new one to look at", async (t) => {
    const p = await open(t, { made: { ai: AI } });
    await p.S(() => {
      const id = window.pm.find("Drawings with Priya");
      window.route = (text) => ({ kind: "change", text, flag: null });
      const at = { day: null, start: "17:00", end: null, zone: null, zone_unread: false };
      window.change = (text) =>
        text === "add"
          ? { result: "new_event", title: "Dentist", at: { ...at, end: "17:30" } }
          : {
              result: "move_event",
              events: [{ id, start: new Date().toISOString(), all_day: false }],
              at,
            };
    });
    await p.press("Talk");
    await p.fill("#astxt", "move");
    await p.press("!assend");
    await p.waitForSelector("text=Move Drawings with Priya from");
    assert.deepEqual(await p.asked("reschedule_calendar_event"), []);
    await p.tap("text=Move it");
    await p.waitForFunction(() =>
      window.asked.some(
        ([n]) => n === "preview_calendar_change" || n === "reschedule_calendar_event",
      ),
    );
    await p.S(() => window.pm.S.sheet && window.pm.press("back"));
    await p.press("Talk");
    await p.fill("#astxt", "add");
    await p.press("!assend");
    await p.tap("text=Open it");
    await p.waitForFunction(() => window.pm.S.scr === "NewEvent");
    assert.equal(await p.inputValue("#evtxt"), "Dentist");
    assert.match(await p.innerText("#base"), /17:00\n17:30/);
  });

  it("writes a mail as it is told, and the words before it can come back", async (t) => {
    const p = await open(t, { made: { ai: AI } });
    await p.S(() => {
      window.route = (text) => ({ kind: "mail", text });
      window.letter = {
        about: null,
        to: [],
        pick: [
          { name: "Priya Nair", address: "priya@nair.example" },
          { name: "Priya Shah", address: "shah@example.com" },
        ],
      };
    });
    await p.press("Talk");
    await p.fill("#astxt", "Write to Priya that Thursday works");
    await p.press("!assend");
    await p.tap("text=Priya Nair, priya@nair.example");
    await p.waitForSelector("text=Allow it for this account");
    assert.deepEqual(await p.asked("help_write_mail"), []);
    await p.tap("text=Allow it for this account");
    await p.waitForFunction(() => /Thursday works/.test(window.pm.S.draft.text));
    assert.equal(await p.S(() => window.pm.S.draft.to[0].address), "priya@nair.example");
    await p.waitForSelector("text=Written. Read it before you send it");
    await p.tap("#toast >> text=Undo");
    await p.waitForFunction(() => window.pm.S.draft.text === "");
    assert.deepEqual(await p.asked("send_mail_draft"), []);
  });

  it("plans the day, and asks by voice", async (t) => {
    const p = await open(t, { made: { ai: AI } });
    await p.press("Plan");
    await p.tap("text=Plan my day");
    await p.waitForSelector("text=Call the harbour");
    assert.match(await p.innerText("#base"), /Your plan[\s\S]*due on tomorrow[\s\S]*Clash/);
    await p.tap('[aria-label="Ask by speaking"]');
    await p.waitForFunction(() => window.voice);
    await p.S(() => window.voice("piece", "what is first today"));
    await p.press("!spoken:yes");
    await p.waitForFunction(() => window.pm.S.scr === "Talk" && window.pm.S.as.talk.exchanges[0]);
    assert.match((await p.asked("ask_in_focus"))[0].text, /what is first today/i);
  });

  // Every screen and sheet, in every look, on small and wide screens: nothing breaks, nothing sticks out.
  const sizes = {
    pixel: PIXEL,
    small: { width: 360, height: 600 },
    wide: { width: 750, height: 820 },
  };
  const looks = ["daybook", "front", "strip", "sky", "plain", "poster", "margin"];
  for (const [name, size] of Object.entries(sizes))
    for (const mode of ["Light", "Dark"])
      it(`draws everything, ${name}, ${mode}`, async (t) => {
        const notes = [
          { id: "a1", k: "text", txt: "One thought", c: "sage" },
          {
            id: "b2",
            k: "list",
            h: "Boat",
            items: [
              ["Rope", 0],
              ["Paint", 1],
            ],
            c: "amber",
          },
        ];
        const one = {
          link: "aa",
          stage: "linked",
          name: "Study",
          phase: "looking",
          why: "other_away",
        };
        const made = {
          link: { links: [{ ...one, met_at: "2030-02-03T10:00:00Z" }] },
          camera: "no",
          rules: [RULE],
          ai: AI,
        };
        const p = await open(t, { ui: { mode }, size, notes, made, calm: true });
        const wrong = await p.evaluate(async (all) => {
          const { S, M, V, press } = window.pm;
          const id = window.pm.find("Drawings with Priya");
          // With a password, so that there is one to change.
          const { status } = window.android;
          window.android.status = () => ({ ...status(), code: "password" });
          S.phone.code = "password";
          const args = {
            Read: "1",
            Code: "pattern",
            Note: "a1",
            Event: id,
            Task: "",
            AccountMore: "sam.hart@gmail.com",
            AccountGone: "sam.hart@gmail.com",
            MailMore: "1",
            MoveTo: "1",
            Pictures: "4",
            Remind: id,
            NoteRemind: "",
            SortTo: "a1",
            People: "to",
            Sending: S.accounts[0],
            Dates: "",
            LinkGone: "aa",
            HealthOf: "sleep",
            Person: "1",
            PersonEdit: "1",
            Which: "ring",
            Project: "Harbour%20room",
            ProjectMore: "Harbour%20room",
            Stone: "1",
            TaskEdit: "1",
            Rule: "1",
            AiKey: "gemini",
            AiMine: "",
          };
          const skip = [
            "Speak",
            "Unlock",
            "Ask",
            "Signing",
            "Sending",
            "CheckSend",
            "DraftMore",
            "From",
            "People",
            "Quick",
            "EvCal",
            "Share",
            "Write",
            "NewEvent",
            "Help",
          ];
          // With a plan, an answer and a change that waits.
          await window.pm.DO.plan();
          await window.__TAURI__.core.invoke("ask_in_focus", { text: "What is first today?" });
          // With somebody read, as a person's screen is when it is used.
          press("Person:1");
          while (!S.person) await new Promise((r) => setTimeout(r, 10));
          press("!chatson");
          // With an inbox to tidy.
          press("Tidy");
          press("!tidyage:0");
          while (!S.tidy.look?.piles.length) await new Promise((r) => setTimeout(r, 10));
          args.Pile = args.PileTo = encodeURIComponent(S.tidy.look.piles[0].who);
          // With something on the Health screen.
          press("!healthon");
          const out = [];
          const wait = () => new Promise((r) => setTimeout(r));
          for (const look of all) {
            S.look = look;
            for (const name of [...Object.keys(V), ...Object.keys(M)]) {
              if (skip.includes(name)) continue;
              S.sheet = null;
              if (name === "NoteRemind" || name === "NoteMore" || name === "Folders")
                press("Note:a1");
              if (name === "EventMore") press(`Event:${id}`);
              press(args[name] ? `${name}:${args[name]}` : name);
              await wait();
              const where = document.querySelector(S.sheet ? "#over" : "#base");
              if (!where.textContent.trim() && name !== "Hello")
                out.push(`${look} ${name} is empty`);
              for (const b of where.querySelectorAll("button:not(.scrim),h1,input,textarea")) {
                const r = b.getBoundingClientRect();
                if (!r.width || b.closest(".cal,[aria-hidden],[style*='overflow-x: auto'],.scrim"))
                  continue;
                if (r.left < -1 || r.right > innerWidth + 1)
                  out.push(`${look} ${name} sticks out: ${b.textContent.slice(0, 30)}`);
              }
              const text = where.innerText;
              if (/undefined|NaN|\[object|\bnull\b/.test(text))
                out.push(
                  `${look} ${name} says ${/.{0,20}(undefined|NaN|\[object|null).{0,20}/.exec(text)[0]}`,
                );
              S.stack = [];
            }
          }
          return out;
        }, looks);
        assert.deepEqual(wrong, []);
      });
});
