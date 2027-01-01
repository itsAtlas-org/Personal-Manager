// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import androidx.core.app.NotificationCompat

/**
 * Keeps PM going while nobody looks at it, so that its link with the computer stays (src-tauri/src/linked).
 * Only when the person asked for that. It keeps the phone from stopping PM, not from sleeping: what changes
 * meanwhile on the computer arrives when the phone next wakes. Swiping PM away ends it until PM is opened.
 */
class LinkService : Service() {
  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    getSystemService(NotificationManager::class.java)
      .createNotificationChannel(
        NotificationChannel(LINK, "Linked with your computer", NotificationManager.IMPORTANCE_LOW)
          .apply { setShowBadge(false) }
      )
    val note =
      NotificationCompat.Builder(this, LINK)
        .setSmallIcon(R.drawable.ic_note)
        .setContentTitle("Linked with your computer")
        .setContentText("What changes there is here at once, and the other way round")
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setContentIntent(WatchService.open(this, 0))
        .build()
    startForeground(ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    // It can be switched off before Android came round to starting this.
    if (!wanted) stopSelf()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    wanted = false
    super.onDestroy()
  }

  override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()

  companion object {
    private const val LINK = "link"
    private const val ID = 4
    private var wanted = false

    /** On the main thread, with PM on the screen: Android starts nothing for an app out of sight. */
    fun keep(context: Context, on: Boolean) {
      if (on == wanted) return
      val intent = Intent(context, LinkService::class.java)
      try {
        if (on) context.startForegroundService(intent) else context.stopService(intent)
        wanted = on
      } catch (_: IllegalStateException) {
        // Out of sight already. The page asks again the next time PM comes up.
      }
    }
  }
}
