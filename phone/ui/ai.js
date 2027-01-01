// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's settings on the phone: whether it is on, whose AI answers, and what it may read. The key is
// kept by Android's own store (src-tauri/src/secrets.rs), and each request goes straight to that company.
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
/** The company that answers now, as a person calls it. */
export const who = () => WHO[S.as.ai?.id]?.name ?? "the company you choose";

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
    first && A.keys[first.provider]
      ? { id: first.provider, model: first.model, name: first.name, row: first.status }
      : null;
  A.limit = !A.ai
    ? null
    : A.ai.id === "openrouter"
      ? await call("openrouter_limit_state")
      : A.direct.find((x) => x.provider === A.ai.id).limit;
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

/** Let this company's model answer, and no other: what is left in the list would get the question too, once
 *  the first is busy. */
async function choose(id, model) {
  const A = S.as;
  const of = A.direct.find((x) => x.provider === id);
  const use = model ?? (of ? of.roles.background.model : A.usual);
  if (!use) throw "PM knows no model for it. Choose one below.";
  await call("route_assistant_own", { own: true });
  let { route } = await call("promote_entry", { role: "assistant", provider: id, model: use });
  while (route.entries.length > 1) {
    const index = route.entries.length - 1;
    ({ route } = await call("route_remove", {
      role: "assistant",
      index,
      key: route.entries[index].key,
    }));
  }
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
  return sw?.on && ai && health?.on && health.companies.includes(ai.id)
    ? `. When you ask the assistant about it, the figures that fit go to ${WHO[ai.id].name}.`
    : ", and PM’s assistant and other AI don’t see it.";
};
/** What the settings say beside "PM's assistant". */
export const aiWords = () =>
  !S.as.sw?.on ? "Off" : S.as.ai ? `On, with ${WHO[S.as.ai.id].name}` : "On, but it has no AI yet";

const small = (L, x) => p(`font-size: 14px; line-height: 1.45; color: ${L.t.ink3}`, x);
/** What stops the model that is chosen, if something does. */
function trouble(A) {
  const s = A.ai?.row;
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
                A.ai ? `${WHO[A.ai.id].name}, ${esc(A.ai.name)}` : "Needs a key of yours",
                "Ai",
              ) +
              (bad ? p(`padding: 10px 0 0; color: ${L.t.st_due}`, bad) : "") +
              (A.ai
                ? setRow(
                    L,
                    "trend",
                    "Most it may spend in a day",
                    A.limit?.limit_usd == null
                      ? "No limit"
                      : `$${A.limit.limit_usd}, $${A.limit.spent_today_usd.toFixed(2)} used today`,
                    "AiLimit",
                  ) +
                  setRow(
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
                `Your tasks, projects, calendar and notes. For each question, PM picks what fits and sends only that, with your words, to ${esc(who())}.`,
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
                    `Sleep, steps and the body go to ${WHO[A.ai.id].name} when you ask about them`,
                    "",
                    sw(
                      L,
                      A.health?.on && A.health.companies.includes(A.ai.id),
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
                "Ask about your own things, have tasks and events moved, or have a mail written. It never looks on the web by itself. It needs a key of yours from a company whose AI you choose.",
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
          "The phone is too small for a model that does this well. So the assistant asks a company, with a key of yours. You pay them for what you use, and PM has no part in it.",
        ) +
          IDS.map(one).join("") +
          (A.ai ? setRow(L, "list", "Model", esc(A.ai.name), "!aimodels") : ""),
      ),
  );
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
              "The key stays on this phone, in Android’s own key store. It isn’t copied to your laptop.",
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
      if (on) await call("set_assistant_health", { enabled: true });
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
  async aidrop(id) {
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
    await call("set_daily_limit", { provider: S.as.ai.id, usd: x ? +x : null });
    await loadAi();
    S.sheet = null;
  },
});
