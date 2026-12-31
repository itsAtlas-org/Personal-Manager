// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm.trial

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

/**
 * The small permanent notification, and the open mail connection behind it (src/watch.rs).
 *
 * It has a process of its own (the manifest's ":mail"): the page can be left, swiped away or thrown out by
 * Android, and the connection stays. The two share only small files.
 *
 * It can also run without the connection, writing down only the battery. A night of each shows what
 * the connection costs.
 */
class WatchService : Service() {
  private lateinit var awake: PowerManager.WakeLock
  private var worker: Thread? = null
  private var network: ConnectivityManager.NetworkCallback? = null
  private var last: Network? = null
  private var state = "off"
    set(value) {
      field = value
      say(this, value)
    }

  override fun onBind(intent: Intent?) = null

  override fun onCreate() {
    super.onCreate()
    running = this
    awake =
      getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pm:mail")
        .apply { setReferenceCounted(false) }
    val channels = getSystemService(NotificationManager::class.java)
    channels.createNotificationChannel(
      NotificationChannel(STAY, "Staying connected", NotificationManager.IMPORTANCE_MIN)
    )
    channels.createNotificationChannel(
      NotificationChannel(MAIL, "New mail", NotificationManager.IMPORTANCE_HIGH)
    )
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val mode = mode(this)
    state = if (mode == "mail") "connecting" else "battery only"
    startForeground(1, standing(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    if (mode == "off") {
      stopSelf()
      return START_NOT_STICKY
    }
    alarm(this)
    if (mode == "mail" && worker == null) {
      val account = Vault.read(this)
      if (account == null) {
        onEvent("stopped", "", "no account is saved", 0)
        return START_NOT_STICKY
      }
      TrialLog.add(this, "start")
      worker = thread(name = "mail") { Native.watch(this, account.name, account.password) }
      follow()
    } else if (mode == "battery") {
      TrialLog.add(this, "battery")
    }
    return START_STICKY
  }

  /** Another network (home to the street, say) means that the old connection is dead: say so at once. */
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

  private fun knock() {
    awake.acquire(60_000)
    Native.knock()
  }

  /** The alarm went off: mail servers end a connection that says nothing for half an hour. */
  fun tick() {
    if (worker != null) knock() else TrialLog.add(this, "battery")
  }

  /** Called from Rust, on the connection's own thread. */
  @Keep
  fun onEvent(kind: String, from: String, text: String, arrived: Long) {
    when (kind) {
      "rest" -> {
        if (awake.isHeld) awake.release()
        return
      }
      "mail" -> {
        awake.acquire(10_000)
        val delay = if (arrived > 0) System.currentTimeMillis() / 1000 - arrived else null
        getSystemService(NotificationManager::class.java)
          .notify(SystemClock.elapsedRealtime().toInt(), mail(from, text))
        TrialLog.add(this, "mail", delay = delay)
        return
      }
      "listening" -> state = "connected"
      "alive" -> state = "connected"
      "lost" -> state = "trying again: $text"
      "stopped" -> state = "stopped: $text"
    }
    TrialLog.add(this, kind, why = text.ifEmpty { null })
    if (kind == "stopped") {
      setMode(this, "off")
      stopSelf()
    } else if (kind != "alive") {
      getSystemService(NotificationManager::class.java).notify(1, standing())
    }
  }

  override fun onDestroy() {
    network?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
    getSystemService(AlarmManager::class.java).cancel(bell(this))
    if (worker != null) Native.stop()
    if (awake.isHeld) awake.release()
    if (running === this) running = null
    super.onDestroy()
  }

  private fun open() =
    PendingIntent.getActivity(
      this,
      0,
      Intent(this, MainActivity::class.java),
      PendingIntent.FLAG_IMMUTABLE,
    )

  private fun standing(): Notification =
    NotificationCompat.Builder(this, STAY)
      .setSmallIcon(R.drawable.ic_note)
      .setContentTitle(if (mode(this) == "mail") "PM mail" else "PM")
      .setContentText(state.replaceFirstChar { it.uppercase() })
      .setOngoing(true)
      .setContentIntent(open())
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()

  private fun mail(from: String, subject: String): Notification =
    NotificationCompat.Builder(this, MAIL)
      .setSmallIcon(R.drawable.ic_note)
      .setContentTitle(from)
      .setContentText(subject)
      .setCategory(Notification.CATEGORY_EMAIL)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setContentIntent(open())
      .build()

  companion object {
    private const val STAY = "stay"
    private const val MAIL = "mail"
    private const val EVERY = 20 * 60_000L

    @Volatile var running: WatchService? = null

    private fun read(context: Context, name: String) =
      Shelf.read(context, name)?.decodeToString() ?: "off"

    /** `mail`, `battery` or `off`. */
    fun mode(context: Context): String = read(context, "mode")

    fun setMode(context: Context, mode: String) =
      Shelf.write(context, "mode", mode.encodeToByteArray())

    /** How it stands, in words, as last said by the service. */
    fun state(context: Context): String = read(context, "state")

    fun say(context: Context, state: String) =
      Shelf.write(context, "state", state.encodeToByteArray())

    fun run(context: Context) {
      context.startForegroundService(Intent(context, WatchService::class.java))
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
      if (alarms.canScheduleExactAlarms()) {
        alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, bell(context))
      } else {
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, bell(context))
      }
    }
  }
}

/** The alarm every twenty minutes, and the phone's start. */
class Bell : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (WatchService.mode(context) == "off") return
    val service = WatchService.running
    if (service == null) {
      WatchService.run(context)
    } else {
      WatchService.alarm(context)
      service.tick()
    }
  }
}
