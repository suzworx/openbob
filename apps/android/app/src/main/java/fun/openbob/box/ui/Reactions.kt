package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.BobDirector.Companion.FACE_MS
import `fun`.openbob.box.ui.BobDirector.Companion.HEARD_MS
import `fun`.openbob.box.ui.BobDirector.Companion.LOOSE_K
import `fun`.openbob.box.ui.BobDirector.Companion.LOOSE_Z
import `fun`.openbob.box.ui.BobDirector.Companion.NEVER
import `fun`.openbob.box.ui.BobDirector.Companion.POINT_DEG
import `fun`.openbob.box.ui.BobDirector.Companion.POINT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.STEP
import `fun`.openbob.box.ui.BobDirector.Companion.TICKLE_FADE_MS
import `fun`.openbob.box.ui.BobDirector.Companion.TOUR_WAVE_DEG
import `fun`.openbob.box.ui.BobDirector.Companion.TRIP_LEAN
import `fun`.openbob.box.ui.BobDirector.Companion.TRIP_V
import `fun`.openbob.box.ui.BobDirector.Companion.WIGGLE_MS
import `fun`.openbob.box.ui.motion.BobPhysics
import `fun`.openbob.box.ui.motion.Travel
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/*
 * Bob's reactions on the physical layer: a rub's tickle, the heard look-up, a point at a banner and a trip's body
 * (wind-up, steps, lean, arc): the director's own functions, in a file of their own to keep each short.
 */

/**
 * Tickle (a rub), the body at [t] with its energy [k]: wiggles of 5 degrees every [WIGGLE_MS] from its start, little
 * bounces, the head a beat behind the body and the arms a beat behind the head, the button bouncing after them. Bigger
 * and quicker than a giggle; his eyes are happy all through it ([tickleFace]).
 */
internal fun BobDirector.tickle(t: Long, k: Float, p: RigPose) {
    val u = (t - tickleFrom).toFloat()
    val w = wiggle(u, 0f)
    p.rootDeg += 5f * w * k
    p.rootY -= 3.5f * abs(w) * k
    p.headDeg += 2f * wiggle(u, 48f) * k
    val arm = 8f * wiggle(u, 84f) * k
    p.armLDeg += arm
    p.armRDeg += arm
    p.buttonDeg += 12f * wiggle(u, 120f) * k
}

/** The tickle's wiggle [u] ms into it, [lag] ms late: a sine of [WIGGLE_MS], at rest until it starts. */
private fun wiggle(u: Float, lag: Float): Float = if (u <= lag) 0f else sin(2.0 * PI * (u - lag) / WIGGLE_MS).toFloat()

/**
 * The tickle's energy at [t], 0..1: in over 100 ms from its start, full while the rub's strokes keep coming (each
 * within [BobPhysics.RUB_GAP_MS]), gone [TICKLE_FADE_MS] after the last one.
 */
internal fun BobDirector.tickleK(t: Long): Float = if (tickleFrom == NEVER || t < tickleFrom) 0f else ease(ramp(t - tickleFrom, 0f, 100f)) * tickleFade(t)

/** How much of the tickle is left after the rub's last stroke: 1 while strokes may still come, then fading out. */
internal fun BobDirector.tickleFade(t: Long): Float = 1f - ease(ramp(t - tickleAt, BobPhysics.RUB_GAP_MS.toFloat(), (BobPhysics.RUB_GAP_MS + TICKLE_FADE_MS).toFloat()))

/** The tickle's happy eyes (`^ ^`), 0..1: in over a face's blend, held while it goes on, gone as it fades. */
internal fun BobDirector.tickleFace(t: Long): Float = if (tickleFrom == NEVER || t < tickleFrom) 0f else ramp(t - tickleFrom, 0f, FACE_MS) * tickleFade(t)

/**
 * A trip between spots, the body: the wind-up (a 3 % crouch on the house curve and a 1.5 degree lean back, away from
 * where he is going), let go at the launch with a little stretch (narrower); under way a lean into the trip with his
 * speed, two steps (the leading foot first), a small bob with each and the arc's lift; his eyes go ahead first and
 * come home as he arrives. Returns sy.
 */
internal fun BobDirector.trip(t: Long, p: RigPose): Float {
    if (tripAt == NEVER) return 1f
    val u = t - tripAt
    val wind = Travel.WIND_UP_MS.toFloat()
    var sy = 1f
    if (u >= 0 && u < Travel.WIND_UP_MS + 400) {
        val crouch = if (u < Travel.WIND_UP_MS) ease(u / wind) else 1f - easeOut((u - wind) / 90f)
        sy = 1f - 0.03f * crouch
        p.rootDeg -= tripDir * 1.5f * crouch
        p.rootSx *= 1f - 0.02f * bump(u.toFloat(), wind, wind + 260f)
    }
    if (u >= 0) {
        val home = if (arrivedAt >= tripAt) ramp(t - arrivedAt, 0f, 300f) else ramp(u, 2_500f, 2_800f)
        p.eyeX += 5f * tripDir * ramp(u, 0f, 110f) * (1f - home)
    }
    if (walking) {
        p.rootDeg += TRIP_LEAN * (tripV / TRIP_V).coerceIn(-1f, 1f)
        val first = bump(tripK, 0.06f, 0.46f)
        val second = bump(tripK, 0.42f, 0.82f)
        if (tripDir < 0f) {
            p.footLY -= STEP * first
            p.footRY -= STEP * second
        } else {
            p.footRY -= STEP * first
            p.footLY -= STEP * second
        }
        p.rootY -= 1.5f * (first + second)
        p.liftY -= tripLift
    }
    return sy
}

/**
 * Heard (the final sentence understood landed): his eyes go up in 110 ms and brighten, held a moment, home by 700 ms;
 * his face lifts a little with them (the head 1.2 px on the body spring; not with the system's animations off).
 */
internal fun BobDirector.heard(u: Long, p: RigPose) {
    if (u < 0 || u > HEARD_MS) return
    val look = heardK(u)
    p.eyeY -= 3.5f * look
    p.glow += 0.4f * look
    if (!reduced) {
        val lift = hold(u, 40, 460, bodyZ, bodyK)
        p.headY -= 1.2f * lift
        p.visorY -= 1f * lift
    }
}

/** Heard's look, 0..1: up in 110 ms (out), held, home by 700 ms (the house curve); the darts wait meanwhile. */
internal fun heardK(u: Long): Float = when {
    u < 0 || u > HEARD_MS -> 0f
    u < 110 -> easeOut(u / 110f)
    u < 460 -> 1f
    else -> 1f - ease((u - 460) / 240f)
}

/** A point's look, 0..1: on the banner in 110 ms, held to 1.1 s, home by 1.35 s; the darts wait meanwhile. */
internal fun pointK(u: Long): Float = when {
    u < 0 || u > POINT_MS -> 0f
    u < 110 -> easeOut(u / 110f)
    u < 1_100 -> 1f
    else -> 1f - ease((u - 1_100) / 250f)
}

/** A point at a banner, the look: his eyes up and to its side in 110 ms, his head tilting toward it 80 ms after. */
internal fun BobDirector.pointLook(u: Long, p: RigPose) {
    if (u < 0 || u > POINT_MS) return
    val look = pointK(u)
    p.eyeX += 7f * pointSide * look
    p.eyeY -= 3.5f * look
    if (!reduced) p.headDeg += 1.5f * pointSide * hold(u, 80, 1_150, bodyZ, bodyK)
}

/**
 * A point at a banner, the arm (after the arms are chosen): the arm on its side swings out [POINT_DEG] on the follow
 * spring from 120 ms, held until 1.15 s, then back; the body leans a degree toward it. Only an arm hanging at his side
 * points: a hand at his ear or on his cheek stays where it is.
 */
internal fun BobDirector.pointArm(u: Long, p: RigPose) {
    if (u < 0 || u > POINT_MS) return
    val k = POINT_DEG * hold(u, 120, 1_150, LOOSE_Z, LOOSE_K)
    if (pointSide > 0f) {
        if (p.armR == Part.ARM_R_DOWN || p.armR == Part.ARM_R_DOWN2) p.armRDeg -= k * p.armR.tuck
    } else if (p.armL == Part.ARM_L_DOWN) p.armLDeg -= k * p.armL.tuck
    p.rootDeg += pointSide * hold(u, 60, 1_150, bodyZ, bodyK)
}

/** Meet Bob's wave, the arm (after the arms are chosen): the raised wave cut sways each way twice, eased in and out. */
internal fun BobDirector.tourWaveArm(u: Long, p: RigPose) {
    if (u < TOUR_WAVE_SWAY_FROM || u > TOUR_WAVE_SWAY_TO || p.armR != Part.ARM_R_WAVE) return
    val q = (u - TOUR_WAVE_SWAY_FROM) / (TOUR_WAVE_SWAY_TO - TOUR_WAVE_SWAY_FROM).toFloat()
    p.armRDeg += TOUR_WAVE_DEG * sin(2.0 * PI * 2.0 * q).toFloat() * sin((PI * q).toFloat())
}

/** The wave's sway: from after its tuck to before its arm comes down. */
private const val TOUR_WAVE_SWAY_FROM = 240L
private const val TOUR_WAVE_SWAY_TO = 1_520L
