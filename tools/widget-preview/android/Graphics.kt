package android.graphics

import android.text.TextPaint
import java.awt.Font
import java.awt.RenderingHints
import java.awt.geom.RoundRectangle2D
import java.awt.image.BufferedImage

class Bitmap private constructor(val image: BufferedImage) {
    val width = image.width
    val height = image.height
    var density = 160

    enum class Config(val type: Int) { ARGB_8888(BufferedImage.TYPE_INT_ARGB) }

    companion object {
        fun createBitmap(width: Int, height: Int, config: Config) =
            Bitmap(BufferedImage(width, height, config.type))
    }
}

object Color {
    fun parseColor(value: String): Int = java.awt.Color.decode(value).rgb
}

object Typeface {
    const val NORMAL = Font.PLAIN

    fun create(family: String, style: Int): Font =
        Font(Font.DIALOG, if (family.endsWith("-medium")) Font.BOLD else style, 11)
}

class Canvas(bitmap: Bitmap) {
    private val graphics = bitmap.image.createGraphics().apply {
        setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
        setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON)
        setRenderingHint(RenderingHints.KEY_FRACTIONALMETRICS, RenderingHints.VALUE_FRACTIONALMETRICS_ON)
    }

    fun scale(x: Float, y: Float) = graphics.scale(x.toDouble(), y.toDouble())

    fun drawRoundRect(left: Float, top: Float, right: Float, bottom: Float, rx: Float, ry: Float, paint: TextPaint) {
        graphics.color = java.awt.Color(paint.color, true)
        graphics.fill(RoundRectangle2D.Float(left, top, right - left, bottom - top, rx * 2, ry * 2))
    }

    fun drawText(text: String, x: Float, y: Float, paint: TextPaint) {
        graphics.color = java.awt.Color(paint.color, true)
        graphics.font = paint.font
        graphics.drawString(text, x, y)
    }
}
