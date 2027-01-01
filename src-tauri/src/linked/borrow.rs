// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The phone's half of [`super::lend`]: its assistant asks the model on the person's computer.
//!
//! To everything else here that model is a local one, at a server on this device (`local_ai`), so its place in
//! the assistant's list, the switch to a cloud model behind it, its time limits and its size are what they are
//! on a computer. The server is this file: it answers on the phone's own loopback address, to PM alone, and
//! what it is asked goes over the link. Another app can reach that address too, so each request has to
//! bring the token that only PM's key store has.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use rusqlite::Connection;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

use super::lend::Word;
use crate::error::{Error, Result};
use crate::llm_gateway::{self, Role};
use crate::{db, secrets, AppState};

/// Whether the assistant here asks the computer's model. A row of `settings`.
const BORROWS: &str = "link_borrows_model";
const HEAD: usize = 16 * 1024;
/// A message of the link holds no more.
const BODY: usize = 3 * 1024 * 1024;

/// One question on its way. What comes back comes in order, and ends with [`Word::End`]; a connection that
/// breaks off ends the channel without one.
pub(super) struct Asked {
    pub path: String,
    pub body: Option<String>,
    pub back: mpsc::UnboundedSender<Word>,
}

/// Who takes the questions: the links, or a test.
pub(super) trait Way: Send + Sync + 'static {
    /// Hand it to the computer. It is given back while none is there.
    fn ask(&self, asked: Asked) -> std::result::Result<(), Asked>;
    /// Whether one may be there in a moment, such as just after PM was opened.
    fn may_come(&self) -> bool;
    fn token_is(&self, said: &str) -> bool;
}

struct ByLink(AppHandle);

impl Way for ByLink {
    fn ask(&self, asked: Asked) -> std::result::Result<(), Asked> {
        self.0.state::<AppState>().links.ask(asked)
    }

    fn may_come(&self) -> bool {
        self.0.state::<AppState>().links.may_come_up()
    }

    fn token_is(&self, said: &str) -> bool {
        matches!(secrets::get_local_llm_endpoint_token(), Ok(Some(own)) if own.expose() == said)
    }
}

/// Where the server is, once it runs.
static ADDRESS: OnceLock<String> = OnceLock::new();

/// Run the server, if the assistant asks the computer, and have its address where local models are looked for.
/// It is another one after each start of the app.
pub(super) fn keep_up(app: &AppHandle, conn: &Connection) -> Result<()> {
    if !db::get_bool(conn, BORROWS, false)? {
        return Ok(());
    }
    let address = match ADDRESS.get() {
        Some(address) => address,
        None => {
            let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
            listener.set_nonblocking(true)?;
            let address = format!("http://{}", listener.local_addr()?);
            let way = Arc::new(ByLink(app.clone()));
            tauri::async_runtime::spawn(async move {
                match TcpListener::from_std(listener) {
                    Ok(listener) => serve(listener, way).await,
                    Err(e) => eprintln!("[link] the computer's model can't be asked: {e}"),
                }
            });
            ADDRESS.get_or_init(|| address)
        }
    };
    let key = llm_gateway::LOCAL_BASE_URL_KEY;
    if db::get_setting(conn, key)?.as_deref() != Some(address) {
        db::set_setting(conn, key, address)?;
    }
    Ok(())
}

/// The computer said which model it lends. It answers again, so what was remembered of it failing is over.
///
/// Says whether the assistant has another model now.
pub(super) fn lent(app: &AppHandle, conn: &Connection, model: Option<&str>) -> Result<bool> {
    let Some(model) = model.filter(|m| !m.trim().is_empty()) else {
        return Ok(false);
    };
    if !db::get_bool(conn, BORROWS, false)? {
        return Ok(false);
    }
    let other = take_model(conn, model)?;
    let rt = &app.state::<AppState>().local_ai;
    rt.record(crate::local_slot::CallOutcome::Ok);
    rt.record_background(crate::local_slot::CallOutcome::Ok);
    Ok(other)
}

fn take_model(conn: &Connection, model: &str) -> Result<bool> {
    let (key, emptied) = llm_gateway::local_model_keys(Role::Assistant);
    let other = db::get_setting(conn, key)?.as_deref() != Some(model);
    if other {
        db::set_setting(conn, key, model)?;
        db::delete_setting(conn, emptied)?;
    }
    Ok(other)
}

/// Have the assistant's local model be the computer's, or no longer. Which place it has in the assistant's
/// list is the page's to say (`commands/routes.rs`).
#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) fn set(app: &AppHandle, on: bool) -> Result<()> {
    let state = app.state::<AppState>();
    if !on {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        db::set_bool(&tx, BORROWS, false)?;
        db::set_bool(&tx, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, false)?;
        db::delete_setting(&tx, llm_gateway::LOCAL_BASE_URL_KEY)?;
        db::delete_setting(&tx, llm_gateway::local_model_keys(Role::Assistant).0)?;
        tx.commit()?;
        drop(conn);
        state.local_ai.set_local_ai_on(false);
        return secrets::clear_local_llm_endpoint_token();
    }
    let Some(model) = state.links.lent() else {
        return Err(Error::Other(
            "Your computer isn't connected, or has no model of its own. Look there under Local AI."
                .into(),
        ));
    };
    if secrets::get_local_llm_endpoint_token()?.is_none() {
        secrets::set_local_llm_endpoint_token(&crate::oauth_loopback::random_token(32)?)?;
    }
    {
        let conn = state.conn()?;
        db::set_bool(&conn, BORROWS, true)?;
        db::set_bool(&conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, true)?;
        take_model(&conn, &model)?;
        keep_up(app, &conn)?;
    }
    state.local_ai.set_local_ai_on(true);
    Ok(())
}

async fn serve(listener: TcpListener, way: Arc<dyn Way>) {
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let way = way.clone();
                tokio::spawn(async move {
                    // Nobody hears of an app that hung up.
                    let _ = one(stream, way.as_ref()).await;
                });
            }
            Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
        }
    }
}

struct Request {
    path: String,
    token: String,
    body: Option<String>,
}

/// One request for each connection, as HTTP/1.1 has it.
async fn read(stream: &mut TcpStream) -> std::io::Result<Option<Request>> {
    let mut all = Vec::new();
    let ends = loop {
        if let Some(at) = all.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        if all.len() > HEAD || stream.read_buf(&mut all).await? == 0 {
            return Ok(None);
        }
    };
    let head = String::from_utf8_lossy(&all[..ends]).into_owned();
    let mut lines = head.lines();
    let mut first = lines.next().unwrap_or_default().split(' ');
    let (method, path) = (first.next(), first.next().unwrap_or_default());
    let header = |name: &str| {
        let mut fields = head.lines().skip(1).filter_map(|l| l.split_once(':'));
        let found = fields.find(|(k, _)| k.trim().eq_ignore_ascii_case(name));
        found.map(|(_, v)| v.trim().to_owned())
    };
    let token = header("authorization").and_then(|t| t.strip_prefix("Bearer ").map(str::to_owned));
    let body = match method {
        Some("GET") => None,
        Some("POST") => {
            let size = header("content-length").and_then(|n| n.parse::<usize>().ok());
            let Some(size) = size.filter(|n| *n <= BODY) else {
                return Ok(None);
            };
            let mut body = all.split_off(ends + 4);
            while body.len() < size {
                if stream.read_buf(&mut body).await? == 0 {
                    return Ok(None);
                }
            }
            String::from_utf8(body).ok()
        }
        _ => return Ok(None),
    };
    Ok(Some(Request {
        path: path.to_owned(),
        token: token.unwrap_or_default(),
        body,
    }))
}

fn head(status: u16, kind: &str) -> String {
    format!("HTTP/1.1 {status} PM\r\nContent-Type: {kind}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
}

async fn say_no(stream: &mut TcpStream, status: u16, why: &str) -> std::io::Result<()> {
    let text = format!(
        "HTTP/1.1 {status} PM\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{why}",
        why.len()
    );
    stream.write_all(text.as_bytes()).await
}

/// Said to the person when nothing else answers (`phone/ui/engine.js` shows it as it is).
const AWAY: &str = "Your computer isn't connected to this phone right now.";
const BROKE: &str = "The connection with your computer broke off.";

async fn one(mut stream: TcpStream, way: &dyn Way) -> std::io::Result<()> {
    let Some(request) = read(&mut stream).await? else {
        return say_no(&mut stream, 400, "PM can't read that.").await;
    };
    if !way.token_is(&request.token) {
        return say_no(&mut stream, 401, "This is PM's own.").await;
    }
    // Only a question waits. One that looks whether anybody is there hears it at once.
    let waits = request.body.is_some();
    let (back, mut comes) = mpsc::unbounded_channel();
    let mut asked = Asked {
        path: request.path,
        body: request.body,
        back,
    };
    while let Err(again) = way.ask(asked) {
        if !(waits && way.may_come()) {
            return say_no(&mut stream, 502, AWAY).await;
        }
        asked = again;
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let (mut from, mut to) = stream.split();
    let mut begun = false;
    let mut nothing = [0u8; 64];
    loop {
        let word = tokio::select! {
            word = comes.recv() => word,
            // PM doesn't wait for the answer any more: `comes` goes, and the link tells the computer.
            read = from.read(&mut nothing) => match read {
                Ok(0) | Err(_) => return Ok(()),
                Ok(_) => continue,
            },
        };
        match word {
            Some(Word::Answer { status, kind, .. }) if !begun => {
                begun = true;
                let kind: String = kind.chars().filter(|c| !c.is_control()).collect();
                to.write_all(head(status, &kind).as_bytes()).await?;
            }
            Some(Word::Piece { bytes, .. }) if begun => {
                let piece = STANDARD.decode(bytes).unwrap_or_default();
                // An empty one would be the end.
                if !piece.is_empty() {
                    to.write_all(format!("{:x}\r\n", piece.len()).as_bytes())
                        .await?;
                    to.write_all(&piece).await?;
                    to.write_all(b"\r\n").await?;
                }
            }
            Some(Word::End { whole: true, .. }) if begun => {
                return to.write_all(b"0\r\n\r\n").await;
            }
            // Cut off without the last piece, which a reader takes for what it is.
            Some(Word::End { .. }) | None if begun => return Ok(()),
            Some(Word::End { .. }) | None => return say_no(&mut stream, 502, BROKE).await,
            Some(_) => {}
        }
    }
}

#[cfg(test)]
#[path = "borrow_tests.rs"]
mod tests;
