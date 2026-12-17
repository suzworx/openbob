package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.motion.Feel
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.sin
import kotlin.math.sqrt

/* The curves Bob's performance is made of: easings, closed-form springs, envelopes and the breath; pure functions. */

internal fun lerp(a: Float, b: Float, k: Float): Float = a + (b - a) * k

/** 0 <= [u] <= [len], with no range object (the frame allocates nothing). */
internal fun within(u: Long, len: Long): Boolean = u >= 0 && u <= len

internal fun ramp(x: Long, from: Float, to: Float): Float = ((x - from) / (to - from)).coerceIn(0f, 1f)

internal fun ramp(x: Float, from: Float, to: Float): Float = ((x - from) / (to - from)).coerceIn(0f, 1f)

/** The house curve, cubic-bezier(.45,0,.55,1). */
internal fun ease(x: Float): Float = House.transform(x.coerceIn(0f, 1f))

internal fun easeIn(x: Float): Float = x.coerceIn(0f, 1f).let { it * it }

internal fun easeOut(x: Float): Float = x.coerceIn(0f, 1f).let { 1f - (1f - it) * (1f - it) }

/** 0 -> 1 -> 0 between [from] and [to] (a raised cosine), 0 outside. */
internal fun bump(x: Float, from: Float, to: Float): Float {
    if (x <= from || x >= to) return 0f
    return (1f - cos(2.0 * PI * (x - from) / (to - from)).toFloat()) / 2f
}

/** In over the first 18 %, held, out over the last 25 % of [len] ms; 0 outside. */
internal fun env(u: Long, len: Float): Float {
    if (u < 0 || u > len) return 0f
    val x = u / len
    return when {
        x < 0.18f -> ease(x / 0.18f)
        x > 0.75f -> 1f - ease((x - 0.75f) / 0.25f)
        else -> 1f
    }
}

/**
 * A damped spring's step response at [s] seconds (0 -> 1, overshooting when [zeta] < 1, never at 1: the firm spring),
 * stiffness as Compose's.
 */
internal fun spring(s: Float, zeta: Float, stiffness: Float): Float {
    if (s <= 0f) return 0f
    val w0 = sqrt(stiffness)
    if (zeta >= 1f) return 1f - exp(-w0 * s) * (1f + w0 * s)
    val wd = w0 * sqrt(1f - zeta * zeta)
    val e = exp(-zeta * w0 * s)
    return 1f - e * (cos(wd * s) + zeta * w0 / wd * sin(wd * s))
}

/** The firm spring (after a mistake: no overshoot), [ms] after it is let go. */
internal fun firm(ms: Long): Float = spring(ms / 1_000f, Feel.FIRM_Z, Feel.FIRM_K)

/** A pose held from [from] to [to] ms on a spring: 0 -> 1 from [from], back to 0 from [to] (0 at [u] before [from]). */
internal fun hold(u: Long, from: Long, to: Long, zeta: Float, stiffness: Float): Float =
    spring((u - from) / 1_000f, zeta, stiffness) - spring((u - to) / 1_000f, zeta, stiffness)

/** A plucked spring at [s] seconds: 1 at the pluck, swinging through 0 and dying out (0 before it). */
internal fun damped(s: Float, zeta: Float, stiffness: Float): Float {
    if (s < 0f) return 0f
    val w0 = sqrt(stiffness)
    val wd = w0 * sqrt(1f - zeta * zeta)
    return exp(-zeta * w0 * s) * cos(wd * s)
}

/**
 * A kicked spring at [s] seconds (secondary motion: a part hanging off him, struck by the body's move): 0 at the kick and
 * before it, its first swing 1 a quarter period later, then swinging through 0 and dying out. Unlike [damped] it starts
 * where the part stands, so a wobble never snaps to its first swing.
 */
internal fun kicked(s: Float, zeta: Float, stiffness: Float): Float {
    if (s <= 0f) return 0f
    val w0 = sqrt(stiffness)
    val wd = w0 * sqrt(1f - zeta * zeta)
    val peakAt = atan(wd / (zeta * w0)) / wd
    return exp(-zeta * w0 * (s - peakAt)) * sin(wd * s) / sin(wd * peakAt)
}

/** A raised-cosine breath, 0..1, of [periodMs] (the phase from the long time, so it never loses precision). */
internal fun breathe(t: Long, periodMs: Int): Float = (1f - cos(2.0 * PI * Math.floorMod(t, periodMs.toLong()) / periodMs).toFloat()) / 2f

/** A sine of [periodMs], -1..1. */
internal fun wave(t: Long, periodMs: Int): Float = sin(2.0 * PI * Math.floorMod(t, periodMs.toLong()) / periodMs).toFloat()

/** sin(2 pi [cycles] ([x] - [lag])) once [x] is past [lag], 0 before: a wiggle that starts late and starts at rest. */
internal fun lagSin(x: Float, lag: Float, cycles: Float): Float = if (x <= lag) 0f else sin(2.0 * PI * cycles * (x - lag)).toFloat()

/** sin(pi [x]) for a beat count, from its fraction, so an hour-long ring keeps its precision. */
internal fun sinPi(x: Double): Float {
    val n = floor(x)
    val s = sin(PI * (x - n)).toFloat()
    return if (Math.floorMod(n.toLong(), 2L) == 0L) s else -s
}

internal fun envelope(current: Float, target: Float, dtMs: Long, attackMs: Float, releaseMs: Float): Float {
    val tau = if (target > current) attackMs else releaseMs
    return current + (target - current) * (1f - exp(-dtMs / tau))
}

/** A blink: shut in 100 ms (ease-in), open in 200 ms (ease-out): 1 -> 0.12 -> 1. */
internal fun blinkCurve(d: Long): Float = when {
    d < 0 || d >= 300 -> 1f
    d < 100 -> 1f - (1f - BobDirector.SHUT) * easeIn(d / 100f)
    else -> BobDirector.SHUT + (1f - BobDirector.SHUT) * easeOut((d - 100) / 200f)
}

/** A slow blink starting [at] ms into a micro: 450 ms, the lids lingering shut. */
internal fun slowBlink(u: Long, at: Long): Float {
    val d = (u - at).toFloat()
    if (d < 0f || d > 450f) return 1f
    return 1f - (1f - BobDirector.SHUT) * bump(d, 0f, 450f)
}
