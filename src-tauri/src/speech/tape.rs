// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The sound of a meeting while PM works on it: a file that grows as somebody speaks, so an hour of it
//! needs no memory and a crash loses its last seconds and no more.
//!
//! It is encrypted with a key of its own, which only PM's database has. So the sound can't be played from
//! the file, and once the key is forgotten nothing can be, whatever the disk still holds of it.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::SAMPLE_RATE;
use crate::vault::crypto;

/// The sound is written down in pieces of five seconds. Every one but the last has this many samples.
pub(super) const PIECE: usize = 5 * SAMPLE_RATE;
/// More than a piece can be, encrypted: a length beyond it is no length.
const MOST: u32 = 2 * PIECE as u32 + 1024;

pub type Key = [u8; 32];

pub struct Tape {
    path: PathBuf,
    id: String,
    key: Key,
    inner: Mutex<Inner>,
}

struct Inner {
    file: File,
    /// Where each piece lies in the file, and how long it is there.
    at: Vec<(u64, u32)>,
    /// Samples in the pieces that are written.
    written: usize,
    /// What isn't written yet.
    tail: Vec<i16>,
    /// The piece that was read last: whoever listens reads it a tenth of a second at a time.
    last_read: Option<(usize, Vec<i16>)>,
    ended: bool,
}

fn broken(why: impl ToString) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why.to_string())
}

pub fn path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.sound"))
}

impl Tape {
    /// A new one, in `dir`.
    pub fn begin(dir: &Path, id: &str, key: Key) -> io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let path = path(dir, id);
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)?;
        Ok(Self::of(path, id, key, file, Vec::new(), 0, false))
    }

    /// One that was left behind. What was being written when PM ended isn't in it, or when the power went:
    /// then the end of a file can be there without what was in it.
    pub fn open(dir: &Path, id: &str, key: Key) -> io::Result<Self> {
        let path = path(dir, id);
        let mut file = OpenOptions::new().read(true).write(true).open(&path)?;
        let whole = file.metadata()?.len();
        let mut at = Vec::new();
        let mut here = 0;
        while here + 4 <= whole {
            let mut length = [0; 4];
            file.seek(SeekFrom::Start(here))?;
            file.read_exact(&mut length)?;
            let length = u32::from_le_bytes(length);
            if length == 0 || length > MOST || here + 4 + u64::from(length) > whole {
                break;
            }
            at.push((here + 4, length));
            here += 4 + u64::from(length);
        }
        let tape = Self::of(path, id, key, file, at, 0, true);
        {
            let mut inner = tape.inner.lock().unwrap();
            // Only the last can be short, so the others needn't be read to know how long it all is.
            while let Some(last) = inner.at.len().checked_sub(1) {
                match tape.piece(&mut inner, last).map(<[i16]>::len) {
                    Ok(samples) => {
                        inner.written = last * PIECE + samples;
                        break;
                    }
                    Err(e) if e.kind() == io::ErrorKind::InvalidData && last > 0 => {
                        inner.at.pop();
                    }
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(tape)
    }

    fn of(
        path: PathBuf,
        id: &str,
        key: Key,
        file: File,
        at: Vec<(u64, u32)>,
        written: usize,
        ended: bool,
    ) -> Self {
        Self {
            path,
            id: id.to_owned(),
            key,
            inner: Mutex::new(Inner {
                file,
                at,
                written,
                tail: Vec::new(),
                last_read: None,
                ended,
            }),
        }
    }

    /// Add `sound`. After an error it is still here, in memory, but there is no sense in going on.
    pub fn add(&self, sound: &[i16]) -> io::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        inner.tail.extend_from_slice(sound);
        while inner.tail.len() >= PIECE {
            self.write(&mut inner, PIECE)?;
        }
        Ok(())
    }

    /// Nothing more will be added.
    pub fn end(&self) -> io::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        inner.ended = true;
        // More than one piece is left where the disk was full for a while.
        while !inner.tail.is_empty() {
            let samples = inner.tail.len().min(PIECE);
            self.write(&mut inner, samples)?;
        }
        inner.file.sync_all()
    }

    pub fn ended(&self) -> bool {
        self.inner.lock().unwrap().ended
    }

    /// How many samples it has.
    pub fn len(&self) -> usize {
        let inner = self.inner.lock().unwrap();
        inner.written + inner.tail.len()
    }

    /// At most `most` samples from number `from` on: fewer where a piece ends, none at the end.
    pub fn read(&self, from: usize, most: usize) -> io::Result<Vec<i16>> {
        let mut inner = self.inner.lock().unwrap();
        let part = |sound: &[i16], from: usize| {
            let from = from.min(sound.len());
            sound[from..sound.len().min(from + most)].to_vec()
        };
        if from >= inner.written {
            return Ok(part(&inner.tail, from - inner.written));
        }
        let piece = self.piece(&mut inner, from / PIECE)?;
        Ok(part(piece, from % PIECE))
    }

    /// Write all of it to `to`, as a WAV file anybody can play.
    pub fn save(&self, to: &Path) -> io::Result<()> {
        let mut file = io::BufWriter::new(File::create(to)?);
        let samples = self.len();
        file.write_all(&super::cloud::wav_head(samples))?;
        let mut here = 0;
        while here < samples {
            let sound = self.read(here, PIECE)?;
            if sound.is_empty() {
                return Err(broken("the recording is shorter than it says"));
            }
            here += sound.len();
            let bytes: Vec<u8> = sound.iter().flat_map(|s| s.to_le_bytes()).collect();
            file.write_all(&bytes)?;
        }
        file.into_inner()?.sync_all()
    }

    /// Take it off this computer.
    pub fn delete(&self) -> io::Result<()> {
        match std::fs::remove_file(&self.path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    /// Write the first `samples` of what waits.
    fn write(&self, inner: &mut Inner, samples: usize) -> io::Result<()> {
        let bytes: Vec<u8> = inner.tail[..samples]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        let stem = self.stem(inner.at.len());
        let sealed = crypto::encrypt(&bytes, &self.key, "meeting", &stem).map_err(broken)?;
        // Always after the last whole piece, so a write that failed half-way is written over.
        let here = inner.at.last().map_or(0, |(at, n)| at + u64::from(*n));
        inner.file.seek(SeekFrom::Start(here))?;
        inner.file.write_all(&(sealed.len() as u32).to_le_bytes())?;
        inner.file.write_all(&sealed)?;
        inner.at.push((here + 4, sealed.len() as u32));
        inner.written += samples;
        inner.tail.drain(..samples);
        Ok(())
    }

    fn piece<'a>(&self, inner: &'a mut Inner, number: usize) -> io::Result<&'a [i16]> {
        if inner.last_read.as_ref().is_none_or(|(n, _)| *n != number) {
            let (at, length) = inner.at[number];
            let mut sealed = vec![0; length as usize];
            inner.file.seek(SeekFrom::Start(at))?;
            inner.file.read_exact(&mut sealed)?;
            let bytes = crypto::decrypt(&sealed, &self.key, "meeting", &self.stem(number))
                .map_err(broken)?;
            let sound = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| i16::from_le_bytes(*b))
                .collect();
            inner.last_read = Some((number, sound));
        }
        Ok(&inner.last_read.as_ref().expect("it was just read").1)
    }

    /// Binds a piece to its place, so none can be put in another's.
    fn stem(&self, number: usize) -> String {
        format!("{}-{number}", self.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Another one each time.
    fn a_key() -> Key {
        let mut key = [0; 32];
        getrandom::fill(&mut key).unwrap();
        key
    }

    fn sound(samples: usize) -> Vec<i16> {
        (0..samples).map(|n| (n % 30_011) as i16).collect()
    }

    fn all(tape: &Tape, at_a_time: usize) -> Vec<i16> {
        let mut heard = Vec::new();
        loop {
            let more = tape.read(heard.len(), at_a_time).unwrap();
            if more.is_empty() {
                return heard;
            }
            heard.extend(more);
        }
    }

    #[test]
    fn what_goes_in_comes_out_while_it_grows_and_after() {
        let dir = tempfile::tempdir().unwrap();
        let key = a_key();
        let tape = Tape::begin(dir.path(), "a", key).unwrap();
        let sound = sound(2 * PIECE + 1234);
        for part in sound.chunks(777) {
            tape.add(part).unwrap();
        }
        assert_eq!(tape.len(), sound.len());
        assert!(!tape.ended());
        assert_eq!(all(&tape, 1600), sound);
        tape.end().unwrap();
        assert_eq!(all(&tape, 100_000), sound);
        // Nothing of it can be heard from the file.
        let bytes = std::fs::read(path(dir.path(), "a")).unwrap();
        let said: Vec<u8> = sound[1000..1016]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        assert!(!bytes.windows(said.len()).any(|w| w == said));
        tape.delete().unwrap();
        assert!(!path(dir.path(), "a").exists());
        tape.delete().unwrap();
    }

    #[test]
    fn what_was_written_is_there_after_a_crash() {
        let dir = tempfile::tempdir().unwrap();
        let key = a_key();
        let sound = sound(2 * PIECE + 900);
        drop({
            let tape = Tape::begin(dir.path(), "a", key).unwrap();
            tape.add(&sound).unwrap();
            tape
        });
        // A piece that was only half written.
        let mut file = OpenOptions::new()
            .append(true)
            .open(path(dir.path(), "a"))
            .unwrap();
        file.write_all(&9_000u32.to_le_bytes()).unwrap();
        file.write_all(&[1; 500]).unwrap();
        let after_a_crash = || {
            let tape = Tape::open(dir.path(), "a", key).unwrap();
            assert!(tape.ended());
            assert_eq!(all(&tape, 1600), sound[..2 * PIECE]);
        };
        after_a_crash();
        // The room for two more, which the power's end left without what was in it: noise, then nothing.
        file.write_all(&[1; 8_500]).unwrap();
        after_a_crash();
        file.write_all(&[0; 5_000]).unwrap();
        after_a_crash();
        drop(file);
        // The wrong key opens nothing, and neither does another recording's name.
        assert!(Tape::open(dir.path(), "a", a_key()).is_err());
        std::fs::rename(path(dir.path(), "a"), path(dir.path(), "b")).unwrap();
        assert!(Tape::open(dir.path(), "b", key).is_err());
    }

    #[test]
    fn a_kept_one_is_a_file_anybody_can_play() {
        let dir = tempfile::tempdir().unwrap();
        let key = a_key();
        let tape = Tape::begin(dir.path(), "a", key).unwrap();
        let sound = sound(PIECE + 10);
        tape.add(&sound).unwrap();
        tape.end().unwrap();
        let to = dir.path().join("kept.wav");
        tape.save(&to).unwrap();
        assert_eq!(
            std::fs::read(&to).unwrap(),
            super::super::cloud::wav(&sound)
        );
    }

    /// What waits because the disk was full can be read all the same once it is written.
    #[test]
    fn a_long_end_is_written_in_pieces() {
        let dir = tempfile::tempdir().unwrap();
        let key = a_key();
        let tape = Tape::begin(dir.path(), "a", key).unwrap();
        let sound = sound(2 * PIECE + 70);
        tape.inner.lock().unwrap().tail.extend_from_slice(&sound);
        tape.end().unwrap();
        assert_eq!(all(&tape, 1600), sound);
        assert_eq!(all(&Tape::open(dir.path(), "a", key).unwrap(), 1600), sound);
    }

    #[test]
    fn an_empty_one_is_no_trouble() {
        let dir = tempfile::tempdir().unwrap();
        let key = a_key();
        let tape = Tape::begin(dir.path(), "a", key).unwrap();
        tape.end().unwrap();
        assert_eq!(tape.read(0, 100).unwrap(), Vec::<i16>::new());
        drop(tape);
        assert_eq!(Tape::open(dir.path(), "a", key).unwrap().len(), 0);
        assert!(
            Tape::begin(dir.path(), "a", key).is_err(),
            "never written over"
        );
    }
}
