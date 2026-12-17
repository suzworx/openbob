package `fun`.openbob.box.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import `fun`.openbob.box.BuildConfig

/**
 * The live UI's pinned clock, for the mock-vs-real drift check (plan 41.5, D-41.5-b): the debug build's DebugDriver
 * (`--es clock <command>`, adb only) sets it, so the emulator and the Portal show the same clock and the same Bob. It pins
 * the live UI the way the JVM renders do: [wall] is [LocalWallTime] (the clock, the strip, a timer's frozen digits), and
 * [freeze] is [LocalBobTime] standing at t 0, every idle cycle (breath, sway) at phase 0 with his frame loop stopped, like
 * the flash gate's REST mode. A release build has no driver, so nothing ever sets it, and [Provide] gates on
 * [BuildConfig.DEBUG] besides.
 *
 * Commands: `pin <epochMillis>`, `unpin`, `freeze`, `unfreeze`. Freeze places Bob in the state he is in when it lands: drive
 * the state first, then `freeze` (again after a state change).
 * `freeze` takes [PinnedTime]'s defaults past t 0 (hour 12, idle), so a look that depends on the hour shows noon.
 */
internal object DebugClock {
    /** The pinned wall time (epoch ms), null for the real clock. */
    val wall = mutableStateOf<Long?>(null)

    /** Bob's pinned time while frozen, a new instance each `freeze` (so a second freeze re-places him), else null. */
    val freeze = mutableStateOf<PinnedTime?>(null)

    /** Bob's time while frozen: t 0, where every idle cycle is at phase 0. */
    const val FROZEN_T = 0L

    /** Runs one command; null when it was taken, else why not (adb's broadcast result carries it). */
    fun command(line: String): String? {
        val parts = line.trim().split(Regex("\\s+"))
        return when (parts[0]) {
            "pin" -> {
                val ms = parts.getOrNull(1)?.toLongOrNull()
                if (parts.size != 2 || ms == null || ms < 0) return "pin takes one epoch time in ms: pin <epochMillis>"
                wall.value = ms
                null
            }
            "unpin" -> if (parts.size == 1) { wall.value = null; null } else "unpin takes no argument"
            "freeze" -> if (parts.size == 1) { freeze.value = PinnedTime(FROZEN_T); null } else "freeze takes no argument"
            "unfreeze" -> if (parts.size == 1) { freeze.value = null; null } else "unfreeze takes no argument"
            else -> "unknown clock command ${parts[0]}: one of pin <epochMillis>, unpin, freeze, unfreeze"
        }
    }

    /** Back to the real clock and a live Bob. */
    fun reset() {
        wall.value = null
        freeze.value = null
    }

    /** Provides the pinned wall time and Bob's frozen time to [content], in a debug build and only while set. */
    @Composable
    fun Provide(content: @Composable () -> Unit) {
        if (!BuildConfig.DEBUG) return content()
        // Always the same provider (null is each local's default), so pinning never moves the UI to a new group and
        // resets what it remembers.
        CompositionLocalProvider(LocalWallTime provides wall.value, LocalBobTime provides freeze.value, content = content)
    }
}
