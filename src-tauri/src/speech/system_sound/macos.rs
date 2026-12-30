// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! On a Mac Core Audio can "tap" what every program plays, from macOS 14.2 on. A tap is heard through a
//! device of PM's own, which nobody else sees and which goes away with it.
//!
//! PM runs on 14.0 too, so the two calls that came later are looked up while it runs: linked, they would
//! keep PM from starting there.
//!
//! macOS asks the user the first time. After a no it gives silence and doesn't say so, which is why the
//! page says when nothing was heard yet, and where to allow it.

use std::ffi::{c_void, CStr};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait};
use objc2::rc::{autoreleasepool, Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{class, msg_send};
use objc2_core_audio::{
    kAudioAggregateDeviceIsPrivateKey, kAudioAggregateDeviceNameKey,
    kAudioAggregateDeviceTapAutoStartKey, kAudioAggregateDeviceTapListKey,
    kAudioAggregateDeviceUIDKey, kAudioSubTapDriftCompensationKey, kAudioSubTapUIDKey,
    AudioHardwareCreateAggregateDevice, AudioHardwareDestroyAggregateDevice, AudioObjectID,
};
use objc2_core_foundation::{CFArray, CFBoolean, CFDictionary, CFRetained, CFString, CFType};

use crate::speech::microphone::{self, Sound};

/// `AudioHardwareCreateProcessTap` and `AudioHardwareDestroyProcessTap`. Both answer 0 when it went well.
type Create = unsafe extern "C-unwind" fn(*mut AnyObject, *mut AudioObjectID) -> i32;
type Destroy = unsafe extern "C-unwind" fn(AudioObjectID) -> i32;

const TOO_OLD: &str = "That needs macOS 14.2 or later.";

pub struct Ear {
    /// First, because it listens to the other.
    _stream: cpal::Stream,
    _tap: Tap,
    lost: Arc<AtomicBool>,
    /// The output the system used when this began, and its rate. The tap hears every one of them, but its
    /// rate is that one's, which can change: wireless headphones have another one while their microphone is on.
    of: Option<(String, Option<u32>)>,
}

impl Ear {
    pub fn open(give: impl Fn(&[i16]) + Send + 'static) -> Result<Self, String> {
        let of = output();
        let tap = autoreleasepool(|_| Tap::new())?;
        let mut all = cpal::default_host().devices().map_err(|e| e.to_string())?;
        let ours = all.find(|device| device.name().is_ok_and(|name| name == tap.name));
        let ours = ours.ok_or("PM's own sound device didn't come up.")?;
        let lost = Arc::new(AtomicBool::new(false));
        let gone = lost.clone();
        let heard = Arc::new(Mutex::new(give));
        let give = move |sound: Sound| match sound {
            Sound::Piece(piece) => (heard.lock().unwrap())(&piece),
            Sound::Lost => gone.store(true, Ordering::Relaxed),
        };
        let config = ours.default_input_config().map_err(|e| e.to_string())?;
        let stream = microphone::begin(&ours, &config.config(), config.sample_format(), give);
        let stream = stream.map_err(|deaf| match deaf {
            microphone::Deaf::Other(why) => why,
            _ => "macOS doesn't let PM listen to it.".into(),
        })?;
        Ok(Self {
            _stream: stream,
            _tap: tap,
            lost,
            of,
        })
    }

    pub fn is_right(&self) -> bool {
        !self.lost.load(Ordering::Relaxed) && output() == self.of
    }
}

/// The output the system uses, and its rate.
fn output() -> Option<(String, Option<u32>)> {
    let output = cpal::default_host().default_output_device()?;
    let rate = output.default_output_config().map(|c| c.sample_rate().0);
    Some((output.name().ok()?, rate.ok()))
}

/// A tap on everything that is played, and the device it is heard through.
struct Tap {
    tap: AudioObjectID,
    device: AudioObjectID,
    name: String,
    destroy: Destroy,
}

impl Tap {
    fn new() -> Result<Self, String> {
        let (create, destroy) = calls().ok_or(TOO_OLD)?;
        let description = AnyClass::get(c"CATapDescription").ok_or(TOO_OLD)?;
        // One name for each: the last one may still be going away.
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let number = COUNT.fetch_add(1, Ordering::Relaxed);
        let name = format!("PM meeting {}.{number}", std::process::id());

        // SAFETY: the messages and their types are the ones in <CoreAudio/CATapDescription.h>. An empty list
        // of programs to leave out makes it hear all of them. A string and its Core Foundation twin are the
        // same object.
        let (description, id) = unsafe {
            let nobody: Retained<AnyObject> = msg_send![class!(NSArray), array];
            let new: Allocated<AnyObject> = msg_send![description, alloc];
            let new: Retained<AnyObject> =
                msg_send![new, initMonoGlobalTapButExcludeProcesses: &*nobody];
            let _: () = msg_send![&*new, setPrivate: true];
            let id: Retained<AnyObject> = msg_send![&*new, UUID];
            let id: Retained<AnyObject> = msg_send![&*id, UUIDString];
            let id = &*Retained::as_ptr(&id).cast::<CFString>();
            (new, CFString::from_str(&id.to_string()))
        };
        let mut this = Self {
            tap: 0,
            device: 0,
            name,
            destroy,
        };
        // SAFETY: both are alive for the call, and it writes nothing but the number.
        let answer = unsafe { create(Retained::as_ptr(&description).cast_mut(), &mut this.tap) };
        went_well(answer)?;

        let yes: &CFType = CFBoolean::new(true).as_ref();
        let name = CFString::from_str(&this.name);
        let ours = CFString::from_str(&format!("org.itsatlas.pm.meeting.{}", this.name));
        let tap = dictionary(&[
            (kAudioSubTapUIDKey, (*id).as_ref()),
            (kAudioSubTapDriftCompensationKey, yes),
        ]);
        let taps = CFArray::from_objects(&[&*tap]);
        let device = dictionary(&[
            (kAudioAggregateDeviceNameKey, (*name).as_ref()),
            (kAudioAggregateDeviceUIDKey, (*ours).as_ref()),
            (kAudioAggregateDeviceTapListKey, (*taps).as_ref()),
            (kAudioAggregateDeviceTapAutoStartKey, yes),
            (kAudioAggregateDeviceIsPrivateKey, yes),
        ]);
        // SAFETY: what it reads has the keys and values <CoreAudio/AudioHardware.h> asks for.
        let answer = unsafe {
            AudioHardwareCreateAggregateDevice(device.as_opaque(), NonNull::from(&mut this.device))
        };
        went_well(answer)?;
        Ok(this)
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        // SAFETY: they are this one's, and nobody else has their numbers. Zero is none.
        unsafe {
            if self.device != 0 {
                AudioHardwareDestroyAggregateDevice(self.device);
            }
            if self.tap != 0 {
                (self.destroy)(self.tap);
            }
        }
    }
}

fn went_well(answer: i32) -> Result<(), String> {
    match answer {
        0 => Ok(()),
        no => Err(format!("macOS said no ({no}).")),
    }
}

fn dictionary(of: &[(&CStr, &CFType)]) -> CFRetained<CFDictionary<CFString, CFType>> {
    let keys: Vec<_> = of
        .iter()
        .map(|(key, _)| CFString::from_str(&key.to_string_lossy()))
        .collect();
    let keys: Vec<&CFString> = keys.iter().map(|key| &**key).collect();
    let values: Vec<&CFType> = of.iter().map(|(_, value)| *value).collect();
    CFDictionary::from_slices(&keys, &values)
}

/// The two calls, on a macOS that has them.
fn calls() -> Option<(Create, Destroy)> {
    // SAFETY: it only looks a name up in what is loaded already.
    let find = |name: &CStr| unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    let create = find(c"AudioHardwareCreateProcessTap");
    let destroy = find(c"AudioHardwareDestroyProcessTap");
    if create.is_null() || destroy.is_null() {
        return None;
    }
    // SAFETY: these are their types in <CoreAudio/AudioHardwareTapping.h>.
    unsafe {
        Some((
            std::mem::transmute::<*mut c_void, Create>(create),
            std::mem::transmute::<*mut c_void, Destroy>(destroy),
        ))
    }
}
