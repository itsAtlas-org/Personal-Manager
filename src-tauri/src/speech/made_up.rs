// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A made-up company on this computer, for the tests of the ones PM sends speech to.

use std::io::{Read, Write};
use std::sync::mpsc::Receiver;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio_tungstenite::tungstenite::Message;

use super::line::{Event, Line, News};

/// Answer one request with `reply`, and give back all that was asked.
pub(crate) fn once(reply: String) -> (String, Receiver<Vec<u8>>) {
    each(vec![reply])
}

/// The same for as many requests as there are `replies`, one after the other.
pub(crate) fn each(replies: Vec<String>) -> (String, Receiver<Vec<u8>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let (give, take) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for reply in replies {
            let (mut sock, _) = listener.accept().unwrap();
            sock.set_read_timeout(Some(Duration::from_millis(300)))
                .unwrap();
            let (mut seen, mut buf) = (Vec::new(), [0; 4096]);
            while let Ok(n) = sock.read(&mut buf) {
                if n == 0 {
                    break;
                }
                seen.extend_from_slice(&buf[..n]);
            }
            sock.write_all(reply.as_bytes()).unwrap();
            // A test that looks at none of it may be over.
            let _ = give.send(seen);
        }
    });
    (url, take)
}

pub(crate) fn http(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
}

/// One that takes a line, says `hello`, writes down what it is told and answers each message. `null` in an
/// answer is that it hangs up.
pub(crate) async fn line(
    hello: Vec<Value>,
    answer: impl Fn(&Value) -> Vec<Value> + Send + 'static,
) -> (String, Receiver<Value>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/realtime", listener.local_addr().unwrap());
    let (give, take) = std::sync::mpsc::channel();
    tokio::spawn(async move {
        let (sock, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(sock).await.unwrap();
        for said in hello {
            socket.send(Message::text(said.to_string())).await.unwrap();
        }
        while let Some(Ok(message)) = socket.next().await {
            let Message::Text(text) = message else { break };
            let told: Value = serde_json::from_str(&text).unwrap();
            let replies = answer(&told);
            // Before the answer: a test may read what was told as soon as it has that.
            let _ = give.send(told);
            for reply in replies {
                if reply.is_null() {
                    let _ = socket.close(None).await;
                    // What was under way still comes, until the other end has hung up too.
                    while let Some(Ok(_)) = socket.next().await {}
                    return;
                }
                socket.send(Message::text(reply.to_string())).await.unwrap();
            }
        }
    });
    (url, take)
}

pub(crate) fn next(line: &Line) -> News {
    line.news.recv_timeout(Duration::from_secs(5)).unwrap()
}

pub(crate) fn next_event(line: &Line) -> Event {
    match next(line) {
        News::Event(event) => event,
        News::Over(e) => panic!("it is over: {e}"),
    }
}
