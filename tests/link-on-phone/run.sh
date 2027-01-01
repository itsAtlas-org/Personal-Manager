#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

# Runs link/'s own tests on a simulated phone with an app's rights, then joins an app on the phone to this
# computer through a public relay and moves the phone from Wi-Fi to mobile data, once telling the link of it
# and once not.
#   run.sh <link's tests for the phone> <liblink_on_phone.so for the phone> <link-on-phone for here>
set -u
tests=$1 lib=$2 here=$(realpath "$3")
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
tools="$ANDROID_HOME/build-tools/36.0.0"
home=$(cd "$(dirname "$0")" && pwd)
bad=0
tell() { echo "::notice title=$1::$(tail -c 3800 | sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A", $0}')"; }

keytool -genkeypair -keystore /tmp/k -alias k -keyalg EC -validity 2 -dname CN=k -storepass throwaway >/dev/null 2>&1
android="$ANDROID_HOME/platforms/android-36/android.jar"
rm -rf /tmp/app && mkdir -p /tmp/app/lib/x86_64 /tmp/app/classes && cp "$lib" /tmp/app/lib/x86_64/liblink_on_phone.so
"$tools/aapt2" link --manifest "$home/AndroidManifest.xml" -I "$android" -o /tmp/app/a.apk &&
  javac --release 17 -cp "$android" -d /tmp/app/classes "$home/Main.java" &&
  "$tools/d8" --min-api 31 --lib "$android" --output /tmp/app /tmp/app/classes/org/example/linktrial/*.class &&
  (cd /tmp/app && zip -q a.apk classes.dex lib/x86_64/liblink_on_phone.so) &&
  "$tools/zipalign" -f -P 16 4 /tmp/app/a.apk /tmp/app/b.apk &&
  "$tools/apksigner" sign --ks /tmp/k --ks-pass pass:throwaway --out /tmp/app.apk /tmp/app/b.apk || exit 1
[ -n "${ONLY_BUILD:-}" ] && exit

export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
echo no | avdmanager create avd -n link -k "system-images;android-36;google_apis;x86_64" --force 2>&1 | tail -3
adb start-server
setsid nohup emulator -avd link -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader -no-metrics >/tmp/emu.log 2>&1 </dev/null &
timeout 200 adb wait-for-device || { tail -15 /tmp/emu.log | tell "phone didn't start"; exit 1; }
for _ in $(seq 120); do [ "$(timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 3; done
sleep 15
adb install -r /tmp/app.apk | tail -1 | tell install
adb push "$tests" /data/local/tmp/tests >/dev/null
adb shell chmod 755 /data/local/tmp/tests
adb shell settings put system screen_off_timeout 1800000
app() { adb shell run-as org.example.linktrial sh -c "'$1'"; }
app 'cp /data/local/tmp/tests .; mkdir -p files'

timeout 600 adb shell "RUST_BACKTRACE=1 run-as org.example.linktrial ./tests --test-threads=1 2>&1; echo ended \$?" >/tmp/tests.log
tell "the link's tests, as an app" </tmp/tests.log
grep -q '^ended 0' /tmp/tests.log || bad=1
"$here" look 2>&1 | tell "this computer's network"

# One link for each: `told` is told of the change, `untold` has to notice by itself.
for how in told untold; do
  rm -rf /tmp/t && mkdir /tmp/t
  adb shell 'svc wifi enable; svc data enable'; sleep 12
  adb shell am force-stop org.example.linktrial
  app 'rm -f files/log files/code'
  "$here" host /tmp/t 150 >/tmp/here.log 2>&1 &
  mine=$!
  for _ in $(seq 60); do [ -s /tmp/t/code ] && break; sleep 1; done
  [ -s /tmp/t/code ] || { tell "no invite" </tmp/here.log; bad=1; continue; }
  adb push /tmp/t/code /data/local/tmp/code >/dev/null
  app 'cp /data/local/tmp/code files/code'
  adb shell am start -W -n org.example.linktrial/.Main --es how $how >/dev/null
  sleep 40
  adb shell 'ip -br addr | grep UP; svc wifi disable' >/tmp/net.log
  sleep 3
  sleep 5; adb shell 'echo then; ip -br addr | grep UP; dumpsys connectivity | grep -m1 -i "active default network"' >>/tmp/net.log
  wait $mine
  app 'cat files/log' >/tmp/phone.log
  tell "the phone, $how" </tmp/phone.log
  tell "this computer, $how" </tmp/here.log
  tell "the phone's addresses, $how" </tmp/net.log
  [ "$(grep -c '"phase":"open"' /tmp/phone.log)" -ge 1 ] || bad=1
done
adb logcat -d 2>/dev/null | grep -E 'avc: +denied.*linktrial' | grep -oE 'denied.*' | sort | uniq -c | sort -rn | head -12 | tell "what Android refused"

adb logcat -d -b crash | tail -30 | tell crashes
adb emu kill >/dev/null 2>&1
exit $bad
