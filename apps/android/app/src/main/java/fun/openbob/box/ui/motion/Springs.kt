package `fun`.openbob.box.ui.motion

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A spring's tuning, as Compose's `spring()`: [stiffness] for a unit [mass] (the natural frequency is
 * sqrt(stiffness / mass) rad/s) and [dampingRatio] (1 never overshoots; under 1 overshoots by
 * exp(-pi z / sqrt(1 - z^2))).
 */
class SpringTuning(val stiffness: Float, val dampingRatio: Float, val mass: Float = 1f)

/**
 * The house springs (data/bob-ds-v2 performance.md, "House constants"), the one place their numbers live: BobDirector's
 * closed-form springs use these too, so a real-time spring and a keyed gesture feel the same.
 */
object Feel {
    /** The body: arriving, settling, landings and perks; about 4 % over. */
    const val BODY_K = 420f
    const val BODY_Z = 0.72f
    /** Arms and the button trailing the body: about 20 % over, settled (within 2 % to stay) in about 480 ms. */
    const val FOLLOW_K = 300f
    const val FOLLOW_Z = 0.45f
    /** Everything after a mistake: no overshoot. */
    const val FIRM_K = 420f
    const val FIRM_Z = 1f

    val BODY = SpringTuning(BODY_K, BODY_Z)
    val FOLLOW = SpringTuning(FOLLOW_K, FOLLOW_Z)
    val FIRM = SpringTuning(FIRM_K, FIRM_Z)
}

/**
 * A real-time damped spring: [value] chases [target], carrying [velocity] (units a second). [step] advances it by the
 * exact solution of the damped oscillator over the step, holding the target still across it, so a trajectory is the
 * same at 30, 60 or 120 fps, a stalled 50 ms frame is as stable as a 4 ms one, and a huge step only settles it (it never
 * overflows to NaN). Changing [target] mid-flight moves neither the value nor the velocity: the momentum carries on into
 * the new move (interruptible by construction). The step's 2 x 2 transition is cached for the last frame time, so a
 * steady frame rate costs a few multiplies and no exp, sin or cos; nothing ever allocates.
 */
class Spring(stiffness: Float, dampingRatio: Float, mass: Float = 1f) {
    constructor(spec: SpringTuning) : this(spec.stiffness, spec.dampingRatio, spec.mass)

    var value = 0f
    var velocity = 0f
    var target = 0f

    private var w0 = sqrt(stiffness / mass)
    private var z = dampingRatio
    private var m = mass
    private var cachedDt = -1f

    /** The spring's current tuning, as it was built or last [tune]d (a test and the personality table read it). */
    internal val stiffnessNow: Float get() = w0 * w0 * m
    internal val dampingNow: Float get() = z

    /** The frame time (ms) whose transition is cached (-1 before the first): a step that does work computes it. */
    internal val cachedStepMs: Float get() = cachedDt
    private var a = 1f
    private var b = 0f
    private var c = 0f
    private var d = 1f

    /**
     * Advances [dtMs] (no step for 0, negative or NaN; a step past [SETTLE_MS] lands at rest on the target). At rest it does
     * no work (no exp, sin or cos), and once within [REST] of its target, barely moving, it lands exactly on it, so a
     * settled spring stays one that does no work.
     */
    fun step(dtMs: Float) {
        if (!(dtMs > 0f)) return
        if (velocity == 0f && value == target) return
        if (dtMs >= SETTLE_MS) {
            value = target
            velocity = 0f
            return
        }
        if (dtMs != cachedDt) transition(dtMs)
        val x = value - target
        val v = velocity
        value = target + a * x + b * v
        velocity = c * x + d * v
        if (abs(value - target) <= REST && abs(velocity) <= REST * 10f) {
            value = target
            velocity = 0f
        }
    }

    /** At [v], still: no motion carries over (a placed pose, a pinned render). */
    fun snap(v: Float) {
        value = v
        target = v
        velocity = 0f
    }

    /** A kick: [dv] more velocity (units a second), the way a poke or a fling hands the spring its energy. */
    fun kick(dv: Float) {
        velocity += dv
    }

    /** A new feel from now on (a trip of another kind); the value and the velocity carry on. */
    fun tune(spec: SpringTuning) {
        w0 = sqrt(spec.stiffness / spec.mass)
        z = spec.dampingRatio
        m = spec.mass
        cachedDt = -1f
    }

    /** Within [eps] of the target and moving under [eps] per 100 ms. */
    fun isAtRest(eps: Float = 1e-3f): Boolean = abs(value - target) <= eps && abs(velocity) <= eps * 10f

    /** The exact transition over [dtMs] for this spring: x' = a x + b v, v' = c x + d v (x is the offset from the target). */
    private fun transition(dtMs: Float) {
        cachedDt = dtMs
        val t = dtMs / 1_000f
        when {
            abs(z - 1f) < 1e-3f -> {
                val e = exp(-w0 * t)
                a = e * (1f + w0 * t)
                b = e * t
                c = -e * w0 * w0 * t
                d = e * (1f - w0 * t)
            }
            z < 1f -> {
                val wd = w0 * sqrt(1f - z * z)
                val e = exp(-z * w0 * t)
                val cs = cos(wd * t)
                val sn = sin(wd * t)
                a = e * (cs + z * w0 / wd * sn)
                b = e * sn / wd
                c = -e * w0 * w0 / wd * sn
                d = e * (cs - z * w0 / wd * sn)
            }
            else -> {
                val root = sqrt(z * z - 1f)
                val r1 = -w0 * (z - root)
                val r2 = -w0 * (z + root)
                val e1 = exp(r1 * t)
                val e2 = exp(r2 * t)
                val k = 1f / (r1 - r2)
                a = (r1 * e2 - r2 * e1) * k
                b = (e1 - e2) * k
                c = r1 * r2 * (e2 - e1) * k
                d = (r1 * e1 - r2 * e2) * k
            }
        }
    }

    companion object {
        /** A step this long settles any spring Bob uses (the slowest, the night's, is still within 1e-6 after 10 s). */
        const val SETTLE_MS = 60_000f
        /** Closer than this (px, degrees, scale or level; its speed under ten times it a second) is at rest: no one can see the rest. */
        const val REST = 1e-4f
    }
}

/** Two springs with one tuning: a point in 2-D (a gaze, a placement). */
class Spring2(stiffness: Float, dampingRatio: Float, mass: Float = 1f) {
    constructor(spec: SpringTuning) : this(spec.stiffness, spec.dampingRatio, spec.mass)

    val x = Spring(stiffness, dampingRatio, mass)
    val y = Spring(stiffness, dampingRatio, mass)

    fun target(tx: Float, ty: Float) {
        x.target = tx
        y.target = ty
    }

    fun step(dtMs: Float) {
        x.step(dtMs)
        y.step(dtMs)
    }

    fun snap(vx: Float, vy: Float) {
        x.snap(vx)
        y.snap(vy)
    }

    fun isAtRest(eps: Float = 1e-3f): Boolean = x.isAtRest(eps) && y.isAtRest(eps)
}
