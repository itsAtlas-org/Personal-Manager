// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.content.Context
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
  private const val WAY = "AES/GCM/NoPadding"
  private const val IV = 12

  private fun hardware(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(KEY, null) as? SecretKey)?.let {
      return it
    }
    val made = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    made.init(
      KeyGenParameterSpec.Builder(
          KEY,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return made.generateKey()
  }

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

  fun lock(what: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(WAY).apply { init(Cipher.ENCRYPT_MODE, hardware()) }
    return cipher.iv + cipher.doFinal(what)
  }

  fun unlock(sealed: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(WAY)
    cipher.init(Cipher.DECRYPT_MODE, hardware(), GCMParameterSpec(128, sealed, 0, IV))
    return cipher.doFinal(sealed, IV, sealed.size - IV)
  }

  fun there(context: Context) = Shelf.read(context, KEY) != null
}
