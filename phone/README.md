# PM on Android: the trial

A small app that answers one question in a week on one phone: does PM on Android feel good enough with
Tauri, or does it need Android's own screens?

It is a trial, not the start of the real app. Everything in the calendar and the mail list is made up, and
only one thing is real: the open connection to an iCloud inbox, which tells new mail within seconds.
It lives on the branch `phone-app` and isn't meant to be merged.

| Question | Where | What it writes down |
|---|---|---|
| Does swiping and scrolling feel right? | Calendar, Mail | Your answers under Trial, and how many pictures came late |
| How fast is new mail told? | Trial | Delay from the mail server's time to the notification, screen on and off |
| What does the connection cost? | Trial | Battery with the screen off, with the connection and without it |
| Is the phone's own speech recognition enough? | Notes | Wrong words, next to the keyboard's |

"Send the results" shares numbers only: no names, subjects or notes.

## How it is built

- `ui/`: the page, plain modules without a build step.
- `src-tauri/src/watch.rs`: the mail connection. It opens the inbox read-only and never marks a mail as read.
- `src-tauri/gen/android/app/src/main/java/`: Android's side. `WatchService` is the standing notification,
  `Vault` keeps the account encrypted with a key in the phone's secure hardware, `TrialLog` is what is
  measured, `PhonePlugin` answers the page.

## Building

Needs Java 21, Rust with `aarch64-linux-android`, and the Android toolkit: platforms 36 and 37, build tools
36, NDK 29.

```sh
export ANDROID_HOME=… NDK_HOME=$ANDROID_HOME/ndk/29.0.14206865
npm ci
npm run android
```

The result isn't signed. Sign it with `zipalign` and `apksigner` from the build tools, and always with the
same key, or the phone won't take it as an update. The key is never in this repository.

The connection's tests run on any computer: `cargo test` in `src-tauri` (on Linux that needs Tauri's own
packages, WebKitGTK among them).
