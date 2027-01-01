// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract.Data
import android.provider.ContactsContract.PhoneLookup
import android.telephony.PhoneNumberUtils
import android.telephony.TelephonyManager
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * Who can be written to on WhatsApp, Signal and Telegram. Each of them leaves a row of its own beside the
 * people it knows in the phone's contacts, and opening that row opens the chat. PM looks up the numbers of one
 * person at a time. It keeps nothing of it, and reads no message: Android shows those to no other app.
 */
object Chats {
  /** What kind of row each app leaves. */
  private val ROWS =
    mapOf(
      "vnd.android.cursor.item/vnd.com.whatsapp.profile" to "WhatsApp",
      "vnd.android.cursor.item/vnd.org.thoughtcrime.securesms.contact" to "Signal",
      "vnd.android.cursor.item/vnd.org.telegram.messenger.android.profile" to "Telegram",
    )
  private val WHATSAPP = Regex("""(\d{7,15})@s\.whatsapp\.net""")
  private val ABROAD = Regex("""\+\d[\d\s().-]{5,}\d""")

  fun allowed(context: Context) =
    context.checkSelfPermission(Manifest.permission.READ_CONTACTS) ==
      PackageManager.PERMISSION_GRANTED

  /** The chats behind these `numbers`: the app, its row, and which of the numbers it is. */
  fun of(context: Context, numbers: List<String>): JSONArray {
    val found = JSONArray()
    if (!allowed(context) || numbers.isEmpty()) return found
    val country = country(context)
    // An app that doesn't say the number on its row is believed where the phone's own contacts have it.
    val known by lazy { numbers.associateWith { contactsWith(context, it) } }
    val seen = mutableSetOf<Pair<String, String>>()
    context.contentResolver
      .query(
        Data.CONTENT_URI,
        arrayOf(Data._ID, Data.MIMETYPE, Data.DATA1, Data.DATA3, Data.CONTACT_ID),
        "${Data.MIMETYPE} IN (${ROWS.keys.joinToString { "?" }})",
        ROWS.keys.toTypedArray(),
        Data._ID,
      )
      ?.use {
        while (it.moveToNext()) {
          val app = ROWS[it.getString(1)] ?: continue
          val own = numberOn(app, it.getString(2).orEmpty(), it.getString(3).orEmpty())
          val contact = it.getLong(4)
          val number =
            numbers.find { n ->
              if (own == null) contact in known.getValue(n)
              else PhoneNumberUtils.areSamePhoneNumber(n, own, country)
            } ?: continue
          if (seen.add(app to number))
            found.put(
              JSONObject().put("app", app).put("row", it.getLong(0)).put("number", number)
            )
        }
      }
    return found
  }

  /** Telegram's first column is its own number for a person, which can look like one to call. */
  private fun numberOn(app: String, first: String, third: String): String? =
    WHATSAPP.find(first)?.let { "+${it.groupValues[1]}" }
      ?: ABROAD.find(first)?.value
      ?: ABROAD.find(third)?.value
      ?: first.takeIf { app == "Signal" && it.any(Char::isDigit) }

  private fun contactsWith(context: Context, number: String): Set<Long> {
    val ids = mutableSetOf<Long>()
    context.contentResolver
      .query(
        Uri.withAppendedPath(PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number)),
        arrayOf(PhoneLookup.CONTACT_ID),
        null,
        null,
        null,
      )
      ?.use { while (it.moveToNext()) ids.add(it.getLong(0)) }
    return ids
  }

  /** Where a number without its country belongs: at home, also on a journey. */
  private fun country(context: Context): String {
    val phone = context.getSystemService(TelephonyManager::class.java)
    return listOf(phone?.simCountryIso, phone?.networkCountryIso, Locale.getDefault().country)
      .firstOrNull { !it.isNullOrEmpty() }
      .orEmpty()
      .uppercase(Locale.ROOT)
  }

  /** What opens the chat of a `row`, or nothing when the row isn't one of a chat any more. */
  fun open(context: Context, row: Long): Intent? {
    if (!allowed(context)) return null
    val at = ContentUris.withAppendedId(Data.CONTENT_URI, row)
    val kind =
      context.contentResolver.query(at, arrayOf(Data.MIMETYPE), null, null, null)?.use {
        if (it.moveToFirst()) it.getString(0) else null
      }
    return if (kind in ROWS) Intent(Intent.ACTION_VIEW).setDataAndType(at, kind) else null
  }
}
