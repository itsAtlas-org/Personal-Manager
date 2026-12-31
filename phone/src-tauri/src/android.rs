// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The two ways between Rust and Android's own code: the page's questions go out through a Tauri plugin,
//! and the standing service comes in through `Native.kt`'s functions.

use std::sync::Mutex;

use jni::objects::{JClass, JObject, JString, JValue};
use jni::JNIEnv;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Wry};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};
use zeroize::Zeroizing;

use crate::watch::{self, Account, Event, Knock};

struct Phone(PluginHandle<Wry>);

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("phone")
        .setup(|app, api| {
            app.manage(Phone(
                api.register_android_plugin("org.itsatlas.pm.trial", "PhonePlugin")?,
            ));
            Ok(())
        })
        .build()
}

pub fn ask(
    app: &tauri::AppHandle,
    ask: String,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    app.state::<Phone>()
        .0
        .run_mobile_plugin(&ask, args)
        .map_err(|e| e.to_string())
}

/// The way to the connection that is open now.
static KNOCKS: Mutex<Option<UnboundedSender<Knock>>> = Mutex::new(None);

fn send(knock: Knock) {
    if let Some(to) = KNOCKS.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = to.send(knock);
    }
}

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_trial_Native_knock(_: JNIEnv, _: JClass) {
    send(Knock::Now);
}

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_trial_Native_stop(_: JNIEnv, _: JClass) {
    send(Knock::Stop);
}

#[no_mangle]
extern "system" fn Java_org_itsatlas_pm_trial_Native_watch(
    mut env: JNIEnv,
    _: JClass,
    service: JObject,
    name: JString,
    password: JString,
) {
    let mut text = |s: &JString| -> Option<String> { env.get_string(s).ok().map(Into::into) };
    let (Some(name), Some(password)) = (text(&name), text(&password)) else {
        return;
    };
    let account = Account {
        name,
        password: Zeroizing::new(password),
    };
    let (to, knocks) = unbounded_channel();
    // One connection at a time: a new one ends the one before.
    if let Some(before) = KNOCKS.lock().unwrap_or_else(|e| e.into_inner()).replace(to) {
        let _ = before.send(Knock::Stop);
    }
    let Ok(clock) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return;
    };
    let mut say = |event: Event| {
        let (kind, from, text, arrived) = match event {
            Event::Listening => ("listening", String::new(), String::new(), 0),
            Event::Alive => ("alive", String::new(), String::new(), 0),
            Event::Rest => ("rest", String::new(), String::new(), 0),
            Event::Mail(m) => ("mail", m.from, m.subject, m.arrived.unwrap_or(0)),
            Event::Lost(why) => ("lost", String::new(), why.to_string(), 0),
            Event::Stopped(why) => ("stopped", String::new(), why.to_string(), 0),
        };
        // A frame of its own, so that a week of events doesn't fill Java's table of references.
        let told = env.with_local_frame(8, |env| -> jni::errors::Result<()> {
            let words = [
                env.new_string(kind)?,
                env.new_string(from)?,
                env.new_string(text)?,
            ];
            env.call_method(
                &service,
                "onEvent",
                "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;J)V",
                &[
                    JValue::Object(&words[0]),
                    JValue::Object(&words[1]),
                    JValue::Object(&words[2]),
                    JValue::Long(arrived),
                ],
            )?;
            Ok(())
        });
        if told.is_err() {
            let _ = env.exception_clear();
        }
    };
    clock.block_on(watch::watch(&account, knocks, &mut say));
}
