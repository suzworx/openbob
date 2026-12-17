package `fun`.openbob.box.access

/**
 * The one string Android keeps in [android.provider.Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES]: flattened component
 * names separated by a colon. Bob appends his own and never overwrites (D24): Meta's TouchEventAccessibilityService must
 * stay, and so must every other entry a person enabled. Apps/android/scripts/portal.mjs has the same rule for
 * portal:restore, which removes only Bob's component.
 */
object AccessibilitySettings {
    const val SEPARATOR = ':'

    /** The components in [value], trimmed and without blanks, in the order Android keeps them. */
    fun entries(value: String?): List<String> =
        value.orEmpty().split(SEPARATOR).map { it.trim() }.filter { it.isNotEmpty() }

    /**
     * [component] appended to [value] unless an equivalent entry is already there; every existing entry stays exactly
     * where it was. This is how Bob re-adds himself on every start without ever touching Meta's service.
     */
    fun withService(value: String?, component: String): String {
        val existing = entries(value)
        return if (existing.any { same(it, component) }) existing.joinToString(SEPARATOR.toString())
        else (existing + component).joinToString(SEPARATOR.toString())
    }

    /** [value] without [component]; every other entry stays, in order. */
    fun withoutService(value: String?, component: String): String =
        entries(value).filterNot { same(it, component) }.joinToString(SEPARATOR.toString())

    /** Whether two flattened components name the same package and class (`pkg/.Cls` equals `pkg/pkg.Cls`). */
    fun same(first: String, second: String): Boolean {
        val a = canonical(first) ?: return false
        return a == canonical(second)
    }

    /** `pkg/.Cls` and `pkg/pkg.Cls` both as `pkg/pkg.Cls`; null for anything that is not a component. */
    fun canonical(value: String): String? {
        val at = value.indexOf('/')
        if (at <= 0 || at == value.length - 1) return null
        val pkg = value.substring(0, at).trim()
        var cls = value.substring(at + 1).trim()
        if (pkg.isEmpty() || cls.isEmpty()) return null
        if (cls.startsWith(".")) cls = pkg + cls
        return "$pkg/$cls"
    }
}
