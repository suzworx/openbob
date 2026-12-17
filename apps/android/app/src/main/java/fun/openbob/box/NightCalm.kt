package `fun`.openbob.box

/**
 * Night calm: after a minute at rest at night, Bob turns the backlight down to a glow; do not disturb dims him after the
 * same idle minute, at rest on the home, and never under someone using the box. Night is Bob OS's one night
 * ([fun.openbob.box.os.OsModel.nightNow]: the schedule's hours or a dark room, or as a person forced it), so the light
 * sensor and the clock never disagree. Pure, so the JVM tests own every threshold.
 */
object NightCalm {
    const val IDLE_MS = 60_000L
    /**
     * A room this dark or darker is dark; one this bright or brighter is lit; in between it stays as it was.
     * Measured on the Portal Go: an unlit room at 1 a.m. reads a steady 6 lux (the screen lights its own sensor).
     */
    const val DARK_LUX = 10f
    const val BRIGHT_LUX = 30f
    /** The calm backlight, and the lowest Bob ever sets. */
    const val FLOOR = 0.03f
    /** design/bob/tokens.json states.dnd.dim. */
    const val DND_DIM = 0.45f
    /** WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE: the system's own brightness. */
    const val NO_OVERRIDE = -1f

    fun dark(lux: Float, wasDark: Boolean?): Boolean = when {
        lux <= DARK_LUX -> true
        lux >= BRIGHT_LUX -> false
        else -> wasDark ?: false
    }

    /** At Ready and untouched for [IDLE_MS]: nobody is using the box. */
    fun idle(ready: Boolean, idleMs: Long): Boolean = ready && idleMs >= IDLE_MS

    /** How long the box still counts as in use after an app that holds it (Calm) ends or Bob's spoken line goes. */
    const val AFTER_USE_MS = 30_000L

    /**
     * The box is held in use: an app that holds it (a running Calm) or Bob's line on screen ([inUse]), or less than
     * [AFTER_USE_MS] since the last of them ended ([endedAtMs]; 0: never), so "Well done!" and "Again" never end under the glow.
     */
    fun held(now: Long, inUse: Boolean, endedAtMs: Long): Boolean = inUse || (endedAtMs > 0 && now - endedAtMs < AFTER_USE_MS)

    /** At [night] (Bob OS's: the schedule or a dark room) and idle, unless Settings' Night calm switch is off or the box is [held]. */
    fun calm(ready: Boolean, idleMs: Long, night: Boolean, on: Boolean = true, held: Boolean = false): Boolean =
        on && night && !held && idle(ready, idleMs)

    /**
     * Night came with [cap], the loudest Bob may speak (plan section 18): the volume Bob lowers the speaker to, or null when
     * it is already at or under the cap, or muted (nothing to lower).
     */
    fun capped(volume: Int, muted: Boolean, cap: Int): Int? = cap.takeIf { !muted && volume > it }

    /**
     * Morning: the household's volume [before] the night, given back only while the speaker is still at the [cappedTo]
     * Bob set (a person who turned it up or down in the night chose theirs); null gives nothing back. Kitchen's volume step
     * and the Call scene's do not disturb give back by the same rule.
     */
    fun <T : Any> givenBack(volume: T, cappedTo: T?, before: T?): T? = before?.takeIf { cappedTo != null && volume == cappedTo }

    /**
     * The control channel's screen off: WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_OFF, the lowest backlight the
     * panel has, under a black screen.
     */
    const val BLANK = 0f

    /**
     * The window brightness (0..1, or [NO_OVERRIDE]) for [system], the person's own setting (0..1). Do not disturb dims
     * only while Bob is [resting]: idle at Ready on the home, never in an app or under a finger. [own] is the brightness
     * a person set in quick settings (0..1; null leaves the system's in charge): it holds everywhere but under the night's
     * calm and a blank screen, and never goes below the floor (0 is the dimmest, not off). The [dawn] (the day in a
     * still-dark room, Bob OS's dawnHeld) keeps the night's floor only while the box is [idle] (the calm's own rule) and no
     * [own] brightness is set.
     */
    fun brightness(calm: Boolean, dnd: Boolean, resting: Boolean, system: Float, blank: Boolean = false, own: Float? = null,
        dawn: Boolean = false, idle: Boolean = false): Float = when {
        blank -> BLANK
        calm -> FLOOR
        dawn && idle && own == null -> FLOOR
        dnd && resting -> ((own ?: system) * DND_DIM).coerceAtLeast(FLOOR)
        own != null -> own.coerceIn(FLOOR, 1f)
        else -> NO_OVERRIDE
    }
}
