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
import java.text.BreakIterator
import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.sqrt

/** Draws the same agenda and time axis on old and new Android launchers. */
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
    val date = data?.optString("date", data.optString("agendaOnlyDate"))?.takeIf { it.matches(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")) }

    private val configuration = context.resources.configuration
    private val dark = when (props?.optString("appearance")) {
        "light" -> false
        "dark" -> true
        else -> configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    }
    private val scheme = if (dark) "dark" else "light"
    private val surface = Color.parseColor(if (dark) "#171C24" else "#FFFFFF")
    private val elevated = Color.parseColor(if (dark) "#252D39" else "#F4F6F9")
    private val ink = Color.parseColor(if (dark) "#EDF2FA" else "#292C3B")
    private val muted = Color.parseColor(if (dark) "#A7B4C9" else "#68718B")
    private val divider = Color.parseColor(if (dark) "#36404E" else "#DFE4EF")
    private val accent = Color.parseColor(if (dark) "#57D4EE" else "#1176A3")
    private val accentSoft = Color.parseColor(if (dark) "#193A47" else "#E4F7FC")
    private val width = size.width.coerceIn(108f, 1024f)
    private val height = size.height.coerceIn(54f, 1024f)
    private val short = height < 85f
    private val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG or TextPaint.SUBPIXEL_TEXT_FLAG)
    private val titleFont = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    private val textFont = Typeface.create("sans-serif", Typeface.NORMAL)
    private val readableLabels = mutableListOf<String>()
    private val dateCandidates = data?.optJSONArray("compactRows").entries().ifEmpty {
        listOfNotNull(data?.optJSONObject("next"))
    }
    private val denseDate = format == CalendarWidgetFormat.DATE && dateCandidates.size >= 3 &&
        height >= 105f && height < 140f
    private val inset = if (short) 8f else 12f
    private val headerTop = if (short) 4f else if (denseDate) 5f else 8f
    private val headerHeight = if (short) 18f else if (denseDate) 19f else 23f
    private val eventTop = headerTop + headerHeight + if (denseDate) 4f else 5f
    private val contentWidth = width - inset * 2
    private val dateLabel = if (date == null) "今日の予定" else data?.optString("dateLabel").orEmpty().ifEmpty { date }
    private val regularRows = data?.optJSONArray("rows").entries()
    private val count = data?.optInt("count", regularRows.size + data.optInt("remaining")) ?: 0
    private val empty = when {
        locked -> "アプリで契約を確認"
        date == null -> "アプリで更新"
        data?.has("agendaOnlyDate") == true && format != CalendarWidgetFormat.TIMELINE -> "続きはアプリで確認"
        data?.optBoolean("hadEvents") == true && format != CalendarWidgetFormat.TIMELINE -> "このあとの予定なし"
        else -> "今日の予定なし"
    }

    private val dateMinimum = if (short || denseDate) 24f else 33f
    private val dateBudget = height - eventTop - 5f
    private val dateCapacity = (dateBudget / dateMinimum).toInt().coerceIn(1, 3)
    private val dateRows = dateCandidates.take(dateCapacity)
    private val dateStep = if (short) 24f else (dateBudget / dateRows.size.coerceAtLeast(1)).coerceIn(dateMinimum, 33f)
    private val stackedList = width < 196f
    private val agendaStep = if (stackedList && !short) 32f else if (short) 24f else 27f
    private val listMinimum = if (stackedList || short) agendaStep else 22f
    private val listBudget = height - eventTop - 6f
    private val listLimit = (listBudget / listMinimum).toInt().coerceIn(1, 8)
    private val upcomingRows = data?.optJSONArray("largeRows").entries().ifEmpty { regularRows }
    private val listRows = upcomingRows.take(listLimit)
    private val listStep = (listBudget / listRows.size.coerceAtLeast(1)).coerceIn(listMinimum, agendaStep)

    private val large = format == CalendarWidgetFormat.TIMELINE
    private val fullDay = data?.optJSONObject("day")?.takeIf { large }
    private val dayAgenda = fullDay?.optJSONObject("agenda")
    private val gridMinimum = if (large) 42f else 38f
    private val gridCapacity = (listBudget / gridMinimum).toInt() * 2
    private val usesGrid = width >= 260f && when (format) {
        CalendarWidgetFormat.DATE -> false
        CalendarWidgetFormat.LIST -> gridCapacity >= 6
        CalendarWidgetFormat.TIMELINE -> gridCapacity >= 4 && (dayAgenda != null || fullDay == null)
    }
    private val gridRows = if (usesGrid) {
        val rows = dayAgenda?.optJSONArray("rows")?.entries() ?: upcomingRows
        rows.take(min(gridCapacity, if (large) 12 else 6))
    } else emptyList()
    private val day = fullDay?.takeUnless { usesGrid }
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
    private val allDayStep = if (stackedList) agendaStep else if (short) 24f else 28f
    private val chartTop = eventTop + allDayStep * allDay.size + 6f
    private val chartTail = if (hidden > 0) 37f else 18f
    private val axisLeft = inset + 35f
    private val axisEnd = width - inset
    private val laneGap = 4f
    private val axis = timed.takeIf { it.isNotEmpty() }?.let { items ->
        CalendarWidgetAxis(items.map { it.second }, (height - chartTop - chartTail).coerceAtLeast(16f),
            hourHeight = if (height >= 250f) 38f else 32f)
    }
    private val timelineRows = axis?.let { scale ->
        timed.mapIndexed { index, (entry, time) ->
            val split = entry.optBoolean("split")
            val lane = entry.optInt("lane").coerceIn(0, 1)
            val nextStart = timed.subList(index + 1, timed.size).firstOrNull { (other, _) ->
                !split || !other.optBoolean("split") || lane == other.optInt("lane")
            }?.second?.start
            val top = scale.position(time.start)
            val limit = nextStart?.let { scale.position(it) - 3f } ?: scale.height + 11f
            val laneWidth = if (split) (axisEnd - axisLeft - laneGap) / 2 else axisEnd - axisLeft
            val minHeight = if (laneWidth < 160f) 31f else 20f
            val height = min(limit, maxOf(scale.position(time.end), top + minHeight)) - top
            TimelineRow(entry, time, top, height, laneWidth, if (split) lane else 0)
        }
    }.orEmpty()
    private val usesAgenda = timelineRows.isNotEmpty() && (height < 110f || timelineRows.any {
        it.height < 20f || it.width < 85f || (it.width < 160f && it.height < 31f)
    })
    private val agendaTop = if (allDay.isEmpty()) eventTop else chartTop
    private val agendaCapacity = ((height - agendaTop - 19f) / agendaStep).toInt().coerceAtLeast(1)
    private val agendaRows = timelineRows.take(agendaCapacity)
    private val agendaHidden = hidden + timelineRows.size - agendaRows.size +
        if (short && timed.isNotEmpty()) allDayCount else 0

    fun draw(): Bitmap {
        val metrics = context.resources.displayMetrics
        // The launcher may receive several orientation layouts in one RemoteViews update.
        val pixelBudget = metrics.widthPixels.toDouble() * metrics.heightPixels / 4
        val scale = min(metrics.density, sqrt(pixelBudget / (width * height)).toFloat()).coerceAtLeast(.5f)
        val bitmap = Bitmap.createBitmap(ceil(width * scale).toInt(), ceil(height * scale).toInt(), Bitmap.Config.ARGB_8888)
        bitmap.density = (scale * 160).toInt()
        val canvas = Canvas(bitmap)
        canvas.scale(bitmap.width / width, bitmap.height / height)
        rectangle(canvas, 0f, 0f, width, height, 20f, divider)
        rectangle(canvas, 1f, 1f, width - 1f, height - 1f, 19f, surface)
        readableLabels.clear()
        readableLabels.add(dateLabel)
        val badge = when {
            date == null -> null
            format == CalendarWidgetFormat.DATE -> "${count}件".takeIf { count > dateRows.size }
            usesGrid -> {
                val more = (dayAgenda?.optInt("count", gridRows.size) ?: count) - gridRows.size
                "ほか${more}件".takeIf { more > 0 }
            }
            format == CalendarWidgetFormat.LIST || day == null ->
                "ほか${count - listRows.size}件".takeIf { listRows.isNotEmpty() && count > listRows.size }
            else -> null
        }
        heading(canvas, badge)
        if (date == null) {
            status(canvas, empty, eventTop + 4f)
        } else if (usesGrid) {
            grid(canvas)
        } else when (format) {
            CalendarWidgetFormat.DATE -> agenda(canvas, dateRows, dateStep, stacked = true)
            CalendarWidgetFormat.TIMELINE -> if (day == null) {
                agenda(canvas, listRows, listStep, stacked = stackedList)
            } else timeline(canvas)
            else -> agenda(canvas, listRows, listStep, stacked = stackedList)
        }
        return bitmap
    }

    fun description(): String = (readableLabels + "カレンダーを開く").joinToString("、")

    private fun heading(canvas: Canvas, badge: String?) {
        rectangle(canvas, inset, headerTop, width - inset, headerTop + headerHeight, 8f, accentSoft)
        val y = headerTop + if (short || denseDate) 2f else 4f
        paint.typeface = titleFont
        paint.textSize = 10f
        val badgeWidth = badge?.let { ceil(paint.measureText(it)) } ?: 0f
        val titleWidth = contentWidth - 14f - if (badge != null) badgeWidth + 7f else 0f
        val dateSize = if (short) 10f else if (width < 168f && badge != null) 11f else 12f
        val title = if (width < 130f && badge != null) dateLabel.substringBefore('（').trimEnd() else dateLabel
        text(canvas, title, inset + 7f, y, titleWidth, dateSize, ink, true)
        if (badge != null) {
            text(canvas, badge, width - inset - badgeWidth - 7f, y + 1f, badgeWidth, 10f, accent, true, trailing = true)
            readableLabels.add(badge)
        }
    }

    private fun status(canvas: Canvas, message: String, top: Float) {
        readableLabels.add(message)
        if (top + 12f <= height) text(canvas, message, inset + 7f, top, contentWidth - 14f, 11f, muted)
    }

    private fun agenda(canvas: Canvas, rows: List<JSONObject>, step: Float, stacked: Boolean) {
        if (rows.isEmpty()) {
            status(canvas, empty, eventTop + 4f)
            return
        }
        rows.forEachIndexed { index, entry ->
            val top = eventTop + step * index
            if (index > 0) rule(canvas, top)
            agendaRow(canvas, entry, top, step, stacked)
        }
    }

    private fun grid(canvas: Canvas) {
        if (gridRows.isEmpty()) {
            status(canvas, empty, eventTop + 4f)
            return
        }
        val gap = 8f
        val cellWidth = (contentWidth - gap) / 2
        val pairCount = (gridRows.size + 1) / 2
        val dense = pairCount == 6
        val titleSize = if (large) 12f else 11f
        val lineHeight = titleSize + 1f
        val titleWidth = cellWidth - if (large) 15f else 5f
        val pairs = gridRows.map { entry ->
            entry to gridTitleLines(entry.optString("title"), titleWidth, titleSize)
        }.chunked(2)
        val timeSize = 10f
        paint.textSize = timeSize
        val timeHeight = paint.descent() - paint.ascent()
        val timeOffset = { lines: Int -> lines * lineHeight + 1f }
        val pairHeights = pairs.map { pair -> timeOffset(pair.maxOf { it.second.size }) + timeHeight }
        val remainingHeight = listBudget - pairHeights.sum()
        val rowGaps = pairCount - 1
        val minimumPadding = if (large) 1f else .5f
        val rowGap = ((remainingHeight - minimumPadding * 2 * pairCount) / rowGaps.coerceAtLeast(1))
            .coerceIn(1f, if (dense) 3f else 4f)
        val padding = ((remainingHeight - rowGap * rowGaps) / (2 * pairCount))
            .coerceIn(minimumPadding, if (dense || !large) 3f else 4f)
        var top = eventTop
        pairs.forEachIndexed { index, pair ->
            if (!large && index > 0) rule(canvas, top - rowGap / 2)
            val y = top + padding
            pair.forEachIndexed { column, (entry, lines) ->
                val left = inset + column * (cellWidth + gap)
                val markerLeft = left + if (large) 5f else 0f
                val time = displayedRange(entry)
                val timeTop = y + pairHeights[index] - timeHeight
                val timeBottom = timeTop + timeHeight
                val marker = color(entry.optJSONObject("colors")?.optJSONObject(scheme), "accent", muted)
                if (large) rectangle(canvas, left, top, left + cellWidth, timeBottom + padding, 6f, elevated)
                rectangle(canvas, markerLeft, y, markerLeft + 2f, timeBottom, 1f, marker)
                lines.forEachIndexed { line, label ->
                    text(canvas, label, markerLeft + 5f, y + line * lineHeight, titleWidth, titleSize, ink)
                }
                text(canvas, time, markerLeft + 5f, timeTop, titleWidth, timeSize, muted)
                readableLabels.add("${entry.optString("title")}、$time")
            }
            top += pairHeights[index] + padding * 2 + rowGap
        }
    }

    private fun gridTitleLines(title: String, available: Float, size: Float): List<String> {
        paint.typeface = textFont
        paint.textSize = size
        if (paint.measureText(title) <= available) return listOf(title)

        val characters = BreakIterator.getCharacterInstance().apply { setText(title) }
        var end = characters.first()
        var next = characters.next()
        while (next != BreakIterator.DONE && paint.measureText(title.substring(0, next)) <= available) {
            end = next
            next = characters.next()
        }
        if (end == 0) return listOf(title)
        val words = BreakIterator.getLineInstance().apply { setText(title) }
        val wordEnd = if (words.isBoundary(end)) end else words.preceding(end)
        if (wordEnd >= end / 2 && wordEnd > 0) end = wordEnd
        return listOf(title.substring(0, end).trimEnd(), title.substring(end).trimStart())
    }

    private fun timeline(canvas: Canvas) {
        for ((index, entry) in allDay.withIndex()) {
            val extra = if (index == allDay.lastIndex) allDayCount - allDay.size else 0
            val time = displayedRange(entry) + if (extra > 0) " ＋$extra" else ""
            if (index > 0) rule(canvas, eventTop + index * allDayStep)
            agendaRow(canvas, entry, eventTop + index * allDayStep, allDayStep, stackedList, time)
        }
        if (axis == null) {
            if (allDay.isEmpty()) status(canvas, empty, eventTop + 4f)
            return
        }
        if (usesAgenda) {
            agendaRows.forEachIndexed { index, item ->
                val top = agendaTop + index * agendaStep
                if (index > 0) rule(canvas, top)
                agendaRow(canvas, item.entry, top, agendaStep, stackedList, range(item.time))
            }
            if (agendaHidden > 0) status(canvas, "ほか${agendaHidden}件", agendaTop + agendaRows.size * agendaStep)
            return
        }

        fun y(minute: Int) = chartTop + axis.position(minute)
        var previous = Float.NEGATIVE_INFINITY
        for (minute in axis.start..axis.end step 60) {
            val line = y(minute)
            if (line - previous < 16f || axis.breaks.any { minute > it.start && minute < it.end }) continue
            text(canvas, clock(minute), inset, line - 5f, axisLeft - inset - 5f, 9f, muted)
            rectangle(canvas, axisLeft, line, axisEnd, line + .8f, 0f, divider)
            previous = line
        }
        for (gap in axis.breaks) {
            val top = y(gap.start)
            val bottom = y(gap.end)
            if (bottom - top >= 14f) {
                val label = if (width < 178f) "⋯" else "${clock(gap.start)}–${clock(gap.end)}  ⋯"
                text(canvas, label, axisLeft + 7f, (top + bottom) / 2 - 5f, axisEnd - axisLeft - 7f, 9f, muted)
            }
        }
        timelineRows.forEach { item ->
            val x = axisLeft + (item.width + laneGap) * item.lane
            timelineCard(canvas, item, x)
        }
        if (hidden > 0) status(canvas, "ほか${hidden}件", chartTop + axis.height + 14f)
    }

    private fun JSONArray?.entries() = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

    private data class TimelineRow(val entry: JSONObject, val time: CalendarWidgetTime, val top: Float,
                                   val height: Float, val width: Float, val lane: Int)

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

    private fun rule(canvas: Canvas, top: Float) =
        rectangle(canvas, inset + 10f, top, width - inset, top + .6f, 0f, divider)

    private fun agendaRow(canvas: Canvas, entry: JSONObject, top: Float, rowHeight: Float,
                          stacked: Boolean, time: String = displayedRange(entry)) {
        val colors = entry.optJSONObject("colors")?.optJSONObject(scheme)
        val title = entry.optString("title")
        readableLabels.add("$title、$time")
        val marker = color(colors, "accent", muted)
        val tightlyStacked = stacked && rowHeight < 28f
        val y = top + if (tightlyStacked) 1f else 4f
        val titleSize = if (short) 11f else 12f
        rectangle(canvas, inset, y + 2f, inset + 2f, top + rowHeight - 4f, 1f, marker)
        if (stacked) {
            text(canvas, title, inset + 10f, y, contentWidth - 10f, titleSize, ink)
            text(canvas, time, inset + 10f, y + if (tightlyStacked) 12f else 15f, contentWidth - 10f, 10f, muted)
        } else {
            val timeWidth = 75f
            val centered = top + (rowHeight - titleSize) / 2f - 1f
            text(canvas, title, inset + 10f, centered, contentWidth - timeWidth - 19f, titleSize, ink)
            text(canvas, time, width - inset - timeWidth, centered + 1f, timeWidth, 10f, muted, trailing = true)
        }
    }

    private fun timelineCard(canvas: Canvas, item: TimelineRow, left: Float) {
        val top = chartTop + item.top
        val colors = item.entry.optJSONObject("colors")?.optJSONObject(scheme)
        val title = item.entry.optString("title")
        val time = range(item.time)
        readableLabels.add("$title、$time")
        rectangle(canvas, left, top, left + item.width, top + item.height, 5f, color(colors, "backgroundColor", elevated))
        rectangle(canvas, left + 2f, top + 4f, left + 4f, top + item.height - 4f, 1f, color(colors, "accent", muted))
        val y = top + if (item.height >= 31f) 4f else (item.height - 11f) / 2f - 1f
        if (item.height >= 31f) {
            text(canvas, title, left + 8f, y, item.width - 15f, 11f, ink)
            text(canvas, time, left + 8f, y + 14f, item.width - 15f, 9f, muted)
        } else {
            val timeWidth = 60f
            text(canvas, title, left + 8f, y, item.width - timeWidth - 22f, 11f, ink)
            text(canvas, time, left + item.width - timeWidth - 6f, y + 1f, timeWidth, 9f, muted, trailing = true)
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
