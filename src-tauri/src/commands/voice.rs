// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Settings → Voice (#1268): what of the speech engine is on this computer, its download, and "Try it on
//! this computer". A command that begins something returns at once with how things stand, and the page
//! asks [`voice_status`] again until it has ended. Then speaking into a text box: [`start_dictation`],
//! and [`start_mod_dictation`] for one in a mod's page, open the microphone, and only while the Voice mod runs.
//! And talking with the assistant: [`start_talk_turn`] opens it for one turn of the user, and
//! [`start_speaking`] reads the answer aloud.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Webview, Window};

use super::own_voice::only_mine;
use super::routes;

use crate::assistant::Switches;
use crate::daily_limit::{self, LimitView};
use crate::elevenlabs_speech::{Shelf, Wanted};
use crate::error::{Error, Result};
use crate::llm_gateway::{self, CloudProvider, KeyPresence, LlmOutcome, Role};
use crate::mods;
use crate::mods::voice::{self, Switch};
use crate::openrouter::{self, AloudModel, SpeechModel};
use crate::secret::Secret;
use crate::speech::aloud::{self, Aloud, Sentence, Voice};
use crate::speech::choice::{AloudChange, AloudView, CloudVoice};
use crate::speech::cloud::{said, Bill, Book, By, Live, Pieces, Way};
use crate::speech::dictation::{Dictation, Event, Listener, Tidy, Waiting, TAKEN, UNSEEN};
use crate::speech::loudspeaker::Loudspeaker;
use crate::speech::microphone::Microphone;
use crate::speech::online_voice::Online;
use crate::speech::recorder::{self, Recorder};
use crate::speech::recording::Recording;
use crate::speech::tone::Tone;
use crate::speech::{tidy, Speech, Status, Trouble};
use crate::AppState;
use crate::{elevenlabs_speech, openai_speech, secrets};

/// Do `what` off the async runtime, and say how things stand after it.
pub(super) async fn then_status(
    app: AppHandle,
    what: impl FnOnce(&Speech) -> std::result::Result<(), Trouble> + Send + 'static,
) -> Result<Status> {
    tauri::async_runtime::spawn_blocking(move || {
        let speech = app.state::<Speech>();
        what(&speech).map_err(|trouble| Error::Other(trouble.to_string()))?;
        Ok(speech.status())
    })
    .await
    .map_err(|e| Error::Other(format!("speech task panicked: {e}")))?
}

/// The same, for what there is only a use for while the Voice or the Meetings mod runs.
pub(super) async fn while_on(
    app: AppHandle,
    what: impl FnOnce(&Speech) -> std::result::Result<(), Trouble> + Send + 'static,
) -> Result<Status> {
    let asked = app.clone();
    crate::blocking::spawn_blocking_result("voice", move || {
        voice::require_either(&asked.state::<AppState>())
    })
    .await?;
    then_status(app, what).await
}

#[tauri::command]
pub async fn voice_status(app: AppHandle) -> Result<Status> {
    then_status(app, |_| Ok(())).await
}

/// Download the speech engine and `model`, or what of them is missing.
#[tauri::command]
pub async fn install_voice(app: AppHandle, model: String) -> Result<Status> {
    while_on(app, move |speech| speech.install(&model)).await
}

/// Delete `model` from this computer, and the engine with the last one.
#[tauri::command]
pub async fn remove_voice(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.remove(&model)).await
}

/// Download the model that tells a meeting's voices apart.
#[tauri::command]
pub async fn install_speakers(app: AppHandle) -> Result<Status> {
    while_on(app, Speech::install_speakers).await
}

#[tauri::command]
pub async fn remove_speakers(app: AppHandle) -> Result<Status> {
    then_status(app, Speech::remove_speakers).await
}

#[tauri::command]
pub async fn try_voice(app: AppHandle) -> Result<Status> {
    while_on(app, Speech::try_it).await
}

/// Stop the download or the try.
#[tauri::command]
pub async fn stop_voice(app: AppHandle) -> Result<Status> {
    then_status(app, |speech| {
        speech.stop();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn set_voice_model(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_model(&model)).await
}

#[tauri::command]
pub async fn set_voice_language(app: AppHandle, language: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_language(&language)).await
}

/// Whether PM's text boxes have a microphone: the Voice mod runs.
#[tauri::command]
pub async fn voice_input_on(app: AppHandle) -> Result<bool> {
    crate::blocking::spawn_blocking_result("voice", move || {
        voice::is_on(&*app.state::<AppState>().conn()?, Switch::TextBoxes)
    })
    .await
}

/// Whether the user can talk with the assistant: the Voice mod runs, and the assistant is on here. Every
/// window asks again on [`voice::VOICE_CHANGED`].
#[tauri::command]
pub async fn talk_on(app: AppHandle) -> Result<bool> {
    crate::blocking::spawn_blocking_result("voice", move || {
        let device = crate::location::commands::this_device(&app)?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        Ok(voice::is_on(&conn, Switch::TextBoxes)? && Switches::read(&conn, &device)?.on)
    })
    .await
}

/// Who turns speech into words from now on. A company needs its key first, so that nobody finds out in the
/// middle of a sentence.
#[tauri::command]
pub async fn set_voice_by(app: AppHandle, by: By) -> Result<Status> {
    let asked = app.clone();
    let before = app.state::<Speech>().by();
    crate::blocking::spawn_blocking_result("voice", move || {
        by.company().map_or(Ok(()), |company| {
            llm_gateway::speech_key(&asked, company).map(drop)
        })
    })
    .await?;
    if by == By::OpenRouter && app.state::<Speech>().cloud_model().is_none() {
        // So that it works from now on; the page lists the others.
        let models = voice_cloud_models().await?;
        let first = models.first().ok_or_else(|| {
            Error::Other(
                "OpenRouter offers no speech model with zero data retention right now.".into(),
            )
        })?;
        let first = first.id.clone();
        then_status(app.clone(), move |speech| speech.choose_cloud_model(&first)).await?;
    }
    then_status(app, move |speech| {
        // The list may take a while, and whoever chose again in the meantime meant that.
        if speech.by() == before {
            speech.choose_by(by)
        } else {
            Ok(())
        }
    })
    .await
}

/// OpenRouter's speech models that PM knows to be good at more than English, best first. The first of them that
/// OpenRouter offers with zero retention is the one PM takes when the user hasn't chosen. Read from public tests on
/// 2026-12-31 (Artificial Analysis for English, Open ASR for German and Hindi) and OpenRouter's prices.
const KNOWN: [&str; 9] = [
    "/mai-transcribe-2.5",
    "/scribe-v3",
    "/voxtral-small-transcribe-3",
    "/voxtral-mini-transcribe-3",
    "/qwen3-asr-1.7b",
    "/gpt-transcribe",
    "/nova-3",
    "/scribe",
    "/whisper-large-v3",
];

/// The same for the models that read aloud: the quick ones that know all four of PM's languages.
const KNOWN_VOICES: [&str; 4] = [
    "/eleven-v4-turbo",
    "/eleven-flash-v2.5",
    "/mai-voice-2.1-flash",
    "/mai-voice-2.1",
];

/// PM's own order: what it knows first, then the others by their names, and what OpenRouter takes away soon last.
fn in_order(mut models: Vec<SpeechModel>) -> Vec<SpeechModel> {
    let place = |m: &SpeechModel| {
        KNOWN
            .iter()
            .position(|known| m.id.contains(known))
            .unwrap_or(KNOWN.len())
    };
    models.sort_by_cached_key(|m| (m.ends.is_some(), place(m), m.name.to_lowercase()));
    models
}

/// OpenRouter's speech models that keep nothing of what they are sent. The first is PM's choice.
#[tauri::command]
pub async fn voice_cloud_models() -> Result<Vec<SpeechModel>> {
    Ok(in_order(openrouter::list_speech_models().await?))
}

#[tauri::command]
pub async fn set_voice_cloud_model(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_cloud_model(&model)).await
}

/// The voices of a company that the user can choose from. OpenRouter's models are those that keep nothing of
/// what they are sent, PM's choice first; ElevenLabs has one list, the account's own.
#[tauri::command]
pub async fn voice_online_voices(app: AppHandle, by: By) -> Result<Vec<AloudModel>> {
    let Some(company) = by.company().filter(|_| by != By::OpenAi) else {
        return Ok(Vec::new());
    };
    if company != CloudProvider::ElevenLabs {
        let mut models = openrouter::list_aloud_models().await?;
        let place = |m: &AloudModel| {
            let known = KNOWN_VOICES.iter().position(|known| m.id.ends_with(known));
            known.unwrap_or(KNOWN_VOICES.len())
        };
        models.sort_by_cached_key(|m| (m.ends.is_some(), place(m), m.name.to_lowercase()));
        return Ok(models);
    }
    let key = elevenlabs_key(app).await?;
    Ok(vec![
        at_elevenlabs(elevenlabs_speech::voices(key.expose())).await?,
    ])
}

async fn elevenlabs_key(app: AppHandle) -> Result<Secret> {
    crate::blocking::spawn_blocking_result("voice", move || {
        llm_gateway::speech_key(&app, CloudProvider::ElevenLabs)
    })
    .await
}

/// Do `what` at ElevenLabs, which costs nothing there, and say why in words where it can't be done.
async fn at_elevenlabs<T>(what: impl std::future::Future<Output = Result<T>>) -> Result<T> {
    let (company, model) = (CloudProvider::ElevenLabs, elevenlabs_speech::ALOUD_MODEL);
    llm_gateway::attempt_on(company, Some(model), what)
        .await
        .map_err(|e| Error::Other(said(company, &e).to_string()))
}

/// Voices that people share at ElevenLabs, of the kind the user looks for.
#[tauri::command]
pub async fn voice_library(app: AppHandle, wanted: Wanted) -> Result<Shelf> {
    let key = elevenlabs_key(app).await?;
    at_elevenlabs(elevenlabs_speech::library(key.expose(), &wanted)).await
}

/// Put one of those among the voices of the user's account, which is where PM can speak with it, and say its
/// id there.
#[tauri::command]
pub async fn add_library_voice(
    app: AppHandle,
    owner: String,
    voice: String,
    name: String,
) -> Result<String> {
    let key = elevenlabs_key(app).await?;
    let adding = elevenlabs_speech::add(key.expose(), &owner, &voice, &name);
    at_elevenlabs(adding).await
}

/// How PM speaks to the user from now on. A company needs its key first, so that nobody finds out in the
/// middle of a talk.
#[tauri::command]
pub async fn set_voice_aloud(app: AppHandle, change: AloudChange) -> Result<Status> {
    if let Some(company) = change.by.and_then(By::company) {
        let asked = app.clone();
        crate::blocking::spawn_blocking_result("voice", move || {
            llm_gateway::speech_key(&asked, company).map(drop)
        })
        .await?;
    }
    then_status(app, move |speech| speech.change_aloud(change)).await
}

/// What Settings shows of a key that only speech uses: whether there is one, never the key itself (AGENTS
/// rule 5), and the daily limit for its company.
#[derive(Serialize)]
pub struct VoiceKey {
    key: KeyPresence,
    limit: LimitView,
}

/// ElevenLabs' key. The other companies answer chats too, so theirs are under AI & Models.
#[tauri::command]
pub async fn voice_key(app: AppHandle) -> Result<VoiceKey> {
    crate::blocking::spawn_blocking_result("voice", move || {
        // The keychain before the database guard. One that can't be read never fails the command.
        let key = match secrets::get_elevenlabs_key() {
            Ok(Some(_)) => KeyPresence::Present,
            Ok(None) => KeyPresence::Absent,
            Err(_) => KeyPresence::Unreadable,
        };
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let limit = daily_limit::view_now(&conn, CloudProvider::ElevenLabs, false);
        Ok(VoiceKey { key, limit })
    })
    .await
}

/// Keep ElevenLabs' key, once ElevenLabs has said that it may turn speech into words. No sound is sent for
/// that and nothing is charged.
#[tauri::command]
pub async fn save_voice_key(key: String) -> Result<()> {
    let key = Secret::from(key.trim().to_owned());
    let tried = key.clone();
    crate::blocking::spawn_blocking_result("voice", move || {
        let held = |k: &str| {
            llm_gateway::is_a_stored_key_of_another_provider(CloudProvider::ElevenLabs, k)
                || secrets::is_the_web_search_key(k)
        };
        // Before anything is sent: another company's key must not go to this one.
        if !elevenlabs_speech::well_formed(tried.expose()) || held(tried.expose()) {
            return Err(Error::Other(
                "Not saved. That doesn't look like an ElevenLabs key. Copy it again from \
                 elevenlabs.io, under API keys."
                    .into(),
            ));
        }
        Ok(())
    })
    .await?;
    elevenlabs_speech::check(key.expose()).await.map_err(|e| {
        Error::Other(format!(
            "Not saved. {}",
            said(CloudProvider::ElevenLabs, &e)
        ))
    })?;
    crate::blocking::spawn_blocking_result("voice", move || {
        secrets::set_elevenlabs_key(key.expose())
    })
    .await
}

/// Forget ElevenLabs' key. Whoever had chosen it is back on this computer's own model: without a key nothing
/// would be written down at all.
#[tauri::command]
pub async fn clear_voice_key(app: AppHandle) -> Result<Status> {
    crate::blocking::spawn_blocking_result("voice", secrets::clear_elevenlabs_key).await?;
    then_status(app, |speech| {
        if speech.aloud().by == By::ElevenLabs {
            speech.change_aloud(AloudChange {
                by: Some(By::Here),
                ..AloudChange::default()
            })?;
        }
        match speech.by() {
            By::ElevenLabs => speech.choose_by(By::Here),
            _ => Ok(()),
        }
    })
    .await
}

/// Whether what is said into a text box is tidied up from now on.
#[tauri::command]
pub async fn set_voice_tidy(app: AppHandle, on: bool) -> Result<Status> {
    then_status(app, move |speech| speech.choose_tidy(on)).await
}

/// The model that would tidy up now.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TidiedBy {
    /// `None` when there are some and none can be asked now: a server that rests, a daily limit.
    model: Option<String>,
    /// Who reads the words for that, or `None` when they stay on this computer.
    sent_to: Option<&'static str>,
    /// The first of the user's Background models, when another one does it in its place.
    instead_of: Option<String>,
    /// It does so because the computer runs on battery.
    on_battery: bool,
}

/// Who tidies up, for the switch: PM's Background model, the first that can answer. `None` when none is
/// chosen.
#[tauri::command]
pub async fn voice_tidied_by(app: AppHandle) -> Result<Option<TidiedBy>> {
    let asked = app.clone();
    let (plan, list) = crate::blocking::spawn_blocking_result("voice", move || {
        let plan = llm_gateway::resolve_plan(&asked, Role::Background)?;
        let list = routes::route_view(&asked, Role::Background)?.entries;
        let named = |row: routes::RowView| (row.model, row.name);
        Ok((plan, list.into_iter().map(named).collect::<Vec<_>>()))
    })
    .await?;
    let Some(plan) = plan else { return Ok(None) };
    let rt = &app.state::<AppState>().local_ai;
    let first = llm_gateway::first_asked(&plan, rt, &[]).await;
    let by = first.filter(|first| first.held_back().is_none());
    Ok(Some(by.map_or_else(TidiedBy::default, |by| {
        let on_battery = plan.is_power_routed();
        TidiedBy::new(by.model(), by.sent_to(), on_battery, &list)
    })))
}

impl TidiedBy {
    /// `model` is the one that is asked, `list` the user's own order of Background models with their names.
    fn new(
        model: &str,
        sent_to: Option<&'static str>,
        on_battery: bool,
        list: &[(String, String)],
    ) -> Self {
        let row = list.iter().find(|(id, _)| id == model);
        let own = list
            .first()
            .filter(|(id, name)| id != model && !name.is_empty());
        Self {
            model: Some(row.map_or_else(|| model.to_owned(), |(_, name)| name.clone())),
            sent_to,
            instead_of: own.map(|(_, name)| name.clone()),
            on_battery: on_battery && own.is_some(),
        }
    }
}

/// What makes a clean text of what was said, when the user wants one.
fn tidier(app: &AppHandle) -> Option<Tidy> {
    if !app.state::<Speech>().tidies() {
        return None;
    }
    let app = app.clone();
    let epoch = app.state::<AppState>().store_epoch();
    Some(Box::new(move |said, mut waiting| {
        if !tidy::is_worth_it(&said) {
            return;
        }
        let clean = tauri::async_runtime::block_on(tidied(&app, epoch, &said, &mut waiting));
        if let Some(clean) = clean.transpose() {
            waiting.done(clean.map_err(|why| {
                format!("PM couldn't tidy that up, so it stays as you said it. {why}")
            }));
        }
    }))
}

/// Ask PM's Background model for the clean text of `said`, once, and only while somebody waits for it who
/// has been told who reads it. `None` when nobody does.
async fn tidied(
    app: &AppHandle,
    epoch: u64,
    said: &str,
    waiting: &mut Waiting,
) -> Result<Option<String>> {
    let state = app.state::<AppState>();
    let plan = llm_gateway::resolve_plan(app, Role::Background)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Background)))?;
    let messages = tidy::ask(said);
    let model = llm_gateway::first_asked(&plan, &state.local_ai, &messages)
        .await
        .ok_or_else(|| {
            Error::Other("None of your Background models can be asked right now.".into())
        })?;
    model.held_back().map_or(Ok(()), Err)?;
    if !waiting.show(model.sent_to()).await {
        return Ok(None);
    }
    state.check_same_vault(epoch)?;
    let asking = model.ask(
        &state.local_ai,
        &messages,
        tidy::patience(said),
        tidy::tokens(said),
    );
    let LlmOutcome { completion, meta } = if model.can_be_given_up() {
        // This computer's only model, which a chat may want next.
        tokio::select! {
            answer = asking => answer?,
            () = waiting.gone() => return Ok(None),
        }
    } else {
        asking.await?
    };
    {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        let used = completion.model.as_deref().or(Some(model.model()));
        super::log_usage(&conn, "background", used, &completion.usage, &meta);
    }
    let answer = completion
        .usable_text()
        .ok_or_else(|| Error::Other("Your Background model's answer couldn't be used.".into()))?;
    tidy::kept(said, answer)
        .map(Some)
        .ok_or_else(|| Error::Other("Your Background model changed too much.".into()))
}

/// Puts what speech cost in the log of the vault that is open now, and in no other.
fn book(app: &AppHandle) -> Book {
    let app = app.clone();
    let epoch = app.state::<AppState>().store_epoch();
    Arc::new(move |bill: Bill| {
        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else { return };
        if state.check_same_vault(epoch).is_ok() {
            super::log_usage(&conn, "speech", Some(&bill.model), &bill.usage, &bill.meta);
        }
    })
}

pub(super) type Ears = Box<dyn Listener>;
pub(super) type Listen = Box<dyn FnOnce() -> std::result::Result<Ears, Trouble> + Send>;

/// What will turn speech into words, by the user's choice. Everything that can be missing is asked for
/// here, before the microphone opens; what takes a while is left to the function it returns.
fn ears(app: &AppHandle) -> Result<Listen> {
    let speech = app.state::<Speech>().inner().clone();
    let by = speech.by();
    let Some(company) = by.company() else {
        speech
            .require_here()
            .map_err(|trouble| Error::Other(trouble.to_string()))?;
        return Ok(Box::new(move || Ok(Box::new(speech.listen()?) as Ears)));
    };
    let key = llm_gateway::speech_key(app, company)?;
    let book = book(app);
    let language = speech.cloud_language();
    if let Some(protocol) = by.live() {
        return Ok(Box::new(move || {
            Ok(Box::new(Live::open(protocol, &key, language.as_deref(), book)?) as Ears)
        }));
    }
    let way = way(app, company, key)?;
    Ok(Box::new(move || {
        Ok(Box::new(Pieces::new(way, book)) as Ears)
    }))
}

/// How `company` is sent a piece of sound at a time.
fn way(app: &AppHandle, company: CloudProvider, key: Secret) -> Result<Way> {
    let speech = app.state::<Speech>().inner().clone();
    let model = match company {
        CloudProvider::OpenAi => openai_speech::FILES_MODEL.to_owned(),
        CloudProvider::ElevenLabs => elevenlabs_speech::FILES_MODEL.to_owned(),
        _ => speech.cloud_model().ok_or_else(|| {
            Error::Other(
                "Choose one of OpenRouter's speech models in Settings, under Voice.".into(),
            )
        })?,
    };
    Ok(Way {
        by: company,
        key,
        model,
        language: speech.cloud_language(),
        still: {
            let app = app.clone();
            Arc::new(move || {
                app.state::<Speech>().by().company() == Some(company)
                    && llm_gateway::speech_key(&app, company).is_ok()
            })
        },
    })
}

/// The same choice, for sound that is already here: a company gets it as a recording.
fn late_ears(app: &AppHandle) -> Result<Listen> {
    let Some(company) = app.state::<Speech>().by().company() else {
        return ears(app);
    };
    let way = way(app, company, llm_gateway::speech_key(app, company)?)?;
    let book = book(app);
    Ok(Box::new(move || {
        Ok(Box::new(Pieces::new(way, book)) as Ears)
    }))
}

/// Whether there is anything to write a meeting down with.
pub(super) fn can_hear(app: &AppHandle) -> Result<()> {
    ears(app).map(drop)
}

/// What turns a meeting into words, by the same choice. A company is sent it in pieces: nobody waits for
/// the words, and that way they cost the least. `timed` when somebody asks who said which words.
pub(super) fn long_ears(
    app: &AppHandle,
    timed: bool,
) -> std::result::Result<recorder::Ears, Trouble> {
    let speech = app.state::<Speech>().inner().clone();
    let Some(company) = speech.by().company() else {
        return Ok(recorder::Ears {
            listener: Box::new(speech.listen()?),
            paid: false,
        });
    };
    let way = llm_gateway::speech_key(app, company)
        .and_then(|key| way(app, company, key))
        .map_err(|e| Trouble::Other(e.to_string()))?;
    Ok(recorder::Ears {
        listener: Box::new(Pieces::one_by_one(way, book(app), timed)),
        paid: true,
    })
}

/// What the page needs to know of the listening it began.
#[derive(Serialize)]
pub struct Begun {
    id: u64,
    /// The company that hears it, or `None` when it stays on this computer.
    company: Option<&'static str>,
    /// Whether words come while somebody speaks.
    live: bool,
    /// Whether a passage is among the words only once it is over, and nobody else's voice.
    checked: bool,
}

/// Refuses a talk in a window that nobody sees: it is put away, or hidden while PM runs on in the tray.
fn in_sight(window: &Window) -> Result<()> {
    if window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false) {
        return Ok(());
    }
    Err(Error::Other(UNSEEN.into()))
}

pub(super) fn for_a_text_box(app: &AppHandle) -> Result<()> {
    voice::require_on(&app.state::<AppState>(), Switch::TextBoxes)?;
    if app.state::<Recorder>().is_on() {
        return Err(Error::Other(
            "PM is recording a meeting. Stop that first to speak with PM.".into(),
        ));
    }
    Ok(())
}

/// Open the microphone, or with the number of one whose words couldn't be fetched ask for those again, by
/// whatever the user has chosen now and with the microphone closed.
fn listen(
    app: &AppHandle,
    again: Option<u64>,
    tell: impl Fn(Event) -> bool + Send + 'static,
) -> Result<Begun> {
    for_a_text_box(app)?;
    let by = app.state::<Speech>().by();
    let dictation = app.state::<Dictation>();
    // The text box would hear PM too.
    app.state::<Aloud>().hush_any();
    let ears = if again.is_none() {
        ears(app)?
    } else {
        late_ears(app)?
    };
    let (ears, checked) = only_mine(app, ears)?;
    let id = match again {
        None => dictation.begin(Microphone::open, ears, tidier(app), tell),
        Some(id) => dictation
            .again(id, ears, tidier(app), tell)
            .ok_or_else(|| Error::Other("PM no longer has what you said.".into()))?,
    };
    // Once more, for an answer that began to be read in between.
    app.state::<Aloud>().hush_any();
    Ok(Begun {
        id,
        company: by.company().map(CloudProvider::display_name),
        live: again.is_none() && (by == By::Here || by.live().is_some()),
        checked,
    })
}

/// Open the microphone and send the words to the window that asked, until [`stop_dictation`] or
/// [`drop_dictation`] with the number this returns.
#[tauri::command]
pub async fn start_dictation(window: Window, on_event: Channel<Event>) -> Result<Begun> {
    let app = window.app_handle().clone();
    let tell = teller(&window, on_event);
    crate::blocking::spawn_blocking_result("voice", move || listen(&app, None, tell)).await
}

/// Listen for one turn of the user in a talk with the assistant: the same, but it ends by itself when they
/// are done. `begins` with the first one, which ends a talk in another window. `language` is the page's, which
/// the answer will most likely be in.
#[tauri::command]
pub async fn start_talk_turn(
    window: Window,
    language: String,
    begins: bool,
    on_event: Channel<Event>,
) -> Result<Begun> {
    let app = window.app_handle().clone();
    let tell = teller(&window, on_event);
    crate::blocking::spawn_blocking_result("voice", move || {
        in_sight(&window)?;
        for_a_text_box(&app)?;
        let speech = app.state::<Speech>().inner().clone();
        let (by, aloud) = (speech.by(), speech.aloud());
        let (listen, checked) = only_mine(&app, ears(&app)?)?;
        if begins || !aloud.headphones {
            // The microphone would hear PM, in this window or in the other one.
            app.state::<Aloud>().hush_any();
        }
        let warm = move || {
            let ears = listen()?;
            // So that the first answer doesn't wait for it. Without it that one is only later.
            match aloud.by {
                By::Here => {
                    std::thread::spawn(move || speech.warm_up_voice(&language));
                }
                By::ElevenLabs => {
                    tauri::async_runtime::spawn(elevenlabs_speech::warm_up());
                }
                By::OpenRouter | By::OpenAi => {}
            }
            Ok(ears)
        };
        let dictation = app.state::<Dictation>();
        Ok(Begun {
            id: dictation
                .begin_turn(
                    window.label(),
                    begins,
                    Microphone::open,
                    warm,
                    aloud.patience.pause(),
                    tell,
                )
                .map_err(|e| Error::Other(e.to_string()))?,
            company: by.company().map(CloudProvider::display_name),
            live: by == By::Here || by.live().is_some(),
            checked,
        })
    })
    .await
}

/// What will read an answer aloud, by the user's choice or in the voice they are `trying`, to somebody whose
/// language is `own`. What can be missing is asked for here.
fn reads_aloud(app: &AppHandle, own: String, trying: Option<AloudView>) -> Result<Reads> {
    let speech = app.state::<Speech>().inner().clone();
    let choice = trying.clone().unwrap_or_else(|| speech.aloud());
    let Some(company) = choice.by.company() else {
        speech
            .require_a_voice()
            .map_err(|trouble| Error::Other(trouble.to_string()))?;
        return Ok(Box::new(move || {
            Ok(Box::new(speech.read_aloud(&own, trying)?) as Box<dyn Voice>)
        }));
    };
    let voice: Option<CloudVoice> = match company {
        CloudProvider::ElevenLabs => choice.elevenlabs,
        // The daily limit can't count one without a price.
        _ => choice.openrouter.filter(|v| v.usd_per_thousand.is_some()),
    };
    let voice =
        voice.ok_or_else(|| Error::Other("Choose a voice in Settings, under Voice.".into()))?;
    let asked = app.clone();
    let online = Online {
        by: company,
        key: llm_gateway::speech_key(app, company)?,
        voice,
        speed: choice.speed,
        own,
        still: Arc::new(move || {
            asked.state::<Speech>().aloud().by.company() == Some(company)
                && llm_gateway::speech_key(&asked, company).is_ok()
        }),
        book: book(app),
        so_far: String::new(),
    };
    Ok(Box::new(move || Ok(Box::new(online) as Box<dyn Voice>)))
}

type Reads = Box<dyn FnOnce() -> std::result::Result<Box<dyn Voice>, Trouble> + Send>;

/// What the page needs to know of the speaking it began.
#[derive(Serialize)]
pub struct Speaks {
    id: u64,
    /// The company that is sent the words, or `None` when they stay on this computer.
    company: Option<&'static str>,
}

/// Get ready to speak to the user, whose language is `language`. The sentences come with [`speak`], and it
/// ends after the last one once [`end_speaking`] said that there are no more, or at once with [`hush`].
#[tauri::command]
pub async fn start_speaking(
    window: Window,
    language: String,
    on_event: Channel<aloud::Event>,
) -> Result<Speaks> {
    begin_speaking(window, on_event, move |app| {
        let by = app.state::<Speech>().aloud().by;
        Ok((reads_aloud(app, language, None)?, by.company()))
    })
    .await
}

async fn begin_speaking(
    window: Window,
    on_event: Channel<aloud::Event>,
    reads: impl FnOnce(&AppHandle) -> Result<(Reads, Option<CloudProvider>)> + Send + 'static,
) -> Result<Speaks> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    crate::blocking::spawn_blocking_result("voice", move || {
        in_sight(&window)?;
        for_a_text_box(&app)?;
        let (dictation, aloud) = (app.state::<Dictation>(), app.state::<Aloud>());
        // A microphone that is open for something else would hear PM.
        let taken = || match dictation.hears_for_another(&label) {
            true => Err(Error::Other(TAKEN.into())),
            false => Ok(()),
        };
        taken()?;
        let (reads, company) = reads(&app)?;
        let (there, whose) = (app.clone(), label.clone());
        let tell =
            move |event| there.get_webview_window(&whose).is_some() && on_event.send(event).is_ok();
        let id = aloud.begin(&label, Loudspeaker::open, reads, tell);
        // One that was opened in between has hushed nobody.
        taken().inspect_err(|_| aloud.hush(id))?;
        Ok(Speaks {
            id,
            company: company.map(CloudProvider::display_name),
        })
    })
    .await
}

/// A voice that is heard before it is chosen.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trying {
    /// The recording ElevenLabs keeps of it.
    Recording(String),
    /// It says something itself. Who speaks is whoever reads the answers aloud now, so a company that the
    /// user hasn't said yes to is never asked.
    Voice(Box<AloudChange>),
}

/// Let the user hear a voice. `sentences` is what it says, which is PM's own sample and never an answer. It
/// ends by itself, or at once with [`hush`].
#[tauri::command]
pub async fn hear_voice(
    window: Window,
    language: String,
    trying: Trying,
    sentences: Vec<(Option<Tone>, String)>,
    on_event: Channel<aloud::Event>,
) -> Result<Speaks> {
    let app = window.app_handle().clone();
    let speaks = begin_speaking(window, on_event, move |app| match trying {
        Trying::Recording(url) => {
            let recording = Recording::at(&url)
                .ok_or_else(|| Error::Other("ElevenLabs keeps no recording there.".into()))?;
            let reads: Reads = Box::new(move || Ok(Box::new(recording) as Box<dyn Voice>));
            Ok((reads, None))
        }
        Trying::Voice(change) => {
            let view = app.state::<Speech>().aloud_with(*change);
            let view = view.map_err(|trouble| Error::Other(trouble.to_string()))?;
            let company = view.by.company();
            Ok((reads_aloud(app, language, Some(view))?, company))
        }
    })
    .await?;
    let aloud = app.state::<Aloud>();
    for (tone, text) in sentences {
        aloud.say(speaks.id, Sentence { text, tone });
    }
    aloud.end(speaks.id);
    Ok(speaks)
}

/// The most of one sentence, in letters. The page cuts them long before.
const LONGEST: usize = 2_000;

/// Say one more sentence, in `tone` where the voice can. False when that talk is over.
#[tauri::command]
pub fn speak(app: AppHandle, id: u64, text: String, tone: Option<Tone>) -> bool {
    let text = text.chars().take(LONGEST).collect();
    app.state::<Aloud>().say(id, Sentence { text, tone })
}

#[tauri::command]
pub fn end_speaking(app: AppHandle, id: u64) {
    app.state::<Aloud>().end(id);
}

#[tauri::command]
pub fn hush(app: AppHandle, id: u64) {
    app.state::<Aloud>().hush(id);
}

/// Ask again for the words of what the one with number `id` couldn't send. The microphone stays closed.
#[tauri::command]
pub async fn retry_dictation(window: Window, id: u64, on_event: Channel<Event>) -> Result<Begun> {
    let app = window.app_handle().clone();
    let tell = teller(&window, on_event);
    crate::blocking::spawn_blocking_result("voice", move || listen(&app, Some(id), tell)).await
}

/// Listen for a text box in a mod's page (`voice.start`): the same, but the words go to the frame of
/// `session` as `voice.heard`. PM's page calls it once the dispatcher has allowed the call and the user has
/// just pressed something; `again` is a number that frame was given. `on_left` hears what is still to come
/// when the user has left that frame ([`leave_dictation`]), and what another voice said where that frame can't
/// show the user `others`.
#[tauri::command]
pub async fn start_mod_dictation(
    webview: Webview,
    session: String,
    again: Option<u64>,
    others: bool,
    on_left: Channel<Event>,
) -> Result<Begun> {
    mods::main_only(&webview)?;
    let app = webview.app_handle().clone();
    crate::blocking::spawn_blocking_result("voice", move || {
        // What is told says whose it is, and nothing is told before that is known.
        let number = Arc::new(OnceLock::new());
        let left = AtomicBool::new(false);
        let tell = {
            let (app, number) = (app.clone(), number.clone());
            move |event| {
                at_work(&app, &event);
                let id = *number.wait();
                if app.state::<Dictation>().was_left(id) {
                    // The frame may come back into view before it goes. For it this one is over.
                    if !left.swap(true, Ordering::SeqCst) {
                        let (why, again) = (None, None);
                        mods::api::tell_heard(&app, &session, id, &Event::Over { why, again });
                    }
                    return on_left.send(event).is_ok();
                }
                if !others && matches!(event, Event::Another { .. }) {
                    return on_left.send(event).is_ok();
                }
                mods::api::tell_heard(&app, &session, id, &event)
            }
        };
        let begun = listen(&app, again, tell)?;
        let _ = number.set(begun.id);
        Ok(begun)
    })
    .await
}

/// Somebody who speaks is at work, as somebody who types is.
fn at_work(app: &AppHandle, event: &Event) {
    if matches!(event, Event::Words { .. }) {
        let state = app.state::<AppState>();
        state.mark_user_activity();
        state.autolock.input();
    }
}

/// Tells the window that asked, for as long as it is there.
pub(super) fn teller(
    window: &Window,
    on_event: Channel<Event>,
) -> impl Fn(Event) -> bool + Send + 'static {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    move |event| {
        at_work(&app, &event);
        app.get_webview_window(&label).is_some() && on_event.send(event).is_ok()
    }
}

/// Close the microphone. The last words still come.
#[tauri::command]
pub fn stop_dictation(app: AppHandle, id: u64) {
    app.state::<Dictation>().stop(id);
}

/// Close the microphone and forget what hasn't come yet: the user went on by hand.
#[tauri::command]
pub fn drop_dictation(app: AppHandle, id: u64) {
    app.state::<Dictation>().drop_it(id);
}

/// The page shows who tidies the words up, as `tidying` told it: they are asked only after this.
#[tauri::command]
pub fn tidy_dictation(app: AppHandle, id: u64) {
    app.state::<Dictation>().tidy(id);
}

/// The user left the tab of the mod it was for. The microphone closes, and the last words go to PM's own page,
/// which shows them to copy. Whether anything is still to come.
#[tauri::command]
pub fn leave_dictation(app: AppHandle, id: u64) -> bool {
    app.state::<Dictation>().leave(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_models_pm_knows_come_first_and_those_that_end_soon_last() {
        let of = |ids: &[&str]| {
            let models = ids.iter().map(|id| SpeechModel {
                id: (*id).into(),
                name: id.to_uppercase(),
                ends: id.starts_with("old/").then(|| "2030-02-26".into()),
                ..SpeechModel::default()
            });
            let ordered = in_order(models.collect());
            ordered.into_iter().map(|m| m.id).collect::<Vec<_>>()
        };
        assert!(of(&[]).is_empty());
        assert_eq!(of(&["b/other", "a/unknown"]), ["a/unknown", "b/other"]);
        assert_eq!(
            of(&[
                "old/scribe-v3",
                "openai/whisper-large-v3-turbo",
                "a/unknown",
                "microsoft/mai-transcribe-2.5",
                "elevenlabs/scribe-v3",
            ]),
            [
                "microsoft/mai-transcribe-2.5",
                "elevenlabs/scribe-v3",
                "openai/whisper-large-v3-turbo",
                "a/unknown",
                "old/scribe-v3",
            ]
        );
    }

    #[test]
    fn a_backup_that_tidies_up_says_whose_place_it_takes() {
        let row = |model: &str, name: &str| {
            serde_json::to_value(TidiedBy::new(
                "m/backup",
                Some("OpenRouter"),
                true,
                &[(model, name), ("m/backup", "Backup")].map(|(id, name)| (id.into(), name.into())),
            ))
            .unwrap()
        };
        let by = row("gemma", "Gemma");
        assert_eq!(by["model"], "Backup");
        assert_eq!(by["insteadOf"], "Gemma");
        assert_eq!(by["onBattery"], true);
        // The first of the list itself, and a first row with no model in it.
        for (model, name) in [("m/backup", "Backup"), ("", "")] {
            let by = row(model, name);
            assert!(
                by["insteadOf"].is_null() && by["onBattery"] == false,
                "{by}"
            );
        }
        // One that isn't in the list goes by its id.
        let other = TidiedBy::new("x/y", None, false, &[]);
        assert_eq!(other.model.as_deref(), Some("x/y"));
    }
}
