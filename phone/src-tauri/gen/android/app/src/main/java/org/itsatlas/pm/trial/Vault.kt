// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm.trial

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** The mail account, encrypted with a key that never leaves the phone's secure hardware. */
object Vault {
  data class Account(val name: String, val password: String)

  private const val KEY = "mail-account"
  private const val WAY = "AES/GCM/NoPadding"

  private fun prefs(context: Context) = context.getSharedPreferences("vault", Context.MODE_PRIVATE)

  private fun key(): SecretKey {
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

  fun keep(context: Context, account: Account) {
    val cipher = Cipher.getInstance(WAY).apply { init(Cipher.ENCRYPT_MODE, key()) }
    val plain = JSONObject().put("name", account.name).put("password", account.password)
    val sealed = cipher.iv + cipher.doFinal(plain.toString().toByteArray())
    prefs(context).edit().putString(KEY, Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
  }

  fun read(context: Context): Account? =
    runCatching {
        val sealed = Base64.decode(prefs(context).getString(KEY, null), Base64.NO_WRAP)
        val cipher = Cipher.getInstance(WAY)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, 12))
        val plain = JSONObject(String(cipher.doFinal(sealed, 12, sealed.size - 12)))
        Account(plain.getString("name"), plain.getString("password"))
      }
      .getOrNull()

  fun forget(context: Context) {
    prefs(context).edit().remove(KEY).apply()
    runCatching { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(KEY) }
  }
}
