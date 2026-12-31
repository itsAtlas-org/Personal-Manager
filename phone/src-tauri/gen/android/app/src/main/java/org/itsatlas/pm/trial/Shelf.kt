// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm.trial

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.IOException

/**
 * Small files that the page's process and the mail connection's process both read. Android's own
 * preferences don't do for that: each process keeps a copy of its own.
 */
object Shelf {
  private fun file(context: Context, name: String) = AtomicFile(File(context.filesDir, name))

  fun read(context: Context, name: String): ByteArray? =
    try {
      file(context, name).readFully()
    } catch (_: IOException) {
      null
    }

  fun write(context: Context, name: String, what: ByteArray) {
    val file = file(context, name)
    val out = file.startWrite()
    out.write(what)
    file.finishWrite(out)
  }

  fun drop(context: Context, name: String) = file(context, name).delete()
}
