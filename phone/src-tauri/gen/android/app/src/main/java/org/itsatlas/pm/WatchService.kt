// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.PowerManager
import android.os.SystemClock
import androidx.annotation.Keep
import androidx.core.app.NotificationCompat
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/**
 * The small permanent notification, and the open mail connections behind it
 * (src-tauri/src/phone/watch.rs), one for each account the person wants to hear from at once.
 *
 * It has a process of its own (the manifest's ":mail"): the page can be left, swiped away or thrown out by
 * Android, and the connections stay. The two share only small files.
 */
class WatchService : Service() {
  private lateinit var awake: PowerManager.WakeLock
  private var worker: Thread? = null
  private var network: ConnectivityManager.NetworkCallback? = null
  private var last: Network? = null

  /** How each account stands: "connecting", "connected", "trying again: …" or "stopped: …". */
  private val states = JSONObject()

  override fun onBind(intent: Intent?) = null

  override fun onCreate() {
    super.onCreate()
    running = this
    awake =
      getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pm:mail")
        .apply { setReferenceCounted(false) }
    val channels = getSystemService(NotificationManager::class.java)
    // Android never raises a channel that is there: the first one was so quiet that it hardly showed.
    channels.deleteNotificationChannel("stay")
    channels.createNotificationChannel(
      NotificationChannel(STAY, "Staying connected", NotificationManager.IMPORTANCE_LOW).apply {
        setShowBadge(false)
      }
    )
    mailChannel(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val list = list(this)
    startForeground(1, standing(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    if (list.length() == 0) {
      stopSelf()
      return START_NOT_STICKY
    }
    alarm(this)
    if (worker == null) {
      for (i in 0 until list.length()) {
        states.put(list.getJSONObject(i).getString("account"), "connecting")
      }
      tellState()
      worker =
        thread(name = "mail") {
          try {
            Native.open(this)
            Native.watch(this, list.toString())
          } catch (_: IllegalStateException) {
            // The keys couldn't be opened just now. The next alarm starts it again.
          }
          worker = null
        }
      if (network == null) follow()
    }
    return START_STICKY
  }

  /** Another network (home to the street, say) means that the old connections are dead: say so at once. */
  private fun follow() {
    val callback =
      object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(now: Network) {
          if (last != null && last != now) knock()
          last = now
        }
      }
    getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(callback)
    network = callback
  }

  /** Also on the alarm: mail servers end a connection that says nothing for half an hour. */
  fun knock() {
    awake.acquire(60_000)
    Native.knock()
  }

  /** Called from Rust, on the connections' own thread, with what `Told` in watch.rs holds. */
  @Keep
  fun onEvent(event: String) {
    val told = JSONObject(event)
    val account = told.getString("account")
    val text = told.optString("text")
    when (told.getString("kind")) {
      "rest" -> if (awake.isHeld) awake.release()
      "mail" -> {
        awake.acquire(10_000)
        came(account, told.optString("from"), text, told.optString("id"))
        sendBroadcast(Intent(CAME).setPackage(packageName).putExtra("account", account))
      }
      "listening",
      "alive" -> stand(account, "connected")
      "lost" -> stand(account, "trying again: $text")
      "stopped" -> stand(account, "stopped: $text")
    }
  }

  private fun stand(account: String, how: String) {
    if (states.optString(account) == how) return
    states.put(account, how)
    tellState()
    getSystemService(NotificationManager::class.java).notify(1, standing())
  }

  private fun tellState() = Shelf.write(this, STATE, states.toString().encodeToByteArray())

  override fun onDestroy() {
    network?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
    getSystemService(AlarmManager::class.java).cancel(bell(this))
    if (worker != null) Native.stop()
    if (awake.isHeld) awake.release()
    if (running === this) running = null
    super.onDestroy()
  }

  private fun standing(): Notification {
    val all = states.keys().asSequence().map { states.getString(it) }.toList()
    val on = all.count { it == "connected" }
    val stopped = all.any { it.startsWith("stopped") }
    return NotificationCompat.Builder(this, STAY)
      .setSmallIcon(R.drawable.ic_note)
      .setContentTitle("PM mail")
      .setContentText(
        when {
          stopped -> "One account needs you to sign in again"
          on == all.size && on > 0 -> "Connected"
          on > 0 -> "$on of ${all.size} accounts connected"
          else -> "Connecting"
        }
      )
      .setOngoing(true)
      .setContentIntent(open(this, 0))
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  private fun came(account: String, from: String, subject: String, id: String) {
    val number = if (id.isEmpty()) SystemClock.elapsedRealtime().toInt() else id.hashCode()
    val note =
      NotificationCompat.Builder(this, MAIL)
        .setSmallIcon(R.drawable.ic_note)
        .setContentTitle(from)
        .setContentText(subject)
        .setSubText(account)
        .setCategory(Notification.CATEGORY_EMAIL)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setAutoCancel(true)
        .setContentIntent(open(this, number, "mail" to id, "account" to account))
        .build()
    getSystemService(NotificationManager::class.java).notify("mail", number, note)
  }

  companion object {
    const val CAME = "org.itsatlas.pm.MAIL_CAME"
    private const val STAY = "connected"
    private const val MAIL = "mail"
    private const val LIST = "watch"
    private const val STATE = "state"
    private const val EVERY = 20 * 60_000L

    @Volatile var running: WatchService? = null

    /** The accounts to stay connected to, as the page wrote them (`Watched` in watch.rs). */
    fun list(context: Context) =
      JSONArray(Shelf.read(context, LIST)?.decodeToString()?.ifEmpty { null } ?: "[]")

    fun setList(context: Context, list: JSONArray) =
      Shelf.write(context, LIST, list.toString().encodeToByteArray())

    fun states(context: Context) =
      JSONObject(Shelf.read(context, STATE)?.decodeToString()?.ifEmpty { null } ?: "{}")

    private fun mailChannel(context: Context) =
      context
        .getSystemService(NotificationManager::class.java)
        .createNotificationChannel(
          NotificationChannel(MAIL, "New mail", NotificationManager.IMPORTANCE_HIGH)
        )

    /** Whether the person turned the notifications of new mail off in Android's settings. */
    fun hushed(context: Context) =
      context
        .getSystemService(NotificationManager::class.java)
        .getNotificationChannel(MAIL)
        ?.importance == NotificationManager.IMPORTANCE_NONE

    /** What a new mail looks and sounds like, so that somebody can see whether it comes. */
    fun example(context: Context) {
      mailChannel(context)
      val note =
        NotificationCompat.Builder(context, MAIL)
          .setSmallIcon(R.drawable.ic_note)
          .setContentTitle("New mail looks like this")
          .setContentText("PM can show notifications on this phone.")
          .setCategory(Notification.CATEGORY_EMAIL)
          .setAutoCancel(true)
          .setContentIntent(open(context, 2))
          .build()
      context.getSystemService(NotificationManager::class.java).notify("example", 2, note)
    }

    fun run(context: Context) {
      context.startForegroundService(Intent(context, WatchService::class.java))
    }

    /** Open PM, on something if `about` says so. MainActivity hands it to the page. */
    fun open(context: Context, number: Int, vararg about: Pair<String, String>): PendingIntent {
      val intent =
        Intent(context, MainActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      for ((name, value) in about) intent.putExtra("pm.$name", value)
      return PendingIntent.getActivity(
        context,
        number,
        intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    }

    private fun bell(context: Context) =
      PendingIntent.getBroadcast(
        context,
        0,
        Intent(context, Bell::class.java),
        PendingIntent.FLAG_IMMUTABLE,
      )

    fun alarm(context: Context) {
      val alarms = context.getSystemService(AlarmManager::class.java)
      val at = SystemClock.elapsedRealtime() + EVERY
      // On the minute, because only then may PM start the service again from the background.
      if (alarms.canScheduleExactAlarms()) {
        alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, bell(context))
      } else {
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, bell(context))
      }
    }
  }
}

/** The alarm every twenty minutes, the phone's start, a new list of accounts, and an update of PM. */
class Bell : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != null) Reminders.set(context)
    if (intent.action == AGAIN) {
      // A fresh process reads the accounts' passes afresh. The page starts the service once this is gone.
      context.stopService(Intent(context, WatchService::class.java))
      android.os.Process.killProcess(android.os.Process.myPid())
      return
    }
    if (WatchService.list(context).length() == 0) return
    val service = WatchService.running
    if (service == null) {
      WatchService.run(context)
    } else {
      WatchService.alarm(context)
      service.onStartCommand(null, 0, 0)
      service.knock()
    }
  }

  companion object {
    const val AGAIN = "org.itsatlas.pm.AGAIN"
  }
}
