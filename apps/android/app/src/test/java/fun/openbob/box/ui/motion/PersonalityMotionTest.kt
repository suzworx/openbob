package `fun`.openbob.box.ui.motion

import `fun`.openbob.box.ui.PoseChannels
import `fun`.openbob.box.wire.Personality
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Row 16 (owner O15 a): the motion table, the one place a personality becomes numbers. Cheerful and null are the
 * baseline; every personality keeps the follow spring but has its own body spring.
 */
class PersonalityMotionTest {
    private fun check(personality: Personality, idle: LongRange, hop: Float, extra: Int, stiffness: Float, damping: Float,
        blink: LongRange, lean: Float) {
        val p = PersonalityMotion.of(personality)
        assertEquals("$personality idle", idle, p.idleLoMs..p.idleHiMs)
        assertEquals("$personality hop", hop, p.hop, 1e-6f)
        assertEquals("$personality extra hops", extra, p.extraHops)
        assertEquals("$personality stiffness", stiffness, p.bodyStiffness, 1e-6f)
        assertEquals("$personality damping", damping, p.bodyDamping, 1e-6f)
        assertEquals("$personality blink", blink, p.blinkLoMs..p.blinkHiMs)
        assertEquals("$personality lean", lean, p.lean, 1e-6f)
    }

    @Test fun theTableIsTheOneTheOwnerApproved() {
        check(Personality.CALM, 25_000L..40_000L, 0.45f, 0, 0.7f, 1.25f, 7_000L..12_000L, 0.5f)
        check(Personality.PLAYFUL, 5_000L..9_000L, 1.35f, 1, 1.25f, 0.85f, 3_000L..6_000L, 1.2f)
        check(Personality.GENTLE, 20_000L..30_000L, 0.6f, 0, 0.8f, 1.15f, 8_000L..14_000L, 0.7f)
        // Cheerful's own row (the baseline): today's idle, hop, body spring and blink.
        assertEquals(PersonalityMotion.CHEERFUL, PersonalityMotion.of(null))
        check(Personality.CHEERFUL, 10_000L..25_000L, 1f, 0, 1f, 1f, 3_000L..10_000L, 1f)
    }

    @Test fun theBodySpringIsScaledAndTheFollowSpringIsNot() {
        val body = PersonalityMotion.CALM.body(Feel.BODY)
        assertEquals(Feel.BODY_K * 0.7f, body.stiffness, 1e-4f)
        assertEquals(Feel.BODY_Z * 1.25f, body.dampingRatio, 1e-4f)
        val channels = PersonalityMotion.PLAYFUL.channels(PoseChannels.SPRINGS)
        assertEquals(Feel.BODY_K * 1.25f, channels[0].stiffness, 1e-4f)
        assertEquals(Feel.BODY_Z * 0.85f, channels[8].dampingRatio, 1e-4f)
        // The head, visor, eyes, arms and button keep their own springs.
        for (i in 9 until PoseChannels.COUNT) assertEquals("channel $i", PoseChannels.SPRINGS[i], channels[i])
        // Each personality is a different body, not one renamed.
        assertNotEquals(PersonalityMotion.CALM.body(Feel.BODY), PersonalityMotion.PLAYFUL.body(Feel.BODY))
        assertNotEquals(PersonalityMotion.GENTLE.body(Feel.BODY), PersonalityMotion.CHEERFUL.body(Feel.BODY))
    }

    @Test fun aSpringReportsTheTuningItWasGiven() {
        val spring = Spring(Feel.BODY)
        spring.tune(PersonalityMotion.CALM.body(Feel.BODY))
        assertEquals(Feel.BODY_K * 0.7f, spring.stiffnessNow, 1e-3f)
        assertEquals(Feel.BODY_Z * 1.25f, spring.dampingNow, 1e-4f)
        spring.tune(Feel.FOLLOW)
        assertEquals(Feel.FOLLOW_K, spring.stiffnessNow, 1e-3f)
        assertEquals(Feel.FOLLOW_Z, spring.dampingNow, 1e-4f)
        assertTrue(spring.isAtRest())
    }
}
