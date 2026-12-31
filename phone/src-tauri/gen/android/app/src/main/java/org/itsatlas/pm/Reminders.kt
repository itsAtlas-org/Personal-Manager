// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reminders of what is in the calendar. The page writes the ones of the next weeks down, `{id, at, title,
 * text}` with `at` in milliseconds; Android's own alarm rings for each, with PM asleep or thrown out.
 */
object Reminders {
  private const val LIST = "reminders"
  private const val CHANNEL = "events"

  /** Something older than this is no longer worth a sound (the phone was off, say). */
  private const val LATE = 30 * 60_000L

  private fun read(context: Context): List<JSONObject> {
    val all = JSONArray(Shelf.read(context, LIST)?.decodeToString()?.ifEmpty { null } ?: "[]")
    return (0 until all.length()).map { all.getJSONObject(it) }
  }

  fun keep(context: Context, list: JSONArray) {
    Shelf.write(context, LIST, list.toString().encodeToByteArray())
    set(context)
  }

  /** One alarm, for the next of them. */
  fun set(context: Context) {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val ring =
      PendingIntent.getBroadcast(
        context,
        1,
        Intent(context, Ring::class.java),
        PendingIntent.FLAG_IMMUTABLE,
      )
    val next = read(context).minOfOrNull { it.getLong("at") }
    when {
      next == null -> alarms.cancel(ring)
      alarms.canScheduleExactAlarms() ->
        alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, ring)
      else -> alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, ring)
    }
  }

  fun ring(context: Context) {
    val now = System.currentTimeMillis()
    val (due, later) = read(context).partition { it.getLong("at") <= now }
    val notes = context.getSystemService(NotificationManager::class.java)
    notes.createNotificationChannel(
      NotificationChannel(CHANNEL, "Calendar", NotificationManager.IMPORTANCE_HIGH)
    )
    for (one in due) {
      if (now - one.getLong("at") > LATE) continue
      val id = one.getString("id")
      notes.notify(
        "event",
        id.hashCode(),
        NotificationCompat.Builder(context, CHANNEL)
          .setSmallIcon(R.drawable.ic_note)
          .setContentTitle(one.getString("title"))
          .setContentText(one.optString("text"))
          .setCategory(Notification.CATEGORY_EVENT)
          .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
          .setAutoCancel(true)
          .setContentIntent(WatchService.open(context, id.hashCode(), "event" to id))
          .build(),
      )
    }
    keep(context, JSONArray(later))
  }
}

class Ring : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = Reminders.ring(context)
}
