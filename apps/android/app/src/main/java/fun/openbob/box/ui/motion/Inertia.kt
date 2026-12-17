package `fun`.openbob.box.ui.motion

import kotlin.math.abs

/**
 * Interruptions without a jump (inertialization): a keyed performance keeps producing its target pose, and when an
 * event changes that target at once (a tap cutting an idle look short, a nod restarting, a state change mid-gesture),
 * the jump goes here instead of onto the screen. Each channel holds an offset on its own spring, released toward 0, so
 * what is shown is the target plus a dying offset: it starts exactly where it was and catches the new move up with the
 * channel's own spring, the body first, the head after it, the arms last. Between interruptions every offset is 0 and
 * the target is shown as authored, frame for frame. Nothing allocates.
 */
class Inertia(specs: Array<SpringTuning>) {
    private val springs = Array(specs.size) { Spring(specs[it]) }

    val size: Int get() = springs.size

    /**
     * Channel [i] jumped by [jump] (the target before minus the target after): the offset takes it. A difference under
     * [EPS] is no jump (two evaluations of one continuous move), so it never leaves a trace.
     */
    fun absorb(i: Int, jump: Float) {
        if (abs(jump) > EPS) springs[i].value += jump
    }

    fun offset(i: Int): Float = springs[i].value

    /**
     * Advances every offset; one that has died out is exactly 0 again (a spring lands on its target at rest), so the target
     * shows exactly as authored, and a channel at rest does no work.
     */
    fun step(dtMs: Float) {
        for (s in springs) s.step(dtMs)
    }

    /** Every offset is (all but) gone. */
    fun atRest(eps: Float = 1e-3f): Boolean {
        for (s in springs) if (!s.isAtRest(eps)) return false
        return true
    }

    fun clear() {
        for (s in springs) s.snap(0f)
    }

    /** A new feel from now on (a personality), the offsets and their speeds carrying on. Same size only. */
    fun tune(specs: Array<SpringTuning>) {
        require(specs.size == springs.size) { "inertia: ${specs.size} specs for ${springs.size} channels" }
        for (i in springs.indices) springs[i].tune(specs[i])
    }

    companion object {
        /** Smaller than this (px, degrees or scale) is no jump, and an offset this small is gone. */
        const val EPS = 1e-4f
    }
}
