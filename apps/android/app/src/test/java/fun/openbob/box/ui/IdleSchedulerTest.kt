package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.motion.PersonalityMotion
import `fun`.openbob.box.wire.Personality
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Bob's idle life: seeded, varied, never repetitive, calmer the longer he is left alone. */
class IdleSchedulerTest {
    private data class Pick(val start: Long, val end: Long, val head: HeadMicro, val body: BodyMicro, val amp: Float, val rare: Boolean)

    /** Every micro of an idle stretch from [since] for [ms]. */
    private fun day(seed: Int, since: Long, ms: Long, hour: Int = 12): List<Pick> {
        val s = IdleScheduler(seed)
        val out = ArrayList<Pick>()
        var t = since
        while (t < since + ms) {
            val m = s.at(since, t, hour)
            if (m != null && (out.isEmpty() || out.last().start != m.start)) out += Pick(m.start, m.end, m.head, m.body, m.amp, m.rare)
            t += 100
        }
        return out
    }

    @Test fun theSameSeedReplaysTheSameStretch() {
        assertEquals(day(7, 5_000, 3_600_000), day(7, 5_000, 3_600_000))
        assertNotEquals(day(7, 5_000, 600_000), day(8, 5_000, 600_000))
        // A new stretch (another turn ended) is a new sequence, not the last one again.
        assertNotEquals(day(7, 5_000, 600_000).map { it.head to it.body }, day(7, 90_000, 600_000).map { it.head to it.body })
    }

    @Test fun microsComeFurtherApartTheLongerHeIsAlone() {
        val since = 0L
        val picks = day(42, since, 4 * 3_600_000L)
        assertTrue(picks.size > 100)
        val baseline = IdleScheduler(42)
        for ((a, b) in picks.zipWithNext()) {
            val gap = b.start - a.end
            val tier = when {
                a.end - since < IdleScheduler.ENGAGED_MS -> 0
                a.end - since < IdleScheduler.SETTLED_MS -> 1
                a.end - since < IdleScheduler.BORED_MS -> 2
                else -> 3
            }
            assertTrue("gap $gap in tier $tier", gap in baseline.gapLo(tier)..baseline.gapHi(tier))
        }
        // Smaller, too: a daydream is gentler than an engaged moment.
        val early = picks.filter { it.start < IdleScheduler.ENGAGED_MS }.map { it.amp }
        val late = picks.filter { it.start > IdleScheduler.BORED_MS }.map { it.amp }
        assertTrue(early.average() > late.average())
    }

    /** Row 16 (owner O15 a): each personality's own idle delight, the later tiers keeping the house schedule's shape. */
    @Test fun thePersonalitySetsHowOftenHeDelights() {
        val ranges = listOf(
            Personality.CHEERFUL to 10_000L..25_000L,
            Personality.CALM to 25_000L..40_000L,
            Personality.PLAYFUL to 5_000L..9_000L,
            Personality.GENTLE to 20_000L..30_000L,
        )
        for ((personality, range) in ranges) {
            val s = IdleScheduler(7).also { it.profile = PersonalityMotion.of(personality) }
            s.at(0, 0, 12)
            assertTrue("$personality first gap ${s.current.start}", s.current.start in range)
            assertEquals("$personality tier 0", range.first, s.gapLo(0))
            assertEquals("$personality tier 0", range.last, s.gapHi(0))
            // The later tiers scale from it (the house schedule's own ratios), so the shape is the same for all four.
            assertTrue("$personality settled", s.gapLo(1) > s.gapHi(0))
            // Today's Cheerful schedule has the bored tier end exactly where the daydreaming tier starts (90 s).
            assertTrue("$personality daydream", s.gapLo(3) >= s.gapHi(2))
            assertEquals("$personality hop", PersonalityMotion.of(personality).hop, s.current.hop, 1e-6f)
        }
    }

    @Test fun neverTheSameFamilyTwiceInARowNorOneOfTheLastTwoPicks() {
        val picks = day(3, 0L, 4 * 3_600_000L)
        for ((a, b) in picks.zipWithNext()) {
            if (a.head != HeadMicro.NONE && b.head != HeadMicro.NONE) assertNotEquals("$a then $b", a.head.family, b.head.family)
            if (a.body != BodyMicro.NONE && b.body != BodyMicro.NONE) assertNotEquals("$a then $b", a.body.family, b.body.family)
            assertTrue("never an empty micro", a.head != HeadMicro.NONE || a.body != BodyMicro.NONE)
        }
        val heads = picks.map { it.head }.filter { it != HeadMicro.NONE }
        for (i in 2 until heads.size) assertTrue("${heads.subList(i - 2, i + 1)}", heads[i] != heads[i - 1] && heads[i] != heads[i - 2])
        val bodies = picks.map { it.body }.filter { it != BodyMicro.NONE }
        for (i in 2 until bodies.size) assertTrue("${bodies.subList(i - 2, i + 1)}", bodies[i] != bodies[i - 1] && bodies[i] != bodies[i - 2])
    }

    @Test fun everyVariantGetsItsTurnAndNoneRunsLong() {
        val picks = (1..6).flatMap { day(it * 101, 0L, 3 * 3_600_000L) }
        val heads = picks.map { it.head }.toSet()
        val bodies = picks.map { it.body }.toSet()
        assertEquals(HeadMicro.entries.toSet(), heads + HeadMicro.NONE)
        assertEquals(BodyMicro.entries.toSet(), bodies + BodyMicro.NONE)
        for (p in picks) {
            val longest = if (p.body == BodyMicro.YAWN) 2_400 * 1.1 else 1_600 * 1.1
            assertTrue("$p", p.end - p.start <= longest + 1)
        }
    }

    @Test fun theRareDelightIsRare() {
        val picks = (1..10).flatMap { day(it * 7_919, 0L, 3 * 3_600_000L) }
        val share = picks.count { it.rare } / picks.size.toDouble()
        assertTrue("$share of ${picks.size}", share in 0.01..0.06)
    }

    @Test fun cooldownsKeepAYawnRare() {
        val yawns = day(11, 0L, 6 * 3_600_000L).filter { it.body == BodyMicro.YAWN }.map { it.start }
        for ((a, b) in yawns.zipWithNext()) assertTrue(b - a >= BodyMicro.YAWN.cooldownMs)
    }

    /** Near the night (the hours either side of 22:00 to 07:00) he stretches on waking and yawns at bedtime, more often. */
    @Test fun nearTheNightHeYawnsAndStretchesMore() {
        fun count(hour: Int, body: BodyMicro): Int = (1..12).sumOf { seed -> day(seed * 37, 0L, 2 * 3_600_000L, hour).count { it.body == body } }
        val evening = count(21, BodyMicro.YAWN)
        val afternoon = count(14, BodyMicro.YAWN)
        assertTrue("yawns at 21:00 $evening, at 14:00 $afternoon", evening > afternoon * 1.3)
        val morning = count(7, BodyMicro.STRETCH)
        val noon = count(14, BodyMicro.STRETCH)
        assertTrue("stretches at 07:00 $morning, at 14:00 $noon", morning > noon * 1.3)
    }

    /** His weight shifts from foot to foot and he looks around the room now and then, among the rest, never in a row. */
    @Test fun heShiftsHisWeightAndLooksAroundTheRoom() {
        val picks = (1..4).flatMap { day(it * 211, 0L, 3_600_000L) }
        val shifts = picks.count { it.body == BodyMicro.SHIFT }
        val looks = picks.count { it.head == HeadMicro.LOOK_AROUND }
        assertTrue("shifts $shifts, looks $looks of ${picks.size}", shifts > 5 && looks > 5)
        // Rare enough to stay charming: neither is more than a quarter of what he does.
        assertTrue(shifts < picks.size / 4 && looks < picks.size / 4)
    }
}
