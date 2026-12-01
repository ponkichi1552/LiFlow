package expo.modules.liflowcalendarwidget

import android.app.Activity
import android.content.Intent
import android.os.Bundle

class CalendarWidgetLaunchActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val target = intent.data?.takeIf { it.scheme == "houseworkplanner" && it.path == "/widget-calendar" }
        val main = packageManager.getLaunchIntentForPackage(packageName)?.component
        if (target != null && main != null) {
            // Cold restores of an existing Android task can keep its original MAIN intent.
            // Start with the widget's VIEW intent only when React is not running.
            val taskFlags = if (LiFlowCalendarWidgetModule.reactIsReady) {
                Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            } else {
                Intent.FLAG_ACTIVITY_CLEAR_TASK
            }
            startActivity(Intent(Intent.ACTION_VIEW, target).setComponent(main)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or taskFlags))
        }
        finish()
    }
}
