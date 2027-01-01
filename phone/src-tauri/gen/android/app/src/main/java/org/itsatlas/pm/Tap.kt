// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.os.ParcelFileDescriptor
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

/**
 * The sound on its way to Android's recogniser, through a pipe. A pipe that nobody reads makes whoever writes wait,
 * and the microphone can't: so the sound waits here, and one thread writes it. When the recogniser goes away in the
 * middle, the next one goes on with what that one hadn't read.
 */
class Tap {
  private val pieces = LinkedBlockingQueue<ByteArray>()
  private val lock = ReentrantLock()
  private val changed = lock.newCondition()
  private var read: ParcelFileDescriptor? = null
  private var into: OutputStream? = null
  private var over = false

  init {
    thread(name = "tap") {
      var now: OutputStream? = null
      // The last piece is empty, and nothing comes after it.
      var piece = pieces.take()
      while (piece.isNotEmpty()) {
        val next = after(now)
        if (next !== now) shut(now)
        now = next ?: break
        try {
          now.write(piece)
          piece = pieces.take()
        } catch (_: IOException) {
          // Nobody reads it any more: the same piece once more, into the next one.
          lock.withLock { if (into === now) into = null }
        }
      }
      shut(now)
      // One that was never written into.
      lock.withLock { into.takeIf { it !== now } }?.let(::shut)
    }
  }

  /** What to write into, or nothing once all is over. Waits while nobody reads. */
  private fun after(now: OutputStream?): OutputStream? =
    lock.withLock {
      while (!over && into == null) changed.await()
      if (over) null else into ?: now
    }

  private fun shut(stream: OutputStream?) {
    try {
      stream?.close()
    } catch (_: IOException) {}
  }

  /** A new pipe, for a recogniser that begins now. */
  fun open(): ParcelFileDescriptor {
    val (read, write) = ParcelFileDescriptor.createPipe()
    taken()
    lock.withLock {
      this.read = read
      into = ParcelFileDescriptor.AutoCloseOutputStream(write)
      changed.signalAll()
    }
    return read
  }

  /** The recogniser has its own hold of the pipe by now. Without ours it breaks when that one goes away. */
  fun taken() {
    lock.withLock { read.also { read = null } }?.close()
  }

  fun add(piece: ByteArray) = pieces.put(piece)

  /** That was all of the sound. */
  fun end() = pieces.put(ByteArray(0))

  /** Nobody wants the rest. */
  fun drop() {
    lock.withLock {
      over = true
      changed.signalAll()
    }
    taken()
    pieces.clear()
    end()
  }
}
