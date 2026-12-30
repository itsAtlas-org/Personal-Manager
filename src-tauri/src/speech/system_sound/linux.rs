// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! On Linux the sound server has it: PulseAudio, or PipeWire, which speaks its language. Each output has a
//! monitor, a source that gives what the output plays.

use std::ffi::{CStr, CString};
use std::future::Future;
use std::time::Duration;

use futures_util::FutureExt;
use pulseaudio::protocol::stream::{BufferAttr, StreamFlags};
use pulseaudio::protocol::{ChannelMap, Prop, Props, RecordStreamParams, SampleFormat, SampleSpec};
use pulseaudio::{Client, ClientError, RecordStream};

use super::SAMPLE_RATE;

/// How long the server may take to answer.
const PATIENCE: Duration = Duration::from_secs(3);
/// A twentieth of a second at a time, in bytes. Without it an output that plays music may hand over two
/// seconds at once.
const FRAGMENT: u32 = SAMPLE_RATE as u32 / 20 * 2;

pub struct Ear {
    /// First, because this is what tells the server.
    _stream: RecordStream,
    server: Client,
    /// The output it listens to.
    of: CString,
}

impl Ear {
    pub fn open(give: impl FnMut(&[i16]) + Send + 'static) -> Result<Self, String> {
        let server = Client::from_env(c"PM").map_err(|e| match e {
            ClientError::ServerUnavailable | ClientError::Io(_) => {
                "PM needs PipeWire or PulseAudio for that, and finds neither.".to_string()
            }
            other => other.to_string(),
        })?;
        Self::on(server, give)
    }

    fn on(server: Client, give: impl FnMut(&[i16]) + Send + 'static) -> Result<Self, String> {
        match listen(&server, give) {
            Ok((stream, of)) => Ok(Self {
                _stream: stream,
                server,
                of,
            }),
            Err(why) => {
                // The client's own thread sleeps, and only when something wakes it does it see that nobody
                // wants it any more. One more question does, and nobody waits for the answer.
                let _ = server.server_info().now_or_never();
                Err(why)
            }
        }
    }

    /// Whether the server is there and still plays on the same output.
    pub fn is_right(&self) -> bool {
        output(&self.server).is_ok_and(|now| now == self.of)
    }
}

/// Listen to the output the system uses. Which one that is comes with it.
fn listen(
    server: &Client,
    mut give: impl FnMut(&[i16]) + Send + 'static,
) -> Result<(RecordStream, CString), String> {
    let of = output(server)?;
    let mut props = Props::new();
    props.set(Prop::MediaName, c"Recording a meeting");
    let wanted = RecordStreamParams {
        sample_spec: SampleSpec {
            format: SampleFormat::S16Le,
            channels: 1,
            sample_rate: SAMPLE_RATE as u32,
        },
        channel_map: ChannelMap::mono(),
        source_name: Some(monitor(&of)?),
        buffer_attr: BufferAttr {
            fragment_size: FRAGMENT,
            ..Default::default()
        },
        flags: StreamFlags {
            adjust_latency: true,
            ..Default::default()
        },
        props,
        ..Default::default()
    };
    // A sample may be cut in two at the end of what comes.
    let mut half = None;
    let heard = move |bytes: &[u8]| {
        let sound: Vec<i16> = samples(&mut half, bytes);
        give(&sound);
    };
    let stream = within(server.create_record_stream(wanted, heard))?;
    Ok((stream, of))
}

/// The output the system uses.
fn output(server: &Client) -> Result<CString, String> {
    let server = within(server.server_info())?;
    let output = server.default_sink_name.filter(|name| !name.is_empty());
    output.ok_or_else(|| "This computer has no loudspeakers or headphones.".into())
}

fn monitor(output: &CStr) -> Result<CString, String> {
    let name = [output.to_bytes(), b".monitor"].concat();
    CString::new(name).map_err(|e| e.to_string())
}

fn within<T>(answer: impl Future<Output = Result<T, ClientError>>) -> Result<T, String> {
    tauri::async_runtime::block_on(async {
        match tokio::time::timeout(PATIENCE, answer).await {
            Ok(answer) => answer.map_err(|e| e.to_string()),
            Err(_) => Err("The sound server doesn't answer.".into()),
        }
    })
}

/// The whole samples in `bytes`, after the `half` one that was left over before.
fn samples(half: &mut Option<u8>, bytes: &[u8]) -> Vec<i16> {
    let mut all = Vec::with_capacity(bytes.len() / 2 + 1);
    let mut bytes = bytes.iter().copied();
    while let Some(low) = half.take().or_else(|| bytes.next()) {
        match bytes.next() {
            Some(high) => all.push(i16::from_le_bytes([low, high])),
            None => *half = Some(low),
        }
        if half.is_some() {
            break;
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sample_that_is_cut_in_two_is_put_together() {
        let bytes: Vec<u8> = (-300_i16..300).flat_map(i16::to_le_bytes).collect();
        for size in [1, 2, 3, 7, 100] {
            let mut half = None;
            let all: Vec<i16> = bytes
                .chunks(size)
                .flat_map(|bytes| samples(&mut half, bytes))
                .collect();
            assert!(all.into_iter().eq(-300..300), "{size}");
            assert_eq!(half, None);
        }
    }

    /// Another try comes every two seconds, for as long as the meeting lasts.
    #[test]
    fn a_try_that_fails_lets_go_of_the_server() {
        use pulseaudio::protocol::{
            read_command_message, write_reply_message, AuthReply, Command, ProtocolError,
            ServerInfo, SetClientNameReply, MAX_VERSION,
        };
        let (ours, mut theirs) = std::os::unix::net::UnixStream::pair().unwrap();
        theirs.set_read_timeout(Some(PATIENCE * 2)).unwrap();
        // One that says hello and leaves the first question open. It returns why nothing more was asked.
        let server = std::thread::spawn(move || {
            let mut asked = std::io::BufReader::new(theirs.try_clone().unwrap());
            let mut questions = 0;
            loop {
                let (number, command) = match read_command_message(&mut asked, MAX_VERSION) {
                    Ok(command) => command,
                    Err(over) => return over,
                };
                let to = &mut theirs;
                let answered = match command {
                    Command::Auth(_) => {
                        let hello = AuthReply {
                            version: MAX_VERSION,
                            ..Default::default()
                        };
                        write_reply_message(to, number, &hello, MAX_VERSION)
                    }
                    Command::SetClientName(_) => {
                        let known = SetClientNameReply { client_id: 1 };
                        write_reply_message(to, number, &known, MAX_VERSION)
                    }
                    _ => {
                        questions += 1;
                        if questions == 1 {
                            continue;
                        }
                        // Like a real one it takes a moment.
                        std::thread::sleep(Duration::from_millis(20));
                        write_reply_message(to, number, &ServerInfo::default(), MAX_VERSION)
                    }
                };
                if let Err(over) = answered {
                    return over;
                }
            }
        });
        let client = Client::new_unix(c"PM", ours, None::<Vec<u8>>).unwrap();
        let why = Ear::on(client, |_| {}).err();
        assert_eq!(why.as_deref(), Some("The sound server doesn't answer."));
        // Had the connection stayed open, the server would have waited in vain for something more.
        let ProtocolError::Io(over) = server.join().unwrap() else {
            panic!("it was asked something odd");
        };
        assert_ne!(over.kind(), std::io::ErrorKind::WouldBlock);
    }

    #[test]
    fn an_outputs_monitor() {
        assert_eq!(
            monitor(c"speakers").unwrap().as_c_str(),
            c"speakers.monitor"
        );
    }
}
