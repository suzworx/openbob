package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.BobDirector.Companion.BEAT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.BODY_MS
import `fun`.openbob.box.ui.BobDirector.Companion.CALM_BEATS
import `fun`.openbob.box.ui.BobDirector.Companion.CALM_BEAT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.CALM_MS
import `fun`.openbob.box.ui.BobDirector.Companion.DROOP_FROM
import `fun`.openbob.box.ui.BobDirector.Companion.FACE_MS
import `fun`.openbob.box.ui.BobDirector.Companion.GESTURE_MS
import `fun`.openbob.box.ui.BobDirector.Companion.GIFT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.HOLD_MS
import `fun`.openbob.box.ui.BobDirector.Companion.LOOSE_K
import `fun`.openbob.box.ui.BobDirector.Companion.LOOSE_Z
import `fun`.openbob.box.ui.BobDirector.Companion.NEVER
import `fun`.openbob.box.ui.BobDirector.Companion.SELFIE_LAND_MS
import `fun`.openbob.box.ui.BobDirector.Companion.SHOT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.SHRUG_DOWN
import `fun`.openbob.box.ui.BobDirector.Companion.SHRUG_FROM
import `fun`.openbob.box.ui.BobDirector.Companion.SHUT
import `fun`.openbob.box.ui.BobDirector.Companion.SORRY_MS
import `fun`.openbob.box.ui.BobDirector.Companion.TUCK_MS
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/*
 * Bob's keyed gestures, each from its event back to rest (perk, ear prick, nod, settle, shrug, giggle, squish, wake-up,
 * peek, the selfie pose, a hop or the backflip, the gift, the ring dance, the glance at a card) and the idle micros: the
 * director's own functions (its compose plays them), in a file of their own to keep each short. They read its event
 * times.
 */

/** Perk (the wake): a 40 ms squash, a lift, a body-spring settle; the button pops and the eyes light. Returns sy. */
internal fun perk(u: Long, p: RigPose): Float {
    if (u < 0 || u > 700) return 1f
    p.glow += 0.4f * (1f - u / 700f)
    p.buttonY -= 3f * bump(u.toFloat(), 60f, 420f)
    p.buttonDeg += 6f * kicked((u - 60) / 1_000f, 0.4f, 300f)
    return when {
        u < 40 -> 1f - 0.03f * (u / 40f)
        u < 220 -> {
            val k = easeOut((u - 40) / 180f)
            p.rootY -= 6f * k
            0.97f + 0.03f * k
        }
        else -> {
            p.rootY -= 6f * (1f - spring((u - 220) / 1_000f, 0.65f, 200f))
            1f
        }
    }
}

/** Ear prick (a wake candidate): a degree toward the sound, a button twitch, a little light in the eyes. */
internal fun prick(u: Long, p: RigPose) {
    if (u < 0 || u > 600) return
    val e = bump(u.toFloat(), 0f, 600f)
    p.headDeg -= 1.2f * e
    p.buttonDeg += 4f * kicked(u / 1_000f, 0.3f, 400f)
    p.glow += 0.25f * e
}

/** A nod (got it, the end of an answer, a pause): the face dips and comes back; [big] nods twice. */
internal fun nod(u: Long, big: Boolean, size: Float, p: RigPose) {
    val len = if (big) 800 else 400
    if (u < 0 || u > len) return
    val x = u / len.toFloat()
    val d = if (big) 0.6f * bump(x, 0.08f, 0.48f) + 0.5f * bump(x, 0.5f, 0.92f) - 0.15f * bump(x, 0f, 0.12f)
    else bump(x, 0.1f, 0.95f) - 0.2f * bump(x, 0f, 0.15f)
    p.headY += 4f * size * d
    p.visorY += 1.6f * size * d
    p.eyeY += 1f * size * d
    p.rootY += 1.2f * size * d
}

/**
 * Settle (back to Ready): a small exhale, the body sinking 3 px and back; the button droops after it on the follow
 * spring. Both ease in (they began with a one-frame 3 px drop and a 4 degree pluck). Returns sy.
 */
internal fun settle(u: Long, p: RigPose): Float {
    if (u < 0 || u > 900) return 1f
    val d = bump(u.toFloat(), 0f, 360f)
    p.rootY += 3f * d
    p.buttonDeg -= 4f * hold(u, 100, 260, LOOSE_Z, LOOSE_K)
    return 1f - 0.012f * d
}

/**
 * Shrug (a kind error), the body, after the worried eyes lead ([SHRUG_FROM]): both arms out 22 degrees with the head
 * sinking 2.5 px between them (the face 1.5 more, the eyes 1.5 down), the body up 1.5 px, the button tipping back 5;
 * up in a third of a gesture on the house curve, held, down on the firm spring. Then a 6 px droop into the feet until
 * hope, when he comes back up, firm, and gives a small nod; hope that comes early (the error screen went) ends the
 * shrug too. No overshoot and no shake anywhere: a bounce after a mistake reads as not caring. The spec's shoulders
 * also rise 4 px: the rig's arms only turn (no arm translation channel), so they do not.
 */
internal fun BobDirector.shrug(t: Long, p: RigPose) {
    val u = t - shrugAt
    if (shrugAt == NEVER || u < 0 || u > SORRY_MS) return
    val h = t - hopeAt
    // Hope before the shrug began: there is no shrug.
    val s = if (hopeAt - shrugAt <= SHRUG_FROM) 0f
    else ease(ramp(u, SHRUG_FROM, SHRUG_FROM + GESTURE_MS / 3f)) * (1f - firm(u - SHRUG_DOWN)) * (1f - firm(h))
    p.armLDeg += 22f * s * -Part.ARM_L_DOWN.tuck
    p.armRDeg += 22f * s * -Part.ARM_R_DOWN.tuck
    p.headY += 2.5f * s
    p.visorY += 1.5f * s
    p.eyeY += 1.5f * s
    p.rootY -= 1.5f * s
    p.buttonDeg -= 5f * s
    p.rootY += 6f * firm(u - DROOP_FROM) * (1f - firm(h))
    nod(h - 150, false, 0.5f, p)
}

/**
 * Giggle (a tap; motion.md "Touched"), 0..1 for the eyes (the happy squint): three quick turns of [GIGGLE_DEG] that fade,
 * little hops, the button wiggling after them, a heart.
 */
internal fun giggle(u: Long, p: RigPose): Float {
    if (u < 0) return 0f
    if (u <= 1_500) p.heart = u / 1_500f
    if (u > 1_000) return 0f
    val x = u / 1_000f
    val fade = (1f - x) * (1f - x)
    val w = sin(2.0 * PI * 3.0 * x).toFloat()
    p.rootDeg += GIGGLE_DEG * w * fade
    p.rootY -= 4f * abs(w) * (1f - x)
    p.buttonDeg += 10f * kicked((u - 150) / 1_000f, 0.25f, 250f)
    return if (u < 450) 1f else 1f - ease((u - 450) / 300f)
}

/**
 * Squish (a hold), 0..1: once a press has lasted [HOLD_MS] (a tap is a giggle, not a squish), down in 270 ms; on
 * release a loose spring back.
 */
internal fun BobDirector.squish(t: Long, p: RigPose): Float {
    if (pressAt == NEVER || t < pressAt + HOLD_MS) return 0f
    val end = if (releaseAt == NEVER || t < releaseAt) t else releaseAt
    val down = easeOut(((end - pressAt - HOLD_MS) / 270f).coerceIn(0f, 1f))
    if (end == t) return down
    val u = t - releaseAt
    if (u > 700) return 0f
    val back = damped(u / 1_000f, 0.4f, 300f)
    if (back < 0f) p.rootY += 4f * back * down
    return down * max(0f, back)
}

/** Waking from sleep: a small stretch (narrower, lifted) as the eyes open. */
internal fun wakeUp(u: Long, p: RigPose) {
    if (u < 0 || u > 900) return
    val e = bump(u.toFloat(), 0f, 900f)
    p.rootY -= 4f * e
    p.rootSx *= 1f - 0.015f * e
}

/** One eye opens for a peek, holds and closes again (while he sleeps). */
internal fun peek(u: Long): Float = when {
    u < 0 || u > 1_800 -> SHUT
    u < 200 -> lerp(SHUT, 1f, easeOut(u / 200f))
    u < 1_400 -> 1f
    else -> lerp(1f, SHUT, ease((u - 1_400) / 400f))
}

/**
 * SelfiePose, the short one before the camera opens: a crouch to 0.94 tall in 300 ms (the house curve) with the arms
 * drawn in; then the shot: up from the crouch and a stretch in 80 ms (narrower: never taller than his pixels), the
 * whole figure up 20 px in 180 ms as the arms swing up, drifting 2 px higher through the flash. He stays up while the
 * camera covers him; when it goes he lands: down in 160 ms, an 8 % squash, a two-wiggle giggle. Returns sy. Left
 * out: the spec's small rebound past his height after the squash (he is never drawn taller than his pixels) and its
 * blush (0.5), which needs a blush layer the stage does not draw yet.
 */
internal fun BobDirector.selfiePose(t: Long, p: RigPose): Float {
    if (selfieAt == NEVER || t < selfieAt) return 1f
    val down = if (selfieEnd != NEVER && t >= selfieEnd) t - selfieEnd else -1L
    if (down > SELFIE_LAND_MS) return 1f
    // The pose as it was when the camera went, let go over the fall.
    val u = (if (down < 0) t else selfieEnd) - selfieAt
    val keep = if (down < 0) 1f else 1f - In.transform(ramp(down, 0f, 160f))
    val crouch = 0.06f * ease(ramp(u, 0f, SHOT_MS.toFloat()))
    val sy = when {
        u < SHOT_MS -> 1f - crouch
        u < SHOT_MS + 80 -> 0.94f + 0.12f * Out.transform(ramp(u, SHOT_MS.toFloat(), SHOT_MS + 80f))
        else -> 1.06f - 0.06f * ease(ramp(u, SHOT_MS + 80f, SHOT_MS + 300f))
    }
    val pull = crouch / 0.1f * (1f - ramp(u, SHOT_MS.toFloat(), SHOT_MS + 40f)) * keep
    p.armLDeg += 8f * pull * Part.ARM_L_DOWN.tuck
    p.armRDeg += 8f * pull * Part.ARM_R_DOWN.tuck
    val rise = 20f * Out.transform(ramp(u, SHOT_MS.toFloat(), SHOT_MS + 180f)) + 2f * ramp(u, SHOT_MS + 180f, SHOT_MS + 630f)
    p.liftY -= rise * keep
    val stretch = 1f + (sy - 1f) * keep
    p.rootSx *= 1f - 0.3f * max(0f, stretch - 1f)
    if (down < 0 || u < SHOT_MS) return min(1f, stretch)
    // The landing: a squash at the contact, then the giggle.
    val kg = ramp(down, 170f, 570f)
    p.rootDeg += 3f * sin(4.0 * PI * kg).toFloat() * (1f - kg)
    return min(1f, stretch) * (1f - 0.08f * sin(PI * ramp(down, 160f, 300f)).toFloat())
}

/** The hop's anticipation, flight and the spring it lands on (motion.md), ms. */
internal const val HOP_CROUCH_MS = 80L
internal const val HOP_AIR_MS = 360L
internal const val HOP_MS = 900L
/** Playful's one extra hop (row 16): how long after the first it starts, and how big it is against the first. */
internal const val EXTRA_HOP_GAP_MS = 150L
internal const val EXTRA_HOP_SCALE = 0.55f
/** The degrees of a giggle's three quick turns. */
internal const val GIGGLE_DEG = 4f
/** The top button trails the body by this much (ms) and overshoots by its own lag ([BUTTON_LAG_GAIN] of the move). */
internal const val BUTTON_LAG_MS = 40L
internal const val BUTTON_LAG_GAIN = 1.4f

/** How high the hop has him at [u] ms (px up, negative as the rig's y): zero on the ground, the crouch included. */
internal fun hopLift(u: Long, scale: Float = 1f): Float {
    if (u < HOP_CROUCH_MS || u > HOP_CROUCH_MS + HOP_AIR_MS) return 0f
    return -14f * scale * sin(PI * (u - HOP_CROUCH_MS) / HOP_AIR_MS).toFloat()
}

/**
 * The hop's squash and stretch at [u] ms: his height ([hopSy]) and width ([hopSx]). Anticipation, an 80 ms crouch to
 * 0.94; the stretch as he leaves (narrower: the rig never draws him above his own pixels, so "1.06 tall" is 0.94 wide); a
 * 0.94 squash at the landing that settles on a loose spring (damping 0.5). Two floats, never a pair: a frame allocates nothing.
 */
internal fun hopSy(u: Long): Float = when {
    u < 0 || u > HOP_MS -> 1f
    u < HOP_CROUCH_MS -> 1f - 0.06f * ease(u / HOP_CROUCH_MS.toFloat())
    u < HOP_CROUCH_MS + HOP_AIR_MS -> 0.94f + 0.06f * easeOut(((u - HOP_CROUCH_MS) / HOP_AIR_MS.toFloat()) / 0.25f)
    else -> 1f - 0.06f * max(0f, damped((u - HOP_CROUCH_MS - HOP_AIR_MS) / 1_000f, 0.5f, 300f))
}

internal fun hopSx(u: Long): Float =
    if (u < HOP_CROUCH_MS || u >= HOP_CROUCH_MS + HOP_AIR_MS) 1f else 1f - 0.06f * bump((u - HOP_CROUCH_MS) / HOP_AIR_MS.toFloat(), 0f, 0.6f)

/**
 * A success: a crouch, a hop and a landing; or, rarely, the backflip, the whole figure turning once. The personality
 * (row 16) scales the hop (Calm 0.45, Gentle 0.6, Playful 1.35) and Playful adds one more, smaller hop after it.
 * Returns sy.
 */
internal fun BobDirector.cheerMove(u: Long, p: RigPose): Float {
    if (u < 0) return 1f
    if (!flipping) {
        val m = effectiveMotion
        val end = HOP_MS + m.extraHops * (EXTRA_HOP_GAP_MS + HOP_MS)
        if (u > end) return 1f
        p.liftY += hopLift(u, m.hop)
        // Follow-through: the button trails the body's flight and overshoots as he lands.
        p.buttonY += BUTTON_LAG_GAIN * (hopLift(u - BUTTON_LAG_MS, m.hop) - hopLift(u, m.hop))
        p.rootSx *= hopSx(u)
        var extra = 1
        while (extra <= m.extraHops) {
            val d = u - (HOP_MS + EXTRA_HOP_GAP_MS * extra)
            p.liftY += hopLift(d, m.hop * EXTRA_HOP_SCALE)
            p.buttonY += BUTTON_LAG_GAIN * (hopLift(d - BUTTON_LAG_MS, m.hop * EXTRA_HOP_SCALE) - hopLift(d, m.hop * EXTRA_HOP_SCALE))
            extra++
        }
        return hopSy(u)
    }
    if (u > 1_300) return 1f
    val x = u / 900f
    if (x >= 0.22f && x <= 0.72f) p.flipDeg = -360f * ease((x - 0.22f) / 0.5f)
    if (x >= 0.86f) p.rootDeg += 4f * damped((u - 774f) / 1_000f, 0.3f, 250f)
    return when {
        x < 0.18f -> 1f - 0.15f * easeIn(x / 0.18f)
        x < 0.78f -> {
            p.liftY -= 72f * sin(PI * (x - 0.18f) / 0.6f).toFloat()
            p.rootSx *= 1f - 0.05f * bump(x, 0.18f, 0.4f)
            0.85f + 0.15f * easeOut((x - 0.18f) / 0.12f)
        }
        else -> 1f - 0.16f * bump(x, 0.78f, 0.94f)
    }
}

/**
 * Gift (the update sheet rising), the body: the right arm swings out 42 degrees toward the sheet like handing over a
 * present (the follow spring, from 80 ms), the left 6 (from 140 ms); the body leans 2 and the head 3 degrees into it
 * (the body spring); two happy 3 px bobs over planted feet with the arm, the button wiggling. Never held: the arm is
 * back down from 1.7 s. The rig has no hand to grip with, so the gift is an open arm, never a held box. The spec's
 * blush (0.3) needs a blush layer the stage does not draw yet.
 */
internal fun BobDirector.giftBody(u: Long, p: RigPose) {
    if (u < 0 || u > GIFT_MS) return
    p.armRDeg -= 42f * hold(u, 80, 1_700, LOOSE_Z, LOOSE_K)
    p.armLDeg += 6f * hold(u, 140, 1_760, LOOSE_Z, LOOSE_K)
    p.rootDeg += 2f * hold(u, 40, 1_660, bodyZ, bodyK)
    p.headDeg += 3f * hold(u, 60, 1_680, bodyZ, bodyK)
    val q = ramp(u, 380f, 1_100f)
    val bobs = sin(PI * q).toFloat()
    p.rootY -= 3f * abs(sin(2.0 * PI * q).toFloat()) * bobs
    p.armRDeg -= 5f * sin(4.0 * PI * q).toFloat() * bobs
    val w = ramp(u, 200f, 1_100f)
    p.buttonDeg += 12f * sin(2.0 * PI * 2.5 * w).toFloat() * (1f - w) * (1f - w)
}

/**
 * RingDance (a timer or alarm ringing), the body, to a 400 ms beat: a 6 px hop on every beat with the feet leaving the
 * floor and a 2 % squash on each landing; a 5 degree sway about the feet over two beats, the foot opposite the lean
 * stepping 6 px higher; the arms swinging 14 degrees with it, the button 80 ms behind. Beats 2 to 5 of every ten he
 * waves (the WAVE cut: two 16 degree waves that halve) at half the size. From 30 s: half the size, 600 ms beats.
 * Never the backflip (that is Celebrate's). Returns sy.
 */
internal fun BobDirector.ringDance(t: Long, p: RigPose): Float {
    val k = danceK(t)
    if (k <= 0f) return 1f
    val u = t - ringAt
    val b = beats(u)
    val n = floor(b)
    val ph = (b - n).toFloat()
    val m = Math.floorMod(n.toLong(), 10L)
    val waving = m >= 2 && m <= 5
    val a = k * (1f - 0.5f * (b - CALM_BEATS).coerceIn(0.0, 1.0).toFloat())
    val size = if (waving) 0.5f * a else a
    val side = sinPi(b)
    val bounce = abs(side)
    p.liftY -= 6f * size * bounce
    p.rootDeg += 5f * size * side
    p.footLY -= 6f * size * max(0f, side) * bounce
    p.footRY -= 6f * size * max(0f, -side) * bounce
    p.armLDeg -= 14f * a * side
    p.armRDeg -= 14f * a * side
    p.buttonDeg += 8f * a * sinPi(beats(max(0L, u - 80)))
    if (waving) {
        // The waving arm leaves the sway: a little dip, then two waves that halve, done by beat 5.7. A wave cut short
        // (the stop, a turn) lets go before its cut is folded away, so the waves never shake the arm that follows.
        val q = ((m - 2 + ph) / 3.7f).coerceIn(0f, 1f)
        val gone = if (act == Act.READY) waveTo(tenAt(t)) else min(waveTo(tenAt(t)), actAt)
        val w = 1f - ramp(t - gone, 0f, 60f + TUCK_MS)
        p.armRDeg += w * (14f * a * side - 6f * k * sin(PI * ramp(q, 0f, 0.12f)).toFloat() +
            16f * a * sin(4.0 * PI * ramp(q, 0.12f, 0.92f)).toFloat() * (1f - 0.5f * q))
    }
    // No squash before the first hop: he starts from his rest.
    val land = (if (n >= 1.0) max(0f, 1f - 6f * ph) else 0f) + max(0f, 6f * ph - 5f)
    return 1f - 0.02f * a * land
}

/**
 * How much he dances at [t], 0..1: from the ring to its stop, then letting go back to rest from wherever he is over
 * [BODY_MS], at Ready only.
 */
internal fun BobDirector.danceK(t: Long): Float {
    if (ringAt == NEVER || t < ringAt) return 0f
    val after = t - ringStop()
    if (after > BODY_MS) return 0f
    val k = if (after < 0) 1f else 1f - ease(after / BODY_MS)
    return k * readyK(t)
}

/** How much the dance has his face at [t] (his eyes held still, happy): the dance's own blend, in over a face's time. */
internal fun BobDirector.danceFace(t: Long): Float = danceK(t) * ramp(t - ringAt, 0f, FACE_MS)

/** How much he is at Ready at [t], 0..1, blended over [BODY_MS] from where it was when the state last changed. */
internal fun BobDirector.readyK(t: Long): Float = lerp(readyFrom, if (act == Act.READY) 1f else 0f, ease((t - actAt) / BODY_MS))

/** RingDance's beats since the ring began: 400 ms each, then 600 ms each from 30 s (he calms down). */
private fun beats(u: Long): Double =
    if (u < CALM_MS) u / BEAT_MS.toDouble() else CALM_BEATS + (u - CALM_MS) / CALM_BEAT_MS.toDouble()

/** When beat [b] falls, in ms after the ring began (the inverse of [beats]). */
private fun beatAt(b: Double): Long =
    if (b < CALM_BEATS) (b * BEAT_MS).toLong() else CALM_MS + ((b - CALM_BEATS) * CALM_BEAT_MS).toLong()

/** The first beat of the ten the dance is in at [t]; its wave runs from its third beat to its seventh (or the stop). */
internal fun BobDirector.tenAt(t: Long): Double = floor(beats(t - ringAt) / 10.0) * 10.0
internal fun BobDirector.waveFrom(ten: Double): Long = ringAt + beatAt(ten + 2)
internal fun BobDirector.waveTo(ten: Double): Long = min(ringAt + beatAt(ten + 6), ringStop())

/** He looks at a card once when it lands (eyes first, the head after); at the pairing code now and then. */
internal fun BobDirector.glanceAtCard(t: Long, p: RigPose) {
    var e = env(t - glanceAt, 900f)
    var h = env(t - glanceAt - 80, 900f)
    if (card && act == Act.WAITING) {
        val k = Math.floorDiv(t, 7_000L)
        val start = k * 7_000 + (hash(k, 5) * 2_000).toLong()
        e = max(e, env(t - start, 900f))
        h = max(h, env(t - start - 80, 900f))
    }
    p.eyeX += 7f * e
    p.headDeg += 1.5f * h
}

/** An idle micro on the pose; returns the eyes' openness factor. */
internal fun playMicro(m: Micro, t: Long, p: RigPose): Float {
    val u = t - m.start
    val x = u / m.ms.toFloat()
    val a = m.amp
    val e = env(u, m.ms.toFloat())
    var open = 1f
    when (m.head) {
        HeadMicro.NONE -> Unit
        HeadMicro.LOOK_LEFT, HeadMicro.LOOK_RIGHT -> {
            val side = if (m.head == HeadMicro.LOOK_LEFT) -1f else 1f
            p.eyeX += 8f * side * a * e
            p.eyeY -= 1f * e
            p.headDeg += 2f * side * a * env(u - 80, m.ms.toFloat())
        }
        HeadMicro.LOOK_UP -> {
            p.eyeX -= 7f * a * e
            p.eyeY -= 3.5f * a * e
            p.headDeg -= 2f * a * e
        }
        HeadMicro.TILT -> {
            p.headDeg += 4f * m.side * a * e
            p.eyeY -= 1f * e
        }
        HeadMicro.SLOW_BLINK -> open *= min(slowBlink(u, 0), slowBlink(u, 500))
        HeadMicro.DRIFT -> {
            open *= 1f - 0.45f * e
            p.eyeX += 5f * m.side * a * sin(PI * x).toFloat()
        }
        HeadMicro.GLANCE_DOWN -> {
            p.eyeX += 3f * m.side * e
            p.eyeY += 3.5f * a * e
            p.headDeg += 1.5f * a * e
        }
        HeadMicro.LOOK_AROUND -> {
            // A slow look around the room: the eyes sweep one way and then the other, the head following 100 ms behind,
            // the button lagging after it.
            p.eyeX += 8f * m.side * a * sin(2.0 * PI * x).toFloat() * e
            p.eyeY -= 0.8f * e
            p.headDeg += 2f * m.side * a * lagSin(x, 100f / m.ms, 1f) * env(u - 100, m.ms.toFloat())
            p.buttonDeg -= 3f * m.side * a * lagSin(x, 0.15f, 1f) * e
        }
    }
    when (m.body) {
        BodyMicro.NONE -> Unit
        BodyMicro.FOOT_TAP -> {
            val lift = 7f * a * (bump(x, 0.05f, 0.4f) + bump(x, 0.45f, 0.8f))
            if (m.side > 0) p.footRY -= lift else p.footLY -= lift
        }
        BodyMicro.STRETCH -> {
            p.rootY -= 7f * a * e
            p.rootSx *= 1f - 0.015f * e
            p.rootDeg += 1f * m.side * e
        }
        BodyMicro.HUM -> {
            p.rootDeg += 2f * a * sin(2.0 * PI * 2.0 * x).toFloat() * e
            open *= 1f - 0.15f * e
        }
        BodyMicro.SIGH -> {
            p.rootSy *= 1f - 0.02f * e
            p.headDeg += 1.5f * e
            open *= 1f - 0.3f * e
        }
        BodyMicro.WOBBLE -> p.buttonDeg += 12f * a * kicked(u / 1_000f, 0.2f, 240f)
        BodyMicro.SPIN -> {
            p.buttonSx = abs(cos(2.0 * PI * 2.0 * ease(x)).toFloat())
            p.buttonY -= 3f * bump(x, 0f, 1f)
        }
        BodyMicro.YAWN -> {
            open *= 1f - 0.7f * e
            p.rootY -= 4f * a * e
            p.rootSx *= 1f - 0.02f * e
            p.headDeg -= 2f * e
        }
        BodyMicro.SHIFT -> {
            // His weight from one foot to the other: a 2.5 degree lean to that side, held, back; the foot it leaves
            // lifts its heel a moment and the body settles 1 px onto the other.
            p.rootDeg += 2.5f * m.side * a * e
            val heel = 2f * a * bump(x, 0.05f, 0.35f)
            if (m.side > 0f) p.footLY -= heel else p.footRY -= heel
            p.rootY += 1f * e
        }
    }
    if (m.rare) p.liftY -= 10f * m.hop * bump(x, 0.3f, 0.7f)
    return open
}
