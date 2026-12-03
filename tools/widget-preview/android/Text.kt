package android.text

import java.awt.Font
import java.awt.font.FontRenderContext
import java.text.BreakIterator

class TextPaint(flags: Int) {
    var color: Int = 0
    var typeface = Font(Font.DIALOG, Font.PLAIN, 11)
    var textSize = 11f
    val font: Font get() = typeface.deriveFont(textSize)

    private val context = FontRenderContext(null, flags and ANTI_ALIAS_FLAG != 0, flags and SUBPIXEL_TEXT_FLAG != 0)
    fun measureText(value: String): Float = font.getStringBounds(value, context).width.toFloat()
    fun ascent(): Float = -font.getLineMetrics("A", context).ascent
    fun descent(): Float = font.getLineMetrics("A", context).descent

    companion object {
        const val ANTI_ALIAS_FLAG = 1
        const val SUBPIXEL_TEXT_FLAG = 2
    }
}

object TextUtils {
    enum class TruncateAt { END }

    fun ellipsize(value: String, paint: TextPaint, available: Float, at: TruncateAt): String {
        if (paint.measureText(value) <= available) return value
        if (paint.measureText("…") > available) return ""
        val boundaries = BreakIterator.getCharacterInstance().apply { setText(value) }
        var end = boundaries.last()
        while (end > 0) {
            end = boundaries.previous()
            val shortened = value.take(end) + "…"
            if (paint.measureText(shortened) <= available) return shortened
        }
        return "…"
    }
}
