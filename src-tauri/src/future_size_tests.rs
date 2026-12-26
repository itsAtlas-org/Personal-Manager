// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How big the futures behind PM's heaviest async paths are (test-only).
//!
//! An async command's future is polled on one of the async runtime's threads. A future that awaits
//! another holds it by value, so the futures of an `.await` chain nest inside each other; and a
//! wrapper written as an `async fn` that takes a future and awaits it holds that future twice (once
//! as its argument, once as what it awaits), so every such layer doubled what was under it. A few of
//! them (the wire mark's `scope`, twice on a request from a person's list and once more on a mod's AI
//! call, and the list walk's per-row wrapper, with a walk nested inside a Local row's request) made
//! `mod_call`'s future 190,672 bytes and `send_message`'s 99,296 in a debug build. A debug build's
//! poll functions also keep two to five copies of the future they start in their own stack frame, so
//! the frames under one mod call (380 KB, 380 KB, 572 KB, 956 KB...) passed a worker thread's
//! 2 MiB and PM died on its first mod call, and on a chat reply that fell back to a later row of the
//! list (SIGSEGV in a tokio worker, 9 Dec 2026). An optimised build polls them with room to spare,
//! but it builds each command's future on the main thread before handing it to the runtime: in a
//! Linux release build the command handler's frame was 1.4 MB for every command and 5.2 MB in all
//! for a mod call, where Linux and macOS give the main thread 8 MiB and Windows gives it 1 MiB.
//!
//! The fix keeps those layers from copying: `WireMark::scope` is a plain function, and the walk boxes
//! each row's request. These bounds fail if the growth comes back, on any platform: the futures
//! are measured from the functions' types, so no app handle, webview or network is needed.

use crate::llm_gateway::ChatDelta;

/// The most any of the futures below may be. They measure 6-15 KB today; each was 95-190 KB when the
/// debug build crashed. A debug build multiplies a future by up to five in every frame that polls
/// it, so a future past this starts to spend the 2 MiB a worker thread has.
const LIMIT: usize = 32 * 1024;

/// The size of the future `f` returns, for a function of three arguments, without calling it.
fn three<A, B, C, Fut>(_f: impl FnOnce(A, B, C) -> Fut) -> usize {
    std::mem::size_of::<Fut>()
}

/// [`three`] for four arguments.
fn four<A, B, C, D, Fut>(_f: impl FnOnce(A, B, C, D) -> Fut) -> usize {
    std::mem::size_of::<Fut>()
}

/// [`three`] for five arguments.
fn five<A, B, C, D, E, Fut>(_f: impl FnOnce(A, B, C, D, E) -> Fut) -> usize {
    std::mem::size_of::<Fut>()
}

/// [`three`] for six arguments.
fn six<A, B, C, D, E, G, Fut>(_f: impl FnOnce(A, B, C, D, E, G) -> Fut) -> usize {
    std::mem::size_of::<Fut>()
}

/// [`three`] for ten arguments (`send_message`'s).
fn ten<A, B, C, D, E, G, H, I, J, K, Fut>(
    _f: impl FnOnce(A, B, C, D, E, G, H, I, J, K) -> Fut,
) -> usize {
    std::mem::size_of::<Fut>()
}

fn assert_small(what: &str, bytes: usize) {
    assert!(
        bytes <= LIMIT,
        "{what}'s future is {bytes} bytes, over {LIMIT}: some layer under it holds a big future by \
         value (box it, or don't take a future into an `async fn`), and a debug build's worker \
         thread runs out of stack"
    );
}

#[test]
fn a_mod_call_stays_small() {
    assert_small("mod_call", four(crate::mods::mod_call));
    assert_small(
        "the Host API's dispatch",
        four(crate::mods::api::dispatch::<tauri::AppHandle>),
    );
}

#[test]
fn an_ai_app_request_stays_small() {
    assert_small(
        "an MCP request",
        three(crate::mods::mcp::jsonrpc::handle::<tauri::AppHandle>),
    );
}

#[test]
fn a_chat_reply_stays_small() {
    assert_small("send_message", ten(crate::commands::send_message));
    assert_small(
        "stream_chat",
        six(crate::llm_gateway::stream_chat::<fn(ChatDelta<'_>)>),
    );
}

#[test]
fn a_background_completion_stays_small() {
    assert_small("complete", five(crate::llm_gateway::complete));
}

/// The mark wraps the future it scopes once: as an `async fn` it held it twice, and it sits twice
/// on every cloud request (the attempt's mark and the walk's), so that alone quadrupled a request.
#[test]
fn the_wire_mark_scopes_a_future_without_copying_it() {
    let big = async {
        let buf = [0u8; 4096];
        std::future::ready(()).await;
        buf.len()
    };
    let inner = std::mem::size_of_val(&big);
    let mark = crate::wire_mark::WireMark::new();
    let scoped = mark.scope(big);
    assert!(
        std::mem::size_of_val(&scoped) < inner + 256,
        "{} bytes to scope a future of {inner}",
        std::mem::size_of_val(&scoped)
    );
}
