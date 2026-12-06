package com.liwyd.termru

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

private const val TERMRU_PACKAGE = "com.liwyd.termru"
private const val APK_MIME = "application/vnd.android.package-archive"

class UpdateFileProvider : FileProvider()

/** Verifies the local APK before giving Android's installer a read-only URI. */
@TauriPlugin
class UpdatePlugin(private val activity: Activity) : Plugin(activity) {
    companion object {
        // APK signing checks can read the entire archive. Share one worker
        // across activity lifetimes to keep verification off the UI thread.
        private val verifier = Executors.newSingleThreadExecutor()
    }

    private val installing = AtomicReference<Invoke?>()

    @Command
    fun verify(invoke: Invoke) {
        verifyAsync(invoke) { invoke.resolve() }
    }

    @Command
    fun install(invoke: Invoke) {
        verifyAsync(invoke) { apk ->
            val window = PluginManager.activity
            if (window == null) {
                invoke.resolveObject("cancelled")
                return@verifyAsync
            }
            window.runOnUiThread {
                if (window.isFinishing || window.isDestroyed) {
                    invoke.resolveObject("cancelled")
                    return@runOnUiThread
                }
                if (!window.hasWindowFocus()) {
                    invoke.reject("Return to Termru before opening the Android installer.", "picker_busy")
                    return@runOnUiThread
                }
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                        !window.packageManager.canRequestPackageInstalls()
                    ) {
                        window.startActivity(
                            Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.fromParts("package", window.packageName, null)
                            )
                        )
                        invoke.resolveObject("permission_required")
                    } else {
                        launchInstaller(invoke, apk)
                    }
                } catch (_: Exception) {
                    invoke.reject("Android could not open its package installer or installation settings.")
                }
            }
        }
    }

    private fun verifyAsync(invoke: Invoke, done: (File) -> Unit) {
        verifier.execute {
            try {
                val args = invoke.getArgs()
                val apk = verifiedApk(File(args.getString("path")), args.getString("version"))
                done(apk)
            } catch (error: InvalidUpdate) {
                invoke.reject(error.message, "invalid_package")
            } catch (_: Exception) {
                invoke.reject("Android could not verify the update package.", "invalid_package")
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun verifiedApk(file: File, expectedVersion: String): File {
        val root = File(activity.cacheDir, "termru-updates").canonicalFile
        val apk = file.canonicalFile
        val directory = apk.parentFile
        if (directory == null || directory.parentFile != root || !directory.name.startsWith("release-") ||
            apk.name != "Termru_${expectedVersion}_arm64-v8a.apk" || !apk.isFile
        ) {
            throw InvalidUpdate("The update package is outside Termru’s update cache.")
        }
        if (activity.packageName != TERMRU_PACKAGE) {
            throw InvalidUpdate("Install the release edition of Termru to use in-app Android updates.")
        }
        val manager = activity.packageManager
        val signingFlag = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
        } else {
            PackageManager.GET_SIGNATURES
        }
        val candidate = manager.getPackageArchiveInfo(apk.path, signingFlag)
            ?: throw InvalidUpdate("Android could not read this update as a signed APK.")
        if (candidate.packageName != TERMRU_PACKAGE) {
            throw InvalidUpdate("The APK does not belong to Termru.")
        }
        if (candidate.versionName != expectedVersion) {
            throw InvalidUpdate("The APK version differs from the announced GitHub release.")
        }
        val installed = manager.getPackageInfo(TERMRU_PACKAGE, signingFlag)
        if (PackageInfoCompat.getLongVersionCode(candidate) <= PackageInfoCompat.getLongVersionCode(installed)) {
            throw InvalidUpdate("The APK version code must be newer than the installed application.")
        }
        val candidateSigners = currentSigners(candidate)
        if (candidateSigners.isEmpty() || candidateSigners != currentSigners(installed)) {
            throw InvalidUpdate(
                "This APK uses a different signing certificate from the installed Termru. " +
                    "Install an update from the same source to keep your data."
            )
        }
        return apk
    }

    @Suppress("DEPRECATION")
    private fun currentSigners(info: PackageInfo): Set<Signature> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners?.toSet().orEmpty()
        } else {
            info.signatures?.toSet().orEmpty()
        }

    // The platform installer activity handles user confirmation and reports a
    // result for the narrowly scoped, read-only FileProvider URI.
    @Suppress("DEPRECATION")
    private fun launchInstaller(invoke: Invoke, apk: File) {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.update-files", apk)
        val intent = Intent(Intent.ACTION_INSTALL_PACKAGE)
            .setDataAndType(uri, APK_MIME)
            .putExtra(Intent.EXTRA_RETURN_RESULT, true)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = ClipData.newUri(activity.contentResolver, "Termru update", uri)
        val installer = activity.packageManager.resolveActivity(
            intent,
            PackageManager.MATCH_DEFAULT_ONLY or PackageManager.MATCH_SYSTEM_ONLY
        )?.activityInfo ?: throw InvalidUpdate("Android's system package installer is unavailable.")
        intent.setClassName(installer.packageName, installer.name)
        if (!TermruActivityResultGate.acquire(invoke)) {
            invoke.reject("Close the open Android picker or installer and try again.", "picker_busy")
            return
        }
        installing.set(invoke)
        try {
            startActivityForResult(invoke, intent, "installerResult")
        } catch (error: Exception) {
            finishInstaller(invoke)
            throw error
        }
    }

    @ActivityCallback
    fun installerResult(invoke: Invoke, result: ActivityResult) {
        if (!finishInstaller(invoke)) return
        when (result.resultCode) {
            Activity.RESULT_OK -> invoke.resolveObject("installed")
            Activity.RESULT_CANCELED -> invoke.resolveObject("cancelled")
            else -> invoke.reject("Android did not install the update. Try opening the installer again.")
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        installing.getAndSet(null)?.let { invoke ->
            TermruActivityResultGate.release(invoke)
            invoke.resolveObject("cancelled")
        }
    }

    private fun finishInstaller(invoke: Invoke): Boolean {
        if (!installing.compareAndSet(invoke, null)) return false
        TermruActivityResultGate.release(invoke)
        return true
    }

    private class InvalidUpdate(message: String) : Exception(message)
}
