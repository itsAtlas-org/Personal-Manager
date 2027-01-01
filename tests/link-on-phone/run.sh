#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

# Runs link/'s own tests on a simulated phone with an app's rights, then joins the phone to this computer
# through a public relay and moves it from Wi-Fi to mobile data, once told of it and once not.
# It takes the two programs, built for the phone, and this computer's build of link-on-phone:
#   run.sh <tests> <link-on-phone for the phone> <link-on-phone for here>
set -u
tests=$1 there=$2 here=$3
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
tools="$ANDROID_HOME/build-tools/36.0.0"
home=$(cd "$(dirname "$0")" && pwd)
bad=0
tell() { echo "::notice title=$1::$(tail -c 3800 | sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A", $0}')"; }

keytool -genkeypair -keystore /tmp/k -alias k -keyalg EC -validity 2 -dname CN=k -storepass throwaway >/dev/null 2>&1
"$tools/aapt2" link --manifest "$home/AndroidManifest.xml" -I "$ANDROID_HOME/platforms/android-36/android.jar" -o /tmp/a.apk &&
  "$tools/apksigner" sign --ks /tmp/k --ks-pass pass:throwaway --out /tmp/app.apk /tmp/a.apk || exit 1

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
adb push "$there" /data/local/tmp/talk >/dev/null
adb shell chmod 755 /data/local/tmp/tests /data/local/tmp/talk
app() { adb shell run-as org.example.linktrial sh -c "'$1'"; }
app 'cp /data/local/tmp/tests /data/local/tmp/talk . ; mkdir -p t; id; id -Z'

for who in app shell; do
  [ $who = app ] && run="run-as org.example.linktrial ./tests" || run="/data/local/tmp/tests"
  timeout 600 adb shell "TMPDIR=/data/local/tmp RUST_BACKTRACE=1 $run --test-threads=1 2>&1; echo ended \$?" >/tmp/tests-$who.log
  tell "the link's tests, as $who" </tmp/tests-$who.log
  grep -q '^ended 0' /tmp/tests-$who.log || bad=1
done
adb logcat -d 2>/dev/null | grep -E 'avc: +denied.*(linktrial|runas_app)' | grep -oE 'denied.*' | sort | uniq -c | sort -rn | head -12 | tell "what Android refused"

"$here" look 2>&1 | tell "this computer's network"
app './talk look 2>&1' | tell "the phone's network, Wi-Fi"

# One link for each: `told` is told of the change, `untold` has to notice by itself.
for how in told untold; do
  rm -rf /tmp/t && mkdir /tmp/t
  adb shell 'svc wifi enable; svc data enable'; sleep 12
  app 'rm -f t/changed t/code'
  "$here" host /tmp/t 150 >/tmp/here.log 2>&1 &
  mine=$!
  for _ in $(seq 60); do [ -s /tmp/t/code ] && break; sleep 1; done
  [ -s /tmp/t/code ] || { tell "no invite" </tmp/here.log; bad=1; continue; }
  adb push /tmp/t/code /data/local/tmp/code >/dev/null
  app 'cp /data/local/tmp/code t/code; ./talk join t 110 2>&1' >/tmp/phone.log &
  phone=$!
  sleep 40
  adb shell 'echo; ip -br addr; svc wifi disable' >/tmp/net.log
  sleep 3
  [ $how = told ] && app 'touch t/changed'
  sleep 5; adb shell 'echo then; ip -br addr; dumpsys connectivity | grep -m1 -i "active default network"' >>/tmp/net.log
  wait $phone $mine
  tell "the phone, $how" </tmp/phone.log
  tell "this computer, $how" </tmp/here.log
  tell "the phone's addresses, $how" </tmp/net.log
  grep -q '"phase":"open"' /tmp/phone.log || bad=1
done
adb emu kill >/dev/null 2>&1
exit $bad
