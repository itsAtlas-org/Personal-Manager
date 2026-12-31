// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm.trial

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.PowerManager
import java.io.File
import org.json.JSONObject

/**
 * What the trial measures, one line for each thing that happened, in a file only this app can read.
 * Never who wrote or what about.
 */
object TrialLog {
  private fun file(context: Context) = File(context.filesDir, "trial.jsonl")

  @Synchronized
  fun add(context: Context, kind: String, delay: Long? = null, why: String? = null) {
    val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val power = context.getSystemService(PowerManager::class.java)
    val net = context.getSystemService(ConnectivityManager::class.java)
    val able = net.getNetworkCapabilities(net.activeNetwork)
    val line =
      JSONObject()
        .put("t", System.currentTimeMillis())
        .put("kind", kind)
        .put("level", battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1)
        .put("plugged", (battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0)
        .put(
          "charge",
          context
            .getSystemService(BatteryManager::class.java)
            .getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER),
        )
        .put("screen", power.isInteractive)
        .put("asleep", power.isDeviceIdleMode)
        .put(
          "net",
          when {
            able == null -> "none"
            able.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            able.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"
            else -> "other"
          },
        )
    delay?.let { line.put("delay", it) }
    why?.let { line.put("why", it) }
    file(context).appendText(line.toString() + "\n")
  }

  @Synchronized fun read(context: Context) = file(context).takeIf { it.exists() }?.readText() ?: ""

  @Synchronized
  fun clear(context: Context) {
    file(context).delete()
  }
}
