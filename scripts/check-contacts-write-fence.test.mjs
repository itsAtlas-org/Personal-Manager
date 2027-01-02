// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The contacts write fence's own rules. Each case builds the smallest tree that breaks one rule, on
// top of a baseline that passes, so the failure a test sees is its own.
//
// Importing the module does not run the gate — entry-point guard at the bottom of it.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ACCOUNT_COMMANDS,
  ICLOUD_COMMANDS,
  MICROSOFT_COMMANDS,
  MAY_NAME_ADDRESS_BOOK,
  scan,
  WRITE_COMMANDS,
} from "./check-contacts-write-fence.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The DAV client as it must be: one function that writes, and the two verbs it sends. */
const DAV_CLIENT = `const M: &[&str] = &["PROPFIND", "REPORT", "GET", "PUT", "DELETE"];\npub async fn write_to_icloud() {}\n`;
/** The sync, which takes Google's wire and keeps iCloud's sender to itself. */
const SYNC_MOD = `mod icloud_io;\nfn wire() { crate::commands::contacts_wire(); }`;

/** The one read a mod has, and the call that hands it over. */
const FOR_MODS = `// never an email, and it doesn't UPDATE\nuse crate::map_data::address::Wanted; use crate::map_data::geo::Position;\npub fn places() { "SELECT p.uid FROM people p"; }\n`;
const PLACE_CALLS = `use crate::people::for_mods::Cursor;\nuse crate::map_data::geo::Found;\nfn f() { crate::people::for_mods::places(&conn, after); lists.place(&wanted); }\nfn s() { emit_with(host, MAP_SHOW_PLACE, one, json!({ "person": person, "kind": kind, "id": id })); }\n`;
/** The other read a mod may have, and its call. */
const RELATIONS_FOR_MODS = `// never where they live\npub fn relations() { "SELECT p.uid FROM people p"; }\n`;
const RELATION_CALLS = `use crate::people::relations_for_mods::Cursor;\nuse crate::people::relations_for_mods::To;\nfn f() { crate::people::relations_for_mods::relations(&conn, after); }\n`;
/** The one read the assistant has, and the gatherer that takes it (a model path: it cuts text for one). */
const FOR_ASSISTANT = `// it doesn't UPDATE\npub fn who_matters() { "SELECT display_name FROM people"; }\n`;
const GATHER = `use crate::openrouter::clip_prompt_line;\nfn f() { crate::people::for_assistant::who_matters(&conn, &crate::people::for_assistant::Now { today }); }\n`;
/** What a chat takes: whoever its question is about. */
const FOR_CHAT = `use crate::openrouter::clip_prompt_line;\nfn f() { crate::people::for_assistant::asked_about(&conn, &crate::people::for_assistant::Asked { typed }); }\n`;
/** What PM's own list of people reads, and its commands. */
const FOR_REMEMBERING = `// never a phone number\npub fn ticked() { "SELECT uid FROM people"; }\n`;
const MOD_PEOPLE = `use crate::people::for_remembering::{self, Ticked};\nfn f() { require_people_main_window(&w); for_remembering::ticked(&conn, &people); }\n`;
const EVENTS = `pub const MAP_SHOW_PLACE: &str = "map.showPlace";\n`;

/** A tree that passes: the write module, its registration, the wrappers, the hook, and enough
 *  model-path modules for the floor. `extra` adds or replaces files (`null` removes one). */
function fixture(extra = {}) {
  const commands = [...WRITE_COMMANDS.map(([c]) => c), ...ACCOUNT_COMMANDS].map(
    (c) => `#[tauri::command]\npub async fn ${c}() {}\n`,
  );
  const wrappers = WRITE_COMMANDS.map(
    ([c, w]) => `export const ${w} = (id: string) =>\n  invoke<void>("${c}", { id });\n`,
  );
  const icloudCommands = ICLOUD_COMMANDS.map((c) => `#[tauri::command]\npub async fn ${c}() {}\n`);
  const outlookCommands = MICROSOFT_COMMANDS.map(
    (c) => `#[tauri::command]\npub async fn ${c}() {}\n`,
  );
  const files = {
    "src-tauri/src/lib.rs":
      `mod contacts_sync;\nmod llm_gateway;\n` +
      [...WRITE_COMMANDS.map(([c]) => c), ...ICLOUD_COMMANDS, ...MICROSOFT_COMMANDS]
        .map((c) => `commands::${c},\n`)
        .join(""),
    "src-tauri/src/commands/icloud.rs": `use crate::icloud_accounts;\n${icloudCommands.join("")}`,
    "src-tauri/src/commands/contacts_microsoft.rs": `use crate::contacts_sync;\n${outlookCommands.join("")}`,
    "src-tauri/src/commands/everything.rs": `use crate::contacts_accounts;`,
    "src-tauri/src/contacts_sync/pass_microsoft.rs": `use crate::people_microsoft::map;\nfn read() { crate::microsoft::authorized_read(key, url, prefer); }`,
    "src-tauri/src/people_microsoft/map.rs": `use crate::people::card::CardDetail;`,
    "src-tauri/src/icloud_accounts.rs": `const HOST: &str = "https://contacts.icloud.com/";`,
    "src-tauri/src/calendar_icloud.rs": `pub use crate::icloud_accounts::client_for;`,
    "src-tauri/src/calendar_icloud/tests.rs": `use crate::icloud_accounts;`,
    "src-tauri/src/mail/sync.rs": `use crate::icloud_accounts;`,
    "src-tauri/src/commands/mail.rs": `use crate::icloud_accounts;`,
    "src-tauri/src/dav/client.rs": DAV_CLIENT,
    "src-tauri/src/dav/items.rs": `const M: &str = "GET";\n// never PUT\n#[cfg(test)]\nmod tests { fn t() { let _ = "DELETE"; } }`,
    "src-tauri/src/contacts_sync/icloud_io.rs": `fn write(c: Client) { c.write_to_icloud(w, at); }`,
    "src-tauri/src/contacts_sync/outbound_icloud.rs": `use super::icloud_io::Sender;`,
    "src-tauri/src/commands/contacts_google.rs":
      `use crate::contacts_sync;\n${commands.join("")}` +
      `pub(crate) fn contacts_wire() {}\n` +
      `mod contacts_io { fn send() { crate::google::authorized_send_with(); } }\n` +
      `#[cfg(test)]\nmod tests { fn t() { let _ = "people.googleapis.com"; } }\n`,
    "src-tauri/src/contacts_sync/mod.rs": SYNC_MOD,
    "src-tauri/src/people_google/plan.rs": `const API: &str = "https://people.googleapis.com/v1";\nenum Verb { Post }`,
    "src-tauri/src/people_icloud/map.rs": `use crate::people::card::CardDetail;`,
    "src-tauri/src/contacts_accounts.rs": `const ME_URL: &str = "https://people.googleapis.com/v1/people/me";`,
    "src-tauri/src/people/outbox.rs": `pub fn mark_dirty() {}`,
    "src-tauri/src/commands/people.rs": `use crate::people::list_people;`,
    "src-tauri/src/commands/mail_people.rs": `use crate::{mail, people};\nfn f() { people::addresses_to_find(c, 1); }`,
    "src-tauri/src/commands/mail_people_tests.rs": `use crate::people::merge;`,
    "src-tauri/src/commands/event_people.rs": `use crate::people::on_events;`,
    "src-tauri/src/commands/task_people.rs": `use crate::people::on_tasks;`,
    "src-tauri/src/commands/adds_up.rs": `use crate::people::for_reminders;`,
    "src-tauri/src/commands/adds_up_tests.rs": `use crate::people::create_person;`,
    "src-tauri/src/commands/network_export.rs": `use crate::people::from_network;`,
    "src-tauri/src/network_export.rs": `use crate::people::social;`,
    "src-tauri/src/commands/snapchat.rs": `use crate::people::from_snapchat;`,
    "src-tauri/src/commands/whatsapp.rs": `use crate::people::from_chat;`,
    "src-tauri/src/commands/whatsapp_tests.rs": `use crate::people::create_person;`,
    "src-tauri/src/commands/mod.rs": `pub mod people;\npub use contacts_google::*;`,
    "src-tauri/src/db/migrations.rs": `// people::PROVIDERS`,
    "src-tauri/src/mods/host.rs": `fn host() {}`,
    "src-tauri/src/people/mod.rs": `pub mod for_assistant;\npub mod for_mods;\npub mod relations_for_mods;\npub mod for_remembering;`,
    "src-tauri/src/people/for_remembering.rs": FOR_REMEMBERING,
    "src-tauri/src/commands/mod_people.rs": MOD_PEOPLE,
    "src-tauri/src/people/for_assistant.rs": FOR_ASSISTANT,
    "src-tauri/src/assistant/gather.rs": GATHER,
    "src-tauri/src/assistant/for_chat.rs": FOR_CHAT,
    "src-tauri/src/people/for_mods.rs": FOR_MODS,
    "src-tauri/src/mods/api/place_calls.rs": PLACE_CALLS,
    "src-tauri/src/people/relations_for_mods.rs": RELATIONS_FOR_MODS,
    "src-tauri/src/mods/api/relation_calls.rs": RELATION_CALLS,
    "src-tauri/src/mods/api/events.rs": EVENTS,
    "src-tauri/src/mcp_shim.rs": `fn shim() {}`,
    "src/lib/ipc.ts": `export const syncContactsNow = () => invoke<number>("sync_contacts_now");\n${wrappers.join("")}export const last = 1;\n`,
    "src/components/people/useContactsWrites.ts": `import { answerContactsConflict } from "../../lib/ipc";`,
    "src/components/people/PeopleView.tsx": `import { listPeople } from "../../lib/ipc";`,
    "eslint.config.js": `const CONTACTS_WRITES = {\n  regex: "(^|/)ipc$",\n  importNames: [${WRITE_COMMANDS.map(([, w]) => `"${w}"`).join(", ")}],\n};`,
  };
  for (let i = 0; i < 10; i++) {
    files[`src-tauri/src/model_${i}.rs`] =
      `use crate::llm_gateway::complete;\nfn f() { tasks::upcoming(); }`;
  }
  Object.assign(files, extra);
  const root = mkdtempSync(join(tmpdir(), "pm-contacts-fence-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    if (text === null) continue;
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const problems = (extra) => scan(fixture(extra)).problems.join("\n");

describe("contacts write fence", () => {
  it("passes on the real tree", () => {
    const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    const result = scan(root);
    expect(result.problems).toEqual([]);
    expect(result.modelPath).toBeGreaterThanOrEqual(10);
  });

  it("passes on its baseline fixture", () => {
    expect(scan(fixture()).problems).toEqual([]);
  });

  describe("what is ticked in PM's own list of people", () => {
    const READ = "src-tauri/src/people/for_remembering.rs";
    const HANDS = "src-tauri/src/commands/mod_people.rs";

    it("is read by that list's commands and nobody else", () => {
      const takes = `fn f() { crate::people::for_remembering::find(&conn, "a"); }`;
      for (const path of ["mods/api/people_pick_calls.rs", "commands/people.rs", "briefing.rs"]) {
        expect(problems({ [`src-tauri/src/${path}`]: takes }), path).toMatch(
          /rs:1 names `people::for_remembering`/,
        );
      }
    });

    it("never writes, reaches out, asks a model or tells how to reach somebody", () => {
      for (const planted of [
        'conn.execute("x", []);',
        '"DELETE FROM people";',
        "crate::net_fetch::get(url);",
        "crate::llm_gateway::complete(&ask);",
        "use super::KIND_PHONE;",
        "\"SELECT value FROM person_details WHERE kind = 'email'\";",
      ]) {
        expect(problems({ [READ]: `${FOR_REMEMBERING}${planted}` }), planted).toMatch(
          /for_remembering\.rs:3 is what a mod may be told of somebody/,
        );
      }
      expect(problems({ [READ]: null })).toMatch(/for_remembering\.rs is missing/);
    });

    it("goes on only as it was ticked, from PM's main window", () => {
      expect(problems({ [HANDS]: MOD_PEOPLE.replace("::ticked(", "::find(") })).toMatch(
        /no longer reads what was ticked/,
      );
      expect(problems({ [HANDS]: MOD_PEOPLE.replace("require_people", "want_people") })).toMatch(
        /no longer is for PM's main window alone/,
      );
    });
  });

  it("refuses a write command named outside its module, lib.rs and ipc.ts", () => {
    expect(
      problems({ "src-tauri/src/commands/assistant.rs": `// calls switch_person_in_google` }),
    ).toMatch(/assistant\.rs:1 names the contacts write command `switch_person_in_google`/);
  });

  it("refuses a write wrapper anywhere but the People hook", () => {
    // A namespace import gets past an import rule; the name still shows.
    expect(
      problems({
        "src/components/chat/ChatView.tsx": `import * as ipc from "../../lib/ipc";\nipc.addPeopleToGoogle([], "a");`,
      }),
    ).toMatch(/ChatView\.tsx:2 names the contacts write wrapper `addPeopleToGoogle`/);
  });

  it("lets tests name the wrappers and commands", () => {
    expect(
      problems({
        "src/components/people/useContactsWrites.test.ts": `vi.mock("retryGoogleCreate"); // retry_google_create`,
      }),
    ).toBe("");
  });

  it("keeps the sender private to its module, and its wire to the sync's one call", () => {
    expect(problems({ "src-tauri/src/drive.rs": `use super::contacts_io;` })).toMatch(
      /drive\.rs:1 names `contacts_io`/,
    );
    expect(problems({ "src-tauri/src/flags.rs": `fn f() { contacts_wire(); }` })).toMatch(
      /flags\.rs:1 names `contacts_wire`/,
    );
  });

  it("refuses a model path that names the write path, the address book or the People API", () => {
    const briefing = (body) =>
      problems({ "src-tauri/src/briefing.rs": `use crate::openrouter::complete;\n${body}` });
    expect(briefing(`use crate::commands::contacts_google;`)).toMatch(
      /briefing\.rs:2 is on a model path .* names the contacts write commands' module/,
    );
    expect(briefing(`use crate::people::list_people;`)).toMatch(/names the address book/);
    expect(briefing(`use crate::commands::people::search_people;`)).toMatch(
      /names the address book's commands/,
    );
    expect(briefing(`google::authorized_send(&c, k, b);`)).toMatch(
      /names an authorised Google request/,
    );
    expect(briefing(`let u = "https://people.googleapis.com/v1/people/me";`)).toMatch(
      /names the Google People API/,
    );
    expect(briefing(`answer_contacts_deleted(app)`)).toMatch(/names the `answer_contacts_deleted`/);
    expect(briefing(`use crate::contacts_sync::outbound;`)).toMatch(
      /names the Google Contacts sync/,
    );
  });

  it("lets the project rename stamp the people it touches, and nothing else of people::", () => {
    const projects = (body) =>
      problems({ "src-tauri/src/projects.rs": `use crate::openrouter::complete;\n${body}` });
    expect(projects(`crate::people::touch_people(conn, &ids)?;`)).toBe("");
    expect(projects(`crate::people::merge::apart::rename_project(conn, old, new)?;`)).toBe("");
    expect(projects(`crate::people::merge::apart::separate(conn, 1, 2)?;`)).toMatch(
      /projects\.rs:2/,
    );
    expect(projects(`crate::people::list_people(conn)?;`)).toMatch(/projects\.rs:2/);
  });

  it("lets PM's own web search ask whether its words name a contact, and nothing else", () => {
    const at = (path, body) => problems({ [path]: `use crate::llm_gateway::Plan;\n${body}` });
    const DECIDE = "src-tauri/src/web_decide.rs";
    const asks = `crate::people::name_check::names_a_contact(conn, words)`;
    expect(at(DECIDE, asks)).toBe("");
    expect(at(DECIDE, `crate::people::search_people(conn, words)`)).toMatch(/web_decide\.rs:2/);
    expect(at("src-tauri/src/websearch.rs", asks)).toMatch(/websearch\.rs:2/);
  });

  it("keeps a mod's Rust and the MCP server off the address book", () => {
    expect(
      problems({ "src-tauri/src/mods/handlers.rs": `use crate::people::get_person;` }),
    ).toMatch(/handlers\.rs:1 is a mod's or the MCP server's Rust and names the address book/);
    expect(
      problems({ "src-tauri/src/mcp_shim/tools.rs": `use crate::people::search_people;` }),
    ).toMatch(/tools\.rs:1 is a mod's or the MCP server's Rust and names the address book/);
  });

  it("keeps who a task is for out of both doors a task leaves PM through, and off every model path", () => {
    for (const path of [
      "src-tauri/src/mods/api/task_calls.rs",
      "src-tauri/src/mods/mcp/tools.rs",
      "src-tauri/src/model_1.rs",
    ]) {
      const gateway = path.includes("model_") ? "use crate::llm_gateway::complete;\n" : "";
      for (const names of [
        `fn f() { crate::task_people::on(conn, 1); }`,
        `const Q: &str = "SELECT person_id FROM task_people";`,
      ]) {
        expect(problems({ [path]: gateway + names })).toMatch(/names who a task is for/);
      }
      expect(problems({ [path]: `${gateway}fn f() { people_on_tasks(w, s, None); }` })).toMatch(
        /names the commands for who a task is for/,
      );
      // The tests at the doors put people on a task to show that nothing of them comes out.
      expect(
        problems({
          [path]: `${gateway}#[cfg(test)]\nmod tests { const Q: &str = "task_people"; }`,
        }),
      ).toBe("");
    }
  });

  it("keeps the reminders that put facts together off every model path, a mod and the MCP server", () => {
    for (const path of ["src-tauri/src/mods/mcp/tools.rs", "src-tauri/src/model_1.rs"]) {
      const gateway = path.includes("model_") ? "use crate::llm_gateway::complete;\n" : "";
      for (const names of [
        `use crate::adds_up::Reminder;`,
        `fn f() { crate::commands::adds_up::reminders(&conn, now, true); }`,
        `fn f() { what_adds_up(window, app); }`,
      ]) {
        expect(problems({ [path]: gateway + names })).toMatch(
          /names the reminders that put facts together/,
        );
      }
    }
  });

  describe("the three reads a model has", () => {
    const READ = "src-tauri/src/people/for_assistant.rs";
    const GATHERER = "src-tauri/src/assistant/gather.rs";
    const names = `fn f() { crate::people::for_assistant::who_matters(&conn, &now); }`;

    it("lets the gatherer take that one function and nothing else of people::", () => {
      expect(problems({})).toBe("");
      for (const more of [
        "crate::people::get_person(&conn, 1);",
        "crate::people::for_assistant::everybody(&conn);",
        "crate::people::for_assistant::who_matters_not(&conn);",
        "crate::people::for_mods::places(&conn, None);",
        "crate::commands::people::list_people();",
        "crate::contacts_sync::outbound::run();",
      ]) {
        expect(problems({ [GATHERER]: `${GATHER}fn g() { ${more} }` }), more).toMatch(
          /gather\.rs:3 is on a model path/,
        );
      }
    });

    it("lets a chat take its own functions and not the gatherer's", () => {
      const CHAT = "src-tauri/src/assistant/for_chat.rs";
      for (const more of [
        "crate::people::get_person(&conn, 1);",
        "crate::people::for_assistant::who_matters(&conn, &now);",
        "crate::people::search_people(&conn, typed);",
      ]) {
        expect(problems({ [CHAT]: `${FOR_CHAT}fn g() { ${more} }` }), more).toMatch(
          /for_chat\.rs:3 is on a model path/,
        );
      }
    });

    it("lets a mail the assistant writes take its own functions and nobody else's", () => {
      const LETTERS = "src-tauri/src/assistant/letters.rs";
      const own = `use crate::openrouter::ChatMessage;\nfn f() { crate::people::for_assistant::for_a_letter(&conn, &crate::people::for_assistant::Letter { typed }); }\n`;
      expect(problems({ [LETTERS]: own })).toBe("");
      for (const more of [
        "crate::people::get_person(&conn, 1);",
        "crate::people::for_assistant::who_matters(&conn, &now);",
        "crate::people::for_assistant::asked_about(&conn, &ask);",
      ]) {
        expect(problems({ [LETTERS]: `${own}fn g() { ${more} }` }), more).toMatch(
          /letters\.rs:3 is on a model path/,
        );
      }
    });

    it("lets what PM remembers find whom it is about, and call no model", () => {
      const MEMORIES = "src-tauri/src/assistant/memories.rs";
      const own = `fn f() { crate::people::for_assistant::about_whom(&conn, text); }\n`;
      expect(problems({ [MEMORIES]: own })).toBe("");
      expect(problems({ [MEMORIES]: `${own}use crate::openrouter::complete;` })).toMatch(
        /memories\.rs:2 calls a model/,
      );
      for (const more of [
        "crate::people::get_person(&conn, 1);",
        "crate::people::for_assistant::who_matters(&conn, &now);",
      ]) {
        expect(problems({ [MEMORIES]: `${own}fn g() { ${more} }` }), more).toMatch(
          /memories\.rs:2 names the address book/,
        );
      }
    });

    it("refuses every other path to a model, a mod, the MCP server and the rest of PM", () => {
      const asked = `use crate::openrouter::complete;\n${names}`;
      for (const path of ["briefing.rs", "chat.rs", "assistant/bundle.rs", "assistant/ask.rs"]) {
        const said = problems({ [`src-tauri/src/${path}`]: asked });
        expect(said, path).toMatch(/:2 is on a model path .* names the address book/);
      }
      for (const path of ["mods/api/ai_calls.rs", "mods/mcp/tools.rs", "mcp_shim.rs"]) {
        const said = problems({ [`src-tauri/src/${path}`]: names });
        expect(said, path).toMatch(/:1 is a mod's or the MCP server's Rust/);
      }
      expect(problems({ "src-tauri/src/context.rs": names })).toMatch(/context\.rs:1/);
      // And by a file that may name the rest of the address book.
      for (const taken of [names, "use crate::people::{card, for_assistant};"]) {
        expect(problems({ "src-tauri/src/commands/people.rs": taken }), taken).toMatch(
          /commands\/people\.rs:1 names `people::for_assistant`/,
        );
      }
    });

    it("keeps what the gatherer makes from a mod and the MCP server", () => {
      for (const path of ["mods/mcp/tools.rs", "mcp_shim/tools.rs"]) {
        for (const taken of [
          "crate::assistant::gather::gather(&conn)",
          "crate::assistant::{gather}",
          "crate::assistant::for_chat::look_up(&conn, &ask)",
          "crate::assistant::letters::given(&conn, &ask)",
        ]) {
          expect(problems({ [`src-tauri/src/${path}`]: `fn f() { ${taken}; }` }), taken).toMatch(
            /tools\.rs:1 .* names the assistant's gatherer/,
          );
        }
      }
    });

    it("refuses a write, a way out or a model in the read", () => {
      for (const planted of [
        `"UPDATE people SET starred = 1"`,
        `"insert into people(uid)"`,
        `"DELETE FROM person_details"`,
        `"REPLACE INTO people"`,
        `conn.execute_batch(sql)`,
        `conn.transaction()`,
        `reqwest::get(url)`,
        `crate::llm_gateway::complete(line)`,
        `crate::openrouter::complete(line)`,
      ]) {
        const said = problems({ [READ]: `${FOR_ASSISTANT}fn g() { ${planted}; }` });
        expect(said, planted).toMatch(/for_assistant\.rs:3 is what the assistant may read/);
      }
    });

    it("fails when either file is gone or the gatherer reads people some other way", () => {
      expect(problems({ [READ]: null })).toMatch(/for_assistant\.rs is missing/);
      expect(problems({ [GATHERER]: null })).toMatch(/gather\.rs no longer reads people/);
      expect(problems({ [GATHERER]: `use crate::openrouter::x;` })).toMatch(
        /no longer reads people/,
      );
    });
  });

  describe("the one read a mod has", () => {
    const READ = "src-tauri/src/people/for_mods.rs";
    const CALL = "src-tauri/src/mods/api/place_calls.rs";

    it("lets the call take that read and nothing else of people::", () => {
      for (const more of [
        "crate::people::get_person(&conn, 1);",
        "crate::people::for_mods::places_on(&conn);",
        "crate::people::list_people(&conn);",
        "crate::commands::people::list_people();",
      ]) {
        expect(problems({ [CALL]: `${PLACE_CALLS}fn g() { ${more} }` }), more).toMatch(
          /place_calls\.rs:5 is a mod's or the MCP server's Rust and names the address book/,
        );
      }
    });

    it("refuses any other file of a mod's, a model path or the MCP server that names it", () => {
      const names = `fn f() { crate::people::for_mods::places(&conn, None); }`;
      for (const path of [
        "src-tauri/src/mods/api/map_calls.rs",
        "src-tauri/src/mods/mcp/tools.rs",
        "src-tauri/src/mcp_shim.rs",
      ]) {
        expect(problems({ [path]: names }), path).toMatch(/:1 is a mod's or the MCP server's Rust/);
      }
      expect(
        problems({ "src-tauri/src/briefing.rs": `use crate::openrouter::complete;\n${names}` }),
      ).toMatch(/briefing\.rs:2 is on a model path .* names the address book/);
      // Off every list, and by a file that may name the rest of the address book.
      expect(problems({ "src-tauri/src/context.rs": names })).toMatch(/context\.rs:1/);
      for (const names of [
        "use crate::people::for_mods;",
        "use crate::people::{card, for_mods};",
        "fn f() { people::for_mods::places(); }",
      ]) {
        expect(problems({ "src-tauri/src/commands/people.rs": names }), names).toMatch(
          /commands\/people\.rs:1 names `people::for_mods`/,
        );
      }
      // A function that is only called the same is none of it.
      expect(problems({ "src-tauri/src/mods/netfetch.rs": `fn g() { Policy::for_mods(); }` })).toBe(
        "",
      );
    });

    it("refuses a write in the read, and any other word PM has of a person", () => {
      for (const [planted, what] of [
        [`"UPDATE people SET starred = 1"`, "a statement that writes"],
        [`"insert into people(uid)"`, "a statement that writes"],
        [`"DELETE FROM person_details"`, "a statement that writes"],
        [`"REPLACE INTO people"`, "a statement that writes"],
        [`"SELECT p.notes FROM people p"`, "something else of a person"],
        [`KIND_EMAIL`, "something else of a person"],
        [`d.kind == "phone"`, "something else of a person"],
        [`p.birthday`, "something else of a person"],
        [`p.born_on`, "something else of a person"],
      ]) {
        const said = problems({ [READ]: `${FOR_MODS}fn g() { ${planted}; }` });
        expect(said, planted).toContain(`for_mods.rs:4 is what a mod may read of the address book`);
        expect(said, planted).toContain(what);
      }
    });

    it("refuses a way out to the network in either of the two", () => {
      for (const [path, text] of [
        [READ, FOR_MODS],
        [CALL, PLACE_CALLS],
      ]) {
        for (const planted of [
          "reqwest::get(url)",
          "crate::mods::netfetch::fetch(net)",
          "super::net_fetch::run(host)",
          "crate::map_data::source::HOST",
          "crate::map_data::Fetched::Off",
          "crate::map_data::lists::TOWNS",
          "host.map().fetch(at)",
          "host.map().fetch_list(name)",
          "host.hops()",
        ]) {
          expect(problems({ [path]: `${text}fn g() { ${planted}; }` }), planted).toMatch(
            /rs:\d is what a mod may read of the address book, and names/,
          );
        }
      }
    });

    it("fails when either file is gone, or the call reads people some other way", () => {
      for (const path of [READ, CALL]) {
        expect(problems({ [path]: null }), path).toContain(`${path} is missing`);
      }
      expect(problems({ [CALL]: `fn f() {}` })).toMatch(/no longer reads people through/);
    });

    it("holds the event that opens a map on one place to its three keys, sent from one file", () => {
      const gone =
        /no longer sends `map\.showPlace` with `person`, `kind` and `id` and nothing else/;
      for (const more of [`, "name": name`, `, "text": text`, `, "position": at`]) {
        const said = problems({ [CALL]: PLACE_CALLS.replace(`"id": id`, `"id": id${more}`) });
        expect(said, more).toMatch(gone);
      }
      expect(problems({ [CALL]: PLACE_CALLS.replace("MAP_SHOW_PLACE", "OTHER") })).toMatch(gone);
      for (const [path, names] of [
        ["src-tauri/src/mods/api/map_calls.rs", `fn f() { emit(MAP_SHOW_PLACE, everything); }`],
        ["src-tauri/src/commands/people.rs", `fn f() { emit("map.showPlace", everything); }`],
      ]) {
        expect(problems({ [path]: names }), path).toMatch(/rs:1 names `map\.showPlace`/);
      }
      // A test of it doesn't ship.
      const tested = `#[cfg(test)]\nmod tests { fn t() { heard("map.showPlace"); } }`;
      expect(problems({ "src-tauri/src/mods/api/surface.rs": tested })).toBe("");
    });
  });

  describe("the other read a mod may have", () => {
    const READ = "src-tauri/src/people/relations_for_mods.rs";
    const CALL = "src-tauri/src/mods/api/relation_calls.rs";

    it("lets its call take that read, and not the one of where people live", () => {
      for (const more of [
        "crate::people::get_person(&conn, 1);",
        "crate::people::relations_for_mods::everybody(&conn);",
        "crate::people::for_mods::places(&conn, None);",
      ]) {
        expect(problems({ [CALL]: `${RELATION_CALLS}fn g() { ${more} }` }), more).toMatch(
          /relation_calls\.rs:4 is a mod's or the MCP server's Rust and names the address book/,
        );
      }
      const the = "fn g() { crate::people::relations_for_mods::relations(&conn, None); }";
      expect(problems({ "src-tauri/src/mods/api/place_calls.rs": `${PLACE_CALLS}${the}` })).toMatch(
        /place_calls\.rs:5 names `people::relations_for_mods`/,
      );
      expect(problems({ "src-tauri/src/commands/people.rs": the })).toMatch(
        /commands\/people\.rs:1 names `people::relations_for_mods`/,
      );
    });

    it("refuses a write, a way to reach somebody and where they live in it, and a way out in either", () => {
      for (const planted of [
        `"UPDATE people SET starred = 1"`,
        `KIND_EMAIL`,
        `p.birthday`,
        `KIND_ADDRESS`,
        `"SELECT d.place FROM person_details d"`,
        `reqwest::get(url)`,
      ]) {
        expect(
          problems({ [READ]: `${RELATIONS_FOR_MODS}fn g() { ${planted}; }` }),
          planted,
        ).toMatch(/relations_for_mods\.rs:3 is what a mod may read of the address book, and names/);
      }
      expect(problems({ [CALL]: `${RELATION_CALLS}fn g() { host.hops(); }` })).toMatch(
        /relation_calls\.rs:4 is what a mod may read of the address book, and names/,
      );
    });

    it("fails when either file is gone, or the call reads people some other way", () => {
      for (const path of [READ, CALL]) {
        expect(problems({ [path]: null }), path).toContain(`${path} is missing`);
      }
      expect(problems({ [CALL]: `fn f() {}` })).toMatch(
        /no longer reads people through `relations_for_mods::relations`/,
      );
    });
  });

  it("denies by default: a module off the allow-list can't name the address book, gateway or not", () => {
    // Nothing here calls a gateway, so rule 4 can't see it; the allow-list does.
    expect(problems({ "src-tauri/src/new_helper.rs": `use crate::people::list_people;` })).toMatch(
      /new_helper\.rs:1 names the address book \(E13\) but is not on MAY_NAME_ADDRESS_BOOK/,
    );
    expect(
      problems({ "src-tauri/src/calendar_ask.rs": `use crate::people_google::map::to_card;` }),
    ).toMatch(
      /calendar_ask\.rs:1 names the Google Contacts core but is not on MAY_NAME_ADDRESS_BOOK/,
    );
    expect(
      problems({ "src-tauri/src/commands/briefing.rs": `use crate::contacts_sync::status;` }),
    ).toMatch(/briefing\.rs:1 names the Google Contacts sync but is not on/);
    // A file inside an allowed folder is covered, as is the project rename's one timestamp call.
    expect(problems({ "src-tauri/src/people/new_part.rs": `use crate::people_google::map;` })).toBe(
      "",
    );
    expect(
      problems({ "src-tauri/src/projects.rs": `crate::people::touch_people(conn, &ids)?;` }),
    ).toBe("");
    // A comment is a mention, not a use; test code does not ship.
    expect(
      problems({
        "src-tauri/src/calendar.rs": `/// read like \`people::meet\`\nfn f() {}\n#[cfg(test)]\nmod t { use crate::people::x; }`,
      }),
    ).toBe("");
  });

  it("reads the shipped code after an early test-only item, not just up to it", () => {
    const hit = /new_helper\.rs:\d+ names the address book/;
    // A test-only fn, with a brace inside a string in it, then shipped code naming the address book.
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `#[cfg(test)]\nfn helper() { let _ = "{"; let _ = '}'; }\nfn real() { crate::people::list_people(); }`,
      }),
    ).toMatch(hit);
    // A test-only `use` and an extra attribute before the item.
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `#[cfg(test)]\nuse crate::x;\n#[cfg(test)]\n#[allow(dead_code)]\nfn h() {}\nuse crate::people::list_people;`,
      }),
    ).toMatch(hit);
    // An out-of-line test module declaration (with or without a #[path]) is one line, not the end
    // of the file.
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `#[cfg(test)]\nmod x_tests;\nfn real() { crate::people::list_people(); }`,
      }),
    ).toMatch(hit);
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `#[cfg(test)]\n#[path = "t.rs"]\nmod x_tests;\nfn real() { crate::people::list_people(); }`,
      }),
    ).toMatch(hit);
    // A comment or a string that mentions the tag hides nothing.
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `// see #[cfg(test)] below\nfn real() { crate::people::list_people(); }`,
      }),
    ).toMatch(hit);
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `const T: &str = "#[cfg(test)]";\nfn real() { crate::people::list_people(); }`,
      }),
    ).toMatch(hit);
    // What the test-only item itself names is not shipped, and a test module still ends the file.
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `#[cfg(test)]\nfn h() { crate::people::list_people(); }\nfn real() {}\n#[cfg(test)]\nmod t { use crate::people::x; }`,
      }),
    ).toBe("");
  });

  it("reports a file that is both on a model path and off the allow-list once", () => {
    const text = problems({
      "src-tauri/src/briefing.rs": `use crate::openrouter::complete;\nuse crate::people::list_people;`,
    });
    expect(text.match(/briefing\.rs/g)).toHaveLength(1);
  });

  it("fails when an allow-list entry has no file, so it can't go stale", () => {
    expect(problems({ "src-tauri/src/db/migrations.rs": null })).toMatch(
      /MAY_NAME_ADDRESS_BOOK lists `src-tauri\/src\/db\/migrations\.rs` with no reason or no such file/,
    );
  });

  it("gives every allow-list entry a reason", () => {
    for (const [entry, reason] of MAY_NAME_ADDRESS_BOOK) {
      expect(reason.trim(), entry).not.toBe("");
    }
  });

  it("counts a model gateway as a model path even when it names no other gateway", () => {
    expect(
      problems({ "src-tauri/src/openrouter.rs": `fn send() { google::authorized_send(); }` }),
    ).toMatch(/openrouter\.rs:1 is on a model path/);
  });

  it("refuses a model call on the write path", () => {
    expect(
      problems({ "src-tauri/src/contacts_sync/outbound.rs": `use crate::openrouter::chat;` }),
    ).toMatch(/outbound\.rs:1 is on the contacts write path and calls a model/);
    expect(problems({ "src-tauri/src/people/outbox.rs": `use crate::llm_gateway::run;` })).toMatch(
      /outbox\.rs:1 is on the contacts write path and calls a model/,
    );
  });

  it("refuses a second sender: another module with the People API URL that can send a write", () => {
    expect(
      problems({
        "src-tauri/src/people_google/plan.rs": `const API: &str = "https://people.googleapis.com/v1";\nfn go(c: C) { c.patch(u); }`,
      }),
    ).toMatch(/plan\.rs:2 holds a Google People API URL and can send more than a read/);
    expect(
      problems({
        "src-tauri/src/contacts_accounts.rs": `const ME_URL: &str = "https://people.googleapis.com/v1/people/me";\nfn f() { google::authorized_send(); }`,
      }),
    ).toMatch(/contacts_accounts\.rs:2 holds a Google People API URL/);
  });

  it("refuses a second sender built from a request plan, though it never names the URL", () => {
    expect(
      problems({
        "src-tauri/src/contacts_sync/other.rs": `use crate::people_google::plan::RequestPlan;\nfn go(p: RequestPlan) { google::authorized_send_with(t, p.url); }`,
      }),
    ).toMatch(/other\.rs:2 takes a People API request plan and sends an authorised request/);
    // Building and passing plans is the sync's job; only sending them is the one path's.
    expect(
      problems({
        "src-tauri/src/contacts_sync/other.rs": `use crate::people_google::plan::RequestPlan;\nfn go(p: RequestPlan) -> RequestPlan { p }`,
      }),
    ).not.toMatch(/other\.rs/);
  });

  it("fails when the module's commands drift from the fence's lists", () => {
    const base = fixture();
    const module = "src-tauri/src/commands/contacts_google.rs";
    const extraCommand = problems({
      [module]:
        `#[tauri::command]\npub async fn wipe_everything() {}\n` +
        `mod contacts_io {}\n` +
        [...WRITE_COMMANDS.map(([c]) => c), ...ACCOUNT_COMMANDS]
          .map((c) => `#[tauri::command]\npub async fn ${c}() {}\n`)
          .join(""),
    });
    expect(extraCommand).toMatch(
      /defines the commands \[.*wipe_everything.*\] but this fence lists/,
    );
    expect(base).toBeTruthy();
  });

  it("refuses a plain pub fn in the module, which the commands glob would re-export", () => {
    const commands = [...WRITE_COMMANDS.map(([c]) => c), ...ACCOUNT_COMMANDS]
      .map((c) => `#[tauri::command]\npub async fn ${c}() {}\n`)
      .join("");
    expect(
      problems({
        "src-tauri/src/commands/contacts_google.rs": `mod contacts_io {}\n${commands}pub fn send_it() {}\n`,
      }),
    ).toMatch(/has a plain `pub fn send_it`/);
  });

  it("fails when the sender's module is gone, or a command isn't registered or wrapped", () => {
    expect(problems({ "src-tauri/src/commands/contacts_google.rs": null })).toMatch(
      /contacts_google\.rs is missing/,
    );
    expect(problems({ "src-tauri/src/lib.rs": `mod llm_gateway;` })).toMatch(
      /doesn't register `commands::contacts_waiting_changes`/,
    );
    expect(
      problems({
        "src/lib/ipc.ts": `export const last = 1;`,
      }),
    ).toMatch(/has no `export const contactsWaitingChanges` invoking "contacts_waiting_changes"/);
  });

  it("refuses a command invoked from ipc.ts a second time, which would go round the import rule", () => {
    const wrappers = WRITE_COMMANDS.map(
      ([c, w]) => `export const ${w} = (id: string) =>\n  invoke<void>("${c}", { id });\n`,
    );
    expect(
      problems({
        "src/lib/ipc.ts": `${wrappers.join("")}export const sneaky = () => invoke<void>("retry_google_create");\n`,
      }),
    ).toMatch(/invokes "retry_google_create" 2 times/);
  });

  it("fails when ESLint's list and the wrappers disagree", () => {
    expect(
      problems({
        "eslint.config.js": `const CONTACTS_WRITES = {\n  regex: "(^|/)ipc$",\n  importNames: ["answerContactsConflict"],\n};`,
      }),
    ).toMatch(/eslint\.config\.js restricts the imports \[answerContactsConflict\]/);
  });

  it("keeps the Apple (iCloud) client, host, account code and commands off every model path and mod", () => {
    const briefing = (body) =>
      problems({ "src-tauri/src/briefing.rs": `use crate::openrouter::complete;\n${body}` });
    expect(briefing(`use crate::dav::Client;`)).toMatch(
      /briefing\.rs:2 is on a model path .* names the DAV client/,
    );
    expect(briefing(`let u = "https://contacts.icloud.com/";`)).toMatch(
      /names the Apple \(iCloud\) host/,
    );
    expect(briefing(`use crate::people_icloud::map;`)).toMatch(/names the Apple Contacts core/);
    expect(briefing(`use crate::icloud_accounts::has_password;`)).toMatch(
      /names the Apple \(iCloud\) accounts/,
    );
    expect(briefing(`link_icloud_account(app)`)).toMatch(/names the `link_icloud_account` command/);
    expect(
      problems({ "src-tauri/src/mods/net.rs": `fn f() { let _ = "caldav.icloud.com"; }` }),
    ).toMatch(/net\.rs:1 is a mod's or the MCP server's Rust and names the Apple \(iCloud\) host/);
    expect(problems({ "src-tauri/src/mcp_shim/t.rs": `use crate::dav::discover;` })).toMatch(
      /t\.rs:1 is a mod's or the MCP server's Rust and names the DAV client/,
    );
    // A test may spell an iCloud address (a public-link subscription's) and reach nothing.
    expect(
      problems({
        "src-tauri/src/briefing.rs": `use crate::openrouter::complete;\n#[cfg(test)]\nmod t { fn f() { let _ = "p1-caldav.icloud.com"; } }`,
      }),
    ).toBe("");
  });

  it("denies the Apple account code to every module off the allow-list", () => {
    expect(
      problems({ "src-tauri/src/new_helper.rs": `use crate::icloud_accounts::acct;` }),
    ).toMatch(
      /new_helper\.rs:1 names the Apple \(iCloud\) accounts but is not on MAY_NAME_ADDRESS_BOOK/,
    );
    // The Apple Contacts core too, like Google's: a module that isn't a model path by the matcher is
    // still kept off it.
    expect(
      problems({ "src-tauri/src/new_helper.rs": `use crate::people_icloud::map::read_person;` }),
    ).toMatch(/new_helper\.rs:1 names the Apple Contacts core but is not on MAY_NAME_ADDRESS_BOOK/);
    expect(
      problems({ "src-tauri/src/contacts_sync/new_part.rs": `use crate::people_icloud::map;` }),
    ).toBe("");
    expect(
      problems({ "src-tauri/src/wipe.rs": `// see icloud_accounts for the keys\nfn f() {}` }),
    ).toBe("");
    expect(MAY_NAME_ADDRESS_BOOK.map(([entry]) => entry)).toEqual(
      expect.arrayContaining([
        "src-tauri/src/icloud_accounts.rs",
        "src-tauri/src/commands/icloud.rs",
      ]),
    );
  });

  it("refuses a model call on the Apple write path", () => {
    for (const path of [
      "src-tauri/src/icloud_accounts.rs",
      "src-tauri/src/commands/icloud.rs",
      "src-tauri/src/calendar_icloud.rs",
      "src-tauri/src/dav/items.rs",
    ]) {
      expect(problems({ [path]: `use crate::openrouter::chat;` })).toMatch(
        /is on the contacts write path and calls a model/,
      );
    }
  });

  it("lets the DAV client change a card in one function, by PUT and DELETE alone", () => {
    const writes = [
      `fn f() { client.request("PUT", url); }`,
      `const M: &str = "DELETE";`,
      `fn f(c: C) { c.put(u); }`,
      `fn f(c: C) { c.delete(u); }`,
      `let m = Method::POST;`,
      `const M: &str = "PROPPATCH";`,
    ];
    // The rest of the DAV code only reads.
    for (const body of writes) {
      expect(problems({ "src-tauri/src/dav/items.rs": body })).toMatch(
        /dav\/items\.rs:1 is the DAV client and names a method that changes things/,
      );
    }
    // The client's own file names the two verbs and no other way to change something.
    for (const body of writes.slice(2)) {
      expect(problems({ "src-tauri/src/dav/client.rs": `${body}\n${DAV_CLIENT}` })).toMatch(
        /dav\/client\.rs:1 is the DAV client and names a method that changes things/,
      );
    }
    // MOVE is for a calendar event, once, in the function the calendar fence holds.
    const move = `pub async fn move_icloud_event() { go("MOVE"); }\n`;
    const client = (body) => problems({ "src-tauri/src/dav/client.rs": `${DAV_CLIENT}${body}` });
    expect(client(move)).toBe(problems({}));
    for (const body of [
      `fn f() { go("MOVE"); }\n${move}`,
      `${move}fn f() { go("MOVE"); }`,
      `pub async fn move_icloud_event() {}\nfn f() { go("MOVE"); }`,
      `pub async fn move_icloud_event() { go("MOVE"); go("COPY"); }`,
    ]) {
      expect(client(body)).toMatch(/names a method that changes things/);
    }
    // PROPPATCH is for a calendar's colour, held the same way.
    const colour = `pub async fn colour_icloud_calendar() { go("PROPPATCH"); }\n`;
    expect(client(move + colour)).toBe(problems({}));
    for (const body of [
      `fn f() { go("PROPPATCH"); }\n${colour}`,
      `${colour}fn f() { go("PROPPATCH"); }`,
      `pub async fn colour_icloud_calendar() { go("MKCOL"); }`,
      `pub async fn move_icloud_event() { go("PROPPATCH"); }`,
    ]) {
      expect(client(body)).toMatch(/names a method that changes things/);
    }
    // Never over whatever is there.
    expect(
      problems({
        "src-tauri/src/dav/client.rs": `${DAV_CLIENT}fn f() -> H { ("If-Match", "*".into()) }`,
      }),
    ).toMatch(/dav\/client\.rs:3 sends `If-Match: \*`/);
  });

  it("keeps the iCloud write function to the one sender, and the sender to the outbound pass", () => {
    const send = `fn f(c: Client) { c.write_to_icloud(w, at); }`;
    for (const path of [
      "src-tauri/src/contacts_sync/pass_icloud.rs",
      "src-tauri/src/contacts_sync/outbound_icloud.rs",
      "src-tauri/src/commands/icloud.rs",
      "src-tauri/src/dav/items.rs",
      "src-tauri/src/new_helper.rs",
    ]) {
      expect(problems({ [path]: send }), path).toMatch(
        /names `write_to_icloud`; changes to iCloud Contacts go only through/,
      );
    }
    for (const path of [
      "src-tauri/src/contacts_sync/pass_icloud.rs",
      "src-tauri/src/commands/people.rs",
    ]) {
      expect(problems({ [path]: `use crate::contacts_sync::icloud_io::Sender;` }), path).toMatch(
        /names `icloud_io`, the iCloud contacts sender; only/,
      );
    }
    const briefing = `use crate::openrouter::complete;\nuse crate::contacts_sync::icloud_io;`;
    expect(problems({ "src-tauri/src/briefing.rs": briefing })).toMatch(
      /briefing\.rs:2 is on a model path .* names the iCloud contacts sender/,
    );
    // A test may write to its fake, and a comment may say who does.
    expect(
      problems({
        "src-tauri/src/contacts_sync/pass_icloud.rs": `// sent by icloud_io\n#[cfg(test)]\nmod tests { ${send} }`,
      }),
    ).toBe("");
  });

  it("fails when the iCloud write path is no longer where the fence looks for it", () => {
    expect(
      problems({ "src-tauri/src/dav/client.rs": `const M: &[&str] = &["PUT"];\nfn put_card() {}` }),
    ).toMatch(/dav\/client\.rs no longer defines `write_to_icloud`/);
    expect(problems({ "src-tauri/src/contacts_sync/icloud_io.rs": null })).toMatch(
      /icloud_io\.rs no longer sends through `write_to_icloud`/,
    );
    expect(
      problems({ "src-tauri/src/contacts_sync/mod.rs": SYNC_MOD.replace("mod", "pub mod") }),
    ).toMatch(/contacts_sync\/mod\.rs no longer keeps `mod icloud_io` to itself/);
  });

  it("fails when the Apple commands drift from the fence's list, or aren't registered", () => {
    const listed = ICLOUD_COMMANDS.map((c) => `#[tauri::command]\npub async fn ${c}() {}\n`).join(
      "",
    );
    expect(
      problems({
        "src-tauri/src/commands/icloud.rs": `${listed}#[tauri::command]\npub async fn wipe_icloud() {}\n`,
      }),
    ).toMatch(/commands\/icloud\.rs defines the commands \[.*wipe_icloud.*\] but this fence lists/);
    expect(
      problems({ "src-tauri/src/commands/icloud.rs": `${listed}pub fn sneaky() {}\n` }),
    ).toMatch(/has a plain `pub fn sneaky`/);
    expect(problems({ "src-tauri/src/commands/icloud.rs": null })).toMatch(
      /commands\/icloud\.rs is missing/,
    );
    expect(
      problems({
        "src-tauri/src/lib.rs": `mod llm_gateway;\n${ICLOUD_COMMANDS.slice(1)
          .map((c) => `commands::${c},\n`)
          .join("")}`,
      }),
    ).toMatch(/doesn't register `commands::icloud_accounts_status`/);
  });

  it("keeps Outlook contacts off every model path, mod and module off the allow-list", () => {
    const briefing = (body) =>
      problems({ "src-tauri/src/briefing.rs": `use crate::openrouter::complete;\n${body}` });
    expect(briefing(`use crate::people_microsoft::map;`)).toMatch(
      /briefing\.rs:2 is on a model path .* names the Outlook contacts core/,
    );
    expect(briefing(`link_outlook_contacts(app)`)).toMatch(
      /names the `link_outlook_contacts` command/,
    );
    expect(
      problems({ "src-tauri/src/mods/net.rs": `use crate::commands::contacts_microsoft::x;` }),
    ).toMatch(
      /is a mod's or the MCP server's Rust and names the Outlook contacts commands' module/,
    );
    expect(
      problems({
        "src-tauri/src/new_helper.rs": `use crate::people_microsoft::map::read_contact;`,
      }),
    ).toMatch(/names the Outlook contacts core but is not on MAY_NAME_ADDRESS_BOOK/);
    // Clearing the client id lets go of the sign-ins, and takes nothing else of it.
    const connectors = "src-tauri/src/commands/connectors.rs";
    const lets = `fn f() { super::contacts_microsoft::release_every_account(&conn, x); crate::people::announce_changed(&app); }`;
    expect(problems({ [connectors]: lets })).toBe("");
    expect(
      problems({ [connectors]: `fn f() { super::contacts_microsoft::link_token(&conn); }` }),
    ).toMatch(/connectors\.rs:1 names the Outlook contacts commands' module/);
    for (const path of [
      "src-tauri/src/commands/contacts_microsoft.rs",
      "src-tauri/src/people_microsoft/map.rs",
      "src-tauri/src/contacts_sync/pass_microsoft.rs",
    ]) {
      expect(problems({ [path]: `use crate::openrouter::chat;` }), path).toMatch(
        /is on the contacts write path and calls a model/,
      );
    }
  });

  it("lets what reads Outlook contacts change nothing there", () => {
    const pass = "src-tauri/src/contacts_sync/pass_microsoft.rs";
    const read = `fn read() { crate::microsoft::authorized_read(key, url, prefer); }\n`;
    for (const body of [
      `fn f(c: C) { c.patch(u); }`,
      `fn f(c: C) { c.delete(u); }`,
      `let m = Method::POST;`,
      `const M: &str = "PATCH";`,
      `use reqwest::Client;`,
      `fn f() { crate::microsoft::authorized_write(key, url); }`,
      `fn f() { crate::microsoft::authorized_read_pictures(key, url); }`,
    ]) {
      expect(problems({ [pass]: `${read}${body}` }), body).toMatch(
        /pass_microsoft\.rs:2 reads Outlook contacts and names a way to change something/,
      );
    }
    expect(problems({ "src-tauri/src/people_microsoft/map.rs": `const M: &str = "PUT";` })).toMatch(
      /people_microsoft\/map\.rs:1 reads Outlook contacts and names a way/,
    );
    // A contact's photo has a read of its own.
    const photo = `fn f() { crate::microsoft::authorized_read_picture(key, url, prefer, most); }`;
    expect(problems({ [pass]: `${read}${photo}` })).toBe("");
    // A link can be read without the network library's client.
    expect(problems({ [pass]: `use reqwest::Url;\n${read}` })).toBe("");
    // The rule needs the read to be where it looks.
    expect(problems({ [pass]: `fn read() {}` })).toMatch(/no longer reads through/);
  });

  it("fails when the Outlook commands drift from the fence's list, or aren't registered", () => {
    const listed = MICROSOFT_COMMANDS.map(
      (c) => `#[tauri::command]\npub async fn ${c}() {}\n`,
    ).join("");
    const file = "src-tauri/src/commands/contacts_microsoft.rs";
    expect(
      problems({ [file]: `${listed}#[tauri::command]\npub async fn send_to_outlook() {}\n` }),
    ).toMatch(/contacts_microsoft\.rs defines the commands \[.*send_to_outlook.*\] but this fence/);
    expect(problems({ [file]: `${listed}pub fn sneaky() {}\n` })).toMatch(
      /has a plain `pub fn sneaky`/,
    );
    expect(problems({ [file]: null })).toMatch(/contacts_microsoft\.rs is missing/);
    expect(problems({ "src-tauri/src/lib.rs": `mod llm_gateway;\n` })).toMatch(
      /doesn't register `commands::sync_outlook_contacts_now`/,
    );
  });

  it("fails when too few model-path modules are found, which means the matching broke", () => {
    const gone = {};
    for (let i = 0; i < 10; i++) gone[`src-tauri/src/model_${i}.rs`] = null;
    // The two left are the gatherer and what a chat is given, which the baseline has.
    expect(problems(gone)).toMatch(/only 2 model-path modules found/);
  });
});
