package expo.modules.liflowcalendarwidget

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import android.util.SizeF
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.sqrt

/** The timeline uses a canvas so its positions and overlapping cards work on pre-Android 12 launchers. */
internal class CalendarWidgetView(
    private val context: Context,
    size: SizeF,
    val format: CalendarWidgetFormat,
    props: JSONObject?
) {
    private val now = System.currentTimeMillis()
    private fun expired(props: JSONObject?, key: String) = props?.has(key) == true && now >= props.optLong(key)
    private val locked = expired(props, "accessUntil")
    private val stale = expired(props, "contentUntil")
    private val data = props?.takeUnless { locked || stale }
    val date = data?.optString("date")?.takeIf { it.matches(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")) }

    private val configuration = context.resources.configuration
    private val dark = when (props?.optString("appearance")) {
        "light" -> false
        "dark" -> true
        else -> configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    }
    private val scheme = if (dark) "dark" else "light"
    private val background = Color.parseColor(if (dark) "#171C24" else "#FFFFFF")
    private val ink = Color.parseColor(if (dark) "#EDF2FA" else "#292C3B")
    private val muted = Color.parseColor(if (dark) "#A7B4C9" else "#68718B")
    private val divider = Color.parseColor(if (dark) "#35414F" else "#DFE5ED")
    private val accent = Color.parseColor(if (dark) "#57D4EE" else "#1176A3")
    private val width = size.width.coerceIn(108f, 1024f)
    private val height = size.height.coerceIn(54f, 1024f)
    private val short = height < 85f
    private val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG or TextPaint.SUBPIXEL_TEXT_FLAG)
    private val titleFont = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    private val textFont = Typeface.create("sans-serif", Typeface.NORMAL)
    private val readableLabels = mutableListOf<String>()
    private val inset = 12f
    private val dateLabel = if (date == null) "今日の予定" else data?.optString("dateLabel").orEmpty().ifEmpty { date }
    private val count = data?.optInt("count") ?: 0
    private val empty = when {
        locked -> "アプリで契約を確認"
        date == null -> "アプリで更新"
        data?.optBoolean("hadEvents") == true && format != CalendarWidgetFormat.TIMELINE -> "このあとの予定なし"
        else -> "今日の予定なし"
    }

    private val day = data?.optJSONObject("day")?.takeIf { format == CalendarWidgetFormat.TIMELINE }
    private val timed = day?.optJSONArray("timed").entries().mapNotNull { row ->
        val start = row.optInt("start", -1)
        val end = row.optInt("end", -1)
        if (start in 0..1439 && end in (start + 1)..1440) row to CalendarWidgetTime(start, end) else null
    }
    private val allDayCount = day?.optInt("allDayCount") ?: 0
    private val allDay = day?.optJSONObject("allDay")?.takeUnless { short && timed.isNotEmpty() }?.let { first ->
        val rows = data?.optJSONArray("largeRows").entries()
            .filter { it.optString("time") in listOf("終日", "時刻確認") }
        (rows.ifEmpty { listOf(first) }).take(min(allDayCount, if (height >= 220f) 3 else 1))
    }.orEmpty()
    private val hidden = day?.optInt("hidden") ?: 0
    private val chartTop = (if (short) 25f else 35f) + 22f * allDay.size
    private val chartTail = if (hidden > 0) 42f else 20f
    private val axis = timed.takeIf { it.isNotEmpty() }?.let { items ->
        CalendarWidgetAxis(items.map { it.second }, (height - chartTop - chartTail).coerceAtLeast(16f))
    }
    private val timelineRows = axis?.let { scale ->
        timed.mapIndexed { index, (entry, time) ->
            val split = entry.optBoolean("split")
            val lane = entry.optInt("lane")
            val nextStart = timed.subList(index + 1, timed.size).firstOrNull { (other, _) ->
                !split || !other.optBoolean("split") || lane == other.optInt("lane")
            }?.second?.start
            val top = scale.position(time.start)
            val limit = nextStart?.let { scale.position(it) - 1f } ?: scale.height + 14f
            val height = min(limit, maxOf(scale.position(time.end), top + 17f)) - top
            TimelineRow(entry, time, top, height, split, lane)
        }
    }.orEmpty()
    private val usesAgenda = timelineRows.isNotEmpty() && (height < 110f || timelineRows.any { it.height < 13f })
    private val agendaStep = if (short) 17f else 21f
    private val agendaRows = timelineRows.take(((height - chartTop - 23f) / agendaStep).toInt().coerceAtLeast(1))
    private val agendaHidden = hidden + timelineRows.size - agendaRows.size +
        if (short && timed.isNotEmpty()) allDayCount else 0

    private val eventTop = if (short) 25f else 30f
    private val dateCapacity = ((height - eventTop - 8f) / 29f).toInt().coerceIn(1, 3)
    private val dateRows = (data?.optJSONArray("compactRows").entries().ifEmpty {
        listOfNotNull(data?.optJSONObject("next"))
    }).take(dateCapacity)
    private val dateRowHeight = when {
        short -> 15f
        dateRows.size < 3 && height >= 114f -> 32f
        else -> 26f
    }
    private val listStep = if (short) 18f else 23f
    private val listFit = ((height - eventTop - 7f) / listStep).toInt().coerceIn(1, 8)
    private val listLimit = if (count > listFit) {
        ((height - eventTop - 17f) / listStep).toInt().coerceIn(1, listFit)
    } else listFit
    private val listRows = (data?.optJSONArray("largeRows") ?: data?.optJSONArray("rows")).entries()
        .take(listLimit)
    private val drawHeight = when {
        date == null -> min(height, 65f)
        format == CalendarWidgetFormat.DATE -> min(height, if (dateRows.isEmpty()) 62f else
            eventTop + dateRows.size * (dateRowHeight + 3f) + 8f)
        format == CalendarWidgetFormat.LIST -> min(height, maxOf(65f,
            eventTop + listRows.size * listStep + if (count > listRows.size) 28f else 12f))
        usesAgenda -> min(height, chartTop + agendaRows.size * agendaStep + if (agendaHidden > 0) 26f else 12f)
        axis != null -> min(height, chartTop + axis.height + chartTail)
        allDay.isNotEmpty() -> chartTop + 1f
        else -> 65f
    }

    fun draw(): Bitmap {
        val metrics = context.resources.displayMetrics
        // The launcher may receive several orientation layouts in one RemoteViews update.
        val pixelBudget = metrics.widthPixels.toDouble() * metrics.heightPixels / 4
        val scale = min(metrics.density, sqrt(pixelBudget / (width * drawHeight)).toFloat()).coerceAtLeast(.5f)
        val bitmap = Bitmap.createBitmap(ceil(width * scale).toInt(), ceil(drawHeight * scale).toInt(), Bitmap.Config.ARGB_8888)
        bitmap.density = (scale * 160).toInt()
        val canvas = Canvas(bitmap)
        canvas.scale(bitmap.width / width, bitmap.height / drawHeight)
        rectangle(canvas, 0f, 0f, width, drawHeight, 20f, background)
        readableLabels.clear()
        readableLabels.add(dateLabel)
        if (date == null) {
            heading(canvas)
            status(canvas, empty, 39f)
        } else when (format) {
            CalendarWidgetFormat.DATE -> dateCard(canvas)
            CalendarWidgetFormat.TIMELINE -> timeline(canvas)
            else -> list(canvas)
        }
        return bitmap
    }

    fun description(): String = (readableLabels + "カレンダーを開く").joinToString("、")

    private fun heading(canvas: Canvas) = text(canvas, dateLabel, inset, if (short) 7f else 11f, width - inset * 2, 13f, accent, true)

    private fun status(canvas: Canvas, message: String, top: Float) {
        readableLabels.add(message)
        text(canvas, message, inset, top, width - inset * 2, 11f, muted)
    }

    private fun dateCard(canvas: Canvas) {
        heading(canvas)
        if (dateRows.isEmpty()) {
            status(canvas, empty, 34f)
            return
        }
        for ((index, entry) in dateRows.withIndex()) {
            row(canvas, entry, inset, eventTop + (dateRowHeight + 3f) * index,
                width - inset * 2, dateRowHeight, time = if (short) entry.optString("time") else displayedRange(entry),
                separateTime = true)
        }
    }

    private fun list(canvas: Canvas) {
        heading(canvas)
        if (listRows.isEmpty()) {
            status(canvas, empty, 39f)
            return
        }
        for ((index, entry) in listRows.withIndex()) {
            val wide = width >= 180f
            row(canvas, entry, inset, eventTop + listStep * index, width - inset * 2, listStep - 3f,
                time = if (wide) displayedRange(entry) else entry.optString("time"), separateTime = true, rightTime = wide)
        }
        if (count > listRows.size) status(canvas, "ほか${count - listRows.size}件", eventTop + listStep * listRows.size)
    }

    private fun timeline(canvas: Canvas) {
        heading(canvas)
        for ((index, entry) in allDay.withIndex()) {
            val extra = if (index == allDay.lastIndex) allDayCount - allDay.size else 0
            row(canvas, entry, inset, 32f + 22f * index, width - inset * 2, 19f, if (extra > 0) " ＋$extra" else "")
        }
        if (axis == null) {
            if (allDay.isEmpty()) status(canvas, empty, 36f)
            return
        }

        if (usesAgenda) {
            for ((index, item) in agendaRows.withIndex()) {
                row(canvas, item.entry, inset, chartTop + index * agendaStep, width - inset * 2, agendaStep - 2f, time = range(item.time))
            }
            if (agendaHidden > 0) status(canvas, "ほか${agendaHidden}件", chartTop + agendaRows.size * agendaStep)
            return
        }

        val axisLeft = inset + 36f
        val axisEnd = width - inset
        fun y(minute: Int) = chartTop + axis.position(minute)
        var previous = Float.NEGATIVE_INFINITY
        for (minute in axis.start..axis.end step 60) {
            val line = y(minute)
            if (line - previous < 15f || axis.breaks.any { minute > it.start && minute < it.end }) continue
            text(canvas, clock(minute), inset, line - 6f, axisLeft - inset - 4f, 9f, muted)
            rectangle(canvas, axisLeft, line, axisEnd, line + .8f, 0f, divider)
            previous = line
        }
        for (gap in axis.breaks) {
            val top = y(gap.start)
            val bottom = y(gap.end)
            if (bottom - top >= 12f) {
                val label = if (width < 178f) "⋯" else "${clock(gap.start)}–${clock(gap.end)}  ⋯"
                text(canvas, label, axisLeft + 5f, (top + bottom) / 2 - 6f, axisEnd - axisLeft - 5f, 9f, muted)
            }
        }
        for (item in timelineRows) {
            val laneWidth = if (item.split) (axisEnd - axisLeft - 2f) / 2 else axisEnd - axisLeft
            val x = axisLeft + (laneWidth + 2f) * item.lane
            row(canvas, item.entry, x, chartTop + item.top, laneWidth, item.height, time = range(item.time))
        }
        if (hidden > 0) status(canvas, "ほか${hidden}件", chartTop + axis.height + 17f)
    }

    private fun JSONArray?.entries() = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

    private data class TimelineRow(val entry: JSONObject, val time: CalendarWidgetTime, val top: Float, val height: Float,
                                   val split: Boolean, val lane: Int)

    private fun range(time: CalendarWidgetTime) = "${clock(time.start)}–${clock(time.end)}"

    private fun displayedRange(entry: JSONObject): String {
        val time = entry.optString("time")
        val end = entry.optString("endTime")
        return when {
            end.isEmpty() -> time
            time == "継続中" -> "${end}まで"
            else -> "$time–$end"
        }
    }

    private fun clock(minute: Int) = "${minute / 60}:${(minute % 60).toString().padStart(2, '0')}"

    private fun row(canvas: Canvas, entry: JSONObject, left: Float, top: Float, width: Float, height: Float,
                    suffix: String = "", time: String = entry.optString("time"), separateTime: Boolean = false,
                    rightTime: Boolean = false) {
        val colors = entry.optJSONObject("colors")?.optJSONObject(scheme)
        val fill = color(colors, "backgroundColor", divider)
        val foreground = color(colors, "foregroundColor", ink)
        rectangle(canvas, left, top, left + width, top + height, 4f, fill)
        val title = "${entry.optString("title")}$suffix"
        val label = "$time  $title"
        readableLabels.add(label)
        if (height >= 10f) {
            val size = min(11f, height - 1f)
            val labelTop = top + (height - size) / 2f - 1f
            if (rightTime) {
                val timeWidth = 70f
                text(canvas, title, left + 6f, labelTop, width - timeWidth - 16f, size, foreground, true)
                text(canvas, time, left + width - timeWidth - 6f, labelTop, timeWidth, 10f, foreground, trailing = true)
            } else if (separateTime && height >= 26f) {
                text(canvas, time, left + 5f, top + 1f, width - 10f, 10f, foreground)
                text(canvas, title, left + 5f, top + 13f, width - 10f, 11f, foreground, true)
            } else if (separateTime) {
                val timeWidth = if (width >= 150f) 44f else 29f
                text(canvas, time, left + 5f, labelTop, timeWidth - 3f, 10f, foreground)
                text(canvas, title, left + 5f + timeWidth, labelTop, width - timeWidth - 10f, size, foreground, true)
            } else {
                val visibleLabel = if (width < 106f && time.contains('–')) title else label
                text(canvas, visibleLabel, left + 5f, labelTop, width - 10f, size, foreground, true)
            }
        }
    }

    private fun color(colors: JSONObject?, key: String, fallback: Int): Int {
        val value = colors?.optString(key) ?: return fallback
        return runCatching { Color.parseColor(value) }.getOrDefault(fallback)
    }

    private fun rectangle(canvas: Canvas, left: Float, top: Float, right: Float, bottom: Float, radius: Float, color: Int) {
        paint.color = color
        canvas.drawRoundRect(left, top, right, bottom, radius, radius, paint)
    }

    private fun text(canvas: Canvas, value: String, x: Float, top: Float, available: Float, size: Float, color: Int,
                     strong: Boolean = false, trailing: Boolean = false) {
        paint.color = color
        paint.typeface = if (strong) titleFont else textFont
        paint.textSize = size
        val text = TextUtils.ellipsize(value, paint, available.coerceAtLeast(0f), TextUtils.TruncateAt.END).toString()
        val position = if (trailing) x + available - paint.measureText(text) else x
        canvas.drawText(text, position, top - paint.ascent(), paint)
    }
}
