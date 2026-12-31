// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm.trial

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class WatchArgs {
  lateinit var mode: String
  var name: String? = null
  var password: String? = null
}

@InvokeArg
class SpeakArgs {
  lateinit var channel: Channel
  var language: String? = null
}

@InvokeArg
class ShareArgs {
  lateinit var text: String
}

/** What the trial's page asks of the phone. */
@TauriPlugin(
  permissions =
    [
      Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
      Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
    ]
)
class PhonePlugin(private val activity: Activity) : Plugin(activity) {
  private var ears: SpeechRecognizer? = null

  // --- the mail connection -----------------------------------------------------------------------

  @Command
  fun status(invoke: Invoke) {
    val power = activity.getSystemService(PowerManager::class.java)
    val mode = WatchService.mode(activity)
    val said = WatchService.state(activity)
    val there =
      activity.getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty().any {
        it.processName.endsWith(":mail")
      }
    invoke.resolve(
      JSObject()
        .put("mode", mode)
        .put(
          "state",
          when {
            mode == "off" -> if (said.startsWith("stopped")) said else "off"
            there -> said
            else -> "starting again"
          },
        )
        .put("account", Vault.read(activity)?.name)
        .put("unlimited", power.isIgnoringBatteryOptimizations(activity.packageName))
        .put("phone", "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}")
    )
  }

  @Command
  fun watch(invoke: Invoke) {
    if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
      requestPermissionForAlias("notifications", invoke, "watchAllowed")
    } else {
      watchAllowed(invoke)
    }
  }

  @PermissionCallback
  fun watchAllowed(invoke: Invoke) {
    val args = invoke.parseArgs(WatchArgs::class.java)
    val (name, password) = args.name to args.password
    if (name != null && password != null) Vault.keep(activity, Vault.Account(name, password))
    if (args.mode == "mail" && Vault.read(activity) == null) {
      invoke.reject("Type your iCloud address and an app-specific password first.")
      return
    }
    activity.stopService(Intent(activity, WatchService::class.java))
    WatchService.setMode(activity, args.mode)
    WatchService.say(activity, if (args.mode == "off") "off" else "starting")
    if (args.mode != "off") WatchService.run(activity)
    invoke.resolve()
  }

  @Command
  fun forget(invoke: Invoke) {
    WatchService.setMode(activity, "off")
    WatchService.say(activity, "off")
    activity.stopService(Intent(activity, WatchService::class.java))
    Vault.forget(activity)
    invoke.resolve()
  }

  /** Android's own question, whether PM may keep running in the background. */
  @SuppressLint("BatteryLife")
  @Command
  fun unlimited(invoke: Invoke) {
    activity.startActivity(
      Intent(
        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
        Uri.parse("package:${activity.packageName}"),
      )
    )
    invoke.resolve()
  }

  @Command fun log(invoke: Invoke) = invoke.resolve(JSObject().put("lines", TrialLog.read(activity)))

  @Command
  fun clear(invoke: Invoke) {
    TrialLog.clear(activity)
    invoke.resolve()
  }

  @Command
  fun share(invoke: Invoke) {
    val send =
      Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_TEXT, invoke.parseArgs(ShareArgs::class.java).text)
    activity.startActivity(Intent.createChooser(send, null))
    invoke.resolve()
  }

  // --- speech, on the phone itself ---------------------------------------------------------------

  @Command
  fun speak(invoke: Invoke) {
    if (getPermissionState("microphone") != PermissionState.GRANTED) {
      requestPermissionForAlias("microphone", invoke, "speakAllowed")
    } else {
      speakAllowed(invoke)
    }
  }

  @PermissionCallback
  fun speakAllowed(invoke: Invoke) {
    if (getPermissionState("microphone") != PermissionState.GRANTED) {
      invoke.reject("PM may not use the microphone.")
      return
    }
    if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)) {
      invoke.reject("This phone has no speech recognition of its own.")
      return
    }
    val args = invoke.parseArgs(SpeakArgs::class.java)
    activity.runOnUiThread {
      ears?.destroy()
      val fresh = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
      ears = fresh
      fresh.setRecognitionListener(Listener(args.channel))
      val ask =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
          .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
          .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
          .putExtra(RecognizerIntent.EXTRA_LANGUAGE, args.language ?: "en-US")
          .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500)
      if (Build.VERSION.SDK_INT >= 33) {
        // The phone may still have to fetch the language. It asks the person itself.
        fresh.checkRecognitionSupport(
          ask,
          activity.mainExecutor,
          object : RecognitionSupportCallback {
            override fun onSupportResult(support: RecognitionSupport) {
              val language = args.language ?: "en-US"
              if (
                language !in support.installedOnDeviceLanguages &&
                  language in support.supportedOnDeviceLanguages
              ) {
                fresh.triggerModelDownload(ask)
                tell(args.channel, "fetching")
              }
            }

            override fun onError(error: Int) {}
          },
        )
      }
      fresh.startListening(ask)
    }
    invoke.resolve()
  }

  @Command
  fun quiet(invoke: Invoke) {
    activity.runOnUiThread { ears?.stopListening() }
    invoke.resolve()
  }

  private fun tell(channel: Channel, kind: String, text: String? = null, code: Int? = null) {
    channel.send(JSObject().put("kind", kind).put("text", text).put("code", code))
  }

  private inner class Listener(private val channel: Channel) : RecognitionListener {
    private fun words(results: Bundle?) =
      results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: ""

    override fun onReadyForSpeech(params: Bundle?) = tell(channel, "ready")

    override fun onBeginningOfSpeech() = tell(channel, "begin")

    override fun onPartialResults(results: Bundle?) = tell(channel, "partial", words(results))

    override fun onEndOfSpeech() = tell(channel, "end")

    override fun onResults(results: Bundle?) = tell(channel, "final", words(results))

    override fun onError(error: Int) = tell(channel, "error", code = error)

    override fun onRmsChanged(level: Float) {}

    override fun onBufferReceived(buffer: ByteArray?) {}

    override fun onEvent(type: Int, params: Bundle?) {}
  }
}
