// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An engine that is made up, so that the page runs in any browser: `window.__TAURI__` with the answers of
// PM's own commands, in the shapes of src/lib/types.ts. Every person, mail and event in it is invented.
// `window.asked` keeps what the page asked for. `window.tell(event, payload)` speaks as the engine does.
(() => {
  const start = window.madeUp ?? {};
  const kept = new Map(Object.entries(start.kept ?? {}));
  const board = new Map((start.cards ?? []).map((x) => [x.id, x]));
  const heard = new Map();
  const link = {
    name: "Pixel",
    relay: false,
    shares_voice: false,
    voice_offered: null,
    ended: null,
    joined: [],
    links: [],
    ...start.link,
  };
  const linkChanged = (x) => {
    Object.assign(link, x);
    setTimeout(() => window.tell("linked-changed"));
  };
  const asked = (window.asked = []);
  const later = (ms) => new Promise((r) => setTimeout(r, ms));
  const party = (name, address) => ({ name, address });
  const today = new Date();
  const at = (day, h, m = 0) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + day, h, m).toISOString();
  const date = (day) => {
    const d = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + day));
    return d.toISOString().slice(0, 10);
  };

  // --- accounts -----------------------------------------------------------------------------------
  const live = { reading: false, more: false, offline: false, error: null };
  let folder = 0;
  const box = (address, own) => ({
    source_id: `gmail:${address}`,
    provider: "gmail",
    owner: address,
    address,
    folders: [
      ["INBOX", "inbox"],
      ["Sent", "sent"],
      ["All mail", "all"],
      ["Drafts", "drafts"],
      ["Spam", "junk"],
      ["Bin", "trash"],
      ...own.map((n) => [n, "other"]),
    ].map(([name, role]) => ({ id: ++folder, name, role, unread: 0 })),
    last_synced_at: at(0, 1),
    needs_reconnect: false,
    can_file: true,
    can_mark: true,
    can_send: true,
    can_rule: false,
    assistant: false,
    live,
  });
  const boxes = start.empty
    ? []
    : [
        box("sam.hart@gmail.com", ["Family", "Orders", "Travel", "House/Boat yard"]),
        box("sam@harbourhouse.example", ["Clients", "Clients/Nair", "Contracts", "Invoices"]),
      ];
  const accounts = boxes.map((b) => ({
    id: `gcal:${b.address}`,
    provider: "google",
    email: b.address,
    label: b.address,
    state: "ok",
    last_synced_at: at(0, 1),
  }));
  const calendar = (i, id, name, color, primary, role = "owner") => ({
    id: `${accounts[i].id}:${id}`,
    source_id: accounts[i].id,
    provider: "google",
    remote_id: id,
    name,
    color,
    selected: true,
    is_primary: primary,
    quiet: false,
    kind: null,
    access_role: role,
    time_zone: "Europe/London",
    default_reminders: i ? [{ method: "popup", minutes: 15 }] : [],
    conference_types: ["hangoutsMeet"],
    data_owner: null,
  });
  const calendars = start.empty
    ? []
    : [
        calendar(0, "sam.hart@gmail.com", "Sam", "#4a7bd0", true),
        calendar(0, "family", "Family", "#2f9468", false),
        calendar(1, "sam@harbourhouse.example", "Harbour House", "#c2703d", true),
        calendar(1, "holidays", "Bank holidays", "#8a63d2", false, "reader"),
      ];

  // --- the calendar ---------------------------------------------------------------------------------
  const events = new Map();
  let eventNo = 0;
  function event(c, day, from, to, summary, more = {}) {
    const all = from === null;
    const id = `${calendars[c].id}:e${++eventNo}`;
    const time = (h) => at(day + Math.floor(h / 24), Math.floor(h % 24), Math.round((h % 1) * 60));
    events.set(id, {
      id,
      calendar_id: calendars[c].id,
      summary,
      description: null,
      location: null,
      start: all ? date(day) : time(from),
      end: all ? date(day + to) : time(to),
      all_day: all,
      html_link: null,
      uid: `u${eventNo}@example.com`,
      attendees: [],
      conference_url: null,
      recurring: false,
      status: "confirmed",
      event_type: "default",
      organizer_self: true,
      edit_block: c === 3 ? "calendar_read_only" : null,
      can_delete: c !== 3,
      can_respond: false,
      can_retime: c !== 3,
      ...more,
    });
    return id;
  }
  const guest = (name, response, more = {}) => ({
    name,
    email: `${name.toLowerCase().replace(/ /g, ".")}@example.com`,
    response,
    optional: false,
    organizer: false,
    self: false,
    ...more,
  });
  const me = (response) => guest("Sam Hart", response, { self: true });
  if (!start.empty) {
    for (let d = -21; d < 60; d++) {
      const wd = new Date(today.getFullYear(), today.getMonth(), today.getDate() + d).getDay();
      if (wd > 0 && wd < 6) event(2, d, 9, 9.5, "Standup", { recurring: true });
      if (wd === 2) event(0, d, 18, 19.5, "Swimming", { location: "Harbour Baths" });
      if (wd === 4) event(1, d, 19, 22, "Dinner at Ann’s");
    }
    event(2, 0, 11, 12, "Drawings with Priya", {
      location: "Pier 4, Harbour Street",
      attendees: [guest("Priya Nair", "accepted", { organizer: true }), me("accepted")],
    });
    event(2, 0, 11.5, 12.5, "Call with Tom", {
      conference_url: "https://meet.google.com/abc-defg-hij",
      attendees: [guest("Tom Reyes", "accepted", { organizer: true }), me("needsAction")],
      can_respond: true,
      organizer_self: false,
    });
    event(0, 0, 23, 25, "Night train");
    event(0, 1, 13, 13.25, "Pick up the parcel", { alarms: [10, 60] });
    event(1, 1, null, 3, "Mira visits");
    event(3, 2, null, 1, "Bank holiday");
    event(2, 2, 10, 16, "Workshop <b>&amp;</b> lunch");
    event(2, 40, 10, 11, "Second round of drawings");
  }

  // --- the mail ------------------------------------------------------------------------------------------
  const mails = new Map();
  const people = [
    party("Tom Reyes", "tom@reyes.example"),
    party("Priya Nair", "priya@nair.example"),
    party("The Sail Shop", "orders@sail.example"),
    party("Ann Reed", "ann@example.com"),
    party("Mira Holm", "mira@example.com"),
    party("Harbour Library", "library@example.org"),
  ];
  const subjects = [
    ["Contract for the harbour room", "The signed copy is attached, and the big table can stay."],
    ["Second round of drawings", "Here are the three views you asked for."],
    ["Your order is on its way", "It should arrive on Thursday."],
    ["Porto in March?", "I looked at trains, and there is one."],
    ["Photos from the boat", "They came out better than I thought."],
    ["Two books are due", "You can renew them once more."],
  ];
  if (!start.empty)
    for (let i = 0; i < 90; i++) {
      const b = boxes[i % 3 === 1 ? 1 : 0];
      const n = i % 6;
      mails.set(i + 1, {
        box: b,
        folder: b.folders[0].id,
        to: [party("Sam Hart", b.address)],
        cc: n === 1 ? [people[0]] : [],
        files: n === 0 ? [{ name: "Contract.pdf", size: 184000 }] : [],
        text: `Hello Sam,\n\n${subjects[n][1]}\n\nAll the best,\n${people[n].name}`,
        guess: n < 3 ? b.folders[6 + (n % 2)].id : null,
        row: {
          id: i + 1,
          source_id: b.source_id,
          folder: "INBOX",
          labels: [],
          tags: [],
          from: people[n],
          to: [],
          subject: i > 5 ? `${subjects[n][0]} (${Math.floor(i / 6)})` : subjects[n][0],
          snippet: subjects[n][1],
          received_at: new Date(Date.now() - i * 4.4e6 - 6e5).toISOString(),
          unread: i < 7,
          flagged: i === 3,
          answered: false,
          files: n === 0 ? 1 : 0,
        },
      });
    }
  const waiting = new Set(start.empty ? [] : [4, 1]);
  const sorted = () =>
    [...mails.values()].sort((a, b) => (a.row.received_at < b.row.received_at ? 1 : -1));
  function listed({ scope, words, after }) {
    const role = (r) => (m) => m.box.folders.find((f) => f.id === m.folder).role === r;
    const pick = {
      inboxes: role("inbox"),
      everything: () => true,
      flagged: (m) => m.row.flagged,
      waiting: (m) => scope.list === "you" && waiting.has(m.row.id),
      newsletters: (m) => m.row.from.name === "The Sail Shop",
      role: scope.role === "all" ? () => true : role(scope.role),
      folder: (m) => m.folder === scope.id,
    }[scope.kind];
    if (!pick) throw `no such scope: ${scope.kind}`;
    const q = (words ?? "").toLowerCase();
    let rows = sorted()
      .filter(pick)
      .map((m) => m.row)
      .filter((r) => !q || `${r.from.name} ${r.subject} ${r.snippet}`.toLowerCase().includes(q));
    if (after) rows = rows.slice(rows.findIndex((r) => r.id === after.id) + 1);
    const page = rows.slice(0, 60);
    const last = page.at(-1);
    return {
      rows: page,
      next: rows.length > 60 ? { received_at: last.received_at, id: last.id } : null,
    };
  }
  const drafts = new Map();
  let draftNo = 0;
  let pressNo = 0;
  const presses = new Map();
  // Tidying up, and the rules.
  const aside = new Set();
  const moves = [];
  const tidied = new Map();
  const rules = structuredClone(start.rules ?? []);
  const tasks = start.empty
    ? []
    : [
        ["Send the contract back", 0, "Harbour room"],
        ["Book the train to Porto", 3, "Porto"],
        ["Buy brass cleats", null, null],
      ].map(([title, day, project], i) => ({
        id: i + 1,
        title,
        why: null,
        project_name: project,
        milestone_id: null,
        event_uid: null,
        deadline_kind: "soft",
        deadline_from: "date",
        lane: "foreground",
        stack_id: null,
        status: "todo",
        parked: false,
        project_archived: false,
        effective_deadline: day === null ? null : date(day),
        deadline: day === null ? null : date(day),
        do_start: null,
        do_end: null,
      }));

  // --- projects -------------------------------------------------------------------------------------
  let stoneNo = 0;
  const stone = (project_name, label, day, state, status = null, linked = false) => ({
    id: ++stoneNo,
    project_name,
    label,
    due_date: day === null ? null : date(day),
    event_uid: linked ? "uid-1" : null,
    calendar_linked: linked,
    event_missing: false,
    state,
    status,
  });
  const projects = start.empty
    ? []
    : [
        {
          name: "Harbour room",
          status: "due_soon",
          importance: "high",
          milestones: [
            stone("Harbour room", "Sign the contract", 2, null, "in_progress"),
            stone("Harbour room", "Paint the walls", 20, null),
            stone("Harbour room", "Measure it", -9, "met", "done"),
          ],
        },
        {
          name: "Porto",
          status: "on_track",
          milestones: [stone("Porto", "deadline", 41, null, null, true)],
        },
        { name: "New sails: 2027", status: "blocked", blocked_by: "Harbour room", milestones: [] },
        { name: "Boat shed", status: "take_a_look", milestones: [], archived: true },
      ].map((x) => ({
        size: null,
        importance: null,
        auto_importance: "medium",
        blocked_by: null,
        calendar_event: null,
        standing_still: null,
        last_activity: null,
        archived: false,
        ...x,
      }));
  const projectNamed = (name) => projects.find((x) => x.name === name);
  const stoneAt = (id) => projects.flatMap((x) => x.milestones).find((m) => m.id === id);

  // --- contacts -------------------------------------------------------------------------------------
  const book = new Map();
  let detailNo = 0;
  let saves = 0;
  const put = (id, draft, sources) => {
    const name = [draft.given_name, draft.family_name].filter(Boolean).join(" ");
    const was = book.get(id);
    const typed = draft.display_name && was && draft.display_name !== was.follows;
    book.set(id, {
      id,
      uid: `uid-${id}`,
      trashed_at: null,
      labels: [],
      projects: [],
      last_met: null,
      timeline: { entries: [], next: null },
      ...draft,
      follows: name,
      display_name: typed ? draft.display_name : name || draft.details[0]?.value || "",
      sources,
      updated_at: `2027-01-01T00:00:${`${saves++}`.padStart(2, "0")}Z`,
      details: draft.details.map((x, position) => ({
        label: "",
        parts: null,
        from_date: null,
        to_date: null,
        is_current: false,
        ...x,
        linked: x.linked ? { id: x.linked, in_trash: false } : null,
        id: x.id ?? ++detailNo,
        position,
      })),
    });
  };
  const contact = (given_name, family_name, details, more = {}) =>
    put(
      book.size + 1,
      {
        display_name: "",
        given_name,
        family_name,
        middle_name: "",
        name_prefix: "",
        name_suffix: "",
        birthday: null,
        leap_day: null,
        met_where: "",
        met_on: null,
        notes: "",
        starred: false,
        ...more,
        details: details.map(([kind, label, value, parts = null]) => ({
          kind,
          label,
          value,
          parts,
        })),
      },
      [{ provider: "google", state: "linked" }],
    );
  if (!start.empty) {
    contact(
      "Priya",
      "Nair",
      [
        ["phone", "mobile", "+44 7700 900123"],
        ["phone", "work", "020 7946 0101"],
        ["email", "work", "priya@example.com"],
        ["address", "home", "12 Example Lane\nBristol\nBS1 4XX"],
        ["work", "", "Harbour House", { title: "Illustrator" }],
        ["web", "website", "https://www.example.com/priya"],
        ["relation", "partner", "Tom Becker"],
      ],
      { birthday: "1988-03-04", starred: true, notes: "Likes the early train.\nAllergic to nuts." },
    );
    contact("Tom", "Becker", [["phone", "mobile", "+49 1555 0112233"]], { birthday: "--12-24" });
    contact("Élodie", "Marchand", [["email", "home", "elodie@example.org"]]);
    contact("", "", [
      ["work", "", "Bay Dental"],
      ["phone", "work", "0117 496 0000"],
    ]);
    for (const name of "Ada Ben Cleo Dev Ewan Femi Gwen Hugo Isla Jonas Kim Lena Milo Nora Omar".split(
      " ",
    ))
      contact(name, "Example", [["phone", "mobile", `07700 9004${10 + book.size}`]]);
  }

  let client = !start.empty;
  let health = null;
  const madeHealth = () => {
    const today = Math.floor(Date.now() / 6e4 / 1440 - new Date().getTimezoneOffset() / 1440);
    const iso = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
    const at = (n, h) => n * 86400 + h * 3600;
    const one = (n, h, hours, what) => ({
      day: iso(n),
      start: at(n, h),
      end: at(n, h + hours),
      offset: 0,
      from: ["health_connect"],
      ...what,
    });
    return {
      held: { kind: "health_connect", read_at: at(today, 0), sleeps: 412, workouts: 96, days: 731 },
      // Four hundred days that differ a little, the last four weeks with more steps and a calmer heart.
      days: Array.from({ length: 400 }, (_, i) => {
        const back = 399 - i;
        const late = back < 28;
        const wave = (by, k) => Math.round(by * Math.sin(i * k) + by * 0.5 * Math.sin(i * k * 2.7));
        const steps = back ? 7600 + (late ? 1700 : 0) + wave(1500, 1.3) : 3120;
        return {
          day: iso(today - back),
          figures: {
            steps,
            distance: Math.round(steps * 0.74),
            energy: 1900 + Math.round(steps / 25),
            ...(back % 7 === 2 ? { weight: 71.4 + wave(4, 0.9) / 10 } : {}),
            resting_heart_rate: back ? 57 - (late ? 2 : 0) + wave(1, 2.1) : 61,
            heart_rate_variability: 62 + wave(6, 1.7),
            breathing_rate: 14.2 + wave(4, 2.3) / 10,
            blood_oxygen: 96.5 + wave(1, 1.1) / 2,
          },
        };
      }),
      sessions: [
        one(today, -0.5, 7.25, {
          kind: "sleep",
          asleep: 375,
          awake: 60,
          deep: 60,
          light: 235,
          rem: 80,
          nap: false,
        }),
        one(today - 1, 14, 0.5, { kind: "sleep", nap: true }),
        one(today - 1, 17.5, 0.75, { kind: "workout", activity: "running", distance: 7200 }),
        one(today - 3, 8, 1.2, { kind: "workout", activity: "biking", title: "Round the lake" }),
        ...Array.from({ length: 399 }, (_, i) =>
          one(today - 1 - i, -0.2 + 0.5 * Math.sin(i * 1.9), 7.9 + 0.4 * Math.sin(i * 1.1), {
            kind: "sleep",
            asleep: 436 + Math.round(20 * Math.sin(i * 1.4)),
            awake: 30,
            deep: 80 + Math.round(9 * Math.sin(i)),
            light: 256,
            rem: 100,
            nap: false,
          }),
        ),
      ],
    };
  };

  // --- PM's assistant -----------------------------------------------------------------------------------
  const ai = {
    sw: { on: !!start.ai, contacts: false, small: start.ai?.small ?? "not_said" },
    health: { on: false, companies: [] },
    keys: new Set(start.ai?.key ?? []),
    row: start.ai?.key ? [start.ai.key[0], start.ai.model ?? "claude-made-up"] : null,
    limits: {},
    talk: [...(start.ai?.talk ?? [])],
    log: [...(start.ai?.log ?? [])],
    plan: start.ai?.plan ?? null,
    hour: 7,
  };
  const COMPANY = { openai: "OpenAI", gemini: "Google Gemini", anthropic: "Anthropic" };
  const models = (id) =>
    ["made-up", "made-up-small"].map((x, i) => ({
      id: `${id === "anthropic" ? "claude" : id}-${x}`,
      name: `${COMPANY[id]} ${i ? "Small" : "Large"}`,
      price_in: i ? 1 : 5,
      price_out: i ? 4 : 25,
    }));
  const limitOf = (id) => ({
    limit_usd: ai.limits[id] ?? null,
    spent_today_usd: 0.12,
    unpriced_today: 0,
    reached: false,
  });
  const routes = () => {
    const first = (provider, model) => ({
      key: `${provider}:${model}`,
      kind: "cloud",
      provider,
      model,
      name: model,
      effort: null,
      effort_options: [],
      status: { kind: "ready" },
    });
    const background = { entries: [first("openrouter", "maker/model-one")], derived: true };
    return {
      chat: background,
      background,
      assistant: ai.list ?? (ai.row ? { entries: [first(...ai.row)] } : background),
      assistant_own: !!(ai.list ?? ai.row),
      first,
    };
  };
  const entry = (id, change, about, fields, more = {}) => ({
    id,
    batch: 1,
    origin: { from: "focus", conversation: null, message: null },
    said: "",
    small: true,
    state: "proposed",
    change,
    about,
    project: null,
    fields,
    becomes: null,
    reason: "",
    based_on: [],
    since: [],
    at: new Date().toISOString(),
    undone_at: null,
    ...more,
  });
  window.entry = entry;
  let stopped = false;
  const exchange = (question, answer, more = {}) => {
    const x = {
      id: 1 + ai.talk.length,
      asked_at: new Date().toISOString(),
      question,
      answer,
      model: "claude-made-up",
      local: false,
      open: true,
      about_pm: false,
      web: null,
      health: false,
      ...more,
    };
    ai.talk.unshift(x);
    return x;
  };
  const answered = (id, state) => {
    const x = ai.log.find((y) => y.id === id);
    x.state = state;
    if (x.change.kind === "edit_task") {
      const t = tasks.find((y) => y.id === x.change.id);
      const day = x.fields.find((f) => f.name === "do_start");
      if (t && day) t.do_start = t.do_end = state === "undone" ? day.from : day.to;
    }
    setTimeout(() => {
      window.tell("assistant://changed");
      window.tell("tasks://changed");
    });
    return { id, result: "done" };
  };

  const engine = {
    phone_kept: () => [...kept],
    assistant_state: () => ai.sw,
    set_assistant_on: ({ enabled }) => Object.assign(ai.sw, { on: enabled }),
    set_assistant_contacts: ({ enabled }) => Object.assign(ai.sw, { contacts: enabled }),
    set_assistant_small: ({ atOnce }) =>
      Object.assign(ai.sw, { small: atOnce ? "at_once" : "ask" }),
    assistant_health: () => ai.health,
    set_assistant_health: ({ enabled }) => Object.assign(ai.health, { on: enabled }),
    set_assistant_health_company({ company, enabled }) {
      if (enabled && !ai.health.on) throw "Allow health first.";
      const rest = ai.health.companies.filter((x) => x !== company);
      return Object.assign(ai.health, { companies: enabled ? [...rest, company] : rest });
    },
    direct_providers_state: () => ({
      providers: Object.keys(COMPANY).map((id) => ({
        provider: id,
        name: COMPANY[id],
        opted_in: ai.keys.has(id),
        key: ai.keys.has(id) ? "present" : "absent",
        key_check: null,
        shares_data: false,
        tier: id === "gemini" ? "paid" : null,
        blocked: null,
        limit: limitOf(id),
        roles: { background: { uses_this_provider: false, model: models(id)[0].id } },
        models: models(id),
      })),
      roles: {},
    }),
    has_openrouter_background_key: () => ai.keys.has("openrouter"),
    set_openrouter_background_key: () => void ai.keys.add("openrouter"),
    phone_forget_openrouter: () => void ai.keys.delete("openrouter"),
    openrouter_limit_state: () => limitOf("openrouter"),
    set_daily_limit: ({ provider, usd }) => void (ai.limits[provider] = usd),
    set_direct_opt_in: () => [],
    /** A key with "free" in it is a free one, and one with "wrong" in it isn't right. */
    save_direct_key({ provider, key }) {
      const ok = !key.includes("wrong");
      if (ok) ai.keys.add(provider);
      return {
        outcome: ok ? "ok" : "rejected",
        saved: ok,
        listed: [],
        listed_total: 2,
        note: null,
        tier: provider === "gemini" ? (key.includes("free") ? "free" : "paid") : null,
        refusal: null,
      };
    },
    clear_direct_key: ({ provider }) => {
      ai.keys.delete(provider);
      return [];
    },
    route_status() {
      const { first: _, ...all } = routes();
      return all;
    },
    route_assistant_own() {
      ai.list ??= structuredClone(routes().assistant);
      return engine.route_status();
    },
    promote_entry({ provider, model }) {
      const row = routes().first(provider, model);
      ai.list.entries = [row, ...ai.list.entries.filter((x) => x.key !== row.key)];
      return { route: ai.list, materialised: false, unused_saved: 0 };
    },
    route_remove({ index, key }) {
      if (ai.list.entries[index].key !== key || ai.list.entries.length < 2) throw "Not that one.";
      ai.list.entries.splice(index, 1);
      return { route: ai.list, materialised: false, unused_saved: 0 };
    },
    list_models: () =>
      ["one", "two", "three"].map((x, i) => ({
        id: `maker/model-${x}`,
        name: `Maker: Model ${x}`,
        description: "",
        context_length: 200000,
        prompt_price: 0.000001 * (i + 1),
        completion_price: 0.000004 * (i + 1),
        input_modalities: ["text"],
      })),
    focus_talk: () => ({ exchanges: ai.talk, running: ai.running ?? null, lookups: [] }),
    route_focus_input: ({ text }) => window.route?.(text) ?? { kind: "ask", text },
    async ask_in_focus({ text, onWords }) {
      const say = start.ai?.says ?? 'Start with [Call the harbour](#pm-open/task/1 "Open").';
      ai.running = text;
      stopped = false;
      for (const word of say.split(/(?<= )/)) {
        if (stopped) break;
        onWords?.onmessage(word);
        await later(start.ai?.slow ?? 2);
      }
      ai.running = null;
      const x = stopped ? null : exchange(text, say);
      window.tell("assistant://talk");
      return x;
    },
    ask_about_pm({ text, guide }) {
      const p = guide.parts.find((x) => x.name === "Security");
      return exchange(text, `It is under [${p.name}](#pm-open/place/phone/${p.place}).`, {
        about_pm: true,
      });
    },
    stop_focus_answer: () => void (stopped = true),
    put_focus_answer_away() {
      for (const x of ai.talk) x.open = false;
      return engine.focus_talk();
    },
    clear_focus_talk() {
      ai.talk.length = 0;
      return engine.focus_talk();
    },
    change_from_focus({ text }) {
      const r = window.change(text);
      if (r.result === "proposed") ai.log.unshift(...r.proposed.entries);
      return r;
    },
    pick_focus_change({ text, draft }) {
      const r = window.change(text, draft);
      if (r.result === "proposed") ai.log.unshift(...r.proposed.entries);
      return r;
    },
    decide_assistant_changes: ({ ids, yes, anyway }) =>
      ids.map((id) =>
        window.since && !anyway
          ? { id, result: "changed", since: [] }
          : answered(id, yes ? "applied" : "rejected"),
      ),
    undo_assistant_changes: ({ ids }) => ids.map((id) => answered(id, "undone")),
    assistant_waiting: () => ai.log.filter((x) => x.state === "proposed"),
    assistant_log: () => ({
      entries: ai.log,
      standing: ai.log.filter((x) => x.state === "applied").length,
    }),
    assistant_plan: () => ({
      hour: ai.hour,
      limit_usd: 2,
      mail: false,
      spent_usd: 0.3,
      estimate: { usd: 0.02 },
      plan: ai.plan,
      error: null,
    }),
    set_assistant_plan({ hour }) {
      ai.hour = hour;
      return engine.assistant_plan();
    },
    async plan_the_day() {
      await later(30);
      const point = (key, text, why, more) => ({
        key,
        text,
        why,
        finding: null,
        check: false,
        about: [],
        over: false,
        ...more,
      });
      ai.plan = {
        day: date(0),
        current: true,
        made_at: new Date().toISOString(),
        focus: [
          point("a", "Call the harbour", `The room is due on ${date(1)}.`, {
            about: [{ href: "#pm-open/task/1", label: "Call the harbour", over: false }],
          }),
        ],
        findings: [point("b", "Two meetings at the same time", "", { finding: "clash" })],
        questions: [],
      };
      return engine.assistant_plan();
    },
    add_preference: () => 1,
    mail_for_words: () => window.letter ?? { about: null, to: [], pick: [] },
    let_assistant_read_mail: ({ sourceId, reads }) =>
      void (boxes.find((b) => b.source_id === sourceId).assistant = reads),
    help_write_mail: ({ words }) => ({
      text: `Hello,\n\n${words}\n\nSam`,
      subject: "About the room",
      told: [],
      unsaid: [],
      missing: "",
    }),
    stop_mail_writing: () => null,
    phone_health_read: () => {
      health = madeHealth();
      return true;
    },
    phone_health: () => health ?? { held: null, days: [], sessions: [] },
    phone_health_forget: () => void (health = null),
    phone_keep: ({ key, value }) => void (value === null ? kept.delete(key) : kept.set(key, value)),
    phone_board: () => [...board.values()].map((x) => structuredClone(x)),
    phone_card: ({ id, card, own, take }) => {
      const x = board.get(id) ?? { id, in: null, card: {}, at: null, own: null };
      for (const [k, v] of Object.entries(card ?? {}))
        if (k === "in") x.in = v;
        else if (v === null) delete x.card[k];
        else x.card[k] = v;
      if (card) x.at = new Date().toISOString();
      if (own) x.own = own;
      board.set(id, x);
      // Judged while the note waits. `start.whose` is what the engine makes of each voice.
      if (take && own?.wait) x.whose = start.whose ?? "unsure";
    },
    phone_voice_other: () => start.whose === "other",
    phone_voice_mine: ({ spoke }) => {
      const mine = [...board.values()].filter(
        (x) => x.own?.wait && (x.whose === "mine" || (x.id === spoke && x.whose !== "other")),
      );
      for (const x of mine) {
        const { wait: _, ...own } = x.own;
        x.own = x.whose === "mine" ? { ...own, voice: 1 } : own;
        delete x.whose;
      }
      return mine.map((x) => x.id);
    },
    voice_status: () => voice,
    phone_voice_get() {
      voice.job = { kind: "install", model: "cam", here: 9e6, of: 28e6, phase: "fetching" };
      setTimeout(
        () => Object.assign(voice, { job: null, ownVoice: { ...own_voice, whole: true } }),
        400,
      );
      return voice;
    },
    stop_voice: () => Object.assign(voice, { job: null }),
    phone_voice_learn: () => void (read = 0),
    end_learning_voice: () => null,
    phone_voice_read() {
      const how = start.reads?.shift() ?? "next";
      if (how === "next") read++;
      if (read < 6) return how;
      Object.assign(voice, { knowsVoice: true, onlyMe: true });
      return "learned";
    },
    set_only_my_voice: ({ on }) => Object.assign(voice, { onlyMe: on }),
    set_voice_learning: ({ on }) => Object.assign(voice, { learns: on }),
    forget_my_voice() {
      linkChanged({ shares_voice: false });
      return Object.assign(voice, { knowsVoice: false, onlyMe: false, learned: 0 });
    },
    linked_shares_voice: ({ on }) => linkChanged({ shares_voice: on }),
    linked_voice_offered: () => linkChanged({ voice_offered: null }),
    remove_own_voice: () => Object.assign(voice, { onlyMe: false, ownVoice: own_voice }),
    phone_card_gone: ({ id }) => {
      const was = board.get(id);
      board.delete(id);
      for (const x of board.values()) if (x.in === id) x.in = null;
      return was ? { ...was.card, in: was.in } : null;
    },
    phone_card_back: ({ id, was: { in: held, ...card } }) =>
      void board.set(id, { id, in: held, card, at: new Date().toISOString(), own: null }),
    linked_devices: () => link,
    linked_join: ({ code }) => {
      if (!code.startsWith("PMLINK1-")) throw "That isn’t an invite.";
      const one = { link: "aa", stage: "joining", name: "", phase: "looking", why: null };
      linkChanged({ links: [one] });
      setTimeout(
        () =>
          linkChanged({
            links: [{ ...one, stage: "check", name: "Study", check_number: "314 159" }],
          }),
        start.meets ?? 300,
      );
    },
    linked_cancel: () => linkChanged({ links: link.links.filter((x) => x.stage !== "joining") }),
    linked_agree: () =>
      linkChanged({
        links: [
          { ...link.links[0], stage: "linked", phase: "open", route: "direct", up_to_date: true },
        ],
      }),
    linked_remove: () => linkChanged({ links: [] }),
    linked_settings: ({ relay }) => linkChanged({ relay }),
    linked_ended_read: () => linkChanged({ ended: null, joined: [] }),
    phone_rest: () => {},
    list_all_milestones: () => start.milestones ?? [],
    phone_mail: ({ id }) => (id === "1f" ? 2 : null),
    follow_time_zone: () => ({ outcome: "unchanged" }),
    mail_overview: () =>
      boxes.map((b) => ({
        ...b,
        folders: b.folders.map((f) => ({
          ...f,
          unread: [...mails.values()].filter((m) => m.folder === f.id && m.row.unread).length,
        })),
      })),
    calendar_overview: () => ({
      google_client_configured: client,
      microsoft_client_configured: false,
      accounts,
      calendars,
      last_sync: at(0, 1),
      window_days: 400,
      mirror_start: at(-60, 0),
      mirror_end: at(400, 0),
      history_ready: true,
      editing: Object.fromEntries(accounts.map((a) => [a.id, "on"])),
      default_length: {},
      auto_meet: {},
      ask_access: {},
    }),
    list_all_calendar_events: ({ from, to }) =>
      [...events.values()].filter(
        (e) => new Date(e.end ?? e.start) > new Date(from) && new Date(e.start) < new Date(to),
      ),
    load_calendar_months: () => null,
    check_google_calendars: () => null,
    check_icloud_calendars: () => null,
    sync_mail_if_due: () => null,
    sync_mailbox: () => null,
    sync_calendar: () => null,
    accounts_not_everything: () => [],
    search_calendar_events: ({ query }) =>
      [...events.values()]
        .filter((e) => e.summary.toLowerCase().includes(query.toLowerCase()))
        .slice(0, 30),
    create_calendar_event: ({ calendarId, draft }) => {
      const c = calendars.findIndex((x) => x.id === calendarId);
      if (c < 0) throw "no such calendar";
      const t = draft.time;
      const id = event(c, 0, 10, 11, draft.summary, {
        location: draft.location || null,
        ...(t.kind === "all_day"
          ? { all_day: true, start: t.first_day, end: next(t.last_day) }
          : span(t)),
      });
      tell("calendar://synced", {});
      return { outcome: "saved", undo: null, made: id };
    },
    reschedule_calendar_event: ({ request }) => {
      const e = events.get(request.event_id);
      if (e.start !== request.seen.start || e.end !== request.seen.end)
        return { outcome: "conflict" };
      const was = { start: e.start, end: e.end };
      Object.assign(e, span(request.to));
      moved = () => Object.assign(e, was);
      return { outcome: "saved", undo: { undo_token: "u1", undo_seconds: 8 } };
    },
    undo_calendar_change: ({ undoToken }) => {
      if (undoToken !== "u1") throw "no such token";
      moved();
      return { outcome: "saved" };
    },
    respond_to_calendar_event: ({ eventId, response }) => {
      const to = { yes: "accepted", maybe: "tentative", no: "declined" }[response];
      events.get(eventId).attendees.find((a) => a.self).response = to;
      return { outcome: "saved" };
    },
    get_calendar_event_for_edit: ({ eventId }) => ({ outcome: "ready", session: `s:${eventId}` }),
    update_calendar_event: ({ session, draft }) => {
      const e = events.get(session.slice(2));
      if (draft.summary !== undefined) e.summary = draft.summary;
      if (draft.reminders)
        e.alarms = draft.reminders.use_default
          ? null
          : draft.reminders.overrides.map((r) => r.minutes);
      if (draft.time?.kind === "timed") Object.assign(e, span(draft.time));
      return { outcome: "saved", undo: null };
    },
    delete_calendar_event: ({ eventId }) => {
      const e = events.get(eventId);
      events.delete(eventId);
      gone.set("t1", e);
      return { outcome: "held", undo_token: "t1", undo_seconds: 5, hidden: [] };
    },
    cancel_calendar_delete: ({ undoToken }) => {
      const e = gone.get(undoToken);
      events.set(e.id, e);
      return true;
    },
    series_choices: () => ({ scopes: [] }),
    list_mail: ({ wanted }) => listed(wanted),
    mail_lists: () => ({ you: waiting.size, others: 0, newsletters: 3, tags: [], coming: false }),
    phone_mail_today: () => {
      const longest = [...waiting]
        .map((id) => mails.get(id).row)
        .sort((a, b) => (a.received_at < b.received_at ? -1 : 1))
        .slice(0, 3)
        .map((r) => ({ id: r.id, from: r.from, subject: r.subject, since: r.received_at }));
      const fresh = [...mails.values()].filter((m) => m.row.unread).length;
      return { new: fresh, you: waiting.size, others: 0, longest };
    },
    mail_drafts: () => [...drafts.values()],
    expected_mail_folders: ({ ids }) =>
      Object.fromEntries(
        ids.map((id) => {
          const g = mails.get(id)?.guess;
          return [
            id,
            { guess: g ? { folder: g, like: "sender", own: true } : null, likely: g ? [g] : [] },
          ];
        }),
      ),
    open_mail: ({ id }) => {
      const m = mails.get(id);
      if (!m) throw "PM doesn’t have this mail any more.";
      return {
        mail: {
          row: m.row,
          to: m.to,
          cc: m.cc,
          files: m.files,
          text: m.text,
          links: [],
          cut: false,
        },
        no_text: null,
      };
    },
    mail_page: ({ id }) =>
      id % 6 === 3
        ? {
            nodes: [
              { tag: "h2", inside: ["Your order is on its way"] },
              {
                tag: "p",
                style: [["color", "#336699"]],
                inside: ["It should arrive on Thursday. "],
              },
              { tag: "a", attrs: [["href", "https://sail.example/track"]], inside: ["Follow it"] },
            ],
            sheet: "",
            pictures: {},
            on_the_web: [1],
            web_pictures: "ask",
          }
        : null,
    mail_lookalikes: ({ hosts }) =>
      Object.fromEntries(hosts.filter((h) => start.like?.[h]).map((h) => [h, start.like[h]])),
    mark_mail_opened: ({ ids, opened }) =>
      ids.forEach((id) => (mails.get(id).row.unread = !opened)),
    file_mail: ({ mails: list }) => {
      const was = list.map(({ id }) => [id, mails.get(id).folder]);
      for (const { id, folder } of list) mails.get(id).folder = folder;
      presses.set(++pressNo, was);
      return { press: pressNo, moved: list.map((x) => x.id), missing: 0, stopped: null };
    },
    bin_mail: ({ mails: ids }) => {
      const list = ids.map((id) => {
        const bin = mails.get(id).box.folders.find((f) => f.role === "trash");
        return { id, folder: bin.id };
      });
      return engine.file_mail({ mails: list });
    },
    undo_mail_filing: ({ press }) => {
      for (const [id, f] of presses.get(press)) mails.get(id).folder = f;
      return null;
    },
    make_mail_folder: ({ sourceId, name }) => {
      const f = { id: ++folder, name, role: "other", unread: 0 };
      boxes.find((b) => b.source_id === sourceId).folders.push(f);
      return f.id;
    },
    mail_tidy_piles: ({ sourceId, days }) => {
      const box = boxes.find((b) => b.source_id === sourceId);
      const inbox = box.folders.find((f) => f.role === "inbox").id;
      const old = (m) => Date.now() - Date.parse(m.row.received_at) >= days * 864e5;
      const by = new Map();
      let rest = 0;
      for (const m of mails.values()) {
        if (m.box !== box || m.folder !== inbox || !old(m)) continue;
        // Somebody who wrote once is no pile.
        const who = `from:${m.row.from.address}`;
        by.set(who, [...(by.get(who) ?? []), m.row]);
      }
      const piles = [];
      for (const [who, all] of by) {
        if (all.length < 2) {
          rest += all.length;
          continue;
        }
        const times = all.map((r) => r.received_at).sort();
        const own = mails.get(all[0].id).guess;
        piles.push({
          who,
          kind: "person",
          name: all[0].from.name,
          mails: all.map((r) => r.id),
          unread: all.filter((r) => r.unread).length,
          senders: 1,
          newest: times.at(-1),
          oldest: times[0],
          folder: own ?? null,
          new_folder: own ? "" : all[0].from.name,
          left: aside.has(who),
        });
      }
      return { piles: piles.sort((a, b) => b.mails.length - a.mails.length), rest };
    },
    mail_tidy_mails: ({ ids }) =>
      ids.map((id) => {
        const { from, subject, received_at } = mails.get(id).row;
        return { id, from, subject, received_at };
      }),
    mail_tidy_moves: () => structuredClone(moves),
    leave_mail_pile: ({ who, left }) => void (left ? aside.add(who) : aside.delete(who)),
    move_mail_pile: ({ yes }) => {
      const was = yes.mails.map((id) => [id, mails.get(id).folder]);
      for (const id of yes.mails) mails.get(id).folder = yes.folder;
      const n = yes.mails.length;
      const { source_id, who, name } = yes;
      const id = (moves[0]?.id ?? 0) + 1;
      const done = { state: "done", mails: n, moved: n, to_go: 0, trouble: null };
      moves.unshift({ id, source_id, who, name, folder: yes.folder, ...done });
      tidied.set(id, was);
      return id;
    },
    say_to_mail_move: ({ id, say }) => {
      if (say === "take_back") for (const [m, f] of tidied.get(id)) mails.get(m).folder = f;
      if (["take_back", "close"].includes(say))
        moves.splice(
          moves.findIndex((m) => m.id === id),
          1,
        );
    },
    mail_rules: () => structuredClone(rules),
    save_mail_rule: ({ rule }) => {
      const id = Math.max(0, ...rules.map((r) => r.id)) + 1;
      rules.push({ id, ...rule, on: true, caught: 0, last_at: null, trouble: null, lost: false });
      return { id, filed: null };
    },
    turn_mail_rule: ({ id, on }) => void (rules.find((r) => r.id === id).on = on),
    delete_mail_rule: ({ id }) =>
      void rules.splice(
        rules.findIndex((r) => r.id === id),
        1,
      ),
    put_mail_waiting: ({ id, waiting: on }) => void (on ? waiting.add(id) : waiting.delete(id)),
    save_mail_file: () => "content://media/external/downloads/1",
    show_pictures_from: () => null,
    mail_web_picture: () => null,
    start_mail_draft: ({ kind, sourceId, about }) => {
      const m = about ? mails.get(about) : null;
      const d = {
        id: ++draftNo,
        source_id: sourceId ?? m.row.source_id,
        kind,
        about,
        from_name: "Sam Hart",
        to: m && kind !== "forward" ? [m.row.from] : [],
        cc: kind === "reply_all" ? m.cc : [],
        bcc: [],
        subject: m ? `${kind === "forward" ? "Fwd" : "Re"}: ${m.row.subject}` : "",
        text: "",
        quote: m
          ? { head: `${m.row.from.name} wrote:`, text: m.text, forwarded: kind === "forward" }
          : null,
        state: "draft",
        said: null,
        came_from: null,
        files: [],
        files_left: 0,
        changed_at: at(0, 1),
      };
      drafts.set(d.id, d);
      return structuredClone(d);
    },
    save_mail_draft: ({ id, edit }) => {
      const { quoted, ...rest } = edit;
      const d = Object.assign(drafts.get(id), structuredClone(rest));
      if (!quoted) d.quote = null;
      return structuredClone(d);
    },
    look_at_mail_draft: ({ id }) => {
      const d = drafts.get(id);
      const b = boxes.find((x) => x.source_id === d.source_id);
      const { to, cc, bcc, subject, text: words, files } = d;
      return {
        from: party(d.from_name, b.address),
        to,
        cc,
        bcc,
        added: [],
        subject,
        words,
        files,
        seal: "s",
      };
    },
    send_mail_draft: ({ id }) => {
      drafts.delete(id);
      return "sent";
    },
    discard_mail_draft: ({ id }) => void drafts.delete(id),
    attach_to_mail_draft: ({ id }) => {
      const d = drafts.get(id);
      d.files.push({ id: d.files.length + 1, name: "Plan.pdf", size: 52000, own: true });
      return structuredClone(d);
    },
    drop_mail_draft_file: ({ id, file }) => {
      const d = drafts.get(id);
      d.files = d.files.filter((f) => f.id !== file);
      return structuredClone(d);
    },
    let_mail_send: () => null,
    contacts_sync_status: () =>
      start.empty
        ? []
        : [
            {
              provider: "google",
              account: "sam.hart@gmail.com",
              mode: "live",
              last_synced_at: new Date().toISOString(),
              signed_out: false,
              changes_to_check: 0,
              skipped: 0,
              skipped_lists: 0,
              offline: false,
              backing_off: false,
              syncing: false,
              error: null,
              paused_since: null,
            },
          ],
    sync_contacts_now: () => engine.contacts_sync_status(),
    sync_contacts_if_due: () => null,
    list_people: () =>
      [...book.values()]
        .sort((a, b) => a.display_name.localeCompare(b.display_name))
        .map((x) => ({
          id: x.id,
          uid: x.uid,
          display_name: x.display_name,
          primary:
            x.details.find((y) => y.kind === "email")?.value ??
            x.details.find((y) => y.kind === "phone")?.value ??
            null,
          company: x.details.find((y) => y.kind === "work")?.value ?? null,
          labels: x.labels,
          starred: x.starred,
          last_met: null,
          link_states: {},
          trashed_at: null,
          birthday: x.birthday,
          leap_day: null,
          zone_hint: null,
          is_me: false,
          relations: [],
        })),
    search_people: ({ query }) => {
      const plain = (x) =>
        x
          .normalize("NFKD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
      const number = query.replace(/\D/g, "");
      return engine.list_people().filter((x) => {
        const all = [x.display_name, ...book.get(x.id).details.map((y) => y.value)];
        return (
          plain(all.join(" ")).includes(plain(query)) ||
          (number.length > 2 && all.some((y) => y.replace(/\D/g, "").includes(number)))
        );
      });
    },
    get_person: ({ id }) => {
      if (!book.has(id)) throw "Person not found.";
      return structuredClone(book.get(id));
    },
    star_people: ({ ids, starred }) => {
      for (const id of ids) book.get(id).starred = starred;
      return ids.length;
    },
    create_person: ({ draft }) => {
      const id = 900 + book.size;
      put(id, draft, []);
      return id;
    },
    update_person: ({ id, draft, baseUpdatedAt }) => {
      const was = book.get(id);
      if (was.updated_at !== baseUpdatedAt) throw "This person was changed elsewhere.";
      put(id, draft, was.sources);
      return { id, display_name: book.get(id).display_name, updated_at: book.get(id).updated_at };
    },
    mail_people: ({ words }) =>
      people.filter((p) => `${p.name} ${p.address}`.toLowerCase().includes(words.toLowerCase())),
    list_project_overviews: () =>
      structuredClone(
        projects.map((x) => ({
          ...x,
          governing_milestone:
            x.milestones
              .filter((m) => m.state !== "met" && m.due_date)
              .sort((a, b) => (a.due_date < b.due_date ? -1 : 1))[0] ?? null,
        })),
      ),
    project_meetings: ({ project }) => ({
      upcoming:
        project === "Harbour room"
          ? [
              {
                summary: "Walk through the room",
                start: `${date(4)}T10:30:00`,
                all_day: false,
                repeats: false,
              },
            ]
          : [],
      suggested: [],
    }),
    set_project_metadata: ({ name, size, blockedBy, importance }) => {
      const x = projectNamed(name);
      if (x) return void Object.assign(x, { size, blocked_by: blockedBy, importance });
      const more = { name, status: "on_track", size, blocked_by: blockedBy, importance };
      projects.push({ ...projects[1], ...more, milestones: [] });
    },
    set_project_archived: ({ name, archived }) => void (projectNamed(name).archived = archived),
    add_milestone: ({ project, label, dueDate, eventUid }) => {
      const m = stone(project, label, null, null, null, !!eventUid);
      m.due_date = dueDate;
      projectNamed(project).milestones.push(m);
      return m.id;
    },
    update_milestone: ({ id, label, dueDate }) => {
      Object.assign(stoneAt(id), { label }, dueDate && { due_date: dueDate.on });
    },
    set_milestone_state: ({ id, met }) =>
      void Object.assign(stoneAt(id), {
        state: met ? "met" : "unmet",
        status: met ? "done" : "not_started",
      }),
    set_milestone_status: ({ id, status }) =>
      void Object.assign(stoneAt(id), { status, state: status === "done" ? "met" : "unmet" }),
    delete_milestone: ({ id }) => {
      for (const x of projects) x.milestones = x.milestones.filter((m) => m.id !== id);
    },
    list_tasks: () => tasks,
    add_task: ({ title, ...f }) => {
      if (!title) throw "invalid args `title` for command `add_task`";
      const t = { ...tasks[0], id: Math.max(...tasks.map((t) => t.id)) + 1, status: "todo" };
      tasks.push(t);
      engine.update_task({ id: t.id, title, ...f });
      return t.id;
    },
    update_task: ({ id, title, ...f }) => {
      const stoned = f.deadlineFrom === "milestone" && stoneAt(f.milestoneId)?.due_date;
      Object.assign(
        tasks.find((t) => t.id === id),
        {
          title,
          why: f.why,
          project_name: f.project,
          milestone_id: f.milestoneId,
          do_start: f.doStart,
          do_end: f.doEnd,
          deadline: f.deadline,
          deadline_kind: f.deadlineKind,
          deadline_from: f.deadlineFrom,
          effective_deadline: stoned || f.deadline,
          parked: f.parked,
        },
      );
    },
    change_task_status: ({ id, status }) => void (tasks.find((t) => t.id === id).status = status),
    delete_task: ({ id }) =>
      void tasks.splice(
        tasks.findIndex((t) => t.id === id),
        1,
      ),
    set_google_client: () => void (client = true),
    link_google_everything: async ({ email }) => {
      tell("signin://open", {
        id: 7,
        provider: "google",
        label: "Google",
        url: "https://accounts.google.com/x",
        opened: false,
      });
      await later(400);
      tell("signin://closed", { id: 7 });
      const address = email ?? "kim@example.com";
      if (!boxes.some((b) => b.address === address)) {
        boxes.push(box(address, ["Kept"]));
        accounts.push({
          ...accounts[0],
          id: `gcal:${address}`,
          provider: "google",
          email: address,
          label: address,
          state: "ok",
        });
        calendars.push(calendar(accounts.length - 1, address, "Kim", null, true));
      }
      const services = ["calendar", "contacts", "mail"].map((service) => ({
        service,
        came: "on",
        says: null,
      }));
      return { email: address, services };
    },
    link_icloud_account: () => {
      throw "Apple didn’t take that password.";
    },
    cancel_sign_in: () => null,
    unlink_google_mail: ({ email }) =>
      void boxes.splice(
        boxes.findIndex((b) => b.address === email),
        1,
      ),
    disconnect_google_calendar_account: ({ email }) => {
      const i = accounts.findIndex((a) => a.email === email);
      const [a] = accounts.splice(i, 1);
      for (let k = calendars.length - 1; k >= 0; k--)
        if (calendars[k].source_id === a.id) calendars.splice(k, 1);
    },
    stop_contacts_syncing: () => null,
  };
  const gone = new Map();
  let moved;
  const span = (t) => ({
    start: new Date(`${t.start_date}T${t.start_time}`).toISOString(),
    end: new Date(`${t.end_date}T${t.end_time}`).toISOString(),
  });
  const next = (day) => new Date(Date.parse(day) + 864e5).toISOString().slice(0, 10);

  /** "Only my voice", and how many of its sentences were read. */
  const own_voice = { id: "cam", name: "Voice model", bytes: 28e6, whole: false };
  const voice = {
    ownVoice: { ...own_voice, whole: !!start.whose },
    knowsVoice: !!start.whose,
    onlyMe: !!start.whose,
    learns: true,
    learned: start.learned ?? 0,
    job: null,
    trouble: null,
    troubleWith: null,
  };
  let read = 0;
  let takes = 0;

  /** PM's own password or pattern, as Code.kt keeps it: its kind and itself. */
  let code = start.code ?? ["", ""];
  let tries = 0;
  const wrong = (x) => {
    if (!code[0] || x === code[1]) {
      tries = 0;
      return { ok: true, wait: 0 };
    }
    return { ok: false, wait: ++tries < 5 ? 0 : 30 };
  };
  /** What the phone's Health Connect lets PM read: nothing until it is asked. */
  let allows = [];
  const android = (window.android = {
    healthask: () => ({
      health: (allows = [
        "steps",
        "distance",
        "sleep",
        "workout",
        "weight",
        "resting",
        "history",
        "energy",
        "variability",
        "breathing",
        "oxygen",
      ]),
    }),
    status: () => ({
      health: allows,
      watched: [],
      states: {},
      notify: true,
      unlimited: true,
      hushed: false,
      lock: true,
      finger: true,
      face: true,
      enrolled: true,
      code: code[0],
      home: { today: false, quick: false, tile: true, ...start.home },
      speech: true,
      own: true,
      phone: "Made up",
    }),
    speak: (_, channel) => {
      window.voice = (kind, text = "", code = 0) => channel.onmessage({ kind, text, code });
      window.voice("ready");
      return { take: start.whose ? ++takes : null };
    },
    read(_, channel) {
      channel.onmessage({ kind: "level", code: 40 });
      return { take: ++takes };
    },
    quiet: () => setTimeout(() => window.voice?.("over"), 20),
    hear: (_, channel) => {
      window.outside = (x) => channel.onmessage(x);
    },
    why: () => ({ what: start.why ?? "" }),
    home: () => {},
    pin: () => ({ asked: true }),
    notify: () => ({ notify: true }),
    tryout: (x) => wrong(x.code),
    code(x) {
      const r = wrong(x.old);
      if (r.ok) code = [x.kind, x.kind && x.code];
      return r;
    },
    forgot() {
      code = ["", ""];
    },
    /** A finger or a face. `putaway` is how often the person puts the question away first. */
    prove: async () => {
      if (!start.putaway) return;
      start.putaway--;
      await later(450);
      throw "Cancelled";
    },
    ...start.android,
  });

  window.kept = (key) => kept.get(key);
  /** The board as the engine has it. A change put in here comes from the laptop: say `phone://board` after it. */
  window.board = board;
  const tell = (window.tell = (name, payload) => {
    for (const f of heard.get(name) ?? []) f({ event: name, payload });
  });
  /** The camera sees the code that is drawn on `window.paper`. */
  if (start.camera) {
    const paper = (window.paper = document.createElement("canvas"));
    paper.width = 640;
    paper.height = 480;
    const pen = paper.getContext("2d");
    window.holdUp = (rows) => {
      pen.fillStyle = "#ddd";
      pen.fillRect(0, 0, 640, 480);
      pen.fillStyle = "#111";
      const size = rows.length;
      const z = Math.floor(330 / size);
      rows.forEach((row, y) =>
        [...Number.parseInt(row, 36).toString(2).padStart(size, "0")].forEach((dot, x) => {
          if (dot === "1") pen.fillRect(150 + x * z, 70 + y * z, z, z);
        }),
      );
    };
    window.holdUp([]);
    setInterval(() => pen.fillRect(0, 0, 1, 1), 50);
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        async getUserMedia() {
          if (start.camera === "no") throw new DOMException("no", "NotAllowedError");
          return (window.film = paper.captureStream(20));
        },
      },
    });
  }
  window.__TAURI__ = {
    core: {
      Channel: class {
        onmessage = () => {};
      },
      async invoke(name, args = {}) {
        const { channel, onWords: _, ...plain } = args;
        asked.push([name, structuredClone(plain)]);
        await later(4);
        if (name === "phone")
          return (android[args.ask] ?? (() => null))(args.args, channel) ?? null;
        if (!engine[name]) throw `no such command: ${name}`;
        const r = await engine[name](args);
        return r === undefined ? null : structuredClone(r);
      },
    },
    event: {
      async listen(name, f) {
        heard.set(name, [...(heard.get(name) ?? []), f]);
        return () => {};
      },
    },
  };
})();
