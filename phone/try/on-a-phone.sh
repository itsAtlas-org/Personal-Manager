#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

# Starts a simulated phone, installs the trial app on it and goes through it (see
# .github/workflows/phone-trial.yml). A key made on the spot signs the app.
set -u
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
tools="$ANDROID_HOME/build-tools/36.0.0"
app=org.itsatlas.pm.trial

tell() { echo "::notice title=$1::$(head -c 60000 | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0}')"; }
fail() { echo "::error title=$1::$2"; bad=1; }
bad=0

if [ "${1:-}" = start ]; then
keytool -genkeypair -keystore /tmp/k -alias k -keyalg EC -validity 2 -dname CN=k -storepass throwaway >/dev/null 2>&1
apk=$(find phone/src-tauri/gen/android/app/build/outputs/apk -name '*unsigned.apk')
"$tools/zipalign" -f -P 16 4 "$apk" /tmp/a.apk && "$tools/apksigner" sign --ks /tmp/k --ks-pass pass:throwaway --out /tmp/app.apk /tmp/a.apk

export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
echo no | avdmanager create avd -n pm -k "system-images;android-36;google_apis;x86_64" --force 2>&1 | tail -3
printf 'hw.lcd.width=1080\nhw.lcd.height=2400\nhw.lcd.density=420\nhw.ramSize=4096\nhw.cpu.ncore=4\n' >> "$ANDROID_AVD_HOME/pm.avd/config.ini"
ls -l /dev/kvm
adb start-server
setsid nohup emulator -avd pm -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader -no-metrics > emu.log 2>&1 < /dev/null &
timeout 200 adb wait-for-device || { tail -15 emu.log | tell "phone didn't start"; exit 1; }
for _ in $(seq 1 120); do [ "$(timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 3; done
sleep 15
adb shell getprop sys.boot_completed | tell "started"
timeout 200 adb install -r /tmp/app.apk | tail -1 | tell "install"
exit 0
fi

# Nothing here may wait for ever.
adb() { timeout 40 "$ANDROID_HOME/platform-tools/adb" "$@" < /dev/null; }
adb shell pm grant $app android.permission.POST_NOTIFICATIONS
adb shell pm grant $app android.permission.RECORD_AUDIO
adb logcat -c

words() { # what is on the screen, from Android's own reading of it
  for _ in 1 2 3; do
    adb shell uiautomator dump /sdcard/w.xml >/dev/null 2>&1 && break
    sleep 2
  done
  adb exec-out cat /sdcard/w.xml > w.xml
}
picture() {
  adb exec-out screencap -p > p.png
  python3 - "$1" <<'P'
import base64, io, sys
from PIL import Image
i = Image.open("p.png").convert("RGB")
i = i.resize((360, 800))
b = io.BytesIO()
i.save(b, "WEBP", quality=45)
print(f"::notice title=picture {sys.argv[1]}::{base64.b64encode(b.getvalue()).decode()}")
P
}
press() { # the middle of what carries these words
  words
  at=$(python3 - "$1" <<'P'
import re, sys
for n in re.findall(r"<node [^>]*>", open("w.xml", encoding="utf-8", errors="ignore").read()):
    t = re.search(r' text="([^"]*)"', n)[1] or re.search(r'content-desc="([^"]*)"', n)[1]
    if t == sys.argv[1]:
        a, b, c, d = map(int, re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', n).groups())
        if c > a and d > b:
            print((a + c) // 2, (b + d) // 2)
            break
P
  )
  if [ -z "$at" ]; then fail "press" "$1 isn't on the screen"; return; fi
  # shellcheck disable=SC2086
  adb shell input tap $at
  sleep 2
}
onscreen() { # these words must be there
  words
  grep -q "$1" w.xml || fail "screen" "$1 isn't on the screen"
}

pip install --quiet pillow 2>/dev/null || pip install --quiet --break-system-packages pillow

adb shell am start -W -n $app/.MainActivity | tail -4 | tell "start"
sleep 6
onscreen "Today"
picture calendar
adb shell input swipe 900 1300 250 1300 180; sleep 2; picture calendar-swiped
adb shell input swipe 600 1300 600 1650 1500; sleep 2; picture calendar-held
adb shell input keyevent BACK; sleep 1
adb shell input keyevent BACK; sleep 1
adb shell am start -n $app/.MainActivity; sleep 2
press Mail; onscreen "All inboxes"
for _ in 1 2 3 4; do adb shell input swipe 500 1700 500 500 90; done; sleep 2; picture mail
adb shell input swipe 200 1000 900 1000 200; sleep 1; picture mail-swiped
adb shell input tap 500 1300; sleep 2; picture mail-open
adb shell input keyevent BACK; sleep 2; onscreen "All inboxes"
press Notes; press "Speak a note"; sleep 3; picture notes
press Trial; onscreen "How does it feel?"
for _ in 1 2 3; do adb shell input swipe 500 1700 500 700 300; done; sleep 2; picture trial

# The standing service without an account: battery only.
press "Battery only"; sleep 5
picture battery
adb shell dumpsys activity services $app | grep -E "ServiceRecord|isForeground|foregroundServiceType" | tell "service, battery only"
adb shell dumpsys activity services $app | grep -q "isForeground=true" || fail "service" "the standing service isn't running"
press "Off"; sleep 3
adb shell dumpsys activity services $app | grep -q "isForeground=true" && fail "service" "the standing service is still running"

# The mail connection with a made-up account. iCloud must refuse it, which takes the whole way: Android's
# service, Rust, the network, and back.
words
adb shell input swipe 500 700 500 1500 300; sleep 1
press "iCloud address"; adb shell input text "nobody@example.com"
press "App-specific password"; adb shell input text "made-up-made-up"
adb shell input keyevent BACK; sleep 1
press "Mail connection"; sleep 20
picture mail-refused
words; grep -oE ' (text|content-desc)="[^"]+"' w.xml | cut -d'"' -f2 | tell "trial tab after a refused sign-in"

adb logcat -d | grep -E "FATAL|AndroidRuntime: |Fatal signal|ANR in $app|UnsatisfiedLink|chromium: .*(Uncaught|CONSOLE)|Tauri" | tail -30 | tell "log"
adb logcat -d | grep -qE "FATAL EXCEPTION|Fatal signal|ANR in $app" && fail "log" "something stopped; see the note"
adb shell pidof $app >/dev/null || fail "app" "the app isn't running at the end"
adb emu kill
exit $bad
