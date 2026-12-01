package expo.modules.liflowcalendarwidget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.AtomicFile
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class LiFlowCalendarWidgetModule : Module() {
    companion object {
        @Volatile
        internal var reactIsReady = false
            private set
    }

    override fun definition() = ModuleDefinition {
        Name("LiFlowCalendarWidget")
        OnCreate { reactIsReady = true }
        OnDestroy { reactIsReady = false }
        AsyncFunction("publish") { json: String ->
            val context = requireNotNull(appContext.reactContext)
            CalendarWidgetProvider.publish(context, json)
        }
    }
}

internal enum class CalendarWidgetFormat {
    DATE, LIST, TIMELINE;

    companion object {
        fun forSize(size: SizeF, compact: SizeF, compactPlacement: Boolean): CalendarWidgetFormat = when {
            size.width < compact.width * 1.4f -> DATE
            size.height < compact.height * (if (compactPlacement) 2.3f else 1.45f) -> LIST
            else -> TIMELINE
        }
    }
}

class CalendarWidgetProvider : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            REFRESH, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED -> refresh(context)
            else -> super.onReceive(context, intent)
        }
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = refresh(context)

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        update(context, manager, id, options, state(context).props)
    }

    override fun onDeleted(context: Context, ids: IntArray) {
        val edit = preferences(context).edit()
        ids.forEach { edit.remove(it.toString()).remove("$it.auto-width").remove("$it.auto-height").remove("$it.compact-placement") }
        edit.apply()
    }

    override fun onDisabled(context: Context) {
        context.getSystemService(AlarmManager::class.java)?.cancel(refreshIntent(context))
    }

    companion object {
        private const val REFRESH = "expo.modules.liflowcalendarwidget.REFRESH"
        private const val FLAGS = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        private data class State(val props: JSONObject?, val nextUpdate: Long?)

        private fun component(context: Context) = ComponentName(context, CalendarWidgetProvider::class.java)

        private fun preferences(context: Context) = context.getSharedPreferences("liflow-calendar-widget-formats", Context.MODE_PRIVATE)

        private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, "liflow-calendar-widget.json"))

        private fun refreshIntent(context: Context) = PendingIntent.getBroadcast(
            context, 0, Intent(REFRESH).setComponent(component(context)), FLAGS
        )

        @Synchronized
        internal fun publish(context: Context, json: String) {
            val snapshot = file(context)
            val stream = snapshot.startWrite()
            try {
                stream.write(json.toByteArray(Charsets.UTF_8))
                snapshot.finishWrite(stream)
            } catch (error: Exception) {
                snapshot.failWrite(stream)
                throw error
            }
            context.sendBroadcast(Intent(REFRESH).setComponent(component(context)))
        }

        @Synchronized
        private fun state(context: Context): State {
            val entries = runCatching { JSONArray(String(file(context).readFully(), Charsets.UTF_8)) }.getOrNull()
                ?: return State(null, null)
            val now = System.currentTimeMillis()
            var props: JSONObject? = null
            for (index in 0 until entries.length()) {
                val entry = entries.optJSONObject(index) ?: continue
                val timestamp = entry.optLong("timestamp")
                if (timestamp > now) return State(props, timestamp)
                props = entry.optJSONObject("props")
            }
            return State(props, null)
        }

        private fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(component(context))
            if (ids.isEmpty()) return
            val snapshot = state(context)
            for (id in ids) update(context, manager, id, manager.getAppWidgetOptions(id), snapshot.props)
            val alarms = context.getSystemService(AlarmManager::class.java) ?: return
            val intent = refreshIntent(context)
            if (snapshot.nextUpdate == null) alarms.cancel(intent)
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC, snapshot.nextUpdate, intent)
        }

        private fun update(context: Context, manager: AppWidgetManager, id: Int, options: Bundle, props: JSONObject?) {
            @Suppress("DEPRECATION")
            val sizes = if (Build.VERSION.SDK_INT >= 31) {
                options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES).orEmpty()
            } else emptyList()
            val narrowest = sizes.minWithOrNull(compareBy<SizeF> { it.width }.thenBy { it.height })
            val widest = sizes.maxWithOrNull(compareBy<SizeF> { it.width }.thenByDescending { it.height })
            val portrait = narrowest ?: SizeF(
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 144).coerceAtLeast(108).toFloat(),
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 144).coerceAtLeast(54).toFloat()
            )
            val landscape = widest ?: SizeF(
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, portrait.width.toInt()).coerceAtLeast(108).toFloat(),
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, portrait.height.toInt()).coerceAtLeast(54).toFloat()
            )
            val prefs = preferences(context)
            val hasBounds = narrowest != null || options.containsKey(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
            if (hasBounds && !prefs.contains("$id.auto-width")) {
                // Launcher cells vary. Existing widgets keep their original two-row sizing reference.
                prefs.edit().putFloat("$id.auto-width", portrait.width).putFloat("$id.auto-height", portrait.height)
                    .putBoolean("$id.compact-placement", portrait.height <= portrait.width * 1.35f).apply()
            }
            val compact = SizeF(prefs.getFloat("$id.auto-width", 144f), prefs.getFloat("$id.auto-height", 144f))
            val displayFormat = CalendarWidgetFormat.forSize(portrait, compact, prefs.getBoolean("$id.compact-placement", false))
            fun create(size: SizeF): RemoteViews {
                val content = CalendarWidgetView(context, size, displayFormat, props)
                return RemoteViews(context.packageName, R.layout.liflow_calendar_widget).apply {
                    setViewVisibility(R.id.liflow_calendar_widget_preview, View.GONE)
                    setViewVisibility(R.id.liflow_calendar_widget_content, View.VISIBLE)
                    setImageViewBitmap(R.id.liflow_calendar_widget_content, content.draw())
                    setContentDescription(R.id.liflow_calendar_widget_content, content.description())
                    val uri = Uri.parse("houseworkplanner:///widget-calendar").buildUpon()
                    content.date?.let { uri.appendQueryParameter("date", it) }
                    val launch = Intent(Intent.ACTION_VIEW, uri.build(), context, CalendarWidgetLaunchActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    setOnClickPendingIntent(R.id.liflow_calendar_widget_content, PendingIntent.getActivity(context, id, launch, FLAGS))
                }
            }
            // The actual host can be slightly smaller than the reported sizes after its padding.
            // Let RemoteViews select the correct orientation without a minimum-size fallback.
            val views = if (portrait == landscape) create(portrait) else RemoteViews(create(landscape), create(portrait))
            manager.updateAppWidget(id, views)
        }
    }
}
