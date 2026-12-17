package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.BobDirector.Companion.BREATH_MS
import `fun`.openbob.box.ui.BobDirector.Companion.BREATH_VARY
import `fun`.openbob.box.ui.BobDirector.Companion.DART_JITTER
import `fun`.openbob.box.ui.BobDirector.Companion.DART_SLOT
import `fun`.openbob.box.ui.BobDirector.Companion.DOUBLE_BLINK_MS
import `fun`.openbob.box.ui.BobDirector.Companion.FACE_MS
import `fun`.openbob.box.ui.BobDirector.Companion.GIFT_LOOK_MS
import `fun`.openbob.box.ui.BobDirector.Companion.GOT_IT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.HALF
import `fun`.openbob.box.ui.BobDirector.Companion.HALF_DROP
import `fun`.openbob.box.ui.BobDirector.Companion.HALF_FROM
import `fun`.openbob.box.ui.BobDirector.Companion.HOPE_LOOK_MS
import `fun`.openbob.box.ui.BobDirector.Companion.LOOK_UP
import `fun`.openbob.box.ui.BobDirector.Companion.NEVER
import `fun`.openbob.box.ui.BobDirector.Companion.NIGHT_BREATH_MS
import `fun`.openbob.box.ui.BobDirector.Companion.SELFIE_LAND_MS
import `fun`.openbob.box.ui.BobDirector.Companion.SHOT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.SORRY_MS
import `fun`.openbob.box.ui.BobDirector.Companion.SPARKLE
import `fun`.openbob.box.ui.BobDirector.Companion.TALK_BLINK_JITTER
import `fun`.openbob.box.ui.BobDirector.Companion.TALK_BLINK_SLOT
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min

/*
 * Bob's faces (the gift's, the sorry's, the selfie's, the ring's) and his base life (breath, blinks, eye darts): the
 * director's own functions, in a file of their own to keep each short.
 */

/** The Gift's look, 0..1: the eyes on the sheet (lower right) in 110 ms, held still until the present has settled. */
internal fun giftLook(u: Long): Float = when {
    u < 0 || u > GIFT_LOOK_MS + 110 -> 0f
    u < GIFT_LOOK_MS -> easeOut(u / 110f)
    else -> 1f - easeOut((u - GIFT_LOOK_MS) / 110f)
}

/** The Gift's happy eyes (`^ ^`), 0..1, while he presents. */
internal fun giftHappy(u: Long): Float = ramp(u, 140f, 240f) * (1f - ramp(u, 1_800f, 1_900f))

/**
 * Shrug's eyes (a kind error): worried first (held still, a little higher: the rig has no brow to draw), half lids
 * from the shrug's top, then hope: open, a little up, and home again. Returns the lids' factor.
 */
internal fun BobDirector.sorryFace(t: Long, p: RigPose): Float {
    val u = t - shrugAt
    if (shrugAt == NEVER || u < 0 || u > SORRY_MS) return 1f
    val h = t - hopeAt
    val hope = 1f - ramp(h, 0f, FACE_MS)
    p.eyeY -= LOOK_UP * ramp(u, 0f, FACE_MS) * (1f - ramp(u, HALF_FROM - FACE_MS, HALF_FROM)) * hope
    p.eyeY -= LOOK_UP * hold(h, 0, HOPE_LOOK_MS, bodyZ, bodyK)
    val half = ramp(u, HALF_FROM - FACE_MS, HALF_FROM) * hope
    p.eyeY += HALF_DROP * half
    return 1f - (1f - HALF) * half
}

/**
 * SelfiePose's eyes: happy (`^ ^`) through the crouch, bright (the sparkle) from the shot until he lands, happy again
 * after the landing. Returns how happy, 0..1.
 */
internal fun BobDirector.selfieFace(t: Long, p: RigPose): Float {
    if (selfieAt == NEVER || t < selfieAt) return 0f
    val down = if (selfieEnd != NEVER && t >= selfieEnd) t - selfieEnd else -1L
    if (down > SELFIE_LAND_MS) return 0f
    val u = (if (down < 0) t else selfieEnd) - selfieAt
    val gone = if (down < 0) 0f else ramp(down, 0f, 160f)
    val shot = ramp(u, SHOT_MS + 50f, SHOT_MS + 150f)
    p.glow += SPARKLE * shot * (1f - gone)
    val crouch = ramp(u, 70f, 170f) * (1f - shot) * (1f - gone)
    val landed = if (down < 0 || u < SHOT_MS) 0f else ramp(down, 230f, 330f) * (1f - ramp(down, 970f, 1_070f))
    return max(crouch, landed)
}

/** How still his eyes are held while he is sorry, 0..1: no darts from the error until he has looked back up. */
internal fun BobDirector.sorryHeld(t: Long): Float {
    val u = t - shrugAt
    if (shrugAt == NEVER || u < 0 || u > SORRY_MS) return 0f
    return ramp(u, 0f, 50f) * (1f - ramp(t - hopeAt, HOPE_LOOK_MS - FACE_MS, HOPE_LOOK_MS.toFloat()))
}

/**
 * RingDance's eyes: happy (`^ ^`) while he dances, bright (the sparkle, as his eyes' glow) while he waves, happy
 * through the thank-you nod. Returns how happy, 0..1.
 */
internal fun BobDirector.ringFace(t: Long, p: RigPose): Float {
    if (ringAt == NEVER || t < ringAt) return 0f
    val thanks = if (ringEnd == NEVER || t < ringEnd) 0f
    else ramp(t - ringEnd, 0f, FACE_MS) * (1f - ramp(t - ringEnd, GOT_IT_MS.toFloat(), GOT_IT_MS + FACE_MS))
    val k = danceFace(t)
    if (k <= 0f) return thanks
    val ten = tenAt(t)
    val sparkle = ramp(t - waveFrom(ten) - 60, 0f, FACE_MS) * (1f - ramp(t - waveTo(ten), 0f, FACE_MS))
    p.glow += SPARKLE * k * sparkle
    return max(thanks, k * (1f - sparkle))
}

// ---------------------------------------------------------------------------------------------------- base life

internal fun breathMs(act: Act): Int = when (act) {
    Act.ASLEEP, Act.OFFLINE -> NIGHT_BREATH_MS
    Act.FOLLOW_UP -> 4_200
    else -> BREATH_MS
}

/**
 * A breath at [t], 0..1, of about [periodMs] (a raised cosine). Awake, breaths come in pairs, each pair two
 * [periodMs] long: its first breath up to [BREATH_VARY] longer or shorter (seeded) and the second the other way, each
 * a little deeper or shallower, so no two pairs breathe alike and none is a visible loop (performance.md: "±8 % per
 * breath, seeded"); every breath starts and ends exhaled, so the pairs join without a seam. Asleep and offline
 * ([NIGHT_BREATH_MS]) he breathes evenly.
 */
internal fun BobDirector.breath(t: Long, periodMs: Int): Float {
    if (periodMs == NIGHT_BREATH_MS) return breathe(t, periodMs)
    val pair = 2L * periodMs
    val k = Math.floorDiv(t, pair)
    val u = t - k * pair
    val first = (periodMs * (1f + BREATH_VARY * (2f * hash(k, 21) - 1f))).toLong()
    val second = u >= first
    val x = if (second) (u - first).toFloat() / (pair - first) else u.toFloat() / first
    val deep = 1f + BREATH_VARY * (2f * hash(2 * k + (if (second) 1L else 0L), 23) - 1f)
    return deep * (1f - cos(2.0 * PI * x).toFloat()) / 2f
}

/**
 * Blinks: the personality's resting interval (row 16: Cheerful 3–10 s, Calm 7–12, Playful 3–6, Gentle 8–14), every
 * 2–4 s in conversation whatever the personality (one per seeded slot); now and then a double one.
 */
internal fun BobDirector.blink(t: Long, act: Act): Float {
    val talk = act == Act.LISTENING || act == Act.SPEAKING || act == Act.FOLLOW_UP
    val slot = if (talk) TALK_BLINK_SLOT else effectiveMotion.blinkSlotMs
    val jitter = if (talk) TALK_BLINK_JITTER else effectiveMotion.blinkJitterMs.toFloat()
    val k = Math.floorDiv(t, slot)
    var open = 1f
    var j = k - 1
    while (j <= k) {
        val start = j * slot + (hash(j, if (talk) 2 else 1) * jitter).toLong()
        open = min(open, blinkCurve(t - start))
        if (hash(j, 3) < 0.15f) open = min(open, blinkCurve(t - start - DOUBLE_BLINK_MS))
        j++
    }
    return open
}

/** The first blink that starts at or after [after] (the renders find one to film). */
internal fun BobDirector.nextBlink(after: Long, act: Act = Act.READY): Long {
    val talk = act == Act.LISTENING || act == Act.SPEAKING || act == Act.FOLLOW_UP
    val slot = if (talk) TALK_BLINK_SLOT else effectiveMotion.blinkSlotMs
    val jitter = if (talk) TALK_BLINK_JITTER else effectiveMotion.blinkJitterMs.toFloat()
    var j = Math.floorDiv(after, slot) - 1
    while (true) {
        val start = j * slot + (hash(j, if (talk) 2 else 1) * jitter).toLong()
        if (start >= after) return start
        j++
    }
}

/** The eyes dart to a new spot every 1-2.25 s and hold it (a 70 ms move). */
internal fun BobDirector.dartX(t: Long): Float = dart(t, 0) * 8f
internal fun BobDirector.dartY(t: Long): Float = dart(t, 1) * 3f

internal fun BobDirector.dart(t: Long, axis: Int): Float {
    var j = Math.floorDiv(t, DART_SLOT)
    var start = j * DART_SLOT + (hash(j, 7) * DART_JITTER).toLong()
    if (t < start) {
        j--
        start = j * DART_SLOT + (hash(j, 7) * DART_JITTER).toLong()
    }
    val target = hash(j, 11 + axis) * 2f - 1f
    val before = hash(j - 1, 11 + axis) * 2f - 1f
    return lerp(before, target, easeOut((t - start) / 70f))
}

/** A seeded hash of slot [k] for channel [salt], 0 until 1. */
internal fun BobDirector.hash(k: Long, salt: Int): Float = (IdleScheduler.mix(k * 31 + salt * 0x9E3779B1L + seed) ushr 8) / 16_777_216f
