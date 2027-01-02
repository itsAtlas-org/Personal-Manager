// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Writing to Google Contacts has one path, and nothing that talks to a model can reach it (I-40).
//
// WHY. Contacts PR B sends PM's changes to the user's real Google Contacts: updates, creates,
// deletes and label changes under their own sign-in. Contacts are third parties' personal data,
// and no model call in PM has tools, but that says nothing about the NEXT change: a helper that
// imports a write wrapper into the chat view, a briefing tweak that "just adds a phone number"
// through a People command, a model path that builds a People API URL and sends it with the stored
// token. Each would compile, pass review on a busy day, and quietly let model output edit someone's
// address book, or hand it contact values to read. Reading the address book from a model path is
// its own decision, not something to arrive by accident (E13).
//
// So the write path has a fixed shape, checked here as text (the calendar fence's rules 1 to 7, for
// people.googleapis.com):
//   1. The Rust command names appear only where they are defined and registered, and in ipc.ts,
//      where each is invoked exactly once, by its own wrapper.
//   2. The frontend write wrappers are named only in ipc.ts, the People hook and tests (ESLint
//      enforces the imports; this also sees namespace access and dynamic imports).
//   3. `contacts_io`, the only code that sends a change to Google Contacts (consent time also asks
//      Google's userinfo endpoint which account signed in, with a GET of its own, before a token is
//      saved), is named only in its own module, and the wire it hands the sync (`contacts_wire`)
//      only where the sync takes it.
//   4. No module on a model path, no mod's Rust and not the MCP server names any of it, sends an
//      authorised Google request, holds the People API URL, or names the address book itself
//      (`people::`, `commands::people`, `people_google`, `contacts_sync`).
//   5. The write path calls no model.
//   6. No other module both holds a People API URL and can send something other than a read.
//   7. Deny by default: only the modules on MAY_NAME_ADDRESS_BOOK name the address book at all,
//      so a module that builds a model's context without calling a gateway can't slip past rule 4.
//   8. Writing to iCloud Contacts has one path too: the DAV client (`dav/client.rs`) has one function
//      that changes a contact (`write_to_icloud`: PUT and DELETE, never over "whatever is there"), and
//      only the iCloud contacts sender (`contacts_sync/icloud_io.rs`) may name it. Its other functions that
//      change anything are for calendar events, which the calendar fence holds (I-22): one of them may say
//      MOVE, and nothing else there. The sender is
//      private to the sync, and only the outbound pass takes it. Nothing else in `dav/` names a method
//      that changes anything. Rules 4, 5 and 7 cover it as well: the DAV client, the sender, the iCloud
//      host, the Apple account code and the Apple commands are as off-limits to a model path, a mod and
//      the MCP server as Google's (INVARIANTS.md I-40, I-42).
//   9. Two reads reach a mod, and only a map of Atlas's own each: names, addresses and where people are now
//      (`people.places`, #1269), and names, labels and who is related to whom (`people.relations`, #1406).
//      `people/for_mods.rs` builds the first and `people/relations_for_mods.rs` the second. Each holds no
//      statement that writes and no word for an email, a phone, a note or a birthday, the second none for an
//      address either, and only `mods/api/place_calls.rs` may name the first, only
//      `mods/api/relation_calls.rs` the second. None of the four may name anything that reaches the network,
//      so an address and a way out never
//      stand in one file; and all must be there, or this rule would pass by looking at nothing. The
//      one thing PM tells such a map by itself of a person (`map.showPlace`, "Show on map" on a record) is
//      sent from the same file and nowhere else, and it is the three keys `people.places` gives a row: no
//      name, no address and no position.
//  10. Two reads reach a model (Atlas, 29-12-2026: "the assistant can read all contacts"). The assistant's
//      gatherer (`assistant/gather.rs`, #1441) takes the people who matter now, with everything PM knows of
//      them; a chat (`assistant/for_chat.rs`, #1442) takes whoever its question is about, once the user
//      allowed chats to see contacts. `people/for_assistant.rs` builds both, holds no statement that writes
//      and names nothing that reaches the network or a model, and only those two files may name it, each for
//      its own functions. What they make is off-limits to a mod's Rust and the MCP server. Every other path
//      to a model is as closed as before.
//  11. Outlook contacts are only read. What does it (`people_microsoft/`, `contacts_sync/pass_microsoft.rs`
//      and `commands/contacts_microsoft.rs`) names no way to change anything over the network, and all of
//      it is as off-limits to a model path, a mod and the MCP server as Google's and Apple's (rules 4, 5
//      and 7). Sending to Outlook, once it is built, gets a path of its own here.
//  12. What the person ticks of somebody in PM's own list goes to a mod of Atlas's that helps them remember
//      people (`people.pick`), and nothing else does. `people/for_remembering.rs` reads what the list shows: it
//      holds no statement that writes, no word for an email, a phone or an address, and names nothing that
//      reaches the network or a model. Only `commands/mod_people.rs` may name it, which is for PM's main window
//      alone and hands on only what comes back out of `for_remembering::ticked`. No mod's Rust names either.
// And the gate checks its own lists against the code, so a new or renamed write command can't
// quietly fall outside it: the commands contacts_google.rs defines, the wrappers ipc.ts declares and
// the names eslint.config.js restricts must all be the ones listed here.
//
// ZERO-DEPENDENCY (INVARIANTS.md I-18): plain text matching, no parser — pr.yml's `hygiene` job runs
// with no `npm ci`.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export const RUST_ROOT = "src-tauri/src";
export const WEB_ROOT = "src";

/** The write commands, as Rust names each one and as its ipc.ts wrapper does: the user's answers,
 *  the switch, and what waits to be sent. Each only queues work; the outbound pass sends it. */
export const WRITE_COMMANDS = [
  ["contacts_waiting_changes", "contactsWaitingChanges"],
  ["answer_contacts_conflict", "answerContactsConflict"],
  ["answer_contacts_deleted", "answerContactsDeleted"],
  ["answer_contacts_changed_delete", "answerContactsChangedDelete"],
  ["answer_contacts_changed_list_delete", "answerContactsChangedListDelete"],
  ["answer_contacts_unwritable_list", "answerContactsUnwritableList"],
  ["answer_contacts_label_deleted", "answerContactsLabelDeleted"],
  ["answer_contacts_label_collision", "answerContactsLabelCollision"],
  ["switch_person_in_google", "switchPersonInGoogle"],
  ["switch_person_in_icloud", "switchPersonInIcloud"],
  ["add_people_to_google", "addPeopleToGoogle"],
  ["add_people_to_icloud", "addPeopleToIcloud"],
  ["retry_google_create", "retryGoogleCreate"],
  ["google_accounts_of_label", "googleAccountsOfLabel"],
];
export const COMMANDS = WRITE_COMMANDS.map(([command]) => command);
export const WRAPPERS = WRITE_COMMANDS.map(([, wrapper]) => wrapper);

/** The module's other commands: the accounts, their sign-in, and what the sync reads. They write
 *  nothing to Google, so they are free to be named wherever they are used; they are listed so a new
 *  command in the module has to be sorted into one list or the other. */
export const ACCOUNT_COMMANDS = [
  "contacts_google_status",
  "link_google_contacts",
  "ask_contacts_sending_consent",
  "pause_contacts_sending",
  "switch_contacts_to_copy_once",
  "stop_contacts_syncing",
  "forget_contacts_links",
  "pause_contacts_syncing",
  "choose_contacts_lists",
  "contacts_sync_status",
  "sync_contacts_now",
  "sync_contacts_if_due",
  "list_contacts_changes_to_check",
  "contacts_stored_where",
];

/** The Apple (iCloud) account commands (`commands/icloud.rs`): link, reconnect, the sending switch, stop,
 *  unlink, status and a read now. None writes a contact (the sync does, once the switch is on); they are
 *  listed so a new command in the module has to be sorted in here, and kept off every model path like
 *  the rest. */
export const ICLOUD_COMMANDS = [
  "icloud_accounts_status",
  "link_icloud_account",
  "relink_icloud_account",
  "turn_on_icloud_calendar",
  "turn_on_icloud_mail",
  "add_icloud_contacts",
  "remove_icloud_calendars",
  "remove_icloud_mail",
  "stop_icloud_contacts",
  "unlink_icloud_account",
  "forget_icloud_contacts_links",
  "switch_icloud_contacts_to_copy_once",
  "switch_icloud_contacts_sending",
  "sync_icloud_contacts_now",
];

/** The Outlook contacts commands (`commands/contacts_microsoft.rs`): link, copy once, stop, forget the
 *  links and a read now. PM only reads Outlook, so none of them writes a contact there; they are listed
 *  and kept off every model path like Apple's. */
export const MICROSOFT_COMMANDS = [
  "link_outlook_contacts",
  "switch_outlook_contacts_to_copy_once",
  "stop_outlook_contacts",
  "forget_outlook_contacts_links",
  "sync_outlook_contacts_now",
];

const COMMANDS_RS = "src-tauri/src/commands/contacts_google.rs";
const ICLOUD_COMMANDS_RS = "src-tauri/src/commands/icloud.rs";
const MICROSOFT_COMMANDS_RS = "src-tauri/src/commands/contacts_microsoft.rs";
/** What reads Outlook contacts (rule 11): the mapping, the pass and the commands. */
const READS_OUTLOOK = (path) =>
  path === MICROSOFT_COMMANDS_RS ||
  path === OUTLOOK_PASS ||
  path.startsWith("src-tauri/src/people_microsoft/");
const OUTLOOK_PASS = "src-tauri/src/contacts_sync/pass_microsoft.rs";
/** The DAV client for Apple (iCloud), and the one file of it that names PUT and DELETE (rule 8). */
const DAV_DIR = "src-tauri/src/dav/";
const DAV_CLIENT = "src-tauri/src/dav/client.rs";
/** The iCloud contacts sender, and who may take it: the sync that declares it and its outbound pass. */
const ICLOUD_SENDER = "src-tauri/src/contacts_sync/icloud_io.rs";
const ICLOUD_SENDER_TAKEN_BY = [
  "src-tauri/src/contacts_sync/mod.rs",
  "src-tauri/src/contacts_sync/outbound_icloud.rs",
];
/** The DAV client's one function that changes a contact. */
const ICLOUD_WRITE = /\bwrite_to_icloud\b/;
const LIB_RS = "src-tauri/src/lib.rs";
const IPC_TS = "src/lib/ipc.ts";
const ESLINT_CONFIG = "eslint.config.js";
const WRITES_HOOK = "src/components/people/useContactsWrites.ts";
/** The one place the sync takes the sender's wire. */
const WIRE_TAKEN_BY = "src-tauri/src/contacts_sync/mod.rs";
/** What the write path is made of, for "it calls no model". */
const WRITE_PATH = (path) =>
  path === COMMANDS_RS ||
  path === ICLOUD_COMMANDS_RS ||
  path === MICROSOFT_COMMANDS_RS ||
  path.startsWith("src-tauri/src/people_microsoft/") ||
  path === "src-tauri/src/icloud_accounts.rs" ||
  path === "src-tauri/src/calendar_icloud.rs" ||
  path === "src-tauri/src/commands/mail.rs" ||
  path.startsWith("src-tauri/src/mail/") ||
  path.startsWith(DAV_DIR) ||
  path.startsWith("src-tauri/src/people_icloud/") ||
  path.startsWith("src-tauri/src/contacts_sync/") ||
  path.startsWith("src-tauri/src/people_google/") ||
  path === "src-tauri/src/people/outbox.rs";

/** Mentions that put a file on a model path. */
const MODEL_PATH = /\b(llm_gateway|openrouter|openai_compat|model_gateway)::/;
/** The model gateways themselves, which are on the path by definition. */
const MODEL_GATEWAYS = new Set([
  "src-tauri/src/llm_gateway.rs",
  "src-tauri/src/openrouter.rs",
  "src-tauri/src/openai_compat.rs",
  "src-tauri/src/model_gateway.rs",
]);
/** lib.rs names every module and registers every command; it carries no model output anywhere. */
const NOT_A_MODEL_PATH = new Set([LIB_RS]);
/** Rust that is not a model path by the matcher but must be kept off the address book all the same:
 *  a mod's side of the host, and the MCP server's shim. */
const ALSO_KEPT_OFF = (path) =>
  path.startsWith("src-tauri/src/mods/") ||
  path === "src-tauri/src/mods.rs" ||
  path.startsWith("src-tauri/src/mcp_shim");
/** Fewest model-path modules there can plausibly be; below this the matching has broken. */
const MODEL_PATH_FLOOR = 10;

/** The two reads of the address book a mod may have (rule 9): what each may be told, and the call that tells it. */
const FOR_MODS = "src-tauri/src/people/for_mods.rs";
const PLACE_CALLS = "src-tauri/src/mods/api/place_calls.rs";
const RELATIONS_FOR_MODS = "src-tauri/src/people/relations_for_mods.rs";
const RELATION_CALLS = "src-tauri/src/mods/api/relation_calls.rs";

/** The one read of the address book the assistant has (rule 10), and the gatherer that takes it. */
const FOR_ASSISTANT = "src-tauri/src/people/for_assistant.rs";
const GATHER = "src-tauri/src/assistant/gather.rs";
const FOR_CHAT = "src-tauri/src/assistant/for_chat.rs";
const LETTERS = "src-tauri/src/assistant/letters.rs";
/** What PM remembers about the person (#1714), and the changes it asks about. Neither asks a model (rule 10). */
const MEMORIES = "src-tauri/src/assistant/memories.rs";
const CHANGES = "src-tauri/src/assistant/changes.rs";

/** What PM's own list of people reads for a mod that helps the person remember them (rule 12), and the commands that
 *  show it and hand on what was ticked. */
const FOR_REMEMBERING = "src-tauri/src/people/for_remembering.rs";
const MOD_PEOPLE = "src-tauri/src/commands/mod_people.rs";

/** What each of these may take from the address book, scrubbed from the text before the rules
 *  read it, so it can't stand in for more:
 *  - the project rename moves the `updated_at` of the people linked to the project (`projects.rs`, spec
 *    6.4), a timestamp and no contact value, and changes the project's name in the copies PM keeps of
 *    people who were merged (#1725): project names in, nothing out;
 *  - `people.places` reads names, addresses and where people are now for a map of Atlas's own (#1269),
 *    through the one function that builds that and nothing else;
 *  - `people.relations` reads names, labels and who is related to whom for another (#1406), the same way;
 *  - a web search PM chose by itself is dropped when its words hold a contact's name (`web_decide.rs`,
 *    #1391): words in, yes or no out, and it can only stop something from being sent;
 *  - the assistant's gatherer reads the people who matter now, in full (#1441), through one function that
 *    only reads;
 *  - a chat that may see contacts reads whoever its question is about (#1442), or how many there are, and
 *    asks first when the question names somebody;
 *  - a mail the assistant writes for the person (#1498) gets who they told it to write to, and of others the
 *    details they asked for;
 *  - what PM remembers points to a contact (#1714): which contacts a line names, by id, and for the prompt the person
 *    answers what those are called;
 *  - clearing the Microsoft client id (`connectors.rs`) lets go of the Outlook contacts sign-ins with it and
 *    says People changed: no contact value either way;
 *  - the map's lists take a country's name from the table of how each writes an address, which has nobody in it;
 *  - a place of the person's own (#1707) is found from the address they typed for it, by the same reading of a text as
 *    an address on a record. */
const MAY_NAME_PEOPLE = new Map([
  ["src-tauri/src/projects.rs", /\bcrate::people::(touch_people|merge::apart::rename_project)\b/g],
  [PLACE_CALLS, /\bcrate::people::for_mods::(places|Cursor)\b/g],
  [RELATION_CALLS, /\bcrate::people::relations_for_mods::(relations|Cursor|To)\b/g],
  ["src-tauri/src/web_decide.rs", /\bcrate::people::name_check::names_a_contact\b/g],
  [
    "src-tauri/src/commands/connectors.rs",
    /\bcontacts_microsoft::release_every_account\b|\bcrate::people::announce_changed\b/g,
  ],
  [GATHER, /\bcrate::people::for_assistant::(who_matters|named_on_tasks|Now)\b/g],
  [
    FOR_CHAT,
    /\bcrate::people::for_assistant::(asked_about|how_many|names_somebody|Asked|Order)\b/g,
  ],
  [LETTERS, /\bcrate::people::for_assistant::(for_a_letter|whom_to_write|Letter)\b/g],
  ["src-tauri/src/map_data/geo.rs", /\bcrate::people::address_format::by_code\b/g],
  ["src-tauri/src/commands/your_places.rs", /\bcrate::people::address_text::wanted\b/g],
  ["src-tauri/src/your_places_tests.rs", /\bcrate::people::address_text::wanted\b/g],
  [MEMORIES, /\bcrate::people::for_assistant::(about_whom|About)\b/g],
  [CHANGES, /\bcrate::people::([Nn]amed)\b/g],
]);

/** What either read may not hold: a way to write, and a word for any other thing PM knows of a person. */
const FOR_MODS_NEVER = [
  [/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i, "a statement that writes"],
  [/e_?mail|phone|\bnotes?\b|birthday|born_on/i, "something else of a person"],
];
/** What none of the four may name: a way out to the network. `map_data::geo` looks in the lists on this
 *  computer and `map_data::address` reads what one says; every other part of the map is, or leads to, one that asks a website. */
const NO_WAY_OUT = [
  [/\bnetfetch\b|\bnet_fetch\b/, "PM's fetching code"],
  [/\breqwest\b/, "the network library"],
  [
    /\bmap_data::(?!(?:geo|address)\b)/,
    "a part of the map other than `map_data::geo` and `address`",
  ],
  [/\.\s*(fetch\w*|hops|run|begin\w*)\s*(::<[^>]*>)?\(/, "something that fetches"],
];

/** The two, each with the name of its module, the function its call takes and what else it may not hold. What may
 *  name one is the module that declares it, itself, and its call. */
const MODS_READS = [
  { read: FOR_MODS, call: PLACE_CALLS, module: "for_mods", takes: "places", never: [] },
  {
    read: RELATIONS_FOR_MODS,
    call: RELATION_CALLS,
    module: "relations_for_mods",
    takes: "relations",
    never: [[/address|location|\bplaces?\b/i, "where somebody lives"]],
  },
];

/** What may name `for_assistant`: the module that declares it, itself, the gatherer, what a chat is given,
 *  what a mail is written from and what PM remembers. */
const NAMES_FOR_ASSISTANT = new Set([
  "src-tauri/src/people/mod.rs",
  FOR_ASSISTANT,
  GATHER,
  FOR_CHAT,
  LETTERS,
  MEMORIES,
]);
/** What the assistant's read may not hold: a way to write, a way out, or a model to hand it to. (A Rust set's
 *  own `insert` is no statement, so the words are read as SQL has them.) */
const FOR_ASSISTANT_NEVER = [
  [/\b(INSERT|REPLACE)\s+INTO\b|\bUPDATE\s+\w|\bDELETE\s+FROM\b/i, "a statement that writes"],
  [/\.\s*execute\w*\(|\btransaction\b/, "a way to write"],
  [MODEL_PATH, "a model"],
  ...NO_WAY_OUT,
];

/** What the list for remembering people may not hold (rule 12): a way to write, a way out, a model, or a way to
 *  reach somebody. `email_key` and `guest.email` find a guest of an event in the address book and are told to
 *  nobody. */
const FOR_REMEMBERING_NEVER = [
  ...FOR_ASSISTANT_NEVER,
  [/\bKIND_(PHONE|EMAIL|ADDRESS)\b|['"](phone|email|address)['"]/i, "a way to reach somebody"],
];

/** The event that opens a map on one place (`map.showPlace`): where its name is written, who sends it, and
 *  the whole of what it says. */
const EVENTS_RS = "src-tauri/src/mods/api/events.rs";
const SHOW_PLACE = /\bMAP_SHOW_PLACE\b/;
const SHOW_PLACE_WORD = /"map\.showPlace"/;
const SHOW_PLACE_NAMED_BY = new Set([EVENTS_RS, PLACE_CALLS]);
const SHOW_PLACE_WRITTEN_BY = new Set([EVENTS_RS, "src-tauri/src/mods/api/table.rs"]);
const SHOW_PLACE_PAYLOAD = /json!\(\{ "person": person, "kind": kind, "id": id \}\)/;

/** The ways Rust names the address book and its Google sync. */
const ADDRESS_BOOK = [
  [/\bcontacts_google\b/, "the contacts write commands' module"],
  [/\bcontacts_io\b/, "the contacts sender"],
  [/\bcontacts_wire\b/, "the contacts sender's wire"],
  [/\bcontacts_sync\b/, "the Google Contacts sync"],
  [/\bpeople_google\b/, "the Google Contacts core"],
  [/\bpeople_icloud\b/, "the Apple Contacts core"],
  [/\bcontacts_microsoft\b/, "the Outlook contacts commands' module"],
  [/\bpeople_microsoft\b/, "the Outlook contacts core"],
  [/\bicloud_accounts\b/, "the Apple (iCloud) accounts"],
  [/\bicloud_io\b/, "the iCloud contacts sender"],
  [/\bpeople::/, "the address book (E13)"],
  [/\bcommands::people\b/, "the address book's commands (E13)"],
];

/** Deny by default (rule 7): the Rust that may name the address book at all, each entry a file or a
 *  folder (ending in `/`) with the reason it does. Rule 4 only sees a module that calls a gateway,
 *  and a module that builds a model's context without calling one (calendar_ask.rs, a briefing
 *  helper) would slip past it, so every other file is kept off the address book here. Add a module
 *  only when nothing it produces reaches a model, a mod or the MCP server. */
export const MAY_NAME_ADDRESS_BOOK = [
  ["src-tauri/src/people/", "the address book itself"],
  ["src-tauri/src/people_google/", "the Google Contacts core: mapping, merge and request plans"],
  [
    "src-tauri/src/people_icloud/",
    "the Apple Contacts core: an iCloud card as a person or a list, no network and no model",
  ],
  [
    "src-tauri/src/people_microsoft/",
    "the Outlook contacts core: a contact read as a person, no network and no model",
  ],
  ["src-tauri/src/contacts_sync/", "the Google, Apple and Outlook contacts sync"],
  ["src-tauri/src/contacts_accounts.rs", "the accounts' links and sync settings"],
  [
    "src-tauri/src/icloud_accounts.rs",
    "the Apple accounts: the app-specific password's keychain item, the Contacts row and its settings",
  ],
  [
    "src-tauri/src/calendar_icloud.rs",
    "iCloud calendars, read: takes the account's client and rows from icloud_accounts, no contact value",
  ],
  [
    "src-tauri/src/calendar_icloud/",
    "the calendar reader's tests and fake server, which link an account",
  ],
  [
    "src-tauri/src/mail/",
    "the mail reader, read-only: takes an Apple account's password and name from icloud_accounts, no contact value",
  ],
  ["src-tauri/src/commands/mail.rs", "the Mail tab's commands: whether an account has a password"],
  ["src-tauri/src/commands/people.rs", "the address book's own commands"],
  [
    "src-tauri/src/commands/mail_people.rs",
    "a person's addresses, to find the mail with them for their page: the user's own eyes, while it is switched on",
  ],
  ["src-tauri/src/commands/mail_people_tests.rs", "its tests, which make people up"],
  [
    "src-tauri/src/commands/event_people.rs",
    "who is coming to a calendar event or was at one PM recorded, by name, for its details, the reminder on Focus and the speakers of a meeting: the user's own eyes",
  ],
  [
    "src-tauri/src/commands/mod_people.rs",
    "PM's own list of people for a mod that helps remember them: for the user's own eyes, and what they tick there goes to that mod (rule 12)",
  ],
  [
    "src-tauri/src/commands/task_people.rs",
    "who a task is for, by name, for its row, its editor and a person's record: the user's own eyes",
  ],
  [
    "src-tauri/src/commands/adds_up.rs",
    "the reminders on Focus that put facts together: who an unanswered mail is with, who a task is for and who comes to a meeting, by name, for the user's own eyes",
  ],
  ["src-tauri/src/commands/adds_up_tests.rs", "its tests, which save invented people"],
  [
    "src-tauri/src/commands/network_export.rs",
    "the LinkedIn and Instagram import: who PM knows already, and the ones the person chose, for the user's own eyes",
  ],
  [
    "src-tauri/src/network_export.rs",
    "reads LinkedIn's and Instagram's export: borrows the address book's rule for a profile's link, no contact value",
  ],
  [
    "src-tauri/src/commands/snapchat.rs",
    "the Snapchat import: which friends PM knows already, and the ones the person ticked, for the user's own eyes",
  ],
  [
    "src-tauri/src/commands/whatsapp.rs",
    "the WhatsApp import: who in a chat may be a contact, and the ones the person ticked: their name in the document and an entry on their timeline",
  ],
  ["src-tauri/src/commands/whatsapp_tests.rs", "its tests, which make a contact up"],
  ["src-tauri/src/commands/contacts_google.rs", "the Google Contacts commands"],
  [
    "src-tauri/src/commands/icloud.rs",
    "the Apple account commands (link, reconnect, stop, unlink)",
  ],
  [
    "src-tauri/src/commands/contacts_microsoft.rs",
    "the Outlook contacts commands (link, copy once, stop, forget, read now)",
  ],
  [
    "src-tauri/src/commands/everything.rs",
    "links an account's services with one page: hands Contacts its part of the sign-in, no contact value",
  ],
  ["src-tauri/src/commands/mod.rs", "declares the command modules and re-exports them"],
  ["src-tauri/src/lib.rs", "names every module and registers every command"],
  ["src-tauri/src/db/migrations.rs", "the schema's own words in SQL comments, no contact value"],
];

/** The Apple host's pattern, which rule 4 reads in shipped code only (see where it is used). */
const ICLOUD_HOST = /icloud\.com/;

/** Who a task is for (#1506): the table and its module, and the commands that name the people. A task leaves PM
 *  through the mods' API and a connected app's `tasks` tool, and neither may start to carry a person. */
const ON_A_TASK = /\btask_people\b/;
const ON_A_TASK_COMMANDS = /\b(people_on_tasks|change_people_on_task|open_tasks_of_person)\b/;
/** The reminders that put facts together (#148): each is made of names, of mail and of who a task is for. */
const WHAT_ADDS_UP = /\badds_up::|\bwhat_adds_up\b/;
const SHIPPED_ONLY = new Set([ICLOUD_HOST, ON_A_TASK, WHAT_ADDS_UP]);

/** What a model path (or a mod, or the MCP server) must never name. */
const FORBIDDEN_ON_MODEL_PATH = [
  ...ADDRESS_BOOK,
  [/\bauthorized_send(_with)?\b/, "an authorised Google request"],
  [/people\.googleapis\.com|\bPEOPLE_API\b/, "the Google People API"],
  [ICLOUD_HOST, "the Apple (iCloud) host"],
  [/\bdav::/, "the DAV client"],
  [/\bpeople_icloud\b/, "the Apple Contacts core"],
  [ON_A_TASK, "who a task is for"],
  [ON_A_TASK_COMMANDS, "the commands for who a task is for"],
  [WHAT_ADDS_UP, "the reminders that put facts together"],
  ...COMMANDS.map((c) => [new RegExp(`\\b${c}\\b`), `the \`${c}\` command`]),
  ...ICLOUD_COMMANDS.map((c) => [new RegExp(`\\b${c}\\b`), `the \`${c}\` command`]),
  ...MICROSOFT_COMMANDS.map((c) => [new RegExp(`\\b${c}\\b`), `the \`${c}\` command`]),
];

/** A People API URL, and what could send something other than a read with it. */
const PEOPLE_API = /people\.googleapis\.com|\bPEOPLE_API\b/;
const CAN_WRITE =
  /\b(authorized_send(_with)?|valid_access_token|refresh_now)\b|\.(patch|delete|post|put)\(/;

/** A WebDAV or HTTP method that changes something, as a string literal or a reqwest call. */
const DAV_WRITE_METHOD =
  /"(?:PUT|DELETE|POST|PATCH|PROPPATCH|MKCOL|MKCALENDAR|MOVE|COPY|LOCK|UNLOCK)"|\.(?:put|delete|post|patch)\(|Method::(?:PUT|DELETE|POST|PATCH)\b/;
/** The same, less the two verbs the client's one write function sends. */
const DAV_OTHER_WRITE_METHOD =
  /"(?:POST|PATCH|PROPPATCH|MKCOL|MKCALENDAR|MOVE|COPY|LOCK|UNLOCK)"|\.(?:put|delete|post|patch)\(|Method::(?:PUT|DELETE|POST|PATCH)\b/;
/** Putting one event on another calendar, inside the client's own function for it, which only iCloud's
 *  calendar writes may call (`check-calendar-write-fence.mjs`). Once, and nowhere else in the client. */
const DAV_EVENT_MOVE = /(\bfn move_icloud_event\b(?:(?!\bfn )[\s\S])*?)"MOVE"/;
/** And another colour for one calendar, in the client's own function for that, held the same way. */
const DAV_CALENDAR_COLOUR = /(\bfn colour_icloud_calendar\b(?:(?!\bfn )[\s\S])*?)"PROPPATCH"/;
/** A write over whatever is there: `If-Match: *`, which iCloud has backwards. */
const DAV_ANY_VERSION = /if-match"\s*,\s*"\*/i;

/** What the code that only reads Outlook contacts may not name (rule 11): another HTTP method, a request
 *  body, or the network library itself (less its `Url`, which only reads an address), since every read goes through `microsoft::authorized_read`
 *  or, for a contact's photo, `authorized_read_picture`, both of which only GET. */
const OUTLOOK_NEVER =
  /"(?:PUT|DELETE|POST|PATCH)"|\.(?:put|delete|post|patch)\(|Method::(?:PUT|DELETE|POST|PATCH)\b|\breqwest\b(?!::Url;)|\bauthorized_(?!read(?:_picture)?\b)\w+/;

/** A People API request plan in hand (it carries its own URL), and sending an authorised request. */
const PLAN_USE = /\bpeople_google\b/;
const SENDS_AUTHORISED = /\bauthorized_send(_with)?\b/;

/** Every file under `dir` (repo-relative, `/`-separated) whose name passes `keep`. */
function walk(root, dir, keep) {
  const out = [];
  const visit = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const path = join(abs, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "target") visit(path);
      } else if (keep(entry.name)) {
        out.push(relative(root, path).split(sep).join("/"));
      }
    }
  };
  visit(join(root, dir));
  return out.sort();
}

const isTest = (path) => /\.test\.(ts|tsx|mjs)$/.test(path);
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** The first match of `re` in `text`, as `path:line`, or null. */
function where(path, text, re) {
  const m = new RegExp(re.source, re.flags.replace("g", "")).exec(text);
  return m ? `${path}:${lineOf(text, m.index)}` : null;
}

/** Where the item that starts at `from` ends: its `;` or the `}` closing its first `{`, skipping
 *  strings, comments and `'{'`-style chars so a brace in a fixture doesn't unbalance the count. */
function itemEnd(text, from) {
  const CHAR = /^'(?:\\.|[^\\'])'/;
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    const two = text.slice(i, i + 2);
    if (two === "//") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (two === "/*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (c === "r" && !/\w/.test(text[i - 1] ?? " ") && /^r#*"/.test(text.slice(i, i + 12))) {
      const hashes = /^r(#*)"/.exec(text.slice(i, i + 12))[1];
      const end = text.indexOf(`"${hashes}`, i + 2 + hashes.length);
      i = end < 0 ? text.length : end + hashes.length;
    } else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (c === "'" && CHAR.test(text.slice(i, i + 4))) {
      i += CHAR.exec(text.slice(i, i + 4))[0].length - 1;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      if (--depth <= 0) return i + 1;
    } else if (c === ";" && depth === 0) {
      return i + 1;
    }
  }
  return text.length;
}

/** What ships, for the rules about shipped code. A `#[cfg(test)]` module cuts the file there (test
 *  modules close a file), but a single `#[cfg(test)]` item (a helper fn, a `use`, a `mod x;`) is only blanked, in
 *  place and keeping its newlines, so the real code after it is still read. */
function shipped(text) {
  // Only an attribute that opens its line: a comment or a string that mentions the tag is not one.
  const TAG = /^[ \t]*#\[cfg\(test\)\]/gm;
  let out = text;
  let from = 0;
  for (;;) {
    TAG.lastIndex = from;
    const found = TAG.exec(out);
    if (!found) return out;
    const at = found.index + found[0].indexOf("#");
    const start = found.index + found[0].length;
    // Skip any further attributes to reach the item itself.
    const head = /^(?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?(mod\s)?/.exec(out.slice(start));
    // An inline `mod x { .. }` closes the file; an out-of-line `mod x;` is one line that can sit
    // anywhere (mods/api/mod.rs has one mid-file), so it is blanked like any other single item.
    if (head[1] && !/^\s*\w+\s*;/.test(out.slice(start + head[0].length))) return out.slice(0, at);
    const end = itemEnd(out, start + head[0].length);
    out = out.slice(0, at) + out.slice(at, end).replace(/[^\n]/g, " ") + out.slice(end);
    from = end;
  }
}

export function scan(root) {
  const read = (rel) => readFileSync(join(root, rel), "utf8");
  const rust = walk(root, RUST_ROOT, (n) => n.endsWith(".rs")).map((p) => [p, read(p)]);
  const web = walk(root, WEB_ROOT, (n) => /\.(ts|tsx)$/.test(n)).map((p) => [p, read(p)]);
  const problems = [];

  // 1. Command names: defined and registered in Rust, invoked from ipc.ts (and checked by its
  //    tests), and nowhere else.
  for (const command of COMMANDS) {
    const re = new RegExp(`\\b${command}\\b`);
    for (const [path, text] of [...rust, ...web]) {
      if (path === COMMANDS_RS || path === LIB_RS || path === IPC_TS || isTest(path)) continue;
      const at = where(path, text, re);
      if (at) {
        problems.push(
          `${at} names the contacts write command \`${command}\`, which only ${COMMANDS_RS}, ` +
            `${LIB_RS} and ${IPC_TS} may`,
        );
      }
    }
  }

  // 2. Wrapper names: ipc.ts defines them, the People hook calls them, tests drive them.
  for (const wrapper of WRAPPERS) {
    const re = new RegExp(`\\b${wrapper}\\b`);
    for (const [path, text] of web) {
      if (path === IPC_TS || path === WRITES_HOOK || isTest(path)) continue;
      const at = where(path, text, re);
      if (at) {
        problems.push(
          `${at} names the contacts write wrapper \`${wrapper}\`; changes for Google Contacts go ` +
            `only through ${WRITES_HOOK}`,
        );
      }
    }
  }

  // 3. The sender is private to its module, and its wire is taken in one place.
  for (const [path, text] of rust) {
    if (path === COMMANDS_RS) continue;
    const at = where(path, text, /\bcontacts_io\b/);
    if (at) problems.push(`${at} names \`contacts_io\`, the contacts sender`);
  }
  for (const [path, text] of rust) {
    if (path === COMMANDS_RS || path === WIRE_TAKEN_BY || path === LIB_RS) continue;
    const at = where(path, shipped(text), /\bcontacts_wire\b/);
    if (at) {
      problems.push(`${at} names \`contacts_wire\`; only ${COMMANDS_RS} and ${WIRE_TAKEN_BY} may`);
    }
  }

  // 4. Nothing on a model path, in a mod or in the MCP server reaches any of it.
  const modelPath = rust.filter(
    ([path, text]) =>
      !NOT_A_MODEL_PATH.has(path) && (MODEL_GATEWAYS.has(path) || MODEL_PATH.test(text)),
  );
  const kept = [
    ...modelPath.map(([path, text]) => [
      path,
      text,
      "is on a model path (it calls a model, or is a gateway)",
    ]),
    ...rust
      .filter(([path]) => ALSO_KEPT_OFF(path) && !modelPath.some(([p]) => p === path))
      .map(([path, text]) => [path, text, "is a mod's or the MCP server's Rust"]),
  ];
  for (const [path, raw, why] of kept) {
    const scrub = MAY_NAME_PEOPLE.get(path);
    // Same length, same lines: the scrub blanks the allowed name, so a report's line is right.
    const text = scrub ? raw.replace(scrub, (m) => " ".repeat(m.length)) : raw;
    for (const [re, what] of FORBIDDEN_ON_MODEL_PATH) {
      // The host is read in what ships: a test may spell an iCloud address (a public-link calendar
      // subscription's, say) and reach nothing.
      const at = where(path, SHIPPED_ONLY.has(re) ? shipped(text) : text, re);
      if (at) {
        problems.push(
          `${at} ${why} and names ${what}; nothing a model's output passes through may reach ` +
            `Google Contacts or the address book`,
        );
      }
    }
  }
  if (modelPath.length < MODEL_PATH_FLOOR) {
    problems.push(
      `only ${modelPath.length} model-path modules found (expected at least ${MODEL_PATH_FLOOR}) — ` +
        `the matching has stopped working, not the model calls gone away`,
    );
  }

  // 7. Deny by default: outside the allow-list no Rust file names the address book (what ships,
  //    comments aside, with the project rename's one timestamp call scrubbed as in rule 4). A file
  //    rule 4 already reports is not reported twice.
  const covers = (entry, path) => path === entry || (entry.endsWith("/") && path.startsWith(entry));
  for (const [entry, reason] of MAY_NAME_ADDRESS_BOOK) {
    if (!reason.trim() || !rust.some(([path]) => covers(entry, path))) {
      problems.push(
        `MAY_NAME_ADDRESS_BOOK lists \`${entry}\` with no reason or no such file; fix or drop it`,
      );
    }
  }
  const reported = new Set(kept.map(([path]) => path));
  for (const [path, raw] of rust) {
    if (MAY_NAME_ADDRESS_BOOK.some(([entry]) => covers(entry, path)) || reported.has(path))
      continue;
    const scrub = MAY_NAME_PEOPLE.get(path);
    const code = shipped(raw)
      .split("\n")
      .map((line) => (line.trimStart().startsWith("//") ? "" : line))
      .join("\n");
    const text = scrub ? code.replace(scrub, (m) => " ".repeat(m.length)) : code;
    for (const [re, what] of ADDRESS_BOOK) {
      const at = where(path, text, re);
      if (at) {
        problems.push(
          `${at} names ${what} but is not on MAY_NAME_ADDRESS_BOOK; add it there only if nothing ` +
            `it produces reaches a model, a mod or the MCP server`,
        );
      }
    }
  }

  // 5. The write path calls no model.
  for (const [path, text] of rust) {
    if (!WRITE_PATH(path)) continue;
    const at = where(path, text, MODEL_PATH);
    if (at) problems.push(`${at} is on the contacts write path and calls a model`);
  }

  // 6. No second sender: a module holding a People API URL can't also send anything but a read.
  for (const [path, text] of rust) {
    if (path === COMMANDS_RS || !PEOPLE_API.test(text)) continue;
    const at = where(path, shipped(text), CAN_WRITE);
    if (at) {
      problems.push(
        `${at} holds a Google People API URL and can send more than a read; contacts writes go ` +
          `only through ${COMMANDS_RS}`,
      );
    }
  }

  // 6b. Nor one that never names the URL: it takes a request plan (the URL is inside it) and sends it.
  for (const [path, text] of rust) {
    if (path === COMMANDS_RS || path.startsWith(`${RUST_ROOT}/people_google/`)) continue;
    const code = shipped(text);
    if (!PLAN_USE.test(code)) continue;
    const at = where(path, code, SENDS_AUTHORISED);
    if (at) {
      problems.push(
        `${at} takes a People API request plan and sends an authorised request; contacts writes ` +
          `go only through ${COMMANDS_RS}`,
      );
    }
  }

  // The gate's own lists are the code's: what contacts_google.rs defines, ipc.ts declares and ESLint
  // restricts. Otherwise a new or renamed command would simply fall outside every rule above.
  const sources = new Map([...rust, ...web]);
  const module = sources.get(COMMANDS_RS);
  if (module === undefined) {
    problems.push(`${COMMANDS_RS} is missing`);
  } else {
    if (!/\bmod contacts_io\b/.test(module)) {
      problems.push(`${COMMANDS_RS} no longer declares \`mod contacts_io\``);
    }
    const defined = [
      ...shipped(module).matchAll(/#\[tauri::command\]\s*pub\s+(?:async\s+)?fn\s+(\w+)/g),
    ].map((m) => m[1]);
    const listed = [...COMMANDS, ...ACCOUNT_COMMANDS];
    if (!sameSet(defined, listed)) {
      problems.push(
        `${COMMANDS_RS} defines the commands [${defined.join(", ")}] but this fence lists ` +
          `[${listed.join(", ")}]; add a new command to WRITE_COMMANDS (with its wrapper) or to ` +
          `ACCOUNT_COMMANDS`,
      );
    }
    // `commands/mod.rs` re-exports the module with a glob, so any other `pub fn` is reachable as
    // `crate::commands::<name>` without naming the module at all.
    for (const m of shipped(module).matchAll(/^pub\s+(?:async\s+)?fn\s+(\w+)/gm)) {
      if (!defined.includes(m[1])) {
        problems.push(
          `${COMMANDS_RS}:${lineOf(module, m.index)} has a plain \`pub fn ${m[1]}\`, which the ` +
            `commands glob re-exports; make it \`pub(crate)\` or narrower`,
        );
      }
    }
  }
  // The Apple account commands and the Outlook contacts ones: each module defines exactly the commands listed, none of them is a
  // plain `pub fn` the commands glob would re-export, and lib.rs registers each.
  for (const [file, commands, list] of [
    [ICLOUD_COMMANDS_RS, ICLOUD_COMMANDS, "ICLOUD_COMMANDS"],
    [MICROSOFT_COMMANDS_RS, MICROSOFT_COMMANDS, "MICROSOFT_COMMANDS"],
  ]) {
    const text = sources.get(file);
    if (text === undefined) {
      problems.push(`${file} is missing`);
      continue;
    }
    const defined = [
      ...shipped(text).matchAll(/#\[tauri::command\]\s*pub\s+(?:async\s+)?fn\s+(\w+)/g),
    ].map((m) => m[1]);
    if (!sameSet(defined, commands)) {
      problems.push(
        `${file} defines the commands [${defined.join(", ")}] but this fence lists ` +
          `[${commands.join(", ")}]; add a new command to ${list}`,
      );
    }
    for (const m of shipped(text).matchAll(/^pub\s+(?:async\s+)?fn\s+(\w+)/gm)) {
      if (!defined.includes(m[1])) {
        problems.push(
          `${file}:${lineOf(text, m.index)} has a plain \`pub fn ${m[1]}\`, which the ` +
            `commands glob re-exports; make it \`pub(crate)\` or narrower`,
        );
      }
    }
  }
  const lib = sources.get(LIB_RS) ?? "";
  for (const command of [...COMMANDS, ...ICLOUD_COMMANDS, ...MICROSOFT_COMMANDS]) {
    if (!new RegExp(`commands::${command}\\b`).test(lib)) {
      problems.push(`${LIB_RS} doesn't register \`commands::${command}\``);
    }
  }

  // 8. Writing to iCloud has one path: the DAV client's one write function, named by the one sender,
  //    taken by the one pass. What ships is read, comments aside.
  const codeOf = (text) =>
    shipped(text)
      .split("\n")
      .map((line) => (line.trimStart().startsWith("//") ? "" : line))
      .join("\n");
  for (const [path, text] of rust) {
    const code = codeOf(text);
    if (path.startsWith(DAV_DIR)) {
      const client = path === DAV_CLIENT;
      const at = client
        ? where(
            path,
            code.replace(DAV_EVENT_MOVE, '$1""').replace(DAV_CALENDAR_COLOUR, '$1""'),
            DAV_OTHER_WRITE_METHOD,
          )
        : where(path, code, DAV_WRITE_METHOD);
      if (at) {
        problems.push(
          `${at} is the DAV client and names a method that changes things; only ` +
            `\`write_to_icloud\` in ${DAV_CLIENT} may, and only PUT and DELETE`,
        );
      }
      const any = where(path, code, DAV_ANY_VERSION);
      if (any) {
        problems.push(`${any} sends \`If-Match: *\`, a write over whatever is there`);
      }
    }
    if (path !== DAV_CLIENT && path !== ICLOUD_SENDER) {
      const at = where(path, code, ICLOUD_WRITE);
      if (at) {
        problems.push(
          `${at} names \`write_to_icloud\`; changes to iCloud Contacts go only through ` +
            `${ICLOUD_SENDER}`,
        );
      }
    }
    if (path !== ICLOUD_SENDER && !ICLOUD_SENDER_TAKEN_BY.includes(path)) {
      const at = where(path, code, /\bicloud_io\b/);
      if (at) {
        problems.push(
          `${at} names \`icloud_io\`, the iCloud contacts sender; only ` +
            `${ICLOUD_SENDER_TAKEN_BY.join(" and ")} may`,
        );
      }
    }
  }
  //    And the function is still where this rule looks for it.
  const holds = (path, re) => re.test(codeOf(new Map(rust).get(path) ?? ""));
  if (!holds(DAV_CLIENT, /\bfn write_to_icloud\b/)) {
    problems.push(`${DAV_CLIENT} no longer defines \`write_to_icloud\``);
  }
  if (!holds(ICLOUD_SENDER, ICLOUD_WRITE)) {
    problems.push(`${ICLOUD_SENDER} no longer sends through \`write_to_icloud\``);
  }
  if (!holds(ICLOUD_SENDER_TAKEN_BY[0], /^mod icloud_io;/m)) {
    problems.push(`${ICLOUD_SENDER_TAKEN_BY[0]} no longer keeps \`mod icloud_io\` to itself`);
  }

  // 11. Outlook contacts are only read: nothing that does it can change anything there.
  for (const [path, text] of rust) {
    if (!READS_OUTLOOK(path)) continue;
    const at = where(path, codeOf(text), OUTLOOK_NEVER);
    if (at) {
      problems.push(
        `${at} reads Outlook contacts and names a way to change something over the network; PM ` +
          `only reads them`,
      );
    }
  }
  if (!holds(OUTLOOK_PASS, /\bauthorized_read\b/)) {
    problems.push(`${OUTLOOK_PASS} no longer reads through \`microsoft::authorized_read\``);
  }

  // 9. The two reads a mod may have. What ships is read, comments aside.
  for (const { read, call, module, takes, never: more } of MODS_READS) {
    // Not a function that happens to be called that (`Policy::for_mods()`), nor the file's own path.
    const named = new RegExp(`(?<!/)\\b${module}\\b(?!\\s*\\()`);
    for (const [path, text] of rust) {
      if (["src-tauri/src/people/mod.rs", read, call].includes(path)) continue;
      const at = where(path, codeOf(text), named);
      if (at) {
        problems.push(
          `${at} names \`people::${module}\`, what a map of Atlas's own may read of the address book; only ` +
            `${call} may`,
        );
      }
    }
    for (const path of [read, call]) {
      const text = new Map(rust).get(path);
      if (text === undefined) {
        problems.push(`${path} is missing, so nothing checks what a mod is told of people`);
        continue;
      }
      const code = codeOf(text);
      const never = path === read ? [...FOR_MODS_NEVER, ...more, ...NO_WAY_OUT] : NO_WAY_OUT;
      for (const [re, what] of never) {
        const at = where(path, code, re);
        if (at) {
          problems.push(`${at} is what a mod may read of the address book, and names ${what}`);
        }
      }
    }
    if (!holds(call, new RegExp(`\\bcrate::people::${module}::${takes}\\b`))) {
      problems.push(`${call} no longer reads people through \`${module}::${takes}\``);
    }
  }
  for (const [path, text] of rust) {
    // A test file is declared behind `#[cfg(test)]` somewhere else, so nothing in it says so.
    if (/(^|[/_])tests\.rs$/.test(path)) continue;
    const code = codeOf(text);
    const at =
      (SHOW_PLACE_NAMED_BY.has(path) ? null : where(path, code, SHOW_PLACE)) ??
      (SHOW_PLACE_WRITTEN_BY.has(path) ? null : where(path, code, SHOW_PLACE_WORD));
    if (at) {
      problems.push(
        `${at} names \`map.showPlace\`, which tells a map which of somebody's places to open on; only ` +
          `${PLACE_CALLS} sends it`,
      );
    }
  }
  if (!holds(PLACE_CALLS, SHOW_PLACE) || !holds(PLACE_CALLS, SHOW_PLACE_PAYLOAD)) {
    problems.push(
      `${PLACE_CALLS} no longer sends \`map.showPlace\` with \`person\`, \`kind\` and \`id\` and nothing else`,
    );
  }

  // 10. The three reads a model has: the assistant's gatherer, what a chat is given and what a mail is written
  //     from. What ships is read, comments aside.
  for (const [path, text] of rust) {
    const code = codeOf(text);
    if (!NAMES_FOR_ASSISTANT.has(path)) {
      const at = where(path, code, /\bfor_assistant\b/);
      if (at) {
        problems.push(
          `${at} names \`people::for_assistant\`, what the assistant may read of the address book; ` +
            `only ${GATHER}, ${FOR_CHAT}, ${LETTERS} and ${MEMORIES} may`,
        );
      }
    }
    if (path === MEMORIES || path === CHANGES) {
      const at = where(path, code, MODEL_PATH);
      if (at) {
        problems.push(
          `${at} calls a model, and finds out whom of the contacts a memory is about: that is for the ` +
            `person's eyes`,
        );
      }
    }
    if (ALSO_KEPT_OFF(path)) {
      const at = where(path, code, /\bassistant::(\{|gather\b|bundle\b|for_chat\b|letters\b)/);
      if (at) {
        problems.push(
          `${at} is a mod's or the MCP server's Rust and names the assistant's gatherer, which holds ` +
            `people's details`,
        );
      }
    }
  }
  const forAssistant = new Map(rust).get(FOR_ASSISTANT);
  if (forAssistant === undefined) {
    problems.push(
      `${FOR_ASSISTANT} is missing, so nothing checks what the assistant reads of people`,
    );
  } else {
    for (const [re, what] of FOR_ASSISTANT_NEVER) {
      const at = where(FOR_ASSISTANT, codeOf(forAssistant), re);
      if (at) {
        problems.push(
          `${at} is what the assistant may read of the address book, and names ${what}`,
        );
      }
    }
  }
  if (!holds(GATHER, /\bcrate::people::for_assistant::who_matters\b/)) {
    problems.push(`${GATHER} no longer reads people through \`for_assistant::who_matters\``);
  }

  // 12. What is ticked in PM's own list of people.
  for (const [path, text] of rust) {
    if (["src-tauri/src/people/mod.rs", FOR_REMEMBERING, MOD_PEOPLE].includes(path)) continue;
    if (/_tests\.rs$/.test(path)) continue;
    const at = where(path, codeOf(text), /(?<!\/)\bfor_remembering\b/);
    if (at) {
      problems.push(
        `${at} names \`people::for_remembering\`, which only PM's own list of people reads; only ` +
          `${MOD_PEOPLE} may`,
      );
    }
  }
  const forRemembering = new Map(rust).get(FOR_REMEMBERING);
  if (forRemembering === undefined) {
    problems.push(`${FOR_REMEMBERING} is missing, so nothing checks what PM's list shows a mod of`);
  } else {
    for (const [re, what] of FOR_REMEMBERING_NEVER) {
      const at = where(FOR_REMEMBERING, codeOf(forRemembering), re);
      if (at) problems.push(`${at} is what a mod may be told of somebody, and names ${what}`);
    }
  }
  for (const [re, what] of [
    [/\bfor_remembering::ticked\b/, "reads what was ticked through `for_remembering::ticked`"],
    [/\brequire_people_main_window\b/, "is for PM's main window alone"],
  ]) {
    if (!holds(MOD_PEOPLE, re)) problems.push(`${MOD_PEOPLE} no longer ${what}`);
  }

  const ipc = sources.get(IPC_TS) ?? "";
  for (const [command, wrapper] of WRITE_COMMANDS) {
    const literal = `"${command}"`;
    const uses = ipc.split(literal).length - 1;
    const declared = ipc.indexOf(`export const ${wrapper} =`);
    const next = declared < 0 ? -1 : ipc.indexOf("\nexport ", declared + 1);
    const own = declared < 0 ? "" : ipc.slice(declared, next < 0 ? undefined : next);
    if (declared < 0 || !own.includes(literal)) {
      problems.push(`${IPC_TS} has no \`export const ${wrapper}\` invoking ${literal}`);
    } else if (uses !== 1) {
      problems.push(
        `${IPC_TS} invokes ${literal} ${uses} times; only its own wrapper \`${wrapper}\` may, so ` +
          `every way to the command stays under the import rule`,
      );
    }
  }
  const eslint = read(ESLINT_CONFIG);
  const restricted = /CONTACTS_WRITES\s*=\s*\{[\s\S]*?importNames:\s*\[([^\]]*)\]/.exec(eslint);
  const names = restricted ? [...restricted[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
  if (!sameSet(names, WRAPPERS)) {
    problems.push(
      `${ESLINT_CONFIG} restricts the imports [${names.join(", ")}] but the write wrappers are ` +
        `[${WRAPPERS.join(", ")}]`,
    );
  }

  return { problems, rust: rust.length, web: web.length, modelPath: modelPath.length };
}

/** The same names, as sets: a name given twice can't stand in for one left out. */
const sameSet = (a, b) => {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((name) => y.has(name));
};

function main() {
  const { problems, rust, web, modelPath } = scan(repoRoot);
  if (problems.length > 0) {
    console.error("✗ contacts write fence:\n");
    for (const p of problems) console.error(`  • ${p}`);
    process.exit(1);
  }
  console.log(
    `✓ contacts write fence: ${rust} Rust and ${web} TypeScript files checked; none of the ` +
      `${modelPath} model-path modules reaches a Google Contacts write`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
