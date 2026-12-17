package `fun`.openbob.box.os

import kotlin.math.abs
import kotlin.math.max

/**
 * Row 3.3 (D25): scores "someone walked up" from three signals, a jump in the light level, voice activity and a touch.
 * No proximity sensor and no camera. Presence only ever brightens the screen; the caller emits [OsEvent.Presence] on the
 * `true` an input returns, and nothing here makes a sound.
 *
 * Each signal kind adds its weight once while it is fresh (within [Config.windowMs]); presence starts when the fresh
 * weights reach [Config.threshold]. With the defaults a touch is enough on its own, while a light jump alone (the cat, a
 * cloud) and voice alone (the TV) are not: it takes both. Presence ends [Config.timeoutMs] after the last signal.
 *
 * Self-light: the screen's own brightness change lights the room, so the caller reports it with [brightnessChanged] and
 * every light reading for [Config.selfLightMs] after it is ignored; the last of those readings becomes the new baseline,
 * so the step the screen caused never counts later either.
 *
 * Pure and clock-free: every input carries its time in milliseconds. The defaults are first guesses, tuned by E-3.3-e.
 */
class WalkUp(private val cfg: Config = Config()) {
    data class Config(
        /** A light change counts when it is at least this many lux... */
        val luxMinJump: Float = 8f,
        /** ...and at least this fraction of the previous reading. */
        val luxJumpRatio: Float = 0.5f,
        val luxWeight: Float = 0.6f,
        val voiceWeight: Float = 0.5f,
        val touchWeight: Float = 1f,
        val threshold: Float = 1f,
        /** How long a signal stays fresh for the score. */
        val windowMs: Long = 5_000,
        /** Light readings this long after the screen's own brightness change are the screen, not a person. */
        val selfLightMs: Long = 2_000,
        /** Presence ends this long after the last signal (plan 3: the glow times out in 20 s). */
        val timeoutMs: Long = WalkUp.GLOW_MS,
    )

    private enum class Kind { LUX, VOICE, TOUCH }

    private val lastSeen = mutableMapOf<Kind, Long>()
    private var baselineLux: Float? = null
    private var selfLightUntil = Long.MIN_VALUE
    private var lastSignalAt = Long.MIN_VALUE
    private var present = false

    /** The screen changed its own brightness at [atMs]: ignore the light it makes. */
    fun brightnessChanged(atMs: Long) {
        selfLightUntil = atMs + cfg.selfLightMs
    }

    /** A light-sensor reading. Returns true when presence just started. */
    fun lux(lux: Float, atMs: Long): Boolean {
        val base = baselineLux
        baselineLux = lux
        if (atMs <= selfLightUntil || base == null) return false
        val jump = abs(lux - base) >= max(cfg.luxMinJump, cfg.luxJumpRatio * base)
        return jump && signal(Kind.LUX, atMs)
    }

    /** Voice activity from the mic (not a wake word). Returns true when presence just started. */
    fun voice(atMs: Long): Boolean = signal(Kind.VOICE, atMs)

    /** A touch anywhere on the screen. Returns true when presence just started. */
    fun touch(atMs: Long): Boolean = signal(Kind.TOUCH, atMs)

    /** Whether someone is there at [nowMs]; false once [Config.timeoutMs] passed with no signal. */
    fun present(nowMs: Long): Boolean {
        if (present && nowMs - lastSignalAt >= cfg.timeoutMs) present = false
        return present
    }

    /** The current score: the weights of the fresh signal kinds. */
    fun score(nowMs: Long): Float = lastSeen.entries
        .filter { nowMs - it.value < cfg.windowMs }
        .sumOf { weight(it.key).toDouble() }
        .toFloat()

    private fun signal(kind: Kind, atMs: Long): Boolean {
        val wasPresent = present(atMs)
        lastSeen[kind] = atMs
        if (wasPresent) {
            lastSignalAt = atMs // any signal keeps an existing presence alive
            return false
        }
        if (score(atMs) < cfg.threshold) return false
        present = true
        lastSignalAt = atMs
        return true
    }

    private fun weight(kind: Kind): Float = when (kind) {
        Kind.LUX -> cfg.luxWeight
        Kind.VOICE -> cfg.voiceWeight
        Kind.TOUCH -> cfg.touchWeight
    }

    companion object {
        /**
         * How long a walk-up lasts: presence ends this long after the last signal (E-3.3-a) and the edge's light answers
         * for the same 20 s (E-3.3-c, `WalkGlow`). The plan's number, in one place.
         */
        const val GLOW_MS = 20_000L
    }
}
