package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.motion.MotionProfile
import `fun`.openbob.box.ui.motion.PersonalityMotion
import kotlin.math.max

/**
 * An idle micro-behaviour's head half (gaze and eyes); NONE leaves the head at rest. [family] 0 is none. LOOK_AROUND is
 * the slow look around the room (the eyes sweeping one way and the other, the head and the button after them).
 */
internal enum class HeadMicro(val family: Int, val ms: Int, val cooldownMs: Long) {
    NONE(0, 0, 0), LOOK_LEFT(1, 1_400, 40_000), LOOK_RIGHT(1, 1_400, 40_000), LOOK_UP(1, 1_200, 90_000),
    TILT(1, 1_300, 60_000), SLOW_BLINK(2, 1_000, 60_000), DRIFT(1, 1_600, 120_000), GLANCE_DOWN(1, 900, 60_000),
    LOOK_AROUND(1, 1_600, 30_000),
}

/**
 * An idle micro-behaviour's body half; NONE leaves the body at rest. Families: feet, stretch or yawn, sound, button,
 * weight (SHIFT: his weight from one foot to the other).
 */
internal enum class BodyMicro(val family: Int, val ms: Int, val cooldownMs: Long) {
    NONE(0, 0, 0), FOOT_TAP(3, 1_100, 60_000), STRETCH(4, 1_600, 180_000), HUM(5, 1_600, 90_000), SIGH(5, 1_400, 180_000),
    WOBBLE(6, 900, 40_000), SPIN(6, 1_000, 180_000), YAWN(4, 2_400, 300_000), SHIFT(7, 1_400, 20_000),
}

/** One idle micro: [head] and [body] from [start] for [ms], at [amp] of full size, toward [side] (a direction only). */
internal class Micro {
    var start = Long.MIN_VALUE
    var ms = 0
    var head = HeadMicro.NONE
    var body = BodyMicro.NONE
    var amp = 1f
    var side = 1f
    /** The rare delight: a little hop on top, this personality's size ([MotionProfile.hop]). */
    var rare = false
    var hop = 1f
    val end: Long get() = start + ms
}

/**
 * Bob's idle life at Ready (data/bob-ds/critique-character.md section 6, plus the look around the room and the weight
 * shift; 9 head x 9 body variants, rest included): one micro at a time, further apart the longer he is left alone
 * (engaged, settled, bored, daydreaming), weighted by the time of day, never the same family twice in a row nor one of
 * the last two picks, each variant with its own cooldown, varied in size, length and side, and a rare delight about 3 %
 * of the time. Every draw comes from one seeded xorshift32 mixed with the stretch's start, so a stretch replays exactly
 * (the JVM tests and renders rely on it). The director asks it every frame; it only draws when a micro ends.
 */
internal class IdleScheduler(private val seed: Int) {
    /**
     * How often he delights (row 16, owner O15 a): the engaged tier's gap is the profile's own (Cheerful 10–25 s, Calm
     * 25–40, Playful 5–9, Gentle 20–30), and the later tiers keep today's shape by scaling with it. Set by [BobDirector]
     * from its personality; the baseline is Cheerful.
     */
    internal var profile: MotionProfile = PersonalityMotion.BASELINE
    private var since = Long.MIN_VALUE
    private var asked = Long.MIN_VALUE
    private var rng = 1
    internal val current = Micro()
    private val lastHead = IntArray(2)
    private val lastBody = IntArray(2)
    private var prevHeadFamily = 0
    private var prevBodyFamily = 0
    private val headAt = LongArray(HeadMicro.entries.size)
    private val bodyAt = LongArray(BodyMicro.entries.size)
    private val headW = FloatArray(HeadMicro.entries.size)
    private val bodyW = FloatArray(BodyMicro.entries.size)

    /**
     * The micro that covers [t] in the idle stretch that began at [idleSince] (the last tap, wake or turn), or null
     * between micros. [hour] is the local hour (0..23). Time only moves forward; a new stretch starts over.
     */
    fun at(idleSince: Long, t: Long, hour: Int): Micro? {
        if (idleSince != since || t < asked) restart(idleSince)
        asked = t
        if (current.start == Long.MIN_VALUE) next(idleSince, hour)
        while (t >= current.end) next(current.end, hour)
        return if (t >= current.start) current else null
    }

    private fun restart(idleSince: Long) {
        since = idleSince
        rng = (seed xor mix(idleSince)).let { if (it == 0) 0x2F6B3A1 else it }
        lastHead.fill(0)
        lastBody.fill(0)
        prevHeadFamily = 0
        prevBodyFamily = 0
        headAt.fill(Long.MIN_VALUE / 2)
        bodyAt.fill(Long.MIN_VALUE / 2)
        current.start = Long.MIN_VALUE
        current.ms = 0
    }

    private fun next(after: Long, hour: Int) {
        val gapTier = tier(after - since)
        val lo = gapLo(gapTier)
        val hi = gapHi(gapTier)
        val start = after + lo + (rand() * (hi - lo)).toLong()
        val tier = tier(start - since)
        weights(tier, hour, start)
        var head = pick(headW, rand())
        var body = pick(bodyW, rand())
        if (head == 0 && body == 0) {
            // Never an empty micro: a look or a blink, else a body move, else any look the rules still allow.
            headW[0] = 0f
            head = pick(headW, rand())
            if (head == 0) {
                bodyW[0] = 0f
                body = pick(bodyW, rand())
            }
            if (head == 0 && body == 0) {
                // Everything is cooling down: a body move the other rules allow (there is always one of seven).
                body = BodyMicro.entries.indexOfFirst {
                    it != BodyMicro.NONE && it.family != prevBodyFamily && it.ordinal != lastBody[0] && it.ordinal != lastBody[1]
                }.let { if (it > 0) it else BodyMicro.WOBBLE.ordinal }
            }
        }
        val h = HeadMicro.entries[head]
        val b = BodyMicro.entries[body]
        val stretch = 0.9f + 0.2f * rand()
        current.start = start
        current.head = h
        current.body = b
        current.ms = (maxOf(h.ms, b.ms) * stretch).toInt()
        current.amp = TIER_AMP[tier] * (0.85f + 0.3f * rand())
        current.side = if (rand() < 0.5f) -1f else 1f
        current.rare = rand() < RARE
        current.hop = profile.hop
        prevHeadFamily = h.family
        prevBodyFamily = b.family
        if (head != 0) { lastHead[1] = lastHead[0]; lastHead[0] = head; headAt[head] = start }
        if (body != 0) { lastBody[1] = lastBody[0]; lastBody[0] = body; bodyAt[body] = start }
    }

    private fun tier(idle: Long): Int = when {
        idle < ENGAGED_MS -> 0
        idle < SETTLED_MS -> 1
        idle < BORED_MS -> 2
        else -> 3
    }

    /** The gap before the next micro in [tier] (0..3), from the personality's engaged range (row 16). */
    internal fun gapLo(tier: Int): Long = (profile.idleLoMs * TIER_LO[tier]).toLong()
    internal fun gapHi(tier: Int): Long = (profile.idleHiMs * TIER_HI[tier]).toLong()

    private fun weights(tier: Int, hour: Int, at: Long) {
        for (i in headW.indices) {
            val m = HeadMicro.entries[i]
            var w = HEAD_BAG[tier][i]
            if (i != 0) {
                if (i == lastHead[0] || i == lastHead[1] || at - headAt[i] < m.cooldownMs || m.family == prevHeadFamily) w = 0f
                if (hour in 18..21 && (m == HeadMicro.LOOK_LEFT || m == HeadMicro.LOOK_RIGHT || m == HeadMicro.LOOK_AROUND)) w *= 1.5f
            }
            headW[i] = w
        }
        // Near the night (the hours either side of the default 22:00 to 07:00 night): a stretch on waking, a yawn at bedtime;
        // a yawn can come before he is bored, and in the morning a stretch even while he daydreams.
        val nearNight = hour in 20..22 || hour in 6..7
        for (i in bodyW.indices) {
            val m = BodyMicro.entries[i]
            var w = BODY_BAG[tier][i]
            if (m == BodyMicro.YAWN && nearNight && tier == 1) w = max(w, 0.5f)
            if (m == BodyMicro.STRETCH && hour in 6..8 && tier > 0) w = max(w, 1f)
            if (i != 0) {
                if (i == lastBody[0] || i == lastBody[1] || at - bodyAt[i] < m.cooldownMs || m.family == prevBodyFamily) w = 0f
                if (hour in 6..9 && m == BodyMicro.SPIN) w *= 1.5f
                if (m == BodyMicro.STRETCH) w *= if (hour in 6..8) 2f else if (hour == 9 || hour in 20..21) 1.5f else 1f
                if (m == BodyMicro.YAWN) w *= if (nearNight) 2f else if (hour in 18..19) 1.5f else 1f
                if (hour in 12..17 && (m == BodyMicro.HUM || m == BodyMicro.FOOT_TAP)) w *= 1.5f
            }
            bodyW[i] = w
        }
    }

    private fun pick(w: FloatArray, r: Float): Int {
        var total = 0f
        for (x in w) total += x
        if (total <= 0f) return 0
        var left = r * total
        var last = 0
        for (i in w.indices) {
            if (w[i] <= 0f) continue
            last = i
            left -= w[i]
            if (left < 0f) return i
        }
        return last
    }

    /** xorshift32, as 0 until 1. */
    private fun rand(): Float {
        var x = rng
        x = x xor (x shl 13)
        x = x xor (x ushr 17)
        x = x xor (x shl 5)
        rng = x
        return (x ushr 8) / 16_777_216f
    }

    companion object {
        const val ENGAGED_MS = 120_000L
        const val SETTLED_MS = 900_000L
        const val BORED_MS = 3_600_000L
        const val RARE = 0.03f
        /**
         * Each tier against the engaged one (the house schedule's own shape): Cheerful's profile (10–25 s first) gives
         * today's 10–25, 30–60, 45–90 and 90–240 s, and the other personalities scale from it.
         */
        private val TIER_LO = floatArrayOf(1f, 3f, 4.5f, 9f)
        private val TIER_HI = floatArrayOf(1f, 2.4f, 3.6f, 9.6f)
        private val TIER_AMP = floatArrayOf(1f, 0.85f, 0.75f, 0.6f)
        // Weights per tier, in HeadMicro / BodyMicro order (NONE first; the look around and the weight shift last).
        private val HEAD_BAG = arrayOf(
            floatArrayOf(2f, 1.5f, 1.5f, 0f, 1f, 0f, 0f, 1f, 1.5f),
            floatArrayOf(2f, 1.5f, 1.5f, 0f, 1f, 2f, 0f, 0f, 1.5f),
            floatArrayOf(2f, 1f, 1f, 2f, 0f, 1f, 0f, 0f, 1.5f),
            floatArrayOf(1f, 1f, 1f, 0f, 0f, 1f, 3f, 0f, 1f),
        )
        private val BODY_BAG = arrayOf(
            floatArrayOf(3f, 2f, 0f, 1f, 0f, 3f, 0f, 0f, 2f),
            floatArrayOf(3f, 0f, 1f, 0f, 0f, 2f, 0f, 0f, 2f),
            floatArrayOf(1f, 2f, 2f, 2f, 0f, 0f, 1f, 2f, 1f),
            floatArrayOf(2f, 0f, 0f, 0f, 2f, 0f, 0f, 0f, 1f),
        )

        /** A 32-bit mix of a long (splitmix64's finaliser). */
        fun mix(v: Long): Int {
            var z = v + -0x61c8864680b583ebL
            z = (z xor (z ushr 30)) * -0x40a7b892e31b1a47L
            z = (z xor (z ushr 27)) * -0x6b2fb644ecceee15L
            return (z xor (z ushr 31)).toInt()
        }
    }
}
