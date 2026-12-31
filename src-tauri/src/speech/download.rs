// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fetching a speech model's files from Hugging Face: only after the user pressed the button, only the
//! files the catalogue names, at the revision it pins, and none is kept whose size or SHA-256 differs.
//!
//! **It goes on from what is here.** A stop, a lost connection and a crash all leave the part, and the
//! next press asks for the rest of it. A lost connection is also tried again by itself, a few times.
//!
//! The request carries a generic name for PM and nothing else: no key, no account, no token.

use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{CONTENT_RANGE, RANGE, RETRY_AFTER};
use reqwest::{redirect, StatusCode};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::catalogue::{ModelFile, Weights};

const USER_AGENT: &str = "PM-speech/1";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// How long nothing may come before the connection is taken for lost. There is no limit on the whole:
/// 680 MB over a slow line takes as long as it takes.
const SILENCE: Duration = Duration::from_secs(60);
/// The pauses before a lost connection is tried again, in seconds. They begin anew whenever something came.
const PAUSES: [u32; 3] = [2, 5, 15];
/// The longest "come back later" that is waited out instead of told to the user, in seconds.
const LONGEST_WAIT: u32 = 60;
/// Left free on the disk beside what comes.
const SPARE: u64 = 300_000_000;

/// Why a download didn't finish.
#[derive(Debug, PartialEq, Eq)]
pub enum Fault {
    /// The user pressed Stop. The part stays.
    Stopped,
    /// No connection, or it was lost and didn't come back.
    Offline,
    /// The site asks for a pause that is too long to wait out.
    Busy,
    /// It answered with something other than the file.
    Refused(u16),
    /// What came isn't what the catalogue names.
    Differs(String),
    /// The disk has less room than this takes.
    NoRoom {
        needs: u64,
    },
    Disk(String),
}

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        const AGAIN: &str = "What has come is kept, so the next try goes on from there.";
        match self {
            Self::Stopped => write!(f, "Stopped. {AGAIN}"),
            Self::Offline => write!(f, "PM couldn't reach Hugging Face, where the model is kept. {AGAIN}"),
            Self::Busy => write!(f, "Hugging Face is busy. Try again in a few minutes. {AGAIN}"),
            Self::Refused(status) => write!(
                f,
                "Hugging Face wouldn't give PM the model (it answered {status}). Try again later."
            ),
            Self::Differs(file) => write!(
                f,
                "A file came that isn't the one PM expects ({file}), so PM threw it away. Try again."
            ),
            Self::NoRoom { needs } => write!(
                f,
                "There isn't enough room on this disk. This needs {} MB free.",
                needs.div_ceil(1_000_000)
            ),
            Self::Disk(why) => write!(f, "PM couldn't write the model to the disk: {why}"),
        }
    }
}

fn disk(e: std::io::Error) -> Fault {
    Fault::Disk(e.to_string())
}

/// Where the files are. Only a test has another one than [`Source::hub`].
pub struct Source {
    base: String,
    plain_http: bool,
    /// How long a second of a pause takes, so that a test needn't wait for one.
    second: Duration,
}

impl Source {
    pub fn hub() -> Self {
        Self {
            base: "https://huggingface.co".into(),
            plain_http: false,
            second: Duration::from_secs(1),
        }
    }

    fn url(&self, model: &Weights, file: &ModelFile) -> String {
        let (repo, revision) = match &file.from {
            Some(from) => (&from.repo, &from.revision),
            None => (&model.repo, &model.revision),
        };
        format!("{}/{repo}/resolve/{revision}/{}", self.base, file.path)
    }

    /// Encrypted all the way, and sent on only to Hugging Face's own hosts.
    fn client(&self) -> reqwest::Result<reqwest::Client> {
        let policy = if self.plain_http {
            redirect::Policy::limited(5)
        } else {
            redirect::Policy::custom(|to| {
                if to.previous().len() > 5 {
                    to.error("too many redirects")
                } else if to.url().host_str().is_some_and(is_hub) {
                    to.follow()
                } else {
                    to.error("sent on to another site")
                }
            })
        };
        reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .redirect(policy)
            .https_only(!self.plain_http)
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(SILENCE)
            .build()
    }
}

/// Hugging Face, or one of the hosts its files are served from.
fn is_hub(host: &str) -> bool {
    host == "huggingface.co" || host.ends_with(".huggingface.co") || host.ends_with(".hf.co")
}

/// Fetch what is missing of `model` into `models` and make it a model. `here` is set to how many of its
/// bytes have come. **Run it on a thread that may block**: it writes and hashes as it reads.
pub async fn fetch(
    source: &Source,
    model: &Weights,
    models: &Path,
    here: &AtomicU64,
    stop: &mut watch::Receiver<bool>,
) -> Result<(), Fault> {
    let part = model.part_dir(models);
    std::fs::create_dir_all(&part).map_err(disk)?;
    let came: u64 = model
        .files
        .iter()
        .filter_map(|f| {
            Some(
                std::fs::metadata(part.join(&f.path))
                    .ok()?
                    .len()
                    .min(f.bytes),
            )
        })
        .sum();
    here.store(came, Ordering::Relaxed);
    room_for(models, model.bytes() - came)?;

    let client = source.client().map_err(|_| Fault::Offline)?;
    let mut before = 0;
    for file in &model.files {
        let path = part.join(&file.path);
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder).map_err(disk)?;
        }
        let url = source.url(model, file);
        let count = |n: u64| here.store(before + n, Ordering::Relaxed);
        fetch_file(&client, &url, file, &path, &count, source.second, stop).await?;
        before += file.bytes;
    }
    model.finish(models).map_err(disk)
}

/// Fails when the disk can say how much is free and it isn't enough.
fn room_for(dir: &Path, bytes: u64) -> Result<(), Fault> {
    let needs = bytes + SPARE;
    match crate::hardware::volume_of(dir) {
        Some(volume) if volume.free < needs => Err(Fault::NoRoom { needs }),
        _ => Ok(()),
    }
}

/// What one request came to.
enum Went {
    Done,
    /// The connection ended early; whether anything had come.
    Lost(bool),
    /// "Come back in this many seconds."
    Wait(u32),
}

async fn fetch_file(
    client: &reqwest::Client,
    url: &str,
    file: &ModelFile,
    path: &Path,
    count: &impl Fn(u64),
    second: Duration,
    stop: &mut watch::Receiver<bool>,
) -> Result<(), Fault> {
    let mut lost = 0;
    let mut waited = false;
    loop {
        let pause = match one_request(client, url, file, path, count, stop).await? {
            Went::Done => return Ok(()),
            Went::Lost(true) => {
                lost = 0;
                PAUSES[0]
            }
            Went::Lost(false) => {
                let pause = *PAUSES.get(lost).ok_or(Fault::Offline)?;
                lost += 1;
                pause
            }
            Went::Wait(pause) if !waited && pause <= LONGEST_WAIT => {
                waited = true;
                pause
            }
            Went::Wait(_) => return Err(Fault::Busy),
        };
        unless_stopped(stop, tokio::time::sleep(second * pause)).await?;
    }
}

/// Ask for what is missing of `file`, and check the whole once all of it is there.
async fn one_request(
    client: &reqwest::Client,
    url: &str,
    file: &ModelFile,
    path: &Path,
    count: &impl Fn(u64),
    stop: &mut watch::Receiver<bool>,
) -> Result<Went, Fault> {
    let (mut hash, mut have) = hash_of_part(path, file.bytes, stop)?;
    if have < file.bytes {
        let mut ask = client.get(url);
        if have > 0 {
            ask = ask.header(RANGE, format!("bytes={have}-"));
        }
        let Ok(reply) = unless_stopped(stop, ask.send()).await? else {
            return Ok(Went::Lost(false));
        };
        match reply.status() {
            StatusCode::PARTIAL_CONTENT if starts_at(&reply, have) => {}
            // It sends the whole file: begin again.
            StatusCode::OK => {
                have = 0;
                hash = Sha256::new();
            }
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE => {
                return Ok(Went::Wait(pause_asked(&reply)));
            }
            status if status.is_server_error() => return Ok(Went::Lost(false)),
            // It doesn't have the rest of what is here, so what is here is of no use.
            StatusCode::RANGE_NOT_SATISFIABLE | StatusCode::PARTIAL_CONTENT => {
                std::fs::remove_file(path).map_err(disk)?;
                return Ok(Went::Lost(false));
            }
            status => return Err(Fault::Refused(status.as_u16())),
        }
        let mut out = OpenOptions::new()
            .create(true)
            .append(have > 0)
            .write(true)
            .truncate(have == 0)
            .open(path)
            .map_err(disk)?;
        count(have);
        let began = have;
        let mut body = reply.bytes_stream();
        while have < file.bytes {
            let Some(Ok(piece)) = unless_stopped(stop, body.next()).await? else {
                return Ok(Went::Lost(have > began));
            };
            if have + piece.len() as u64 > file.bytes {
                break; // longer than it should be, so not the file
            }
            out.write_all(&piece).map_err(disk)?;
            hash.update(&piece);
            have += piece.len() as u64;
            count(have);
        }
        out.sync_all().map_err(disk)?;
    }
    if have == file.bytes && hex::encode(hash.finalize()) == file.sha256 {
        count(have);
        return Ok(Went::Done);
    }
    let _ = std::fs::remove_file(path);
    count(0);
    Err(Fault::Differs(file.path.clone()))
}

/// The hash so far, and how much of the file is here. More than there should be is thrown away.
fn hash_of_part(
    path: &Path,
    bytes: u64,
    stop: &watch::Receiver<bool>,
) -> Result<(Sha256, u64), Fault> {
    let mut hash = Sha256::new();
    let mut file = match File::open(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((hash, 0)),
        opened => opened.map_err(disk)?,
    };
    if file.metadata().map_err(disk)?.len() > bytes {
        drop(file);
        std::fs::remove_file(path).map_err(disk)?;
        return Ok((hash, 0));
    }
    let mut have = 0;
    let mut buffer = vec![0; 1 << 20];
    loop {
        if *stop.borrow() {
            return Err(Fault::Stopped);
        }
        match file.read(&mut buffer).map_err(disk)? {
            0 => return Ok((hash, have)),
            n => {
                hash.update(&buffer[..n]);
                have += n as u64;
            }
        }
    }
}

/// Whether a partial answer begins where the part here ends (`Content-Range: bytes 200-999/1000`).
fn starts_at(reply: &reqwest::Response, have: u64) -> bool {
    reply
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|v| v.to_str().ok()?.strip_prefix("bytes ")?.split_once('-'))
        .is_some_and(|(from, _)| from.parse() == Ok(have))
}

/// The pause a busy site asks for. One that names none, or a date, gets a short one.
fn pause_asked(reply: &reqwest::Response) -> u32 {
    reply
        .headers()
        .get(RETRY_AFTER)
        .and_then(|v| v.to_str().ok()?.trim().parse().ok())
        .unwrap_or(10)
}

/// `work`, given up the moment the user presses Stop.
async fn unless_stopped<T>(
    stop: &mut watch::Receiver<bool>,
    work: impl std::future::Future<Output = T>,
) -> Result<T, Fault> {
    tokio::select! {
        biased;
        // An error is the other end gone, and nobody is left to press it.
        Ok(_) = stop.wait_for(|stopped| *stopped) => Err(Fault::Stopped),
        done = work => Ok(done),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    use super::super::catalogue::{tests::small_model, OnDisk};
    use super::*;

    /// A site that gives each request the next of `answers`, whole and as written, and keeps what was
    /// asked. After the last one it is gone.
    fn site(answers: Vec<Vec<u8>>) -> (Source, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let heard = asked.clone();
        std::thread::spawn(move || {
            for answer in answers {
                let Ok((mut socket, _)) = listener.accept() else {
                    return;
                };
                let mut head = String::new();
                let mut lines = BufReader::new(socket.try_clone().unwrap());
                while lines.read_line(&mut head).unwrap_or(0) > 2 {}
                heard.lock().unwrap().push(head);
                let _ = socket.write_all(&answer);
            }
        });
        let source = Source {
            base,
            plain_http: true,
            second: Duration::from_millis(1),
        };
        (source, asked)
    }

    fn answer(status: &str, headers: &str, length: usize, body: &[u8]) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {length}\r\n{headers}\r\n"
        )
        .into_bytes();
        out.extend_from_slice(body);
        out
    }

    fn whole(body: &[u8]) -> Vec<u8> {
        answer("200 OK", "", body.len(), body)
    }

    async fn run(source: &Source, model: &Weights, models: &Path) -> (Result<(), Fault>, u64) {
        let here = AtomicU64::new(0);
        let (_keep, mut stop) = watch::channel(false);
        let went = fetch(source, model, models, &here, &mut stop).await;
        (went, here.load(Ordering::Relaxed))
    }

    const A: &[u8] = b"the first file";
    const B: &[u8] = b"the second";

    #[tokio::test]
    async fn the_files_come_from_the_pinned_revision_and_become_a_model() {
        let model = small_model(&[("a.bin", A), ("sub/b.bin", B)]);
        let tmp = tempfile::tempdir().unwrap();
        let (source, asked) = site(vec![whole(A), whole(B)]);
        let (went, here) = run(&source, &model, tmp.path()).await;
        assert_eq!(went, Ok(()));
        assert_eq!(here, model.bytes());
        assert_eq!(model.on_disk(tmp.path()), OnDisk::Whole);
        let asked = asked.lock().unwrap();
        assert!(asked[0].starts_with("GET /some/repo/resolve/abc123/a.bin "));
        assert!(asked[1].starts_with("GET /some/repo/resolve/abc123/sub/b.bin "));
        let head = asked[0].to_lowercase();
        assert!(head.contains("user-agent: pm-speech/1") && !head.contains("authorization"));
    }

    #[tokio::test]
    async fn a_lost_connection_goes_on_where_it_ended() {
        let model = small_model(&[("a.bin", A)]);
        let tmp = tempfile::tempdir().unwrap();
        let rest = format!("Content-Range: bytes 4-{}/{}\r\n", A.len() - 1, A.len());
        let (source, asked) = site(vec![
            answer("200 OK", "", A.len(), &A[..4]),
            answer("206 Partial Content", &rest, A.len() - 4, &A[4..]),
        ]);
        assert_eq!(run(&source, &model, tmp.path()).await.0, Ok(()));
        assert!(asked.lock().unwrap()[1]
            .to_lowercase()
            .contains("range: bytes=4-"));
        assert_eq!(model.on_disk(tmp.path()), OnDisk::Whole);
    }

    #[tokio::test]
    async fn the_next_press_asks_only_for_what_is_missing() {
        let model = small_model(&[("a.bin", A), ("b.bin", B)]);
        let tmp = tempfile::tempdir().unwrap();
        let part = model.part_dir(tmp.path());
        std::fs::create_dir_all(&part).unwrap();
        std::fs::write(part.join("a.bin"), A).unwrap();
        std::fs::write(part.join("b.bin"), &B[..3]).unwrap();
        // This site doesn't do parts, and sends the whole file again.
        let (source, asked) = site(vec![whole(B)]);
        assert_eq!(run(&source, &model, tmp.path()).await.0, Ok(()));
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert!(asked[0].contains("/b.bin ") && asked[0].to_lowercase().contains("bytes=3-"));
        assert_eq!(
            std::fs::read(model.dir(tmp.path()).join("b.bin")).unwrap(),
            B
        );
    }

    #[tokio::test]
    async fn a_file_that_differs_is_thrown_away() {
        let model = small_model(&[("a.bin", A)]);
        // As long as it should be, too short, and too long.
        for wrong in [
            &b"the first fi1e"[..],
            b"Too Many Requests, longer than it should be",
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let (source, _) = site(vec![whole(wrong)]);
            let (went, here) = run(&source, &model, tmp.path()).await;
            assert_eq!(went, Err(Fault::Differs("a.bin".into())));
            assert_eq!(here, 0);
            assert_eq!(model.on_disk(tmp.path()), OnDisk::Nothing);
        }
    }

    #[tokio::test]
    async fn a_busy_site_is_given_the_pause_it_asks_for_once() {
        let model = small_model(&[("a.bin", A)]);
        let busy = |after: &str| answer("429 Too Many Requests", after, 4, b"busy");
        let tmp = tempfile::tempdir().unwrap();
        let (source, _) = site(vec![busy("Retry-After: 30\r\n"), whole(A)]);
        let began = std::time::Instant::now();
        assert_eq!(run(&source, &model, tmp.path()).await.0, Ok(()));
        assert!(began.elapsed() >= Duration::from_millis(30));

        for answers in [vec![busy("Retry-After: 900\r\n")], vec![busy(""), busy("")]] {
            let tmp = tempfile::tempdir().unwrap();
            let (source, _) = site(answers);
            assert_eq!(run(&source, &model, tmp.path()).await.0, Err(Fault::Busy));
        }
    }

    #[tokio::test]
    async fn a_refusal_and_a_dead_line_are_told_apart() {
        let model = small_model(&[("a.bin", A)]);
        let tmp = tempfile::tempdir().unwrap();
        let (source, _) = site(vec![answer("404 Not Found", "", 0, b"")]);
        assert_eq!(
            run(&source, &model, tmp.path()).await.0,
            Err(Fault::Refused(404))
        );
        let (source, _) = site(vec![]);
        assert_eq!(
            run(&source, &model, tmp.path()).await.0,
            Err(Fault::Offline)
        );
    }

    #[tokio::test]
    async fn stop_ends_it_and_keeps_the_part() {
        let model = small_model(&[("a.bin", A)]);
        let tmp = tempfile::tempdir().unwrap();
        let part = model.part_dir(tmp.path());
        std::fs::create_dir_all(&part).unwrap();
        std::fs::write(part.join("a.bin"), &A[..5]).unwrap();
        // It answers nothing at all.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let source = Source {
            base: format!("http://{}", listener.local_addr().unwrap()),
            plain_http: true,
            second: Duration::from_millis(1),
        };
        let (press, mut stop) = watch::channel(false);
        let here = AtomicU64::new(0);
        let (went, ()) = tokio::join!(
            fetch(&source, &model, tmp.path(), &here, &mut stop),
            async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                press.send_replace(true);
            }
        );
        assert_eq!(went, Err(Fault::Stopped));
        assert_eq!(model.on_disk(tmp.path()), OnDisk::Part(5));
    }

    #[test]
    fn only_hugging_faces_own_hosts_are_followed() {
        for good in [
            "huggingface.co",
            "us.aws.cdn.hf.co",
            "cdn-lfs.huggingface.co",
        ] {
            assert!(is_hub(good), "{good}");
        }
        for bad in [
            "hf.co.example.com",
            "nothuggingface.co",
            "evilhf.co",
            "localhost",
            "127.0.0.1",
        ] {
            assert!(!is_hub(bad), "{bad}");
        }
    }

    #[test]
    fn a_full_disk_is_told_before_anything_is_fetched() {
        let tmp = tempfile::tempdir().unwrap();
        let too_much = room_for(tmp.path(), u64::MAX / 2);
        assert!(matches!(too_much, Err(Fault::NoRoom { .. })));
        assert_eq!(room_for(Path::new("/no/such/folder"), 1), Ok(()));
    }
}
