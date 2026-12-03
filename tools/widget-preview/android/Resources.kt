package android.content.res

class Configuration(dark: Boolean) {
    val uiMode = if (dark) UI_MODE_NIGHT_YES else 0

    companion object {
        const val UI_MODE_NIGHT_MASK = 0x30
        const val UI_MODE_NIGHT_YES = 0x20
    }
}

class Resources(dark: Boolean) {
    val configuration = Configuration(dark)
    val displayMetrics = android.util.DisplayMetrics()
}
