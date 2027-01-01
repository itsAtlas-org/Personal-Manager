// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network

/**
 * Tells the engine when the phone goes from one network to another, such as from Wi-Fi to mobile data. A
 * link with the computer then looks for a new way at once.
 */
class Nets : ConnectivityManager.NetworkCallback() {
  private var last = ""

  override fun onLinkPropertiesChanged(network: Network, now: LinkProperties) {
    val one = "$network ${now.linkAddresses}"
    if (one == last) return
    last = one
    Native.network()
  }

  override fun onLost(network: Network) {
    last = ""
  }
}
