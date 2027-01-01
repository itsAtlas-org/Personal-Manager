// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.content.Context
import androidx.annotation.Keep
import java.io.File

/** The way into PM's Rust code from Android's own (phone/src-tauri/src/android.rs has the other side). */
@Keep
object Native {
  init {
    System.loadLibrary("pm_phone_lib")
  }

  /** Give Rust what locks the secrets, before anything asks for one. In each process once. */
  fun open(context: Context) {
    val key = Keys.open(context)
    try {
      open(File(context.filesDir, "keys").path, key)
    } finally {
      key.fill(0)
    }
  }

  @JvmStatic private external fun open(dir: String, key: ByteArray)

  /** Hold the mail connections open, and return once they are over. `list` is what the page wrote. */
  @JvmStatic external fun watch(service: WatchService, list: String)

  /** Ask the connections whether they are still there. */
  @JvmStatic external fun knock()

  @JvmStatic external fun stop()

  /** The phone has another network, or another address in it (src-tauri/src/phone/links.rs). */
  @JvmStatic external fun network()
}
