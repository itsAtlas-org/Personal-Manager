// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The way from Android's own code into Rust: `Native.kt`'s functions.

use std::path::Path;
use std::sync::OnceLock;

use jni::objects::{GlobalRef, JByteArray, JClass, JObject, JString, JValue};
use jni::{JNIEnv, JavaVM};
use pm_lib::phone::hardware::{self, Hardware};
use pm_lib::phone::{keyring, links, voice, watch};

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_open(
    mut env: JNIEnv,
    native: JClass,
    dir: JString,
    key: JByteArray,
) {
    if let (Ok(vm), Ok(native)) = (env.get_java_vm(), env.new_global_ref(native)) {
        let _ = NATIVE.set((vm, native));
        hardware::start(Hardware {
            lock: |what| through("lockVoice", what),
            open: |what| through("openVoice", what),
            forget: || drop(through("forgetVoice", &[])),
        });
    }
    let dir: Option<String> = env.get_string(&dir).ok().map(Into::into);
    let key: Option<[u8; 32]> = env
        .convert_byte_array(&key)
        .ok()
        .and_then(|k| k.try_into().ok());
    let opened = match (dir, key) {
        (Some(dir), Some(key)) => keyring::start(Path::new(&dir), key).map_err(|e| e.to_string()),
        _ => Err("the key didn't arrive".into()),
    };
    if let Err(why) = opened {
        let _ = env.throw_new("java/lang/IllegalStateException", why);
    }
}

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_knock(_: JNIEnv, _: JClass) {
    watch::knock();
}

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_network(_: JNIEnv, _: JClass) {
    links::new_network();
}

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_stop(_: JNIEnv, _: JClass) {
    watch::stop();
}

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_watch(
    mut env: JNIEnv,
    _: JClass,
    service: JObject,
    list: JString,
) {
    let Some(list) = env.get_string(&list).ok().map(String::from) else {
        return;
    };
    let mut say = |event: String| {
        // A frame of its own, so that a week of events doesn't fill Java's table of references.
        let told = env.with_local_frame(4, |env| -> jni::errors::Result<()> {
            let event = env.new_string(event)?;
            env.call_method(
                &service,
                "onEvent",
                "(Ljava/lang/String;)V",
                &[JValue::Object(&event)],
            )?;
            Ok(())
        });
        if told.is_err() {
            let _ = env.exception_clear();
        }
    };
    watch::run(&list, &mut say);
}

/// More of the sound, 16 bits a sample.
#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_heard(
    env: JNIEnv,
    _: JClass,
    take: i32,
    piece: JByteArray,
    size: i32,
) {
    // Ten times as long as the pieces are.
    let mut bytes = zeroize::Zeroizing::new(vec![0_i8; size.clamp(0, 32_000) as usize]);
    if env.get_byte_array_region(&piece, 0, &mut bytes).is_err() {
        let _ = env.exception_clear();
        return;
    }
    let samples = bytes.as_chunks().0.iter();
    let samples = samples.map(|[low, high]| i16::from_le_bytes([*low as u8, *high as u8]));
    let samples = zeroize::Zeroizing::new(samples.collect::<Vec<_>>());
    voice::hears(take as u32, &samples);
}

/// The microphone is closed. With `whole` the sound is judged, without it is thrown away.
#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_recorded(
    _: JNIEnv,
    _: JClass,
    take: i32,
    whole: jni::sys::jboolean,
) {
    voice::ends(take as u32, whole != 0);
}

/// `Native` itself, for what Rust asks of it.
static NATIVE: OnceLock<(JavaVM, GlobalRef)> = OnceLock::new();

/// Have `Native` do something with a few bytes, from whichever thread. `None` when Android says no.
fn through(what: &str, bytes: &[u8]) -> Option<Vec<u8>> {
    let (vm, native) = NATIVE.get()?;
    let mut env = vm.attach_current_thread().ok()?;
    let done = env.with_local_frame(4, |env| -> jni::errors::Result<Vec<u8>> {
        let given = env.byte_array_from_slice(bytes)?;
        let class: &JClass = native.as_obj().into();
        let got = env.call_static_method(class, what, "([B)[B", &[JValue::Object(&given)]);
        if got.is_err() {
            // Nothing else may be asked of Java before that.
            let _ = env.exception_clear();
        }
        // Java's copy of a key goes as soon as it can.
        let _ = env.set_byte_array_region(&given, 0, &vec![0; bytes.len()]);
        let got = JByteArray::from(got?.l()?);
        let out = env.convert_byte_array(&got)?;
        env.set_byte_array_region(&got, 0, &vec![0; out.len()])?;
        Ok(out)
    });
    if done.is_err() {
        let _ = env.exception_clear();
    }
    done.ok()
}
