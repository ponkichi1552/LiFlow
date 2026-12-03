package expo.modules.liflowcalendarwidget

import android.content.Context
import android.util.SizeF
import java.io.File
import javax.imageio.ImageIO
import org.json.JSONObject

fun main(args: Array<String>) {
    val data = JSONObject(File(args[0]).readText())
    val samples = data.getJSONObject("samples")
    val sizes = data.getJSONObject("sizes")
    val descriptions = JSONObject()
    for (size in sizes.keySet()) {
        val variant = sizes.getJSONObject(size)
        val dimensions = variant.getJSONArray("android")
        val bounds = SizeF(dimensions.getInt(0).toFloat(), dimensions.getInt(1).toFloat())
        val format = CalendarWidgetFormat.valueOf(variant.getString("format"))
        for (theme in listOf("light", "dark")) for (sample in samples.keySet()) {
            val view = CalendarWidgetView(Context(theme == "dark"), bounds, format, samples.getJSONObject(sample))
            val bitmap = view.draw()
            val name = "$size-$theme-$sample"
            check(ImageIO.write(bitmap.image, "png", File(args[1], "$name.png")))
            descriptions.put(name, view.description())
        }
    }
    File(args[1], "descriptions.js").writeText("previewData.calendarDescriptions = ${descriptions};\n")
}
