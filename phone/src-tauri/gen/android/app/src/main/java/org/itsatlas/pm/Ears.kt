// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Speech into words, on the phone itself, for as long as the person wants. Android's recogniser ends
 * by itself after a pause; this then starts it again, so that a pause ends nothing. What it says goes to
 * the page as it comes (`partial`, `piece`), and the page puts the pieces together (ui/words.js).
 *
 * With `take` PM has the microphone itself, so that the engine can tell whose voice it is (`Mic`), and the
 * recogniser gets PM's sound. That takes Android 13. A pause doesn't end it then.
 *
 * Everything here runs on the main thread, as Android wants it.
 */
class Ears(
  private val context: Context,
  private val language: String,
  private val take: Int?,
  private val tell: (kind: String, text: String?, code: Int?) -> Unit,
) : RecognitionListener {
  private val main = Handler(Looper.getMainLooper())
  private var ear: SpeechRecognizer? = null
  private var wanted = true
  private var over = false
  private var told = 0L
  /** Failures in a row, without a word between them. */
  private var failed = 0
  private val tap = take?.let { Tap() }
  private var mic: Mic? = null

  private val ask =
    Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
      .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
      .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 10_000)
      .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 10_000)
      .apply {
        if (Build.VERSION.SDK_INT >= 33) {
          putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
        }
        if (Build.VERSION.SDK_INT >= 33 && tap != null) {
          putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
          putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
          putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, Mic.RATE)
          // Until the sound ends, not until somebody pauses.
          putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
        }
      }

  fun start() {
    if (take != null) {
      mic =
        Mic(
          take,
          tap,
          loud = { main.post { onRmsChanged(it) } },
          broke = { main.post { if (!over) tell("error", null, SpeechRecognizer.ERROR_AUDIO) } },
        )
    }
    listen()
    if (Build.VERSION.SDK_INT >= 33) fetchLanguage()
  }

  /** The person has finished: wait for the last words, though not for ever. */
  fun stop() {
    if (over) return
    wanted = false
    // Once PM's own sound ends, the recogniser says the rest by itself. Told to stop, it would leave that out.
    mic?.stop() ?: ear?.stopListening()
    main.postDelayed(::end, 2500)
  }

  /** Away at once, with nothing more to say. */
  fun drop() {
    over = true
    main.removeCallbacksAndMessages(null)
    ear?.destroy()
    ear = null
    // After `stop` it has closed the microphone itself, and what was said is judged.
    mic?.drop()
    tap?.drop()
  }

  private fun end() {
    if (over) return
    drop()
    tell("over", null, null)
  }

  private fun listen() {
    if (over) return
    val ear =
      ear
        ?: SpeechRecognizer.createOnDeviceSpeechRecognizer(context).also {
          it.setRecognitionListener(this)
          ear = it
        }
    if (Build.VERSION.SDK_INT >= 33 && tap != null) {
      ask.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, tap.open())
    }
    ear.startListening(ask)
  }

  private fun again(after: Long) {
    if (!wanted) return end()
    main.postDelayed(::listen, after)
  }

  /** The phone may still have to fetch the language. It asks the person itself. */
  private fun fetchLanguage() {
    if (Build.VERSION.SDK_INT < 33) return
    val asking = ear ?: return
    asking.checkRecognitionSupport(
      ask,
      context.mainExecutor,
      object : RecognitionSupportCallback {
        override fun onSupportResult(support: RecognitionSupport) {
          if (
            !over &&
              language !in support.installedOnDeviceLanguages &&
              language in support.supportedOnDeviceLanguages
          ) {
            ear?.triggerModelDownload(ask)
            tell("fetching", null, null)
          }
        }

        override fun onError(error: Int) {}
      },
    )
  }

  private fun words(results: Bundle?) =
    results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: ""

  override fun onReadyForSpeech(params: Bundle?) {
    tap?.taken()
    tell("ready", null, null)
  }

  override fun onPartialResults(results: Bundle?) {
    if (over) return
    val now = words(results)
    if (now.isEmpty()) return
    failed = 0
    tell("partial", now, null)
  }

  override fun onResults(results: Bundle?) {
    if (over) return
    failed = 0
    tell("piece", words(results), null)
    again(0)
  }

  override fun onSegmentResults(results: Bundle) {
    if (over) return
    failed = 0
    tell("piece", words(results), null)
  }

  override fun onEndOfSegmentedSession() {
    if (!over) again(0)
  }

  override fun onError(error: Int) {
    if (over) return
    // What was heard so far stands, whatever went wrong.
    tell("piece", null, null)
    val nothingSaid =
      error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
    if (!wanted || nothingSaid) return again(50)
    failed++
    if (failed > 3) {
      drop()
      return tell("error", null, error)
    }
    // Busy, or its service went away: a new one, after a moment.
    ear?.destroy()
    ear = null
    again(300L * failed)
  }

  override fun onBeginningOfSpeech() {}

  override fun onEndOfSpeech() {}

  override fun onRmsChanged(level: Float) {
    // Android says it far more often than a picture can follow.
    val now = SystemClock.uptimeMillis()
    if (over || now - told < 60) return
    told = now
    tell("level", null, (level * 10).toInt())
  }

  override fun onBufferReceived(buffer: ByteArray?) {}

  override fun onEvent(type: Int, params: Bundle?) {}
}
