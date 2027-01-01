// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The 32 bytes that lock PM's secrets (src-tauri/src/phone/keyring.rs), kept locked themselves with a key
 * that is made in the phone's secure hardware and never leaves it.
 */
object Keys {
  private const val KEY = "pm-keys"
  private const val VOICE = "pm-voice"
  private const val WAY = "AES/GCM/NoPadding"
  private const val IV = 12

  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun kept(name: String) = store().getKey(name, null) as? SecretKey

  /** `unlocked`: of use only while the phone is. */
  private fun make(name: String, unlocked: Boolean = false): SecretKey {
    val made = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    made.init(
      KeyGenParameterSpec.Builder(
          name,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUnlockedDeviceRequired(unlocked)
        .build()
    )
    return made.generateKey()
  }

  private fun hardware() = kept(KEY) ?: make(KEY)

  /**
   * Made at the very first start. If they are there and can't be opened, this throws: new ones would
   * leave everything PM has unreadable for good, and the next start may well work.
   */
  fun open(context: Context): ByteArray {
    Shelf.read(context, KEY)?.let {
      return unlock(it)
    }
    val fresh = ByteArray(32).also { SecureRandom().nextBytes(it) }
    Shelf.write(context, KEY, lock(fresh))
    return fresh
  }

  fun lock(what: ByteArray) = lock(what, hardware())

  fun unlock(sealed: ByteArray) = unlock(sealed, hardware())

  private fun lock(what: ByteArray, with: SecretKey): ByteArray {
    val cipher = Cipher.getInstance(WAY).apply { init(Cipher.ENCRYPT_MODE, with) }
    return cipher.iv + cipher.doFinal(what)
  }

  private fun unlock(sealed: ByteArray, with: SecretKey): ByteArray {
    val cipher = Cipher.getInstance(WAY)
    cipher.init(Cipher.DECRYPT_MODE, with, GCMParameterSpec(128, sealed, 0, IV))
    return cipher.doFinal(sealed, IV, sealed.size - IV)
  }

  /**
   * What opens the person's voice (src-tauri/src/phone/hardware.rs), with a new key each time: what the one before
   * locked is gone for good. While the phone is locked the key opens nothing, where Android can be relied on for
   * that: before Android 15 such a key could stop working after a fingerprint.
   */
  fun lockVoice(what: ByteArray): ByteArray {
    forgetVoice()
    return try {
      lock(what, make(VOICE, unlocked = Build.VERSION.SDK_INT >= 35))
    } catch (_: Exception) {
      lock(what, make(VOICE))
    }
  }

  fun openVoice(sealed: ByteArray) = unlock(sealed, kept(VOICE)!!)

  fun forgetVoice() = store().deleteEntry(VOICE)

  fun there(context: Context) = Shelf.read(context, KEY) != null
}
