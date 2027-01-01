// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The way from Android's own code into Rust: `Native.kt`'s functions.

use std::path::Path;

use jni::objects::{JByteArray, JClass, JObject, JString, JValue};
use jni::JNIEnv;
use pm_lib::phone::{keyring, links, watch};

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_Native_open(
    mut env: JNIEnv,
    _: JClass,
    dir: JString,
    key: JByteArray,
) {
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
