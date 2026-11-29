package expo.modules.liflowpdfinspection

import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import java.io.IOException
import kotlin.math.roundToInt

class PdfPageCountService : Service() {
  private val worker = HandlerThread("LiFlowPdfInspection")
  private lateinit var incoming: Messenger

  override fun onCreate() {
    super.onCreate()
    worker.start()
    incoming = Messenger(Handler(worker.looper, ::inspect))
  }

  override fun onBind(intent: Intent): IBinder = incoming.binder

  override fun onDestroy() {
    worker.quitSafely()
    super.onDestroy()
  }

  private fun inspect(request: Message): Boolean {
    @Suppress("DEPRECATION")
    val descriptor = request.data.getParcelable<ParcelFileDescriptor>(PDF_DESCRIPTOR)
    @Suppress("DEPRECATION")
    val image = request.data.getParcelable<ParcelFileDescriptor>(IMAGE_DESCRIPTOR)
    val count = if (image != null) image.use { destination ->
      if (descriptor != null && renderPage(descriptor, request.arg1, destination)) 1 else 0
    } else if (descriptor == null) 0 else pageCount(descriptor)
    try {
      request.replyTo?.send(Message.obtain().apply { arg1 = count })
    } catch (_: RemoteException) {
      // The UI left or the inspection timed out.
    }
    return true
  }

  private fun pageCount(descriptor: ParcelFileDescriptor): Int = try {
    // PdfRenderer owns the FD after construction. The outer close also covers constructor failure.
    descriptor.use { fd -> PdfRenderer(fd).use { it.pageCount } }
  } catch (_: SecurityException) {
    0
  } catch (_: IOException) {
    0
  }

  private fun renderPage(descriptor: ParcelFileDescriptor, number: Int, destination: ParcelFileDescriptor): Boolean {
    return try {
      descriptor.use { pdf ->
        PdfRenderer(pdf).use { renderer ->
          if (renderer.pageCount > 100 || number !in 1..renderer.pageCount) return false
          renderer.openPage(number - 1).use { page ->
            val longest = maxOf(page.width, page.height)
            if (page.width < 1 || page.height < 1) return false
            val scale = 2400.0 / longest
            val bitmap = Bitmap.createBitmap((page.width * scale).roundToInt().coerceAtLeast(1),
              (page.height * scale).roundToInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
            try {
              bitmap.eraseColor(Color.WHITE)
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
              ParcelFileDescriptor.AutoCloseOutputStream(destination).use { output ->
                bitmap.compress(Bitmap.CompressFormat.JPEG, 94, output)
              }
            } finally {
              bitmap.recycle()
            }
          }
        }
      }
    } catch (_: SecurityException) {
      false
    } catch (_: IOException) {
      false
    } catch (_: IllegalArgumentException) {
      false
    }
  }

  companion object {
    internal const val PDF_DESCRIPTOR = "pdf"
    internal const val IMAGE_DESCRIPTOR = "image"
  }
}
