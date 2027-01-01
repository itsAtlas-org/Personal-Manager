// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's settings on the phone: whether it is on, whose AI answers, and what it may read. A key is
// kept by Android's own store (src-tauri/src/secrets.rs), and each request goes straight to that company. Or
// the model on the person's own computer answers, over the link (src-tauri/src/linked/borrow.rs). To the engine
// that is this device's local model, so it is the row "local" in the assistant's list.
import { btn, d, esc, full, ic, act, p, scr, sp, sw } from "./look.js";
import { DO, M, V, field, h2, setRow, top } from "./parts.js";
import { call, on, phone, why } from "./engine.js";
import { ACC, S, app } from "./store.js";

/** Whose AI can answer, and what each does with what it gets: the same facts as on the desktop
 *  (src/lib/directProviders.ts), in fewer words. */
const WHO = {
  anthropic: {
    name: "Anthropic",
    what: "Claude",
    keys: "https://platform.claude.com/settings/keys",
    hint: "sk-ant-…",
    terms:
      "Anthropic doesn’t train on what comes through its API without your permission. It can keep it for up to 30 days, and longer if it flags a request.",
  },
  openai: {
    name: "OpenAI",
    what: "GPT",
    keys: "https://platform.openai.com/api-keys",
    hint: "sk-…",
    terms:
      "OpenAI doesn’t train on what comes through its API, unless your project joined its data-sharing programme. It keeps requests for up to 30 days to look for abuse.",
  },
  gemini: {
    name: "Google",
    what: "Gemini",
    keys: "https://aistudio.google.com/api-keys",
    hint: "AIza…",
    terms:
      "Google trains on what goes through a free key, and people there may read it. So PM takes only a paid key on the phone: one whose project has billing in AI Studio. Google keeps requests for a limited time to look for abuse.",
  },
  openrouter: {
    name: "OpenRouter",
    what: "Models of many companies",
    keys: "https://openrouter.ai/keys",
    hint: "sk-or-…",
    terms:
      "OpenRouter passes your request on to the company whose model you choose. PM asks for companies that keep nothing.",
  },
};
const IDS = Object.keys(WHO);
const MINE = "local";
const nameOf = (id) => (id === MINE ? "your computer" : WHO[id].name);
const named = (id) => (id === MINE ? "Your computer" : WHO[id].name);
/** Who answers now, as a person calls it: a company, or their own computer. */
export const who = () => (S.as.ai ? nameOf(S.as.ai.id) : "the company you choose");
/** Who gave an answer, for the line under it. */
export const from = (x) => (x.local ? `Your computer, ${x.model}` : x.model);

/** The computer this phone is linked with, and the model it lends. */
const computer = () => S.link?.links?.find((x) => x.stage === "linked");
function lends() {
  const x = computer();
  if (!x) return "Link the two first";
  if (x.lends) return `${esc(x.lends)}. No company gets your question`;
  return x.phase === "open"
    ? "Has no model to lend. Turn on Local AI there"
    : "Not connected right now";
}

/** Read the switches, the keys and the list again. */
export async function loadAi() {
  const A = S.as;
  const [sw_, health, direct, routes, router] = await Promise.all([
    call("assistant_state"),
    call("assistant_health"),
    call("direct_providers_state"),
    call("route_status"),
    call("has_openrouter_background_key"),
  ]);
  A.sw = sw_;
  A.health = health;
  A.direct = direct.providers;
  A.keys = Object.fromEntries(
    IDS.map((id) => [
      id,
      id === "openrouter" ? router : A.direct.some((x) => x.provider === id && x.key === "present"),
    ]),
  );
  const first = routes.assistant_own ? routes.assistant.entries[0] : null;
  A.ai =
    first && (first.provider === MINE || A.keys[first.provider])
      ? { id: first.provider, model: first.model, name: first.name, row: first.status }
      : null;
  // Who answers when the computer doesn't.
  const next = A.ai?.id === MINE ? routes.assistant.entries[1] : null;
  A.behind = next && A.keys[next.provider] ? next.provider : null;
  A.paid = A.ai?.id === MINE ? A.behind : (A.ai?.id ?? null);
  A.limit = !A.paid
    ? null
    : A.paid === "openrouter"
      ? await call("openrouter_limit_state")
      : A.direct.find((x) => x.provider === A.paid).limit;
  A.usual = routes.background.entries.find((x) => x.provider === "openrouter")?.model;
}
export async function startAi() {
  await on("route://changed", () =>
    loadAi().then(
      () => app.draw(),
      (e) => console.warn(why(e)),
    ),
  );
  await loadAi();
}

/** The model of a company that PM begins with. */
function usual(id) {
  const of = S.as.direct.find((x) => x.provider === id);
  const model = of ? of.roles.background.model : S.as.usual;
  if (!model) throw "PM knows no model for it. Choose one below.";
  return model;
}
/** Let this one answer, and no other: what is left in the list would get the question too, once the first
 *  doesn't answer. `behind` is a company that the person wants asked when their computer isn't there. */
async function choose(id, model, behind) {
  const mine = id === MINE;
  const first = { role: "assistant", provider: id, model: mine ? "" : (model ?? usual(id)) };
  const second = behind && { role: "assistant", provider: behind, model: usual(behind) };
  if (mine) await call("phone_borrow_model", { on: true });
  await call("route_assistant_own", { own: true });
  // The last one put first stands first.
  if (second) await call("promote_entry", second);
  let { route } = await call("promote_entry", first);
  while (route.entries.length > (second ? 2 : 1)) {
    const index = route.entries.length - 1;
    ({ route } = await call("route_remove", {
      role: "assistant",
      index,
      key: route.entries[index].key,
    }));
  }
  if (!mine && S.as.ai?.id === MINE) await call("phone_borrow_model", { on: false });
  await loadAi();
}

/** Why a key wasn't taken, in words. */
function refused(id, r) {
  const { name } = WHO[id];
  const say = {
    rejected: `${name} says this key isn’t right. Copy all of it again.`,
    malformed: "That doesn’t look like a whole key. Copy all of it again.",
    region_blocked: `${name} doesn’t answer from where you are.`,
    unreachable: `PM couldn’t reach ${name}. Check your connection.`,
    busy: `${name} is busy. Try again in a moment.`,
    needs_verification: `${name} wants your project verified first.`,
    free_key_refused: "This is a free key. PM takes only a paid one here.",
  }[r.outcome];
  return say ?? `The key check didn’t work, so PM didn’t keep the key.`;
}
async function takeKey(id, key) {
  if (id === "openrouter") {
    await call("set_openrouter_background_key", { key });
    return "";
  }
  await call("set_direct_opt_in", { provider: id, enabled: true });
  const r = await call("save_direct_key", { provider: id, key });
  if (r.saved && id === "gemini" && r.tier !== "paid") {
    await dropKey(id);
    return r.tier === "free"
      ? "This is a free key. PM takes only a paid one here."
      : "Google doesn’t say whether this key is a paid one, so PM didn’t keep it.";
  }
  if (!r.saved) {
    if (!S.as.keys[id]) await call("set_direct_opt_in", { provider: id, enabled: false });
    return refused(id, r);
  }
  if (r.outcome === "no_credit")
    app.say(`${WHO[id].name} took the key, but the account has no credit`, { icon: "x" });
  return "";
}
async function dropKey(id) {
  if (id === "openrouter") return call("phone_forget_openrouter");
  await call("clear_direct_key", { provider: id });
  await call("set_direct_opt_in", { provider: id, enabled: false });
}

/** How a sentence about health figures ends: who else gets them. */
export const aiSees = () => {
  const { sw, ai, health } = S.as;
  return sw?.on && ai && health?.on && (ai.id === MINE || health.companies.includes(ai.id))
    ? `. When you ask the assistant about it, the figures that fit go to ${nameOf(ai.id)}.`
    : ", and PM’s assistant and other AI don’t see it.";
};
/** What the settings say beside "PM's assistant". */
export const aiWords = () =>
  !S.as.sw?.on ? "Off" : S.as.ai ? `On, with ${nameOf(S.as.ai.id)}` : "On, but it has no AI yet";

const small = (L, x) => p(`font-size: 14px; line-height: 1.45; color: ${L.t.ink3}`, x);
/** What stops the model that is chosen, if something does. */
function trouble(A) {
  const s = A.ai?.row;
  if (A.ai?.id === MINE)
    return computer()?.lends
      ? ""
      : `Your computer isn’t answering right now.${A.behind ? ` ${WHO[A.behind].name} does meanwhile.` : ""}`;
  if (A.limit?.reached) return "Today’s limit is reached. It goes on tomorrow.";
  if (!s || s.kind === "ready") return "";
  return (
    {
      paused_limit: "Today’s limit is reached. It goes on tomorrow.",
      retired: "This model is gone. Choose another one.",
      key_unreadable: "PM can’t read the key. Put it in again.",
      paused_region: "PM can’t use this key where you are.",
    }[s.kind] ?? `It doesn’t answer right now${s.reason ? `: ${esc(s.reason)}` : ""}.`
  );
}

V.Assistant = (L, S) => {
  const A = S.as,
    on = A.sw?.on;
  const mails = S.accounts.filter((k) => S.mailOf(k));
  const bad = trouble(A);
  return full(
    L,
    top(L, "PM’s assistant") +
      scr(
        "padding: 0 16px 24px",
        setRow(
          L,
          "spark",
          "PM’s assistant",
          "Answers from what PM holds, and changes things after your yes",
          "",
          sw(L, on, "PM’s assistant", "as.on"),
        ) +
          (on
            ? setRow(
                L,
                "key",
                "Its AI",
                A.ai ? `${named(A.ai.id)}, ${esc(A.ai.name)}` : "Your computer, or a key of yours",
                "Ai",
              ) +
              (bad ? p(`padding: 10px 0 0; color: ${L.t.st_due}`, bad) : "") +
              (A.paid
                ? setRow(
                    L,
                    "trend",
                    "Most it may spend in a day",
                    A.limit?.limit_usd == null
                      ? "No limit"
                      : `$${A.limit.limit_usd}, $${A.limit.spent_today_usd.toFixed(2)} used today`,
                    "AiLimit",
                  )
                : "") +
              (A.ai
                ? setRow(
                    L,
                    "sun",
                    "Plan of the day",
                    A.plan?.plan ? "Each morning, on Focus" : "Not yet",
                    "Plan",
                  )
                : "") +
              d("padding: 20px 0 2px", h2(L, "What it may read")) +
              p(
                `padding-bottom: 6px; font-size: 14px; line-height: 1.45; color: ${L.t.ink2}`,
                `Your tasks, projects, calendar and notes. For each question, PM picks what fits and sends only that, with your words, to ${esc(who())}.${A.behind ? ` When it isn’t connected, to ${WHO[A.behind].name}.` : ""}`,
              ) +
              setRow(
                L,
                "people",
                "Contacts",
                "Names, birthdays and how to reach them",
                "",
                sw(L, A.sw.contacts, "Contacts", "as.contacts"),
              ) +
              mails
                .map((k) =>
                  setRow(
                    L,
                    "mail",
                    `Mail of ${esc(ACC[k].n)}`,
                    "To find mail, and to help you write",
                    "",
                    sw(L, S.mailOf(k).assistant, `Mail of ${esc(ACC[k].n)}`, `as.mail:${k}`),
                  ),
                )
                .join("") +
              (A.ai
                ? setRow(
                    L,
                    "heart",
                    "Health",
                    `Sleep, steps and the body go to ${nameOf(A.ai.id)}${A.ai.id === MINE ? " alone" : ""} when you ask about them`,
                    "",
                    sw(
                      L,
                      A.health?.on && (A.ai.id === MINE || A.health.companies.includes(A.ai.id)),
                      "Health",
                      "as.health",
                    ),
                  )
                : "") +
              d("padding: 20px 0 2px", h2(L, "What it changes")) +
              setRow(
                L,
                "check",
                "Small things without asking",
                "Such as a task’s day. All else waits for your yes",
                "",
                sw(L, A.sw.small === "at_once", "Small things without asking", "as.small"),
              ) +
              setRow(L, "undo", "What it changed", "Each can be undone", "Changed")
            : p(
                `padding-top: 14px; font-size: 15px; line-height: 1.5; color: ${L.t.ink2}`,
                "Ask about your own things, have tasks and events moved, or have a mail written. It never looks on the web by itself. It uses the model on your own computer, or a company’s with a key of yours.",
              )),
      ),
  );
};

V.Ai = (L, S) => {
  const A = S.as;
  const one = (id) => {
    const x = WHO[id],
      mine = A.ai?.id === id;
    return setRow(
      L,
      mine ? "check" : "key",
      x.name,
      mine ? "Answers now" : A.keys?.[id] ? "Has a key" : x.what,
      `AiKey:${id}`,
    );
  };
  return full(
    L,
    top(L, "Its AI") +
      scr(
        "padding: 0 16px 24px",
        p(
          `padding: 6px 0 10px; font-size: 15px; line-height: 1.5; color: ${L.t.ink2}`,
          "The phone is too small for a model that does this well. So the assistant asks the one on your own computer, or a company.",
        ) +
          setRow(
            L,
            A.ai?.id === MINE ? "check" : "laptop",
            "Your computer",
            A.ai?.id === MINE ? `Answers now, with ${esc(A.ai.name)}` : lends(),
            computer() ? "AiMine" : "Link",
          ) +
          d("padding: 20px 0 2px", h2(L, "With a key of yours")) +
          small(L, "You pay the company for what you use, and PM has no part in it.") +
          IDS.map(one).join("") +
          (A.ai && A.ai.id !== MINE ? setRow(L, "list", "Model", esc(A.ai.name), "!aimodels") : ""),
      ),
  );
};

M.AiMine = (L, S) => {
  const A = S.as,
    on = A.ai?.id === MINE;
  const pick = (id, words) =>
    btn(L, `!aimine:${id}`, words, { k: (A.behind ?? "") === id ? "" : "sec", h: 48 });
  const keys = IDS.filter((id) => A.keys?.[id]);
  return [
    "Your computer",
    scr(
      "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 12px",
      p(
        "font-size: 15px; line-height: 1.5",
        "The model there answers, and no company gets your question. What PM sends goes over the link and isn’t kept. Your computer has to be awake, with PM open, and the two connected.",
      ) +
        (!on
          ? p(`font-size: 15px; color: ${L.t.ink2}`, lends()) +
            (computer()?.lends
              ? btn(L, "!aimine:", "Use your computer", { i: "check", h: 48 })
              : btn(L, "Link", "See the link", { k: "sec", h: 48 }))
          : h2(L, "When it isn’t connected") +
            d(
              "display: flex; flex-direction: column; gap: 8px",
              pick("", "Stop, and say so") +
                keys.map((id) => pick(id, `Ask ${WHO[id].name} instead`)).join(""),
            ) +
            small(
              L,
              keys.length
                ? "Under each answer stands who gave it."
                : "Give PM a key of a company first, if one should take over.",
            )),
    ),
  ];
};
M.AiKey = (L, S, id) => {
  const x = WHO[id],
    A = S.as,
    has = A.keys?.[id];
  return [
    x.name,
    scr(
      "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 12px",
      p("font-size: 15px; line-height: 1.5", x.terms) +
        (has
          ? (A.ai?.id === id
              ? ""
              : btn(L, `!aiuse:${id}`, `Use ${x.name}`, { i: "check", h: 48 })) +
            btn(L, `!aidrop:${id}`, "Take its key off this phone", { k: "sec", h: 48 })
          : btn(L, `!aipage:${id}`, "Get a key", { k: "sec", i: "globe", h: 46 }) +
            field(L, "aikey", "form.ai", "The key", {
              main: 1,
              caps: "none",
              hint: x.hint,
              type: "password",
              enter: `aikey:${id}`,
              value: esc(S.form.ai ?? ""),
            }) +
            (A.said ? p(`color: ${L.t.st_due}; font-size: 14px`, esc(A.said)) : "") +
            btn(L, `!aikey:${id}`, A.checking ? "Checking the key" : "Save the key", { h: 48 }) +
            small(
              L,
              "The key stays on this phone, in Android’s own key store. It isn’t copied to your computer.",
            )),
    ),
  ];
};
M.AiModel = (L, S) => {
  const A = S.as,
    q = (S.find ?? "").toLowerCase();
  const all = (A.models ?? []).filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(q));
  const price = (m) =>
    m.in == null
      ? ""
      : `For a million tokens: $${+m.in.toFixed(2)} in, $${+(m.out ?? 0).toFixed(2)} out`;
  return [
    "Model",
    ((A.models?.length ?? 0) > 12
      ? d(
          "flex: none; padding: 4px 16px 8px",
          field(L, "mfind", "find", "Find a model", {
            i: "search",
            value: esc(S.find),
            caps: "none",
          }),
        )
      : "") +
      scr(
        "padding: 0 16px",
        all
          .slice(0, 60)
          .map((m) =>
            act(
              L,
              `!aimodel:${esc(m.id)}`,
              `width: 100%; min-height: 52px; padding: 6px 0; display: flex; align-items: center; gap: 12px; border-bottom: 1px solid ${L.line}`,
              d(
                "flex: 1; min-width: 0; text-align: left",
                d("font-weight: 600; overflow-wrap: anywhere", esc(m.name)) +
                  d(`font-size: 13px; color: ${L.t.ink3}`, price(m)),
              ) +
                (m.id === A.ai?.model ? sp(`color: ${L.t.accent_text}`, ic("check", 22, 2.2)) : ""),
              "",
              `aria-pressed="${m.id === A.ai?.model}"`,
            ),
          )
          .join("") || small(L, "No model of that name"),
      ),
  ];
};
const MOST = [0.5, 1, 2, 5, 10];
M.AiLimit = (L, S) => [
  "Most it may spend in a day",
  d(
    "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 8px",
    [...MOST, null]
      .map((x) =>
        btn(L, `!ailimit:${x ?? ""}`, x === null ? "No limit" : `$${x}`, {
          k: S.as.limit?.limit_usd === x ? "" : "sec",
          h: 46,
        }),
      )
      .join("") +
      small(L, "PM counts by the prices it knows. The company’s own page has the bill."),
  ),
];

/** A switch of these settings was moved. */
export async function turnAssistant(key, on) {
  const A = S.as;
  on = !!on;
  try {
    if (key === "on") A.sw = await call("set_assistant_on", { enabled: on });
    else if (key === "contacts") A.sw = await call("set_assistant_contacts", { enabled: on });
    else if (key === "small") A.sw = await call("set_assistant_small", { atOnce: on });
    else if (key === "health") {
      if (on || A.ai.id === MINE) A.health = await call("set_assistant_health", { enabled: on });
      if (A.ai.id === MINE) return app.draw();
      A.health = await call("set_assistant_health_company", { company: A.ai.id, enabled: on });
      if (!A.health.companies.length)
        A.health = await call("set_assistant_health", { enabled: false });
    } else {
      const box = S.mailOf(key.slice(5));
      await call("let_assistant_read_mail", { sourceId: box.source_id, reads: on });
      box.assistant = on;
    }
  } catch (e) {
    app.say(why(e), { icon: "x" });
    await loadAi().catch((x) => console.warn(why(x)));
  }
  app.draw();
}

Object.assign(DO, {
  aipage: (id) => phone("open", { url: WHO[id].keys }),
  async aikey(id) {
    const A = S.as,
      key = (S.form.ai ?? "").trim();
    if (!key) {
      A.said = "Paste the key first.";
      return;
    }
    if (A.checking) return;
    A.checking = 1;
    A.said = "";
    app.draw();
    try {
      A.said = await takeKey(id, key);
      if (!A.said) {
        S.form.ai = "";
        await loadAi();
        await choose(id);
        if (S.sheet?.[0] === "AiKey") S.sheet = null;
        if (S.scr === "Ai") app.back();
        app.say(`${WHO[id].name} answers now`);
      }
    } catch (e) {
      A.said = why(e);
    } finally {
      A.checking = 0;
    }
    await loadAi();
  },
  async aiuse(id) {
    await choose(id);
    S.sheet = null;
  },
  async aimine(behind) {
    const first = S.as.ai?.id !== MINE;
    await choose(MINE, "", behind);
    if (!first) return;
    S.sheet = null;
    if (S.scr === "Ai") app.back();
    app.say("Your computer answers now");
  },
  async aidrop(id) {
    if (S.as.behind === id) await choose(MINE);
    await dropKey(id);
    await loadAi();
    S.sheet = null;
    app.say(`${WHO[id].name}’s key is off this phone`);
  },
  async aimodels() {
    const A = S.as;
    S.find = "";
    if (A.ai.id === "openrouter")
      A.models = (await call("list_models")).map((m) => ({
        id: m.id,
        name: m.name,
        in: m.prompt_price == null ? null : m.prompt_price * 1e6,
        out: m.completion_price == null ? null : m.completion_price * 1e6,
      }));
    else
      A.models = A.direct
        .find((x) => x.provider === A.ai.id)
        .models.map((m) => ({ id: m.id, name: m.name, in: m.price_in, out: m.price_out }));
    S.sheet = ["AiModel", ""];
    return "sheet";
  },
  async aimodel(id) {
    await choose(S.as.ai.id, id);
    S.sheet = null;
  },
  async ailimit(x) {
    await call("set_daily_limit", { provider: S.as.paid, usd: x ? +x : null });
    await loadAi();
    S.sheet = null;
  },
});
