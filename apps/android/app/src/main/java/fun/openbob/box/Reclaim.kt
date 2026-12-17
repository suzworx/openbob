package `fun`.openbob.box

/**
 * Bob takes the screen back (row 14, plan section 14) from a surface he opened for a grown-up (the Portal's Settings, the
 * Wi-Fi panel) once the grown-up's unlocked minutes end (D28): a child who gets the box back must not find Meta's
 * Settings left open. Never sooner than [MIN_MS] after he opened it (D36: a grown-up typing a Wi-Fi password is not
 * pulled out after seconds), and never over a call (the audio mode is not normal: a call started over the panel holds
 * the mic). A Meta surface Bob did not open (a call, an update) is never taken back here: Android 10 tells a HOME app
 * nothing about it without an accessibility service (D24), and a call must never be closed by a guess.
 */
object Reclaim {
    /** D36: the least time between Bob opening a grown-up's surface and taking the screen back. */
    const val MIN_MS = 60_000L

    /**
     * How long after [now] (when Bob opened it) he takes the screen back: the rest of the unlocked minutes, at least
     * [MIN_MS]; null when nothing is unlocked to end.
     */
    fun dueIn(unlockedUntilMs: Long, now: Long): Long? = (unlockedUntilMs - now).takeIf { unlockedUntilMs > 0 }?.coerceAtLeast(MIN_MS)

    /** At that time: only if what Bob [opened] is still in front of him ([bobInFront] false) and no call is on. */
    fun takesBack(opened: Boolean, bobInFront: Boolean, inCall: Boolean): Boolean = opened && !bobInFront && !inCall
}
