#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

# Starts a simulated phone and installs PM on it, signed with a key made on the spot (see
# .github/workflows/phone-trial.yml). go.mjs then goes through it.
set -u
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
tools="$ANDROID_HOME/build-tools/36.0.0"

tell() { echo "::notice title=$1::$(head -c 60000 | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0}')"; }

keytool -genkeypair -keystore /tmp/k -alias k -keyalg EC -validity 2 -dname CN=k -storepass throwaway >/dev/null 2>&1
apk=$(find phone/src-tauri/gen/android/app/build/outputs/apk -name '*unsigned.apk')
"$tools/zipalign" -f -P 16 4 "$apk" /tmp/a.apk && "$tools/apksigner" sign --ks /tmp/k --ks-pass pass:throwaway --out /tmp/app.apk /tmp/a.apk

# An app in the place of the speech recognition that this phone hasn't got (ear/Ear.java).
jar="$ANDROID_HOME/platforms/android-37.0/android.jar"
mkdir -p /tmp/ear && javac -d /tmp/ear -cp "$jar" phone/try/ear/Ear.java \
  && "$tools/d8" --lib "$jar" --min-api 33 --output /tmp/ear /tmp/ear/org/itsatlas/ear/*.class \
  && "$tools/aapt2" link -o /tmp/ear/bare.apk -I "$jar" --manifest phone/try/ear/AndroidManifest.xml \
  && (cd /tmp/ear && zip -qj bare.apk classes.dex) \
  && "$tools/zipalign" -f 4 /tmp/ear/bare.apk /tmp/ear/a.apk \
  && "$tools/apksigner" sign --ks /tmp/k --ks-pass pass:throwaway --out /tmp/ear.apk /tmp/ear/a.apk

# Whatever is played into "talk" is what the phone's microphone hears (go.mjs, voice).
pulseaudio -n --daemonize --exit-idle-time=-1 -L "module-native-protocol-unix auth-anonymous=1 socket=/tmp/talk" \
  -L "module-null-sink sink_name=talk" -L "module-null-sink sink_name=away"
export PULSE_SERVER=unix:/tmp/talk QEMU_AUDIO_DRV=pa
pactl set-default-source talk.monitor && pactl set-default-sink away

export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
echo no | avdmanager create avd -n pm -k "system-images;android-36;google_apis;x86_64" --force 2>&1 | tail -3
printf 'hw.lcd.width=1080\nhw.lcd.height=2400\nhw.lcd.density=420\nhw.ramSize=4096\nhw.cpu.ncore=4\n' >> "$ANDROID_AVD_HOME/pm.avd/config.ini"
ls -l /dev/kvm
adb start-server
setsid nohup emulator -avd pm -no-window -allow-host-audio -no-boot-anim -no-snapshot -gpu swiftshader -no-metrics > emu.log 2>&1 < /dev/null &
timeout 200 adb wait-for-device || { tail -15 emu.log | tell "phone didn't start"; exit 1; }
for _ in $(seq 1 120); do [ "$(timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 3; done
sleep 15
adb shell getprop sys.boot_completed | tell "started"
timeout 200 adb install -r /tmp/app.apk | tail -1 | tell "install"
timeout 100 adb install -r /tmp/ear.apk | tail -1 | tell "its ear"
