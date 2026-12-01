package expo.modules.liflowcalendarwidget

internal data class CalendarWidgetTime(val start: Int, val end: Int)

internal class CalendarWidgetAxis(times: List<CalendarWidgetTime>, maxHeight: Float) {
    val start = times.minOf { it.start } / 60 * 60
    val end = (times.maxOf { it.end } + 59) / 60 * 60
    val breaks: List<CalendarWidgetTime> = buildList {
        var coveredUntil = start
        for (time in times.sortedBy { it.start }) {
            if (time.start - coveredUntil >= 120) add(CalendarWidgetTime(coveredUntil, time.start))
            coveredUntil = maxOf(coveredUntil, time.end)
        }
    }

    private val minutes = end - start - breaks.sumOf { it.end - it.start }
    private val naturalHeight = minutes * MINUTE_HEIGHT + breaks.size * BREAK_HEIGHT
    private val scale = (maxHeight / naturalHeight).coerceAtMost(1f)
    val height = naturalHeight * scale

    fun position(minute: Int): Float {
        val point = minute.coerceIn(start, end)
        var position = (point - start) * MINUTE_HEIGHT
        for (gap in breaks) {
            val passed = (point - gap.start).coerceIn(0, gap.end - gap.start)
            position -= passed * (MINUTE_HEIGHT - BREAK_HEIGHT / (gap.end - gap.start))
        }
        return position * scale
    }

    companion object {
        private const val MINUTE_HEIGHT = 26f / 60
        private const val BREAK_HEIGHT = 20f
    }
}
