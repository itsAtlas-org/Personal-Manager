// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.StatusBarManager
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.view.View
import android.widget.RemoteViews
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.json.JSONObject

/**
 * PM outside of PM: what is coming on the home screen, buttons beside it, and a tile in the quick settings.
 * Nothing here reads PM's store. The page writes down what the home screen may show (ui/home.js), and only
 * while it is there.
 */
object Home {
  private const val WHAT = "home"

  fun read(context: Context) =
    JSONObject(Shelf.read(context, WHAT)?.decodeToString()?.ifEmpty { null } ?: "{}")

  fun keep(context: Context, what: JSONObject) {
    Shelf.write(context, WHAT, what.toString().encodeToByteArray())
    again(context)
  }

  fun drop(context: Context) = Shelf.drop(context, WHAT)

  /** Draw what is on the home screen once more. */
  fun again(context: Context) {
    for (kind in listOf(TodayWidget::class.java, QuickWidget::class.java))
      context.sendBroadcast(Intent(context, kind).setAction(AGAIN))
  }

  const val AGAIN = "org.itsatlas.pm.HOME"

  private fun there(context: Context, kind: Class<*>) =
    AppWidgetManager.getInstance(context)
      .getAppWidgetIds(ComponentName(context, kind))
      .isNotEmpty()

  fun status(context: Context): JSONObject =
    JSONObject()
      .put("today", there(context, TodayWidget::class.java))
      .put("quick", there(context, QuickWidget::class.java))
      .put("tile", Build.VERSION.SDK_INT >= 33)

  /** Android's own question, where to put it. False where the home screen takes none from an app. */
  fun pin(context: Context, what: String): Boolean {
    if (what == "tile") {
      if (Build.VERSION.SDK_INT < 33) return false
      context
        .getSystemService(StatusBarManager::class.java)
        .requestAddTileService(
          ComponentName(context, SpeakTile::class.java),
          context.getString(R.string.speak),
          Icon.createWithResource(context, R.drawable.ic_mic),
          context.mainExecutor,
        ) {}
      return true
    }
    val kind = if (what == "today") TodayWidget::class.java else QuickWidget::class.java
    val home = AppWidgetManager.getInstance(context)
    return home.isRequestPinAppWidgetSupported &&
      home.requestPinAppWidget(ComponentName(context, kind), null, null)
  }

  /** PM with `what` begun: "speak", "note", "task", "mail", "event" or "day". */
  fun begin(context: Context, what: String): PendingIntent =
    WatchService.open(context, "do $what".hashCode(), "do" to what)
}

/** The colours of the look that PM has, by day and by night. */
private class Ink(context: Context) {
  private val said = Home.read(context)

  private fun of(mode: String, name: String, or: String) =
    Color.parseColor(said.optJSONObject(mode)?.optString(name)?.ifEmpty { null } ?: or)

  fun set(views: RemoteViews, id: Int, how: String, name: String, day: String, night: String) =
    views.setColorInt(id, how, of("light", name, day), of("dark", name, night))

  fun ground(views: RemoteViews) =
    set(views, R.id.ground, "setColorFilter", "bg", "#FCFAF3", "#15171C")

  fun text(views: RemoteViews, id: Int) =
    set(views, id, "setTextColor", "ink", "#1B2440", "#F2F2F0")

  fun quiet(views: RemoteViews, id: Int) =
    set(views, id, "setTextColor", "ink2", "#4C5266", "#C2C4CC")

  fun icon(views: RemoteViews, id: Int) =
    set(views, id, "setColorFilter", "accent", "#2A4B9B", "#A9C1FF")
}

/** A widget that draws all of its kind alike, when Android asks and when the page does. */
abstract class OwnWidget : AppWidgetProvider() {
  abstract fun draw(context: Context): RemoteViews

  override fun onUpdate(context: Context, home: AppWidgetManager, ids: IntArray) {
    if (ids.isNotEmpty()) home.updateAppWidget(ids, draw(context))
  }

  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    if (intent.action != Home.AGAIN) return
    val home = AppWidgetManager.getInstance(context)
    onUpdate(context, home, home.getAppWidgetIds(ComponentName(context, javaClass)))
  }
}

/** The events from now on, by day. */
class TodayWidget : OwnWidget() {
  override fun onDisabled(context: Context) = Home.drop(context)

  override fun draw(context: Context): RemoteViews {
    val ink = Ink(context)
    val zone = ZoneId.systemDefault()
    val now = System.currentTimeMillis()
    val today = LocalDate.now(zone)
    val said = Home.read(context)
    val all = said.optJSONArray("list")
    val coming =
      (0 until (all?.length() ?: 0)).map { all!!.getJSONObject(it) }.filter { it.getLong("to") > now }
    val views = RemoteViews(context.packageName, R.layout.home_today)
    ink.ground(views)
    ink.text(views, R.id.title)
    ink.quiet(views, R.id.empty)
    for (button in listOf(R.id.add, R.id.speak)) ink.icon(views, button)
    views.setTextViewText(R.id.title, name(today, today))
    views.setTextViewText(
      R.id.empty,
      context.getString(if (all == null) R.string.home_wait else R.string.home_empty),
    )
    views.setOnClickPendingIntent(R.id.title, Home.begin(context, "day"))
    views.setOnClickPendingIntent(R.id.empty, Home.begin(context, "day"))
    views.setOnClickPendingIntent(R.id.add, Home.begin(context, "event"))
    views.setOnClickPendingIntent(R.id.speak, Home.begin(context, "speak"))
    val items = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(2)
    var on = today
    for ((number, one) in coming.withIndex()) {
      val from = Instant.ofEpochMilli(one.getLong("from")).atZone(zone).toLocalDate()
      // What began before today belongs to today.
      val day = maxOf(from, today)
      if (day != on) {
        on = day
        val head = RemoteViews(context.packageName, R.layout.home_day)
        ink.quiet(head, R.id.day)
        head.setTextViewText(R.id.day, name(day, today))
        items.addItem(-1L - number, head)
      }
      val row = RemoteViews(context.packageName, R.layout.home_event)
      ink.text(row, R.id.title)
      ink.quiet(row, R.id.text)
      row.setInt(R.id.bar, "setColorFilter", Color.parseColor(one.getString("color")))
      row.setTextViewText(R.id.title, one.getString("title"))
      row.setTextViewText(R.id.text, one.getString("text"))
      row.setOnClickFillInIntent(R.id.row, Intent().putExtra("pm.event", one.getString("id")))
      items.addItem(number.toLong(), row)
    }
    views.setRemoteAdapter(R.id.list, items.build())
    views.setEmptyView(R.id.list, R.id.empty)
    views.setPendingIntentTemplate(
      R.id.list,
      // Each row puts its event in, so this one can be changed. It names PM itself, and so can't go elsewhere.
      PendingIntent.getActivity(
        context,
        "list".hashCode(),
        Intent(context, MainActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      ),
    )
    // Again once the next event is over, and when the day is.
    val midnight = today.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
    val next = minOf(midnight, coming.minOfOrNull { it.getLong("to") } ?: midnight)
    context
      .getSystemService(AlarmManager::class.java)
      .set(
        AlarmManager.RTC,
        next + 1000,
        PendingIntent.getBroadcast(
          context,
          0,
          Intent(context, TodayWidget::class.java).setAction(Home.AGAIN),
          PendingIntent.FLAG_IMMUTABLE,
        ),
      )
    return views
  }

  private fun name(day: LocalDate, today: LocalDate): String {
    val date = day.format(DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.UK))
    return if (day == today.plusDays(1)) "Tomorrow, $date" else date
  }
}

/** Four buttons: speak a note, write one, a task, a mail. */
class QuickWidget : OwnWidget() {
  override fun draw(context: Context): RemoteViews {
    val ink = Ink(context)
    val views = RemoteViews(context.packageName, R.layout.home_quick)
    ink.ground(views)
    val buttons =
      listOf(
        R.id.speak to "speak",
        R.id.note to "note",
        R.id.task to "task",
        R.id.mail to "mail",
      )
    for ((id, what) in buttons) {
      ink.icon(views, id)
      views.setOnClickPendingIntent(id, Home.begin(context, what))
      views.setViewVisibility(id, View.VISIBLE)
    }
    return views
  }
}

/** "Speak a note" in the quick settings. */
class SpeakTile : TileService() {
  override fun onStartListening() {
    // A button, not a switch: it is never on.
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      updateTile()
    }
  }

  override fun onClick() {
    if (isLocked) unlockAndRun { begin() } else begin()
  }

  @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated")
  private fun begin() {
    if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(Home.begin(this, "speak"))
    else
      startActivityAndCollapse(
        Intent(this, MainActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
          .putExtra("pm.do", "speak")
      )
  }
}
