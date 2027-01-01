// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import java.text.NumberFormat

/**
 * Keeps PM going while it copies old mail and nobody looks at it. The copying itself is the engine's
 * (src-tauri/src/phone/copying.rs says how far it is), in PM's own process: swiping PM away ends both, and
 * the copy goes on from there the next time PM is opened.
 */
class CopyService : Service() {
  private lateinit var awake: PowerManager.WakeLock

  override fun onBind(intent: Intent?) = null

  override fun onCreate() {
    super.onCreate()
    awake =
      getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pm:copy")
        .apply { setReferenceCounted(false) }
    getSystemService(NotificationManager::class.java)
      .createNotificationChannel(
        NotificationChannel(COPY, "Copying your mail", NotificationManager.IMPORTANCE_LOW).apply {
          setShowBadge(false)
        }
      )
    running = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent != null && !over) {
      have = intent.getIntExtra("have", 0)
      of = intent.getIntExtra("of", 0)
    }
    startForeground(ID, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    // It can be over before Android came round to starting this.
    if (over) stopSelf() else stayAwake()
    return START_NOT_STICKY
  }

  /** Longer than two reports lie apart, and no longer, so that nothing stays awake for a copy that ended. */
  private fun stayAwake() = awake.acquire(30_000)

  private fun further() {
    stayAwake()
    getSystemService(NotificationManager::class.java).notify(ID, note())
  }

  private fun note() =
    NotificationCompat.Builder(this, COPY)
      .setSmallIcon(R.drawable.ic_note)
      .setContentTitle("Copying your mail")
      .setContentText(NumberFormat.getInstance().let { "${it.format(have)} of ${it.format(of)}" })
      .setProgress(of, have, false)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(WatchService.open(this, 0))
      // Else Android shows it only ten seconds later.
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()

  override fun onDestroy() {
    running = null
    if (awake.isHeld) awake.release()
    super.onDestroy()
  }

  companion object {
    private const val COPY = "copy"
    private const val ID = 3
    private var running: CopyService? = null
    private var have = 0
    private var of = 0
    private var over = false

    /** On the main thread. `all` is 0 when everything is copied. */
    fun tell(context: Context, copied: Int, all: Int) {
      have = copied
      of = all
      over = all == 0
      val saving = context.getSystemService(PowerManager::class.java).isPowerSaveMode
      val service = running
      when {
        service != null && (all == 0 || saving) -> service.stopSelf()
        service != null -> service.further()
        all == 0 || saving -> {}
        else ->
          try {
            context.startForegroundService(
              Intent(context, CopyService::class.java).putExtra("have", copied).putExtra("of", all)
            )
          } catch (_: IllegalStateException) {
            // PM is out of sight already, where Android starts nothing. The next report tries again.
          }
      }
    }
  }
}
