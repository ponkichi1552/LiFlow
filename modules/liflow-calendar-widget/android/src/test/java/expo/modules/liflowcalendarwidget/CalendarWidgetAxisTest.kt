package expo.modules.liflowcalendarwidget

import org.junit.Assert.assertEquals
import org.junit.Test

class CalendarWidgetAxisTest {
    @Test
    fun cropsToScheduledHoursAndCompressesOnlyLongGaps() {
        val axis = CalendarWidgetAxis(listOf(CalendarWidgetTime(540, 600), CalendarWidgetTime(780, 840)), 500f)
        assertEquals(540, axis.start)
        assertEquals(840, axis.end)
        assertEquals(listOf(CalendarWidgetTime(600, 780)), axis.breaks)
        assertEquals(26f, axis.position(600), .01f)
        assertEquals(20f, axis.position(780) - axis.position(600), .01f)
        assertEquals(72f, axis.height, .01f)
    }

    @Test
    fun maintainsTheOccupiedTimeOfOverlappingAndOvernightAppointments() {
        val axis = CalendarWidgetAxis(listOf(
            CalendarWidgetTime(1380, 1440), CalendarWidgetTime(1390, 1410), CalendarWidgetTime(1410, 1430)
        ), 24f)
        assertEquals(emptyList<CalendarWidgetTime>(), axis.breaks)
        assertEquals(24f, axis.height, .01f)
        assertEquals(12f, axis.position(1410), .01f)
        assertEquals(24f, axis.position(1440), .01f)
    }
}
