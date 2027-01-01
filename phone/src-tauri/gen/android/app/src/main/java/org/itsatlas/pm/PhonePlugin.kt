// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.os.Environment
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.speech.SpeechRecognizer
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.WindowManager
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

@InvokeArg
class SpeakArgs {
  lateinit var channel: Channel
  var language: String? = null
  /** The recording's number with the engine, when that is to tell whose voice it is. */
  var take: Int? = null
}

@InvokeArg
class HearArgs {
  lateinit var channel: Channel
}

/** What the page and the engine ask of Android (`ASKS` in src-tauri/src/phone/ask.rs has the page's). */
@TauriPlugin(
  permissions =
    [
      Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
      Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
      Permission(
        strings =
          [
            "android.permission.health.READ_STEPS",
            "android.permission.health.READ_DISTANCE",
            "android.permission.health.READ_SLEEP",
            "android.permission.health.READ_EXERCISE",
            "android.permission.health.READ_WEIGHT",
            "android.permission.health.READ_RESTING_HEART_RATE",
            "android.permission.health.READ_TOTAL_CALORIES_BURNED",
            "android.permission.health.READ_HEART_RATE_VARIABILITY",
            "android.permission.health.READ_RESPIRATORY_RATE",
            "android.permission.health.READ_OXYGEN_SATURATION",
            "android.permission.health.READ_SKIN_TEMPERATURE",
            "android.permission.health.READ_BODY_FAT",
            "android.permission.health.READ_VO2_MAX",
            "android.permission.health.READ_HEALTH_DATA_HISTORY",
          ],
        alias = "health",
      ),
    ]
)
class PhonePlugin(private val activity: Activity) : Plugin(activity) {
  private var ears: Ears? = null
  /** The microphone for a sentence that is read aloud, without words. */
  private var reads: Mic? = null
  private var page: Channel? = null
  /** What PM was opened with, until the page takes it. */
  private var brought: JSObject? = about(activity.intent)

  // --- what comes from outside -------------------------------------------------------------------

  private fun about(intent: Intent?): JSObject? {
    if (intent == null) return null
    if (intent.action == Intent.ACTION_SEND) {
      val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return null
      return JSObject()
        .put("kind", "share")
        .put("text", text)
        .put("title", intent.getStringExtra(Intent.EXTRA_SUBJECT))
    }
    if (intent.action == Intent.ACTION_VIEW_PERMISSION_USAGE) return JSObject().put("kind", "health")
    val begin = intent.getStringExtra("pm.do")
    if (begin != null) return JSObject().put("kind", "do").put("what", begin)
    val event = intent.getStringExtra("pm.event")
    if (event != null) return JSObject().put("kind", "event").put("id", event)
    val account = intent.getStringExtra("pm.account") ?: return null
    return JSObject()
      .put("kind", "mail")
      .put("account", account)
      .put("id", intent.getStringExtra("pm.mail"))
  }

  override fun onNewIntent(intent: Intent) {
    val what = about(intent) ?: return
    val page = page
    if (page == null) brought = what else page.send(what)
  }

  private val nets = Nets()

  private val came =
    object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        page?.send(
          JSObject().put("kind", "came").put("account", intent.getStringExtra("account"))
        )
      }
    }

  /** The page is there and listens. */
  @Command
  fun hear(invoke: Invoke) {
    val first = page == null
    page = invoke.parseArgs(HearArgs::class.java).channel
    if (first) {
      ContextCompat.registerReceiver(
        activity,
        came,
        IntentFilter(WatchService.CAME),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      activity.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(nets)
    }
    brought?.let { page?.send(it) }
    brought = null
    invoke.resolve()
  }

  /** What PM was opened for, before the page is ready to do it. Nobody is asked for a finger to speak a note. */
  @Command
  fun why(invoke: Invoke) = invoke.resolve(JSObject().put("what", brought?.optString("what") ?: ""))

  override fun onDestroy() {
    if (page != null) {
      activity.unregisterReceiver(came)
      activity.getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(nets)
    }
    page = null
    ears?.drop()
    reads?.drop()
  }

  // --- new mail and reminders --------------------------------------------------------------------

  private fun mayNotify() =
    activity.getSystemService(NotificationManager::class.java).areNotificationsEnabled()

  @Command
  fun status(invoke: Invoke) {
    val power = activity.getSystemService(PowerManager::class.java)
    val has = { what: String -> activity.packageManager.hasSystemFeature(what) }
    invoke.resolve(
      JSObject()
        .put("watched", WatchService.list(activity))
        .put("states", WatchService.states(activity))
        .put("notify", mayNotify())
        .put("hushed", WatchService.hushed(activity))
        .put("unlimited", power.isIgnoringBatteryOptimizations(activity.packageName))
        .put("lock", locks())
        .put("finger", has(PackageManager.FEATURE_FINGERPRINT))
        .put("face", has(PackageManager.FEATURE_FACE))
        .put("enrolled", can(OWN))
        .put("code", Code.kind(activity))
        .put("health", Health.allowed(activity) ?: JSONObject.NULL)
        .put("home", Home.status(activity))
        .put("speech", SpeechRecognizer.isOnDeviceRecognitionAvailable(activity))
        // Whether the recogniser takes PM's own sound, which it has to for PM to tell whose voice it is.
        .put("own", Build.VERSION.SDK_INT >= 33)
        .put("phone", "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}")
    )
  }

  /** Android's own question, whether PM may show notifications. */
  @Command
  fun notify(invoke: Invoke) {
    if (mayNotify() || Build.VERSION.SDK_INT < 33) notifyAsked(invoke)
    else requestPermissionForAlias("notifications", invoke, "notifyAsked")
  }

  @PermissionCallback
  fun notifyAsked(invoke: Invoke) = invoke.resolve(JSObject().put("notify", mayNotify()))

  /** Show what a new mail looks like. */
  @Command
  fun example(invoke: Invoke) {
    WatchService.example(activity)
    invoke.resolve()
  }

  /** Stay connected to the accounts in `list`, and to no others. */
  @Command
  fun watch(invoke: Invoke) {
    val list = invoke.getArgs().optJSONArray("list") ?: JSONArray()
    WatchService.setList(activity, list)
    Shelf.write(activity, "state", "{}".encodeToByteArray())
    activity.sendBroadcast(Intent(activity, Bell::class.java).setAction(Bell.AGAIN))
    if (list.length() > 0) {
      activity.window.decorView.postDelayed({ WatchService.run(activity) }, 1500)
    }
    invoke.resolve()
  }

  /** Health Connect's own question, what PM may read there. */
  @Command
  fun healthask(invoke: Invoke) {
    if (Health.allowed(activity) == null) healthAsked(invoke)
    else requestPermissionForAlias("health", invoke, "healthAsked")
  }

  @PermissionCallback
  fun healthAsked(invoke: Invoke) =
    invoke.resolve(JSObject().put("health", Health.allowed(activity) ?: JSONObject.NULL))

  /** The engine alone: a page of what Health Connect holds. */
  @Command
  fun health(invoke: Invoke) {
    val what = invoke.getArgs()
    thread {
      try {
        invoke.resolve(JSObject(Health.ask(activity, what).toString()))
      } catch (e: Exception) {
        invoke.reject(e.message ?: "Health Connect didn't answer.")
      }
    }
  }

  /** The engine alone: how far its first copy of the mail is, or nothing when that is done. */
  @Command
  fun copying(invoke: Invoke) {
    val far = invoke.getArgs()
    activity.runOnUiThread { CopyService.tell(activity, far.optInt("have"), far.optInt("of")) }
    invoke.resolve()
  }

  /** Keep the link with the computer while PM is out of sight, or no longer. */
  @Command
  fun link(invoke: Invoke) {
    val on = invoke.getArgs().optBoolean("on")
    activity.runOnUiThread { LinkService.keep(activity, on) }
    invoke.resolve()
  }

  @Command
  fun remind(invoke: Invoke) {
    Reminders.keep(activity, invoke.getArgs().optJSONArray("list") ?: JSONArray())
    invoke.resolve()
  }

  /** What the home screen may show, while PM is on it. */
  @Command
  fun home(invoke: Invoke) {
    Home.keep(activity, invoke.getArgs())
    invoke.resolve()
  }

  /** Put something of PM on the home screen, or in the quick settings. Android asks where. */
  @Command
  fun pin(invoke: Invoke) {
    val what = invoke.getArgs().optString("what")
    activity.runOnUiThread { invoke.resolve(JSObject().put("asked", Home.pin(activity, what))) }
  }

  /** Android's own question, whether PM may keep running in the background. */
  @SuppressLint("BatteryLife")
  @Command
  fun unlimited(invoke: Invoke) {
    activity.startActivity(
      Intent(
        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
        Uri.parse("package:${activity.packageName}"),
      )
    )
    invoke.resolve()
  }

  @Command
  fun settings(invoke: Invoke) {
    val args = invoke.getArgs()
    activity.startActivity(
      if (args.optBoolean("health"))
        Intent(Health.SETTINGS).putExtra(Intent.EXTRA_PACKAGE_NAME, activity.packageName)
      else if (args.optBoolean("safety")) Intent(Settings.ACTION_SECURITY_SETTINGS)
      else
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
    )
    invoke.resolve()
  }

  // --- links and files ---------------------------------------------------------------------------

  /** A web page in a browser tab over PM, so that Back leads here. Anything else in the app for it. */
  @Command
  fun open(invoke: Invoke) {
    val link = Uri.parse(invoke.getArgs().getString("url"))
    if (link.scheme !in listOf("https", "http", "mailto", "tel", "smsto", "geo")) {
      invoke.reject("PM doesn't open links of this kind.")
      return
    }
    // A call or the way to a place belongs in its own app, when the phone has it.
    val app = invoke.getArgs().optBoolean("app")
    activity.runOnUiThread {
      try {
        if (!app && (link.scheme == "https" || link.scheme == "http")) {
          CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, link)
        } else {
          activity.startActivity(Intent(Intent.ACTION_VIEW, link))
        }
        invoke.resolve()
      } catch (_: android.content.ActivityNotFoundException) {
        invoke.reject("This phone has no app that opens it.")
      }
    }
  }

  /** PM on top again, once the browser has done its part. Closes the browser tab that was over it. */
  @Command
  fun front(invoke: Invoke) {
    activity.startActivity(
      Intent(activity, activity.javaClass)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    )
    invoke.resolve()
  }

  @Command
  fun share(invoke: Invoke) {
    val send =
      Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_TEXT, invoke.getArgs().getString("text"))
    activity.startActivity(Intent.createChooser(send, null))
    invoke.resolve()
  }

  /** Put a file of PM's into the phone's downloads. Only the engine asks for this. */
  @Command
  fun keep(invoke: Invoke) {
    val args = invoke.getArgs()
    val name = args.getString("name")
    thread {
      try {
        val files = activity.contentResolver
        val type = typeOf(name)
        val about =
          ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, type)
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.Downloads.IS_PENDING, 1)
          }
        val at =
          files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, about)
            ?: throw java.io.IOException("no place")
        files.openOutputStream(at)!!.use { out ->
          File(args.getString("path")!!).inputStream().use { it.copyTo(out) }
        }
        files.update(at, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        invoke.resolve(JSObject().put("at", at.toString()))
      } catch (_: Exception) {
        invoke.reject("PM couldn't write the file. Check that the phone has room.")
      }
    }
  }

  private fun typeOf(name: String): String =
    MimeTypeMap.getSingleton()
      .getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

  /** Open a file that [keep] put into the downloads. */
  @Command
  fun show(invoke: Invoke) {
    val args = invoke.getArgs()
    val at = Uri.parse(args.getString("at"))
    if (at.scheme != "content" || at.authority != MediaStore.AUTHORITY) {
      invoke.reject("PM only opens files it saved.")
      return
    }
    try {
      activity.startActivity(
        Intent(Intent.ACTION_VIEW)
          .setDataAndType(at, typeOf(args.getString("name")))
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      )
      invoke.resolve()
    } catch (_: android.content.ActivityNotFoundException) {
      invoke.reject("This phone has no app that opens such a file. It is in your downloads.")
    }
  }

  /** Let the person pick files. The engine gets copies, and takes them away again. */
  @Command
  fun pick(invoke: Invoke) =
    startActivityForResult(
      invoke,
      Intent(Intent.ACTION_OPEN_DOCUMENT)
        .addCategory(Intent.CATEGORY_OPENABLE)
        .setType("*/*")
        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true),
      "picked",
    )

  @ActivityCallback
  fun picked(invoke: Invoke, result: ActivityResult) {
    val data = result.data
    val clip = data?.clipData
    val all =
      if (clip != null) (0 until clip.itemCount).map { clip.getItemAt(it).uri }
      else listOfNotNull(data?.data)
    thread {
      try {
        val paths = JSArray()
        for ((i, at) in all.withIndex()) {
          val into = File(activity.cacheDir, "picked/${System.nanoTime()}-$i").apply { mkdirs() }
          val copy = File(into, nameOf(at))
          activity.contentResolver.openInputStream(at)!!.use { read ->
            copy.outputStream().use { read.copyTo(it) }
          }
          paths.put(copy.path)
        }
        invoke.resolve(JSObject().put("paths", paths))
      } catch (_: Exception) {
        invoke.reject("PM couldn't read one of these files. Is it still there?")
      }
    }
  }

  private fun nameOf(at: Uri): String {
    val name =
      activity.contentResolver
        .query(at, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { if (it.moveToFirst()) it.getString(0) else null }
    return name?.substringAfterLast('/')?.takeIf { it.isNotBlank() && it != ".." && it != "." }
      ?: "file"
  }

  // --- the lock, and the screen ------------------------------------------------------------------

  private fun can(ways: Int) =
    activity.getSystemService(BiometricManager::class.java).canAuthenticate(ways) ==
      BiometricManager.BIOMETRIC_SUCCESS

  private fun locks() = can(OWN or SCREEN)

  /**
   * The phone's own question who is there: a finger, a face, or the phone's PIN. With a code of PM's own
   * only a finger or a face, since the code is there for whoever knows the PIN.
   */
  @Command
  fun prove(invoke: Invoke) {
    val code = Code.kind(activity)
    if (code.isEmpty()) ask(invoke, "Unlock PM", OWN or SCREEN, null) { invoke.resolve() }
    else ask(invoke, "Unlock PM", OWN, "Use the $code") { invoke.resolve() }
  }

  /**
   * "Is it you?", before something that guards PM changes. Nobody is asked when PM has no lock: `lock` is the page's
   * switch for the phone's own. The phone's PIN will do, with a code of PM's own too.
   */
  @Command
  fun sure(invoke: Invoke) {
    val code = Code.kind(activity).isNotEmpty()
    if (!code && !(invoke.getArgs().optBoolean("lock") && locks())) return invoke.resolve()
    if (locks()) ask(invoke, "Is it you?", OWN or SCREEN, null) { invoke.resolve() }
    else invoke.reject("Give this phone a screen lock first. PM asks with it whether it’s you.")
  }

  /** The way out for somebody who forgot PM's code: the phone's own PIN, pattern or password. */
  @Command
  fun forgot(invoke: Invoke) =
    ask(invoke, "Take PM’s code away", SCREEN, null) {
      Code.drop(activity)
      invoke.resolve()
    }

  /** Try PM's own code. `wait` is in seconds. */
  @Command
  fun tryout(invoke: Invoke) {
    val code = invoke.getArgs().getString("code")
    thread { answer(invoke, Code.wrong(activity, code)) }
  }

  private fun answer(invoke: Invoke, wrong: Long) =
    invoke.resolve(JSObject().put("ok", wrong == 0L).put("wait", wrong.coerceAtLeast(0)))

  /** Set PM's own code, or with no `kind` take it away. `old` is the one it has. */
  @Command
  fun code(invoke: Invoke) {
    val args = invoke.getArgs()
    val kind = args.optString("kind")
    val code = args.optString("code")
    if (kind.isNotEmpty() && (kind !in listOf("password", "pattern") || code.length < 4)) {
      invoke.reject("That is too short.")
      return
    }
    thread {
      val wrong = Code.wrong(activity, args.optString("old"))
      if (wrong == 0L) {
        if (kind.isEmpty()) Code.drop(activity) else Code.set(activity, kind, code)
      }
      answer(invoke, wrong)
    }
  }

  /** Android's own screen for adding a finger or a face. */
  @Command
  fun enrol(invoke: Invoke) {
    activity.startActivity(
      Intent(Settings.ACTION_BIOMETRIC_ENROLL)
        .putExtra(Settings.EXTRA_BIOMETRIC_AUTHENTICATORS_ALLOWED, OWN or SCREEN)
    )
    invoke.resolve()
  }

  /** The question on the screen. Two at once would close each other. */
  private var asking: CancellationSignal? = null

  private fun ask(invoke: Invoke, title: String, ways: Int, other: String?, then: () -> Unit) {
    if (!can(ways)) {
      invoke.reject("This phone has no screen lock.")
      return
    }
    activity.runOnUiThread {
      asking?.cancel()
      val stop = CancellationSignal().also { asking = it }
      BiometricPrompt.Builder(activity)
        .setTitle(title)
        .setAllowedAuthenticators(ways)
        // A face that Android knows opens PM, without a press on "Confirm" after it.
        .setConfirmationRequired(false)
        .apply {
          if (other != null) {
            setNegativeButton(other, activity.mainExecutor) { _, _ -> invoke.reject(other) }
          }
        }
        .build()
        .authenticate(
          stop,
          activity.mainExecutor,
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(r: BiometricPrompt.AuthenticationResult?) =
              then()

            override fun onAuthenticationError(code: Int, why: CharSequence?) =
              invoke.reject(why?.toString() ?: "Not unlocked.")
          },
        )
    }
  }

  /**
   * The colours around the page: `color` behind the clock, `below` behind the home bar. `light` and
   * `lightBelow` say that they are light, so that what Android draws there is dark. `cover` keeps PM's
   * picture out of the list of open apps; before Android 13 that takes screenshots away with it.
   */
  @Command
  fun bars(invoke: Invoke) {
    val args = invoke.getArgs()
    val above = Color.parseColor(args.getString("color"))
    val below = Color.parseColor(args.getString("below"))
    val cover = args.optBoolean("cover")
    activity.runOnUiThread {
      if (Build.VERSION.SDK_INT >= 33) activity.setRecentsScreenshotEnabled(!cover)
      else if (cover) activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      // The page covers the middle, where one turns into the other.
      activity.findViewById<View>(android.R.id.content).background =
        GradientDrawable().apply {
          setColors(intArrayOf(above, above, below, below), floatArrayOf(0f, 0.5f, 0.5f, 1f))
        }
      WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
        isAppearanceLightStatusBars = args.getBoolean("light")
        isAppearanceLightNavigationBars = args.getBoolean("lightBelow")
      }
      invoke.resolve()
    }
  }

  @Command
  fun buzz(invoke: Invoke) {
    activity.runOnUiThread {
      activity.window.decorView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }
    invoke.resolve()
  }

  // --- speech, on the phone itself ---------------------------------------------------------------

  @Command
  fun speak(invoke: Invoke) {
    if (getPermissionState("microphone") != PermissionState.GRANTED) {
      requestPermissionForAlias("microphone", invoke, "speakAllowed")
    } else {
      speakAllowed(invoke)
    }
  }

  @PermissionCallback
  fun speakAllowed(invoke: Invoke) {
    if (getPermissionState("microphone") != PermissionState.GRANTED) {
      invoke.reject("PM may not use the microphone.")
      return
    }
    if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)) {
      invoke.reject("This phone has no speech recognition of its own.")
      return
    }
    val args = invoke.parseArgs(SpeakArgs::class.java)
    activity.runOnUiThread {
      ears?.drop()
      reads?.drop()
      ears =
        Ears(activity, args.language ?: "en-US", args.take) { kind, text, code ->
            args.channel.send(JSObject().put("kind", kind).put("text", text).put("code", code))
          }
          .also { it.start() }
      invoke.resolve()
    }
  }

  /** Listen to a sentence that is read aloud, so that PM learns the voice. The engine has the sound alone. */
  @Command
  fun read(invoke: Invoke) {
    if (getPermissionState("microphone") != PermissionState.GRANTED) {
      requestPermissionForAlias("microphone", invoke, "readAllowed")
    } else {
      readAllowed(invoke)
    }
  }

  @PermissionCallback
  fun readAllowed(invoke: Invoke) {
    if (getPermissionState("microphone") != PermissionState.GRANTED) {
      invoke.reject("PM may not use the microphone.")
      return
    }
    val args = invoke.parseArgs(SpeakArgs::class.java)
    val take = args.take ?: return invoke.reject("PM isn't learning a voice.")
    val say = { kind: String, code: Int? ->
      activity.runOnUiThread { args.channel.send(JSObject().put("kind", kind).put("code", code)) }
    }
    activity.runOnUiThread {
      ears?.drop()
      reads?.drop()
      reads = Mic(take, null, loud = { say("level", (it * 10).toInt()) }, broke = { say("error", SpeechRecognizer.ERROR_AUDIO) })
      invoke.resolve()
    }
  }

  /** The person has finished speaking. The last words still come, then `over`. */
  @Command
  fun quiet(invoke: Invoke) {
    activity.runOnUiThread {
      ears?.stop()
      reads?.stop()
    }
    invoke.resolve()
  }

  /** What is being said is thrown away. */
  @Command
  fun hush(invoke: Invoke) {
    activity.runOnUiThread {
      ears?.drop()
      reads?.drop()
    }
    invoke.resolve()
  }

  private companion object {
    /** A finger or a face, whichever the person has set up: Android doesn't let an app choose. */
    const val OWN = BiometricManager.Authenticators.BIOMETRIC_WEAK
    /** The phone's PIN, pattern or password. */
    const val SCREEN = BiometricManager.Authenticators.DEVICE_CREDENTIAL
  }
}
