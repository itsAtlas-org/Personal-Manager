// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Chat-stated preference extraction (board card 7F, #145) — the background engine that notices when a
//! user EXPLICITLY states a preference inside a chat ("I always want dates as DD-MM-YYYY") and asks, in that
//! chat and in Teach, whether PM is to remember it (#1713, [`crate::assistant::changes`]).
//!
//! The shape, and the locked card decisions it honours:
//!
//!   * **Explicit only; gated through review.** We extract ONLY what the user stated in so many words —
//!     never a preference INFERRED from behaviour (that is Stage 5). Each waits for the person's yes, and
//!     is no [`crate::preferences`] record before that. The model reply is untrusted DATA: extracted +
//!     validated defensively, then deduped so a re-stated preference is asked about once.
//!   * **Authored user content only.** We feed the model the USER side of the new turns only — never the
//!     assistant's replies or the RAG context assembled into the prompt — the same authored-only
//!     discipline `chat_index::render_authored_segment` enforces for embedding.
//!   * **Cursor-driven, like indexing/summarising.** `chat_sessions.prefs_covers_up_to_turn_id` records
//!     how far extraction has read; each pass looks only at turns past it and advances it only inside the
//!     write that lands the records — so a crash or network failure simply re-reads the same turns next
//!     time, never double-inserts, and never silently skips a batch it failed to process.
//!   * **Background model, best-effort.** Extraction uses the BACKGROUND model role (not the model the
//!     user is talking to), the spend logged under `chat_prefs`. A failure is logged and the chat is
//!     otherwise untouched — extraction is never on the critical path.
//!
//! Triggers mirror `chat_title`: an eager post-reply nudge for the just-active conversation
//! ([`spawn_extract_after_reply`]) plus a launch catch-up ([`spawn_prefs_scheduler`]) for turns added
//! while the app was closed. Both run fully async (the model call is async; DB locks are short and never
//! held across an await, AGENTS rule #4) and share a single-flight guard.

use std::time::Duration;

use chrono::{NaiveDate, NaiveDateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::against;
use crate::assistant::changes::{self, From, Now, Origin};
use crate::assistant::memories::{self, Said};
use crate::error::{Error, Result};
use crate::preferences::{self, DraftPreference};
use crate::{chat, clock, entities, AppState};

/// Skip the model call when the new user text is shorter than this — a couple of words can't carry a
/// stated preference, and it saves a call on trivial exchanges the triviality filter didn't already cut.
const MIN_CONTENT_CHARS: usize = 15;
/// Cap how many of the most-recent new turn-pairs one extraction pass feeds the model, bounding the
/// prompt on a large launch catch-up. The eager per-reply nudge keeps live chats current, so this only
/// ever bites a big backlog; when it does, we log what was skipped rather than silently dropping it.
const MAX_EXTRACT_PAIRS: usize = 40;

/// Launch catch-up: wait up to `LAUNCH_WAIT_TICKS × LAUNCH_WAIT_SECS` (~5 min) for the vault to unlock
/// before the catch-up pass (mirrors the title/summary schedulers).
const LAUNCH_WAIT_TICKS: u32 = 60;
const LAUNCH_WAIT_SECS: u64 = 5;

/// The turn-pairs whose user side goes into the request: every SUBSTANTIVE one that says something
/// (trivial acknowledgements/greetings dropped — they can't carry a stated preference).
fn extractable(pairs: &[chat::TurnPair]) -> impl Iterator<Item = &chat::TurnPair> {
    pairs.iter().filter(|p| {
        !matches!(chat::triviality(p), chat::Triviality::Trivial) && !p.user.trim().is_empty()
    })
}

/// The user side of each [`extractable`] pair, trimmed. The authored user text the extractor scans;
/// pure, so the gate is unit-tested without a model.
fn extractable_user_turns(pairs: &[chat::TurnPair]) -> Vec<String> {
    extractable(pairs)
        .map(|p| p.user.trim().to_string())
        .collect()
}

/// The person's day the newest message the model is shown was written on: what "until Friday"
/// counts from. A stored time is UTC without saying so; one that can't be read falls back to today.
fn written_on(pairs: &[chat::TurnPair], zone: chrono_tz::Tz) -> NaiveDate {
    let at = extractable(pairs)
        .max_by_key(|p| p.turn_id)
        .and_then(|p| NaiveDateTime::parse_from_str(&p.at, "%Y-%m-%d %H:%M:%S").ok())
        .map_or_else(Utc::now, |t| t.and_utc());
    clock::today_in_at(zone, at)
}

/// Something the model read out of a chat, with what PM's code made out about it.
struct Found {
    draft: DraftPreference,
    /// The reply to the message it was said in ([`chat::TurnPair::turn_id`]).
    answered_by: Option<i64>,
    /// What PM keeps that it goes against.
    old: Option<i64>,
}

/// The user's message that `reply` answers.
fn message_before(conn: &Connection, conversation_id: i64, reply: i64) -> Result<Option<i64>> {
    Ok(conn.query_row(
        "SELECT MAX(id) FROM messages WHERE conversation_id = ?1 AND role = 'user' AND id < ?2",
        params![conversation_id, reply],
        |r| r.get(0),
    )?)
}

/// Put what was found before the person, and remember how far this chat was read (`cursor_to`), all or nothing.
/// It waits in the chat and in Teach ([`changes::suggest`]). Answers how many are new.
fn persist_extraction(
    conn: &Connection,
    conversation_id: i64,
    found: &[Found],
    cursor_to: i64,
    model: Option<&str>,
) -> Result<usize> {
    let origin = Origin {
        conversation: Some(conversation_id),
        ..Origin::of(From::Chat)
    };
    let zone = crate::commands::resolve_zone(conn);
    let now = Now {
        today: clock::today_sql_in(zone),
        zone,
    };
    let mut drafts = Vec::new();
    for one in found {
        let said = Said {
            chat: conversation_id,
            message: one
                .answered_by
                .map(|reply| message_before(conn, conversation_id, reply))
                .transpose()?
                .flatten(),
        };
        let change = memories::change_for(conn, &one.draft)?;
        drafts.extend(change.map(|c| memories::plain(memories::placed(c, one.old, Some(said)))));
    }
    changes::suggest(conn, origin, drafts, &now, model, |tx| {
        tx.execute(
            "UPDATE chat_sessions SET prefs_covers_up_to_turn_id = ?1 WHERE conversation_id = ?2",
            params![cursor_to, conversation_id],
        )?;
        Ok(())
    })
}

/// Extract stated preferences from ONE conversation's new turns, if any: short read lock (the cursor +
/// the turns past it; bail cheaply if there is nothing substantive to scan), the background model call
/// OFF the lock, then a short guarded write that lands the records and advances the cursor together.
/// Returns how many records were inserted. Mirrors `chat_title::generate_title`'s lock discipline.
pub(crate) async fn extract_for_session(app: &AppHandle, conversation_id: i64) -> Result<usize> {
    // 1. Short read lock: how far have we read, and what are the new turns?
    let (mut cursor_to, mut pairs, epoch) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let epoch = state.store_epoch();
        let cursor: Option<Option<i64>> = conn
            .query_row(
                "SELECT prefs_covers_up_to_turn_id FROM chat_sessions WHERE conversation_id = ?1",
                params![conversation_id],
                |r| r.get(0),
            )
            .optional()?;
        // No session row (card A hasn't appended a turn-pair yet) ⇒ nothing to extract.
        let Some(cursor) = cursor else {
            return Ok(0);
        };
        let mut pairs = chat::completed_turn_pairs_after(&conn, conversation_id, cursor)?;
        // Bound the work per run on a large backlog, OLDEST-first (pairs are ordered by id): keep the
        // oldest MAX_EXTRACT_PAIRS so the cursor advances only over turns we actually scan — the newer
        // overflow stays unscanned and is picked up next run, instead of being skipped past forever.
        if pairs.len() > MAX_EXTRACT_PAIRS {
            let deferred = pairs.len() - MAX_EXTRACT_PAIRS;
            eprintln!(
                "chat-prefs: session {conversation_id} has a backlog — scanning the {MAX_EXTRACT_PAIRS} \
                 oldest unscanned turns for stated preferences, deferring {deferred} newer ones to the next run"
            );
            pairs.truncate(MAX_EXTRACT_PAIRS);
        }
        let Some(cursor_to) = pairs.iter().map(|p| p.turn_id).max() else {
            return Ok(0); // caught up
        };
        (cursor_to, pairs, epoch)
    };
    let mut user_turns = extractable_user_turns(&pairs);

    // Nothing substantive to scan ⇒ advance the cursor past it (never re-examined) and stop — no call.
    let content_chars: usize = user_turns.iter().map(|t| t.chars().count()).sum();
    if user_turns.is_empty() || content_chars < MIN_CONTENT_CHARS {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        conn.execute(
            "UPDATE chat_sessions SET prefs_covers_up_to_turn_id = ?1 WHERE conversation_id = ?2",
            params![cursor_to, conversation_id],
        )?;
        return Ok(0);
    }

    // 2. Resolve the background key + models + known projects off the lock; no key ⇒ we cannot extract
    //    (the cursor stays put, so a later launch retries once a key exists).
    let Some(route) = crate::llm_gateway::resolve_plan(app, crate::llm_gateway::Role::Background)?
    else {
        return Ok(0);
    };
    let (project_names, zone) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        (
            entities::canonical_project_names(&conn)?,
            crate::commands::resolve_zone(&conn),
        )
    };

    // 2b. Size the span to what the answering server can actually read, and re-derive the cursor from
    //     the TRIMMED span. `MAX_EXTRACT_PAIRS` alone is not a size: a turn is capped only at
    //     `MAX_MESSAGE_CHARS` (100k), so forty of them is a prompt no local window holds. The cursor
    //     rule is the one already documented above — advance only over turns we actually scan — and it
    //     is the rule that breaks when the SERVER does the trimming instead of PM, because then the
    //     cursor still advances over all forty. The overflow is picked up next run, unchanged.
    let ceiling = crate::llm_gateway::prompt_ceiling_for(app, &route);
    let span_cost = |span: &[chat::TurnPair]| {
        crate::context_budget::est_messages_tokens_upper(
            preferences::render_chat_extract_request(
                &extractable_user_turns(span),
                &project_names,
                written_on(span, zone),
            )
            .iter()
            .map(|m| m.content.as_str()),
        )
    };
    let keep =
        crate::context_budget::largest_fitting(pairs.len(), ceiling, |n| span_cost(&pairs[..n]));
    if keep < pairs.len() {
        let deferred = pairs.len() - keep;
        eprintln!(
            "chat-prefs: session {conversation_id} — the local server's context window fits {keep} of \
             these turn-pairs, deferring {deferred} to the next run"
        );
        pairs.truncate(keep);
        cursor_to = pairs
            .iter()
            .map(|p| p.turn_id)
            .max()
            .expect("largest_fitting never returns 0 for a non-empty span");
    }

    // 2c. Even the one remaining pair can exceed the whole window by itself (`MAX_MESSAGE_CHARS`
    //     allows a ~100k-char paste). Refusing it would wedge THIS conversation's extraction
    //     forever — the cursor could never pass it, and every newer turn would sit unscanned
    //     behind it, invisibly (nothing on a background path reaches the user). So the turn is
    //     clipped to what the window holds and scanned partially instead; the stored turn is
    //     untouched, only the prompt's view of it shrinks. If even a fully-clipped pair cannot
    //     fit (the scaffold — an unbounded project list — is over the ceiling on its own), the
    //     clip is NOT committed and the refusal stays visible as the honest signal of the real
    //     problem.
    if let Some(ceiling) = ceiling {
        if pairs.len() == 1 && span_cost(&pairs) > ceiling {
            let full = pairs[0].user.chars().count();
            let clip = |k: usize| chat::TurnPair {
                user: pairs[0].user.chars().take(k).collect(),
                assistant: pairs[0].assistant.clone(),
                turn_id: pairs[0].turn_id,
                at: pairs[0].at.clone(),
            };
            let keep_chars = crate::context_budget::largest_fitting(full, Some(ceiling), |k| {
                span_cost(std::slice::from_ref(&clip(k)))
            });
            let clipped = clip(keep_chars);
            if span_cost(std::slice::from_ref(&clipped)) <= ceiling {
                eprintln!(
                    "chat-prefs: session {conversation_id} — one turn is larger than the server's \
                     whole context window; scanning its first {keep_chars} of {full} chars rather \
                     than wedging extraction behind it"
                );
                pairs[0] = clipped;
            }
        }
    }
    user_turns = extractable_user_turns(&pairs);

    // 2d. The fitted span can be all-trivial or near-empty even when the full span was not — the
    //     prefix that fits may hold only greetings while the substance sits in the deferred tail.
    //     Calling the model here would bill a prompt containing no turns at all. Mirror the
    //     pre-trim gate: advance the cursor over the span and stop, no call.
    let content_chars: usize = user_turns.iter().map(|t| t.chars().count()).sum();
    if user_turns.is_empty() || content_chars < MIN_CONTENT_CHARS {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        conn.execute(
            "UPDATE chat_sessions SET prefs_covers_up_to_turn_id = ?1 WHERE conversation_id = ?2",
            params![cursor_to, conversation_id],
        )?;
        return Ok(0);
    }

    // 3. Extract (async, no lock held). A model/parse failure propagates so the cursor is NOT advanced
    //    and the turns are retried next time. One case it no longer catches: a model held to the shape
    //    that has lost the text answers `[]`, where unheld it answered in prose. That takes a window
    //    smaller than the span was cut to, which only an unproven one can be, so the shape stays.
    let day = written_on(&pairs, zone);
    let messages = preferences::render_chat_extract_request(&user_turns, &project_names, day);
    let shape = preferences::chat_extract_shape();
    let crate::llm_gateway::LlmOutcome { completion, meta } =
        crate::llm_gateway::complete(app, &route, &messages, false, Some(&shape)).await?;
    // The comment above has always claimed a parse failure keeps the cursor put. Only the CALL
    // error did: `parse_chat_preferences` never fails — it is deliberately defensive, so an
    // unreadable reply became an empty Vec, and `persist_extraction` advanced the cursor over those
    // turns regardless. The two outcomes it could not tell apart were "I read those forty turn-pairs
    // and there was nothing worth learning" and "I lost the thread", and only the first is a result.
    // Now both halves of that are real errors: a reply that was cut off or empty, and a reply with
    // no readable list in it. Either way the call went out and was billed, so the spend is logged
    // BEFORE bailing — the same rule the summary path documents: the spend happened whatever
    // became of the answer.
    let log_spend = || -> Result<()> {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let model = completion
            .model
            .as_deref()
            .or(Some(route.primary_model_id()));
        crate::commands::log_usage(&conn, "chat_prefs", model, &completion.usage, &meta);
        Ok(())
    };
    let Some(text) = completion.usable_text() else {
        log_spend()?;
        return Err(Error::Other(format!(
            "couldn't extract preferences — {}",
            completion
                .unusable_reason()
                .unwrap_or("the reply could not be used")
        )));
    };
    let Some(drafts) = preferences::parse_chat_preferences(text, day) else {
        log_spend()?;
        return Err(Error::Other(
            "couldn't extract preferences — the model's reply held no readable list".into(),
        ));
    };

    // Which of it goes against something PM keeps, so that PM asks to replace that. Without an answer it is
    // asked about as something new: nothing is used before the yes either way.
    let old = go_against(app, &route, &drafts, "chat_prefs")
        .await
        .unwrap_or_else(|e| {
            eprintln!("chat-prefs: couldn't compare with what PM keeps ({e})");
            vec![None; drafts.len()]
        });
    let said: Vec<i64> = extractable(&pairs).map(|p| p.turn_id).collect();
    let found: Vec<Found> = drafts
        .into_iter()
        .zip(old)
        .map(|(draft, old)| Found {
            // A chat's only new message needs no number.
            answered_by: match said[..] {
                [only] => Some(only),
                _ => draft
                    .line
                    .and_then(|n| n.checked_sub(1))
                    .and_then(|at| said.get(at).copied()),
            },
            draft,
            old,
        })
        .collect();

    // 4. Short write lock: land the records (resolve + dedup) and advance the cursor together; log spend.
    let inserted = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // In the vault the turns were read from: another has a conversation by the same number.
        state.check_same_vault(epoch)?;
        let model = completion
            .model
            .as_deref()
            .or(Some(route.primary_model_id()));
        let inserted = persist_extraction(&conn, conversation_id, &found, cursor_to, model)?;
        crate::commands::log_usage(&conn, "chat_prefs", model, &completion.usage, &meta);
        inserted
    };
    let _ = app.emit(crate::commands::ASSISTANT_CHANGED, ());
    Ok(inserted)
}

/// For each of `found`, what PM keeps that it goes against ([`against`]). Asks no model where PM keeps nothing.
pub(crate) async fn go_against(
    app: &AppHandle,
    plan: &crate::llm_gateway::Plan,
    found: &[DraftPreference],
    spent_on: &str,
) -> Result<Vec<Option<i64>>> {
    let asked = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        against::Asked::read(&conn, found)?
    };
    let Some(asked) = asked else {
        return Ok(vec![None; found.len()]);
    };
    let shape = against::shape();
    let crate::llm_gateway::LlmOutcome { completion, meta } =
        crate::llm_gateway::complete(app, plan, &asked.messages, false, Some(&shape)).await?;
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let model = completion
            .model
            .as_deref()
            .or(Some(plan.primary_model_id()));
        crate::commands::log_usage(&conn, spent_on, model, &completion.usage, &meta);
    }
    let reply = completion.usable_text();
    asked.answer(reply.ok_or_else(|| Error::Other("the reply could not be used".into()))?)
}

/// Extract from every session that has completed turns past its extraction cursor — the launch catch-up
/// for turns added while the app was closed. Best-effort per session: one failure is logged and the
/// reconcile moves on.
async fn reconcile_prefs(app: &AppHandle) {
    let candidates: Vec<i64> = {
        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else { return };
        let mut stmt = match conn.prepare(
            "SELECT s.conversation_id FROM chat_sessions s \
             WHERE EXISTS (SELECT 1 FROM messages m \
                           WHERE m.conversation_id = s.conversation_id AND m.role = 'assistant' \
                             AND m.id > COALESCE(s.prefs_covers_up_to_turn_id, 0))",
        ) {
            Ok(s) => s,
            Err(_) => return,
        };
        let rows = stmt.query_map([], |r| r.get::<_, i64>(0));
        match rows {
            Ok(rows) => rows.filter_map(std::result::Result::ok).collect(),
            Err(_) => return,
        }
    };
    let mut found = 0usize;
    for conv in candidates {
        if own_work_waits(app) {
            break;
        }
        match extract_for_session(app, conv).await {
            Ok(n) => found += n,
            Err(e) => eprintln!("chat-prefs: session {conv} failed: {e}"),
        }
    }
    if found > 0 {
        eprintln!("chat-prefs: suggested {found} preference(s) from chat");
    }
}

/// Run a guarded extraction pass under the single-flight flag the eager nudge and the launch catch-up
/// share, so the two never overlap.
async fn run_guarded<F, Fut>(app: &AppHandle, op: F)
where
    F: FnOnce(AppHandle) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    if own_work_waits(app) {
        return;
    }
    let state = app.state::<AppState>();
    let Some(_guard) = crate::BusyGuard::acquire(&state.prefs_busy) else {
        return; // another pass holds the single-flight
    };
    // `_guard` resets the flag on drop — including if `op` panics — so extraction can't wedge.
    op(app.clone()).await;
}

/// Whether the vault is unlocked and the Background role has a model — the minimum to extract (a
/// pure model call, no sidecar). The rule lives in [`crate::llm_gateway::background_ready`].
fn ready(app: &AppHandle) -> bool {
    crate::llm_gateway::background_ready(app)
}

/// Power saving is on, and the model is one on this computer. What is left is found by [`catch_up`].
fn own_work_waits(app: &AppHandle) -> bool {
    crate::llm_gateway::own_work_waits(app, crate::llm_gateway::Role::Background)
}

/// What waited while PM saved power, now that it is over.
pub fn catch_up(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if ready(&app) {
            run_guarded(&app, |app| async move { reconcile_prefs(&app).await }).await;
        }
    });
}

/// Eagerly extract from the just-active conversation after its reply lands (the primary trigger).
/// Fire-and-forget and single-flight, so it never delays the streamed reply and never overlaps the
/// launch catch-up.
pub fn spawn_extract_after_reply(app: AppHandle, conversation_id: i64) {
    // Hold the model for the life of this job. These three followers are spawned AFTER the reply
    // has streamed and BEFORE the Done event, so the slot is genuinely quiet in the gap — and a
    // release taken there unloads the model out from under all of them, each then paying a cold
    // load. This is not a forecast that could be wrong: PM created the work it is holding for. The
    // hold is taken on THIS thread, before the spawn, so the gap is closed from the first instant;
    // it travels into the task and is dropped with it, including on an early return or a panic.
    let hold = app.state::<AppState>().local_ai.slot.hold();
    tauri::async_runtime::spawn(async move {
        // Moved in, and dropped when this task ends however it ends.
        let _hold = hold;
        run_guarded(&app, |app| async move {
            if let Err(e) = extract_for_session(&app, conversation_id).await {
                eprintln!("chat-prefs: eager extraction for {conversation_id} skipped ({e})");
            }
        })
        .await;
    });
}

/// The launch catch-up: once the vault is ready, extract from any session with turns added while the app
/// was closed, then stop (the eager nudge handles live sessions).
pub fn spawn_prefs_scheduler(app: AppHandle, launch_stagger: Duration) {
    tauri::async_runtime::spawn(async move {
        let mut ready_now = false;
        for _ in 0..LAUNCH_WAIT_TICKS {
            if ready(&app) {
                ready_now = true;
                break;
            }
            tokio::time::sleep(Duration::from_secs(LAUNCH_WAIT_SECS)).await;
        }
        if ready_now {
            // F-54: staggered so the launch passes don't all fire at once on unlock (see lib.rs).
            tokio::time::sleep(launch_stagger).await;
            run_guarded(&app, |app| async move { reconcile_prefs(&app).await }).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn open_db(dir: &std::path::Path) -> Connection {
        crate::db::open(&dir.join("pm.sqlite"), DB_KEY).unwrap()
    }

    fn pair(user: &str, assistant: &str, turn_id: i64) -> chat::TurnPair {
        chat::TurnPair {
            user: user.into(),
            assistant: assistant.into(),
            turn_id,
            at: "2026-07-01T10:00:00.000Z".into(),
        }
    }

    #[test]
    fn extractable_turns_keep_substance_and_drop_chatter() {
        let pairs = vec![
            pair("thanks!", "You're welcome.", 2),
            pair("  I always want dates as DD-MM-YYYY  ", "Noted.", 4),
            pair("ok", "👍", 6),
        ];
        let turns = extractable_user_turns(&pairs);
        assert_eq!(
            turns,
            vec!["I always want dates as DD-MM-YYYY".to_string()],
            "only the substantive user turn survives, trimmed"
        );
    }

    /// A session row with a preset extraction cursor. Returns the conversation id.
    fn session(conn: &Connection, prefs_cursor: Option<i64>) -> i64 {
        conn.execute("INSERT INTO conversations(title) VALUES ('c')", [])
            .unwrap();
        let conv = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope, prefs_covers_up_to_turn_id) \
             VALUES (?1, 'general', ?2)",
            params![conv, prefs_cursor],
        )
        .unwrap();
        conv
    }

    fn draft(scope: &str, project: Option<&str>, value: &str) -> DraftPreference {
        DraftPreference {
            scope: scope.into(),
            entity_id: None,
            project_name: project.map(String::from),
            condition: None,
            value: value.into(),
            ..DraftPreference::default()
        }
    }

    fn found(drafts: &[DraftPreference]) -> Vec<Found> {
        let each = drafts.iter().cloned().map(|draft| Found {
            draft,
            answered_by: None,
            old: None,
        });
        each.collect()
    }

    /// "Until Friday" counts from the person's day the newest message was written on: stored times
    /// are UTC, so late on the 25th UTC is the 26th in Auckland.
    #[test]
    fn the_batch_is_dated_by_its_newest_message_in_the_persons_zone() {
        let at = |turn_id, at: &str| chat::TurnPair {
            at: at.into(),
            ..pair("u", "a", turn_id)
        };
        let pairs = [at(2, "2026-12-20 09:00:00"), at(4, "2026-12-25 23:30:00")];
        let day = |zone| written_on(&pairs, zone).to_string();
        assert_eq!(day(chrono_tz::Pacific::Auckland), "2026-12-26");
        assert_eq!(day(chrono_tz::America::Los_Angeles), "2026-12-25");
    }

    /// A closing "thanks!" days later isn't shown to the model, so it mustn't date the batch.
    #[test]
    fn the_batch_is_dated_by_a_message_the_model_is_shown() {
        let at = |user: &str, turn_id, at: &str| chat::TurnPair {
            at: at.into(),
            ..pair(user, "ok", turn_id)
        };
        let pairs = [
            at("until Friday I am in Paris", 2, "2026-12-20 09:00:00"),
            at("thanks!", 4, "2026-12-25 09:00:00"),
        ];
        assert_eq!(
            written_on(&pairs, chrono_tz::Europe::London).to_string(),
            "2026-12-20"
        );
    }

    /// What waits: what each would change, as its kind and its fields that are set.
    fn waits(conn: &Connection) -> Vec<String> {
        let all = changes::waiting(conn).unwrap().into_iter();
        all.map(|e| {
            let change = serde_json::to_value(&e.change).unwrap();
            let set = change.as_object().unwrap().iter();
            let says = |v: &serde_json::Value| !v.is_null() && *v != serde_json::json!([]);
            let set = set
                .filter(|(key, v)| *key != "chat" && says(v))
                .map(|(_, v)| match v {
                    serde_json::Value::String(s) => s.clone(),
                    other => other.to_string(),
                });
            set.collect::<Vec<_>>().join(" | ")
        })
        .collect()
    }

    fn paris(ends_on: Option<&str>) -> DraftPreference {
        DraftPreference {
            ends_on: ends_on.map(String::from),
            ..draft("global", None, "I am in Paris")
        }
    }

    #[test]
    fn a_waiting_one_takes_the_end_it_is_said_again_with() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open_db(dir.path());
        let conv = session(&conn, None);
        let say =
            |ends_on| persist_extraction(&conn, conv, &found(&[paris(ends_on)]), 2, None).unwrap();

        assert_eq!(say(None), 1);
        assert_eq!(say(Some("9999-01-01")), 0);
        assert_eq!(say(Some("9999-01-05")), 0);
        assert_eq!(say(None), 0, "saying less takes no end away");
        assert_eq!(waits(&conn), ["9999-01-05 | add_memory | I am in Paris"]);
    }

    /// The old end holds until the yes, and the yes leaves one.
    #[test]
    fn a_kept_one_said_again_with_another_end_asks_to_change_that() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open_db(dir.path());
        let conv = session(&conn, None);
        let add = |value| {
            let source = preferences::SOURCE_USER;
            preferences::add_preference(&conn, "global", None, None, value, source, 1.0, true)
        };
        let id = add("I am in Paris").unwrap();
        preferences::set_ends_on(&conn, id, Some("9999-01-01")).unwrap();
        let say =
            |ends_on| persist_extraction(&conn, conv, &found(&[paris(ends_on)]), 2, None).unwrap();

        assert_eq!(say(None), 0);
        assert_eq!(say(Some("9999-01-01")), 0, "the same end is nothing new");
        assert_eq!(say(Some("9999-01-05")), 1);
        assert_eq!(say(Some("9999-01-07")), 0, "one question, not two");
        assert_eq!(waits(&conn), [format!("9999-01-07 | {id} | edit_memory")]);
        let ends = || preferences::stored(&conn, id).unwrap().unwrap().ends_on;
        assert_eq!(ends().as_deref(), Some("9999-01-01"));

        let now = Now {
            today: "2026-12-29".into(),
            zone: chrono_tz::UTC,
        };
        let waiting = changes::waiting(&conn).unwrap()[0].id;
        let _ = changes::decide(&conn, &[waiting], true, false, &now).unwrap();
        assert_eq!(ends().as_deref(), Some("9999-01-07"));
        assert_eq!(preferences::list_preferences(&conn).unwrap().len(), 1);
    }

    #[test]
    fn what_was_said_waits_once_names_its_chat_and_moves_the_cursor() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open_db(dir.path());
        let conv = session(&conn, None);
        let drafts = vec![
            draft("global", None, "Use DD-MM-YYYY dates"),
            draft("global", None, "  use dd-mm-yyyy dates  "), // the same, in other letters
        ];
        let say = || persist_extraction(&conn, conv, &found(&drafts), 4, Some("a/model")).unwrap();
        assert_eq!(say(), 1);
        assert_eq!(say(), 0, "the same turns read again");

        let waiting = changes::waiting(&conn).unwrap();
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].about, "Use DD-MM-YYYY dates");
        assert_eq!(waiting[0].origin.from, From::Chat);
        assert_eq!(waiting[0].origin.conversation, Some(conv));
        let kept = preferences::list_preferences(&conn).unwrap();
        assert!(kept.is_empty(), "nothing is kept before the yes");
        let cursor: Option<i64> = conn
            .query_row(
                "SELECT prefs_covers_up_to_turn_id FROM chat_sessions WHERE conversation_id = ?1",
                params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cursor, Some(4));
    }

    /// It names the very message, and deleted it isn't learned from there again: no message is read twice.
    #[test]
    fn a_memory_points_to_its_message_and_a_deleted_one_is_not_read_again() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open_db(dir.path());
        let conv = session(&conn, None);
        let say = |role: &str, content: &str| {
            let sql = "INSERT INTO messages(conversation_id, role, content) VALUES (?1, ?2, ?3)";
            conn.execute(sql, params![conv, role, content]).unwrap();
            conn.last_insert_rowid()
        };
        say("user", "What is due this week, and what can wait?");
        say("assistant", "Nothing.");
        let line = say("user", "Good. I never work on Sundays");
        let reply = say("assistant", "Noted.");
        let new_ones = || {
            let sql =
                "SELECT prefs_covers_up_to_turn_id FROM chat_sessions WHERE conversation_id = ?1";
            let read: Option<i64> = conn.query_row(sql, [conv], |r| r.get(0)).unwrap();
            chat::completed_turn_pairs_after(&conn, conv, read).unwrap()
        };
        assert_eq!(new_ones().len(), 2);
        let one = Found {
            draft: draft("global", None, "Never works on Sundays"),
            answered_by: Some(reply),
            old: None,
        };
        persist_extraction(&conn, conv, &[one], reply, None).unwrap();
        let now = Now {
            today: "2026-12-29".into(),
            zone: chrono_tz::UTC,
        };
        let waiting = changes::waiting(&conn).unwrap()[0].id;
        let _ = changes::decide(&conn, &[waiting], true, false, &now).unwrap();
        let kept = preferences::list_preferences(&conn).unwrap().remove(0);
        assert_eq!(
            (kept.conversation_id, kept.message_id),
            (Some(conv), Some(line))
        );

        memories::delete(&conn, kept.id).unwrap();
        assert!(new_ones().is_empty());
    }

    #[test]
    fn a_project_that_is_not_there_is_left_out_and_never_made() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open_db(dir.path());
        let conv = session(&conn, None);
        let drafts = [draft("project", Some("Nonesuch"), "Keep replies terse")];
        persist_extraction(&conn, conv, &found(&drafts), 8, None).unwrap();
        assert_eq!(waits(&conn), ["add_memory | Keep replies terse"]);
        let projects = entities::canonical_project_names(&conn).unwrap();
        assert!(!projects.iter().any(|p| p == "Nonesuch"));
    }
}
