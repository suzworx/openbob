package `fun`.openbob.box.ui.motion

import `fun`.openbob.box.wire.Personality

/**
 * How one personality moves (row 16, owner O15 a; docs/plans/evidence/16/personality-motion.md): the idle delight's gap
 * at Ready, the success hop's size (and how many extra ones), the body spring, the resting blink interval and the lean
 * toward a voice. This is the one place the four personalities become numbers; the server's voice style is untouched.
 */
internal data class MotionProfile(
    val idleLoMs: Long,
    val idleHiMs: Long,
    /** The hop's lift, as a multiple of the house hop (1 is today). */
    val hop: Float,
    /** Hops after the first one at a success (Playful's one extra). */
    val extraHops: Int,
    /** The body spring's stiffness and damping multipliers (the house [Feel.BODY] is 1 / 1). */
    val bodyStiffness: Float,
    val bodyDamping: Float,
    /** The resting blink interval (talking blinks stay 2–4 s). */
    val blinkLoMs: Long,
    val blinkHiMs: Long,
    /** The extra head and body lean when he hears a voice (the base pose stays). */
    val lean: Float,
) {
    /** The blink slot and its seeded jitter give exactly [blinkLoMs]..[blinkHiMs] between blink starts. */
    val blinkSlotMs: Long get() = (blinkLoMs + blinkHiMs) / 2
    val blinkJitterMs: Long get() = (blinkHiMs - blinkLoMs) / 2

    /** [base] with this personality's body multipliers (the follow spring is not this table's). */
    fun body(base: SpringTuning): SpringTuning =
        SpringTuning(base.stiffness * bodyStiffness, (base.dampingRatio * bodyDamping).coerceIn(0.05f, 2f), base.mass)

    /**
     * [base] with the body channels' spring replaced (the director's inertia: [fun.openbob.box.ui.PoseChannels] channels
     * 0..8 are the body; the head, visor, eyes, arms and button keep their own springs).
     */
    fun channels(base: Array<SpringTuning>): Array<SpringTuning> = Array(base.size) { i -> if (i in 0..8) body(base[i]) else base[i] }
}

/** The four personalities as motion (row 16); Cheerful is the baseline and null reads as Cheerful. */
internal object PersonalityMotion {
    val CHEERFUL = MotionProfile(10_000, 25_000, 1f, 0, 1f, 1f, 3_000, 10_000, 1f)
    val CALM = MotionProfile(25_000, 40_000, 0.45f, 0, 0.7f, 1.25f, 7_000, 12_000, 0.5f)
    val PLAYFUL = MotionProfile(5_000, 9_000, 1.35f, 1, 1.25f, 0.85f, 3_000, 6_000, 1.2f)
    val GENTLE = MotionProfile(20_000, 30_000, 0.6f, 0, 0.8f, 1.15f, 8_000, 14_000, 0.7f)

    /** The no-personality baseline: Cheerful. */
    val BASELINE: MotionProfile get() = CHEERFUL

    fun of(personality: Personality?): MotionProfile = when (personality) {
        Personality.CALM -> CALM
        Personality.PLAYFUL -> PLAYFUL
        Personality.GENTLE -> GENTLE
        Personality.CHEERFUL, null -> CHEERFUL
    }
}
