// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm.trial

import androidx.annotation.Keep

/** The way into PM's Rust code from Android's own (src/lib.rs has the other side). */
@Keep
object Native {
  init {
    System.loadLibrary("pm_phone_lib")
  }

  /** Hold the mail connection open, and return once it is over. */
  @JvmStatic external fun watch(service: WatchService, name: String, password: String)

  /** Ask the connection whether it is still there. */
  @JvmStatic external fun knock()

  @JvmStatic external fun stop()
}
