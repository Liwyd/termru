package com.liwyd.termru

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.CancellationSignal
import android.os.OperationCanceledException
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

// Tauri's PluginManager has one activity-result callback slot. Hold it
// until an Android picker or installer returns to avoid swapping callbacks.
internal object TermruActivityResultGate {
  private val owner = AtomicReference<Invoke?>()

  fun acquire(invoke: Invoke): Boolean = owner.compareAndSet(null, invoke)

  fun release(invoke: Invoke): Boolean = owner.compareAndSet(invoke, null)
}

@TauriPlugin
class DocumentsPlugin(activity: Activity) : Plugin(activity) {
  private companion object {
    // Provider calls can block. Share a small pool across activity lifetimes.
    val worker = Executors.newFixedThreadPool(2)
  }
  private data class Document(val id: String, val uri: Uri, val size: Long)
  private class Copy(val invoke: Invoke) {
    val cancelled = AtomicBoolean()
    val providerOpen = CancellationSignal()
    val done = AtomicLong()
    @Volatile var total = 0L
    @Volatile var saving = false

    fun cancel() {
      cancelled.set(true)
      providerOpen.cancel()
    }
  }
  private class Stopped : IOException()

  private val context = activity.applicationContext
  private val resolver = context.contentResolver
  private val owner = AtomicReference<Activity?>(activity)
  private val picked = ConcurrentHashMap<String, Document>()
  private val picker = AtomicReference<Invoke?>()
  private val copies = ConcurrentHashMap<String, Copy>()

  @Command
  fun pickUpload(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      .setType("*/*")
    launch(invoke, intent, "uploadPicked")
  }

  @ActivityCallback
  fun uploadPicked(invoke: Invoke, result: ActivityResult) {
    if (!finishPicker(invoke)) return
    val uri = documentUri(result)
    if (uri == null) {
      if (result.resultCode == Activity.RESULT_CANCELED) invoke.resolve(JSObject())
      else invoke.reject("Android did not return a readable document", "document_error")
      return
    }

    val activity = owner.get()
    worker.execute {
      try {
        val (name, size) = metadata(uri)
        val document = Document(UUID.randomUUID().toString(), uri, size)
        val session = invoke.getArgs().getString("sessionId")
        if (owner.get() === activity && activity != null) {
          picked[session] = document
          if (owner.get() === activity) {
            invoke.resolve(JSObject().put("document", JSObject().put("id", document.id).put("name", name)))
            return@execute
          }
          picked.remove(session, document)
        }
        invoke.reject("The Android document picker closed", "cancelled")
      } catch (_: Exception) {
        invoke.reject("Could not read the selected document", "document_error")
      }
    }
  }

  @Command
  fun discardUpload(invoke: Invoke) {
    val id = invoke.getArgs().getString("id")
    picked.entries.find { it.value.id == id }?.let { (session, document) ->
      picked.remove(session, document)
    }
    invoke.resolve()
  }

  @Command
  fun stageUpload(invoke: Invoke) {
    val args = invoke.getArgs()
    val id = args.getString("id")
    val file = stageFile(id)
    val session = args.getString("sessionId")
    val document = picked[session]
    if (document == null || document.id != args.getString("documentId") ||
      !picked.remove(session, document)) {
      invoke.reject("Choose the document again", "document_missing")
      return
    }
    val copy = Copy(invoke).apply { total = document.size }
    copies[id] = copy
    worker.execute {
      val result = runCatching {
        checkCancelled(copy)
        check(file.createNewFile())
        val descriptor = resolver.openFileDescriptor(document.uri, "r", copy.providerOpen)
          ?: throw IOException()
        ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { source ->
          file.outputStream().use { target -> stream(source, target, copy) }
        }
      }
      finish(id, copy, result, "Could not read the document into Termru's transfer cache")
    }
  }

  @Command
  fun saveDownload(invoke: Invoke) {
    val args = invoke.getArgs()
    val id = args.getString("id")
    val file = stageFile(id)
    if (!file.isFile) {
      invoke.reject("The downloaded file is no longer in Termru's transfer cache", "document_error")
      return
    }
    val copy = Copy(invoke).apply { total = file.length() }
    copies[id] = copy
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      .setType("application/octet-stream")
      .putExtra(Intent.EXTRA_TITLE, args.getString("name"))

    // Android creates a fresh document. It handles a conflicting filename
    // with a new name, so a failed write can remove this new destination.
    if (!launch(invoke, intent, "downloadPicked")) copies.remove(id, copy)
  }

  @ActivityCallback
  fun downloadPicked(invoke: Invoke, result: ActivityResult) {
    if (!finishPicker(invoke)) return
    val id = invoke.getArgs().getString("id")
    val copy = copies[id] ?: return
    val uri = documentUri(result)
    if (uri == null) {
      val error = if (result.resultCode == Activity.RESULT_CANCELED) Stopped() else IOException()
      finish(id, copy, Result.failure(error), "Android did not create a writable document")
      return
    }

    copy.saving = true
    worker.execute {
      val outcome = runCatching {
        checkCancelled(copy)
        stageFile(id).inputStream().use { source ->
          val descriptor = resolver.openFileDescriptor(uri, "w", copy.providerOpen)
            ?: throw IOException()
          ParcelFileDescriptor.AutoCloseOutputStream(descriptor).use { target ->
            stream(source, target, copy)
          }
        }
      }
      if (outcome.isFailure && !removeCreatedDocument(uri)) {
        copies.remove(id, copy)
        invoke.reject("Could not finish saving. The provider may have left an incomplete copy.", "document_incomplete")
      } else {
        finish(id, copy, outcome, "Could not save the downloaded document")
      }
    }
  }

  @Command
  fun copyProgress(invoke: Invoke) {
    val copy = copies[invoke.getArgs().getString("id")]
    if (copy == null) {
      invoke.reject("Document copy has ended", "document_missing")
      return
    }
    val done = copy.done.get()
    invoke.resolve(JSObject().put("done", done).put("total", maxOf(done, copy.total)).put("saving", copy.saving))
  }

  @Command
  fun cancelCopy(invoke: Invoke) {
    copies[invoke.getArgs().getString("id")]?.cancel()
    invoke.resolve()
  }

  override fun onResume(activity: AppCompatActivity) {
    owner.set(activity)
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (!owner.compareAndSet(activity, null)) return
    picked.clear()
    val pending = picker.getAndSet(null)
    if (pending != null) {
      TermruActivityResultGate.release(pending)
      copies.entries.find { it.value.invoke === pending }?.let { (id, copy) -> copies.remove(id, copy) }
      pending.reject("The Android document picker closed", "cancelled")
    }
    copies.values.forEach { it.cancel() }
    // Workers finish independently and clean up any created document.
  }

  private fun metadata(uri: Uri): Pair<String, Long> {
    val fields = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    resolver.query(uri, fields, null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
        val name = if (nameIndex >= 0) cursor.getString(nameIndex) else null
        val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) cursor.getLong(sizeIndex) else 0L
        return Pair(name?.takeIf { it.isNotBlank() } ?: "document", size.coerceAtLeast(0))
      }
    }
    return Pair("document", 0)
  }

  private fun stageFile(id: String): File {
    val uuid = UUID.fromString(id)
    require(uuid.toString() == id)
    return File(File(context.cacheDir, "sftp-staging"), id)
  }

  private fun launch(invoke: Invoke, intent: Intent, callback: String): Boolean {
    val activity = owner.get()
    if (activity == null || activity.isFinishing || activity.isDestroyed) {
      invoke.reject("The Android document picker closed", "cancelled")
      return false
    }
    if (!activity.hasWindowFocus()) {
      invoke.reject("Return to Termru before opening the document picker.", "picker_busy")
      return false
    }
    if (!TermruActivityResultGate.acquire(invoke)) {
      invoke.reject("Close the open Android picker or installer and try again.", "picker_busy")
      return false
    }
    picker.set(invoke)
    try {
      startActivityForResult(invoke, intent, callback)
      return true
    } catch (_: Exception) {
      finishPicker(invoke)
      invoke.reject("Android could not open the document picker", "document_error")
      return false
    }
  }

  private fun finishPicker(invoke: Invoke): Boolean {
    if (!picker.compareAndSet(invoke, null)) return false
    TermruActivityResultGate.release(invoke)
    return true
  }

  private fun documentUri(result: ActivityResult): Uri? =
    result.data?.data?.takeIf {
      result.resultCode == Activity.RESULT_OK && it.scheme == ContentResolver.SCHEME_CONTENT
    }

  private fun removeCreatedDocument(uri: Uri): Boolean = runCatching {
    DocumentsContract.deleteDocument(resolver, uri)
  }.getOrDefault(false)

  private fun checkCancelled(copy: Copy) {
    if (copy.cancelled.get()) throw Stopped()
  }

  private fun stream(source: InputStream, target: OutputStream, copy: Copy) {
    val buffer = ByteArray(64 * 1024)
    while (true) {
      checkCancelled(copy)
      val read = source.read(buffer)
      if (read < 0) break
      checkCancelled(copy)
      target.write(buffer, 0, read)
      copy.done.addAndGet(read.toLong())
    }
    target.flush()
    checkCancelled(copy)
  }

  private fun finish(id: String, copy: Copy, result: Result<Unit>, message: String) {
    copies.remove(id, copy)
    when (result.exceptionOrNull()) {
      null -> copy.invoke.resolve(JSObject().put("cancelled", false))
      is Stopped, is OperationCanceledException -> copy.invoke.resolve(JSObject().put("cancelled", true))
      else -> copy.invoke.reject(message, "document_error")
    }
  }
}
