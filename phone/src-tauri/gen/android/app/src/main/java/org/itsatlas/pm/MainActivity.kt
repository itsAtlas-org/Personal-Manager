// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Before the engine starts in super.onCreate: it opens its store at once, with a key from there.
    Native.open(this)
    super.onCreate(savedInstanceState)
    // Keep the page clear of the clock, the camera, the home bar and the keyboard.
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(getColor(R.color.ground))
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val room =
        insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or
            WindowInsetsCompat.Type.displayCutout() or
            WindowInsetsCompat.Type.ime()
        )
      view.setPadding(room.left, room.top, room.right, room.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  /** Back is the page's: it closes one thing at a time. On a tab nothing is left, and PM is put aside. */
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Else the first key pressed after a start only gives the page the keyboard, and takes the cursor away.
    webView.post { webView.requestFocus() }
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          webView.evaluateJavascript("window.pm ? window.pm.back() : false") {
            if (it != "true") finishAfterTransition()
          }
        }
      }
    )
  }

  /** Ending PM would mean a slow start the next time, so it is only put aside, as with any app. */
  override fun finishAfterTransition() {
    if (!moveTaskToBack(true)) super.finishAfterTransition()
  }
}
