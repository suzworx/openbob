package `fun`.openbob.box.ui.motion

import `fun`.openbob.box.ui.BobLayout
import `fun`.openbob.box.ui.Rig
import `fun`.openbob.box.ui.Spot
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max

/**
 * Bob's trips between spots ([Spot]): his placement (his body's middle, his feet's line and his scale) rides springs
 * toward the spot's [BobLayout.place] instead of a fixed tween. A trip across the screen ([GLIDE]) winds up first
 * ([WIND_UP_MS], his placement held while the director crouches him and leans him back), then goes on a body-like spring
 * that overshoots about 4 % and settles, along a low arc ([arc]); the director adds his steps and his lean into the trip
 * from [progress] and [vx]. Onto or off a sheet a firm, quick spring (the sheet's live edge lifts him: BobState.ride);
 * into and out of the night slowly and firmly; with the system's animations off he is there at once, as before. A spot
 * that changes mid-trip retargets the springs where they are, at the speed they have, and carries his arc over (the
 * director takes up the new steps, [Start.AT_ONCE]): he never jumps. Screen px, the stage clock in ms; nothing allocates.
 */
internal class Travel {
    /** What an aim began: nothing to play (placed at once, or no change), a trip from a standstill, or one under way at once. */
    enum class Start { NONE, WIND_UP, AT_ONCE }

    private val x = Spring(GLIDE)
    private val y = Spring(GLIDE)
    private val s = Spring(GLIDE_SCALE).also { it.snap(1f) }
    /** The arc a turn mid-trip carried over, dying out on the body's spring (the new trip's own arc starts from 0). */
    private val carry = Spring(Feel.BODY)
    private var gliding = false

    /** The system's animations are off (animator scale 0, reduce motion): every aim places him at once, as before. */
    var reduced = false
    /** Every aim lands at once (the JVM renders pin the clock and draw one frame). */
    var instant = false

    private var w = -1
    private var h = -1
    private var spot: Spot? = null
    private var sheetTop = Float.NaN
    private var raised = Float.NaN
    private var aimX = 0f
    private var aimY = 0f
    private var aimS = 1f
    private var dist = 0f
    private var lift = 0f
    private var goAt = NONE
    private var at = NONE
    private var arrived = true

    /** How far along the trip is (0..1); never back, so an overshoot does not take another step. */
    var progress = 1f
        private set
    /** Which way it goes across the screen: -1 left, 1 right, 0 up or down. */
    var dirX = 0f
        private set
    /** A trip is on: winding up, under way, or still settling. */
    var moving = false
        private set
    /** A glide across the screen is under way (wound up and let go): he steps and leans into it. */
    val walking: Boolean get() = moving && gliding && goAt == NONE

    val scale: Float get() = s.value
    /** The canvas's top-left on screen, as [fun.openbob.box.ui.Placement]'s. */
    val left: Float get() = x.value - Rig.BODY_X * s.value
    val top: Float get() = y.value - Rig.FEET_Y * s.value
    /** The trip's arc, screen px up: highest halfway, nothing at either end (and what a turn carried over, dying out). */
    val arc: Float get() = if (moving) lift * 4f * progress * (1f - progress) + carry.value else 0f
    /** His speed across the screen in his own art px a ms (+ right): the director leans him into it. */
    val vx: Float get() = x.velocity / 1_000f / max(s.value, 0.05f)

    /**
     * Aims at [spot] on a [width] x [height] screen ([sheetTop] for a sheet's spot) at [t], and says what that began: a
     * trip with a wind-up (the director plays it), one under way at once (a turn mid-trip: it carries on from where he is,
     * at the speed and on the arc he has; the director takes up the new steps), or nothing. The first aim, a new screen
     * size and [instant] place him at once. [raise] (px) is how far Bob OS's dock lifts his stage line
     * ([BobLayout.place]'s lift): the dock coming or going under him where he stands moves him firmly, without a wind-up.
     */
    fun aim(width: Int, height: Int, spot: Spot, sheetTop: Float, t: Long, raise: Float = 0f, density: Float = 1f): Start {
        if (width == w && height == h && spot == this.spot && raise == raised && (spot != Spot.SHEET || sheetTop == this.sheetTop)) return Start.NONE
        val from = this.spot
        val resized = width != w || height != h
        w = width
        h = height
        this.spot = spot
        this.sheetTop = sheetTop
        raised = raise
        val p = BobLayout.place(width, height, spot, sheetTop, raise, density)
        aimX = p.bodyX
        aimY = p.feetY
        aimS = p.scale
        if (from == null || resized || instant || reduced) {
            land()
            return Start.NONE
        }
        val arcNow = arc
        val kind = when {
            from == Spot.SHEET || spot == Spot.SHEET || from == spot -> SHEET
            from == Spot.NIGHT || spot == Spot.NIGHT -> NIGHT
            else -> GLIDE
        }
        val glide = kind === GLIDE
        gliding = glide
        x.tune(kind)
        y.tune(kind)
        s.tune(if (glide) GLIDE_SCALE else kind)
        dist = hypot(aimX - x.value, aimY - y.value)
        val dx = aimX - x.value
        dirX = if (abs(dx) > 4f) (if (dx > 0f) 1f else -1f) else 0f
        lift = if (glide) (ARC_PER_PX * dist).coerceAtMost(ARC_MAX) else 0f
        progress = 0f
        arrived = false
        moving = true
        // From a standstill he winds up first; already on his way he just turns toward the new spot, his arc carried over.
        if (glide && abs(x.velocity) < STILL && abs(y.velocity) < STILL) {
            goAt = t + WIND_UP_MS
            return Start.WIND_UP
        }
        release()
        carry.value = arcNow
        carry.target = 0f
        return Start.AT_ONCE
    }

    /** Advances to [t]; true on the frame he arrives (the director settles him there). */
    fun step(t: Long): Boolean {
        var dt = if (at == NONE) 0f else (t - at).toFloat()
        at = t
        if (!moving) return false
        if (goAt != NONE && t >= goAt) {
            // Let go at the wind-up's end, not at this frame's start: held still until then, he has only the rest to go.
            dt = (t - goAt).toFloat()
            release()
        }
        x.step(dt)
        y.step(dt)
        s.step(dt)
        carry.step(dt)
        if (goAt != NONE) return false
        val k = if (dist > 0.5f) 1f - hypot(aimX - x.value, aimY - y.value) / dist else 1f
        progress = max(progress, k.coerceIn(0f, 1f))
        var landed = false
        if (!arrived && progress >= ARRIVE) {
            arrived = true
            landed = true
        }
        if (arrived && x.isAtRest(0.5f) && y.isAtRest(0.5f) && s.isAtRest(0.001f) && carry.isAtRest(0.05f)) land()
        return landed
    }

    private fun release() {
        goAt = NONE
        x.target = aimX
        y.target = aimY
        s.target = aimS
    }

    /** At the aim, still, on its whole pixels. */
    private fun land() {
        x.snap(aimX)
        y.snap(aimY)
        s.snap(aimS)
        carry.snap(0f)
        goAt = NONE
        moving = false
        arrived = true
        progress = 1f
    }

    companion object {
        /** A trip's wind-up: the placement holds while he crouches (data/bob-ds-v2: anticipation, 80 to 120 ms). */
        const val WIND_UP_MS = 110L
        /**
         * The glide across the screen: about 4 % over, settled in about 0.55 s; his scale never overshoots (he is never
         * drawn past his pixels) and is a little quicker, so he arrives at his size.
         */
        val GLIDE = SpringTuning(110f, 0.72f)
        val GLIDE_SCALE = SpringTuning(200f, 1f)
        /** Onto and off a sheet (about 0.3 s: the sheet's live edge carries him up and down) and into and out of the night (about 1.1 s). */
        val SHEET = SpringTuning(600f, 1f)
        val NIGHT = SpringTuning(30f, 1f)
        /** The arc: this much per px of the trip, at most [ARC_MAX] px. */
        const val ARC_PER_PX = 0.03f
        const val ARC_MAX = 10f
        /** He has arrived this far along (the overshoot and the settle are still to come). */
        const val ARRIVE = 0.97f
        /** Slower than this (px a second) he is standing still. */
        private const val STILL = 30f
        private const val NONE = Long.MIN_VALUE
    }
}
