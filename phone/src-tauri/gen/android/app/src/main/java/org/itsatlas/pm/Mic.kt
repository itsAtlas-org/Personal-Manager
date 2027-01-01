// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import kotlin.concurrent.thread
import kotlin.math.log10
import kotlin.math.sqrt

/**
 * PM's own ear on the microphone, for when the engine is to tell whose voice it is. Only one app, and one part of
 * it, can have the microphone: so PM records, hands the sound to the engine (src-tauri/src/phone/voice.rs), which
 * keeps it in memory until it is judged, and to `Tap`, from which Android's recogniser makes the words.
 *
 * `take` is the recording's number with the engine. `loud` is told how loud it is, in Android's own measure of
 * about -2 to 10, and `broke` that the microphone went away. Both come from a thread of its own.
 */
class Mic(
  private val take: Int,
  private val tap: Tap?,
  private val loud: (Float) -> Unit,
  private val broke: () -> Unit,
) {
  @Volatile private var going = true
  @Volatile private var whole = false

  init {
    thread(name = "mic") {
      val fine =
        try {
          listen()
        } catch (_: RuntimeException) {
          false
        }
      // What was said until then stands, whatever went wrong.
      Native.recorded(take, whole || (going && !fine))
      tap?.end()
      if (going && !fine) broke()
    }
  }

  @SuppressLint("MissingPermission") // PhonePlugin has asked.
  private fun listen(): Boolean {
    val least =
      AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val mic =
      AudioRecord(
        MediaRecorder.AudioSource.VOICE_RECOGNITION,
        RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        // Half a second, for when the phone is busy.
        maxOf(least, RATE),
      )
    try {
      if (mic.state != AudioRecord.STATE_INITIALIZED) return false
      mic.startRecording()
      val piece = ByteArray(PIECE)
      while (going) {
        val got = mic.read(piece, 0, piece.size)
        if (got <= 0) return false
        Native.heard(take, piece, got)
        tap?.add(piece.copyOf(got))
        loud(level(piece, got))
      }
      mic.stop()
      piece.fill(0)
      return true
    } finally {
      mic.release()
    }
  }

  /** The person has finished: what was said is judged. */
  fun stop() {
    whole = true
    going = false
  }

  /** What was said is thrown away. */
  fun drop() {
    going = false
  }

  companion object {
    const val RATE = 16_000
    /** A tenth of a second, in bytes. */
    private const val PIECE = RATE / 10 * 2

    /** Somebody who speaks is at about -45 to -15 decibels here, and a quiet room under -60. */
    private fun level(piece: ByteArray, size: Int): Float {
      var sum = 0.0
      for (i in 0 until size - 1 step 2) {
        val sample = (piece[i + 1].toInt() shl 8) or (piece[i].toInt() and 255)
        sum += sample.toDouble() * sample
      }
      val decibels = 20 * log10(sqrt(sum / (size / 2)) / 32768 + 1e-5)
      return ((decibels + 60) / 45 * 12 - 2).coerceIn(-2.0, 10.0).toFloat()
    }
  }
}
