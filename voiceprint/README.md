# pm-voiceprint

Whether a voice is the one this device has learned. It gets sound and gives an answer; it knows nothing of
notes, files or keys. `src-tauri/src/speech/whose.rs` is what uses it.

```rust
let ear = Ear::open(model)?;                          // the .onnx file, checked by the caller
let (print, seconds) = ear.voice(&recording)?;        // one for each sentence that is read aloud
let profile = Profile::of(prints)?;                   // None: they weren't all read by one person
profile.is_somebody_else(&print, seconds)             // None: too short to tell
profile.is_surely(&print, seconds)                    // and every one of these has to pass as well:
ear.stretches(&recording).map(|s| profile.goes_on_in(&s?))
```

There are two questions. "Is it clearly somebody else?" is for leaving out what a radio says, and leaves the
person alone when it isn't sure. "Is it surely the person?" is for sparing them a question, and says no when it
isn't sure.

## How

1. `speech.rs` finds the parts of a recording in which somebody speaks.
2. `sound.rs` turns them into what the model takes: how loud each of 80 bands of pitch is, a hundred times a
   second, number for number what Kaldi gives.
3. `ear.rs` runs the model, which makes 192 numbers of them: a `Print`. Two prints of one person point the same
   way, whatever was said and in whichever language.
4. `profile.rs` compares a print with what six sentences have in common, and what the person said on later days.

The model is CAM++ from 3D-Speaker (28 MB, Apache-2.0). It isn't in this repository: the list PM downloads it from
is `src-tauri/speech_models.json`. It runs in Rust ([rten](https://github.com/robertknight/rten)), so a laptop and
a phone run the same code. Five seconds of speech take about a tenth of a second.

## What it can't do

- **It proves nothing.** In our tests a recording of the person passed 97 times in 100, and a copy of their
  voice made by a computer from one short clip 90 times. So it must never unlock, approve or sign anything. It
  only helps to sort out what was clearly said by somebody else.
- **It is sometimes wrong.** The limits in `profile.rs` were set on public recordings (more than a hundred
  readers of LibriSpeech, in quiet, through a small microphone, in a room and on a street, and the meetings of the
  AMI corpus, on microphones near and far). By how long somebody speaks:

  | Speech | The person taken for somebody else | A stranger not noticed |
  | --- | --- | --- |
  | 2 s | up to 1 in 100 | about 3 in 100 |
  | 3 s | up to 1 in 100 | 1 to 3 in 100 |
  | 5 s | up to 1 in 100 | about 1 in 100 |
  | 10 s | up to 1 in 100 | 1 in 1,000 |

  A loud street makes the first number several times larger.

  `is_surely` is set so that a stranger passes less than once in 1,000 times. The person passes about 99 times in
  100 where it is quiet, and less often where it isn't.
- **A short word says nothing.** Under two seconds there is no answer.
- **Two voices in one recording** give something in between, so a short sentence by somebody else can hide behind
  a long one by the person. That is what `stretches` is for: every two seconds, one second apart, have to be a
  little like them. Measured with 74 recordings of 44 people, each ten seconds long, and then with the end of it
  spoken by somebody else:

  | The stranger speaks for | Quiet | Small microphone | Street |
  | --- | --- | --- | --- |
  | 3 s | 100 in 100 are noticed | 99 | 99 |
  | 2 s | 95 | 93 | 99 |
  | 1.5 s | 66 | 65 | 86 |
  | nobody else speaks | 0 in 100 are stopped | 0 | 5 |

  So a word or two can still be added.

## Learning on ordinary days

Six sentences read one after the other know one microphone and one mood. So `Profile::learn` takes in a little of
what the person says later: at most three things a day, and the newest thirty of each kind of device. Each has to be
at least 0.60 like the *sentences*, whatever was learned in between, so that nobody can lead it step by step to
another voice. Of 74 readers' recordings from other days 87 to 91 in 100 pass that (62 on a street), and not one by
another reader. Together they weigh as much as the sentences at most, from six on: more made no difference.

How often `is_surely` says no to five seconds of the person, and how often yes to a stranger:

| | Quiet | Small microphone | Street | A stranger |
| --- | --- | --- | --- | --- |
| Only the sentences | 2 in 100 | 2 | 15 | 3 in 10,000 |
| And six things they said later | 1 | less than 1 | 7 | 5 in 10,000 |

A print can't be played back, but a voice can be imitated from it. So it is wiped from the memory when it is
dropped, never printed, and whoever keeps a `Profile` keeps it encrypted.

## Tests

`just rust-test` runs them. With `PM_VOICE_CHECK_MODEL=<the .onnx file>` the model itself is tried as well.
