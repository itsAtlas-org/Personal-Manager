// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.content.Context
import android.util.Base64
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import org.json.JSONObject

/**
 * A password or a pattern of PM's own, asked before PM shows anything. What is kept can't be turned back into
 * it: a slow hash, locked with the key in the phone's secure hardware, so that a copy of the file is no use
 * for trying them all elsewhere. It keeps others out of the page. What PM has on the phone is locked with
 * [Keys] with or without it, since new mail and reminders have to come while PM is closed.
 */
object Code {
  private const val FILE = "code"
  private const val TRIES = "code-tries"
  private const val ROUNDS = 310_000

  /** After so many wrong ones in a row there is a wait, and a longer one after each more. */
  private const val FREE = 5
  private val WAITS = longArrayOf(30, 60, 120, 300, 600)

  private fun kept(context: Context) =
    Shelf.read(context, FILE)?.let { JSONObject(Keys.unlock(it).decodeToString()) }

  /** "password", "pattern", or nothing when there is none. */
  fun kind(context: Context) = kept(context)?.getString("kind") ?: ""

  private fun hash(code: String, salt: ByteArray, rounds: Int) =
    SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
      .generateSecret(PBEKeySpec(code.toCharArray(), salt, rounds, 256))
      .encoded

  fun set(context: Context, kind: String, code: String) {
    val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
    val what =
      JSONObject()
        .put("kind", kind)
        .put("salt", text(salt))
        .put("rounds", ROUNDS)
        .put("hash", text(hash(code, salt, ROUNDS)))
    Shelf.write(context, FILE, Keys.lock(what.toString().encodeToByteArray()))
    Shelf.drop(context, TRIES)
  }

  fun drop(context: Context) {
    Shelf.drop(context, FILE)
    Shelf.drop(context, TRIES)
  }

  /** How many seconds are left before another try. The longest wait at most, whatever the clock was set to. */
  private fun left(tries: JSONObject) =
    ((tries.optLong("until") - System.currentTimeMillis() + 999) / 1000).coerceIn(0, WAITS.last())

  /** 0 when it is the right one, else the seconds to wait before the next try, or -1 for none. */
  @Synchronized
  fun wrong(context: Context, code: String): Long {
    val kept = kept(context) ?: return 0
    val tries =
      JSONObject(Shelf.read(context, TRIES)?.decodeToString()?.ifEmpty { null } ?: "{}")
    left(tries).let { if (it > 0) return it }
    val right =
      MessageDigest.isEqual(
        hash(code, bytes(kept.getString("salt")), kept.getInt("rounds")),
        bytes(kept.getString("hash")),
      )
    if (right) {
      Shelf.drop(context, TRIES)
      return 0
    }
    val count = tries.optInt("count") + 1
    tries.put("count", count)
    if (count >= FREE) {
      val wait = WAITS[(count - FREE).coerceAtMost(WAITS.size - 1)]
      tries.put("until", System.currentTimeMillis() + wait * 1000)
    }
    Shelf.write(context, TRIES, tries.toString().encodeToByteArray())
    return left(tries).let { if (it > 0) it else -1 }
  }

  private fun text(what: ByteArray) = Base64.encodeToString(what, Base64.NO_WRAP)

  private fun bytes(what: String) = Base64.decode(what, Base64.NO_WRAP)
}
