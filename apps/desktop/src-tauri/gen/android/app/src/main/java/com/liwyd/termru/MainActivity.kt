package com.liwyd.termru

import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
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
    publishInsets()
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
}
