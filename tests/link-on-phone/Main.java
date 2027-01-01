// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.example.linktrial;

import android.app.Activity;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Bundle;

/** Holds one end of a link and, started with "how" as "told", says when the phone is on another network. */
public class Main extends Activity {
  static {
    System.loadLibrary("link_on_phone");
  }

  static native void start(Context context, String folder);

  static native void changed();

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    Context app = getApplicationContext();
    new Thread(() -> start(app, app.getFilesDir().getPath())).start();
    if (!"told".equals(getIntent().getStringExtra("how"))) return;
    app.getSystemService(ConnectivityManager.class)
        .registerDefaultNetworkCallback(
            new ConnectivityManager.NetworkCallback() {
              @Override
              public void onAvailable(Network network) {
                changed();
              }
            });
  }
}
