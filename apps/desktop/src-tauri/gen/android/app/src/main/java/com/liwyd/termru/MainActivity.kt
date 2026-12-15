package com.liwyd.termru

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.IOException
import org.json.JSONObject

class MainActivity : TauriActivity() {
  // Route hashes share WebView history. The frontend's hashchange guard asks
  // before leaving a host editor with unsaved work, and open sheets and dialogs
  // push a history entry of their own, so Back closes the topmost one first.
  override val handleBackNavigation: Boolean = true

  private var webView: WebView? = null
  private var insetsJson: String = "{}"

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val keyboard = insets.isVisible(WindowInsetsCompat.Type.ime()) && ime > 0
      // The page draws under the status and navigation bars: it learns their
      // size as CSS variables instead of being padded away from them. The
      // keyboard still resizes the WebView, so the terminal, the sticky
      // buttons and the focused field stay above it without the page doing
      // any arithmetic; with the keyboard up the navigation bar is behind it.
      view.setPadding(0, 0, 0, if (keyboard) ime else 0)
      val density = resources.displayMetrics.density.toDouble()
      insetsJson = JSONObject()
        .put("top", bars.top / density)
        .put("bottom", if (keyboard) 0.0 else bars.bottom / density)
        .put("left", bars.left / density)
        .put("right", bars.right / density)
        .put("ime", if (keyboard) ime / density else 0.0)
        .toString()
      publishInsets()
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
    // The page reads the insets when it starts and is told when they change;
    // it also says whether its background is light, so the status bar icons
    // stay readable when the app's theme differs from the system's.
    webView.addJavascriptInterface(InsetsBridge(), "TermruInsets")
    // Settings > About shows the licenses that ship inside the APK.
    webView.addJavascriptInterface(LicensesBridge(), "TermruAssets")
    if (BuildConfig.DISTRIBUTION != "play") {
      webView.addJavascriptInterface(MarketBridge(), "TermruMarket")
    }
    publishInsets()
  }

  // Only the three supported Myket actions can be requested from the page.
  private inner class MarketBridge {
    @JavascriptInterface
    fun open(action: String) {
      val path = when (action) {
        "details" -> "details"
        "comment" -> "comment"
        "check-update" -> "check-update"
        else -> return
      }
      runOnUiThread {
        val uri = Uri.Builder().scheme("myket").authority(path)
          .appendQueryParameter("id", packageName).build()
        val intent = Intent(Intent.ACTION_VIEW, uri).setPackage("ir.mservices.market")
        try {
          startActivity(intent)
        } catch (e: ActivityNotFoundException) {
          publishMarketFailure()
        } catch (e: SecurityException) {
          publishMarketFailure()
        }
      }
    }
  }

  private fun publishMarketFailure() {
    webView?.evaluateJavascript("window.dispatchEvent(new Event('termru-market-unavailable'))", null)
  }

  private fun publishInsets() {
    val view = webView ?: return
    val json = insetsJson
    view.post {
      view.evaluateJavascript(
        "window.__termruSetInsets&&window.__termruSetInsets('$json')",
        null
      )
    }
  }

  // Reads one of the license files bundled as assets/licenses (build.gradle.kts).
  // Only these names are served: the page cannot ask for any other asset.
  private inner class LicensesBridge {
    @JavascriptInterface
    fun license(name: String): String {
      if (name !in LICENSE_FILES) return ""
      return try {
        assets.open("licenses/$name").bufferedReader().use { it.readText() }
      } catch (e: IOException) {
        ""
      }
    }
  }

  private inner class InsetsBridge {
    @JavascriptInterface
    fun read(): String = insetsJson

    @JavascriptInterface
    fun setLightBars(light: Boolean) {
      runOnUiThread {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = light
        controller.isAppearanceLightNavigationBars = light
      }
    }
  }

  private companion object {
    val LICENSE_FILES = setOf("LICENSE", "OFL-Geist.txt", "IBM-Plex-Mono-OFL.txt")
  }
}
