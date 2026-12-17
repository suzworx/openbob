package `fun`.openbob.box.ui

import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Pose
import `fun`.openbob.box.ui.motion.Feel
import `fun`.openbob.box.ui.motion.PersonalityMotion
import `fun`.openbob.box.ui.motion.Travel
import `fun`.openbob.box.wire.Personality
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/** Bob's performance on the JVM: every move is a function of time and inputs, so each claim is a number. */
class BobDirectorTest {
    private val t0 = 1_000_000_000L

    private fun bob(act: Act = Act.READY, age: Long = 60_000, before: Act = act, quiet: Boolean = true): BobDirector =
        BobDirector(SEED).also {
            it.quiet = quiet
            it.place(act, t0, age, before)
        }

    private fun BobDirector.at(t: Long, mic: Float = 0f, speak: Float = 0f, ack: Long = 0, candidate: Long = 0, heard: Long = 0): RigPose =
        frame(t, t, 12, mic, speak, ack, candidate, heard)

    /** Every frame from [from] for [ms], every [step] ms. */
    private fun BobDirector.sweep(from: Long, ms: Long, step: Long = 8, mic: Float = 0f, speak: Float = 0f, each: (Long, RigPose) -> Unit) {
        var t = from
        while (t <= from + ms) {
            each(t, at(t, mic, speak))
            t += step
        }
    }

    private fun assertNeverUpscaled(p: RigPose, where: String) {
        assertTrue("$where root ${p.rootSx} x ${p.rootSy}", p.rootSx <= 1f && p.rootSy <= 1f)
        assertTrue("$where belly ${p.bellyS}", p.bellyS <= 1f)
        assertTrue("$where button ${p.buttonSx}", p.buttonSx <= 1f && p.buttonSx > 0f)
        assertTrue("$where shadow ${p.shadowS}", p.shadowS <= 1f)
    }

    /** One frame's channels, copied (the director fills one pose in place). */
    private class Frame(p: RigPose) {
        val px = floatArrayOf(p.liftY, p.rootY, p.footLY, p.footRY, p.headY, p.buttonY)
        val gaze = floatArrayOf(p.eyeX, p.eyeY, p.visorX, p.visorY)
        val deg = floatArrayOf(p.flipDeg, p.rootDeg, p.headDeg, p.buttonDeg)
        val scale = floatArrayOf(p.rootSx, p.rootSy, p.bellyS, p.eyeLOpen, p.eyeROpen, p.shadowS, p.shadowA)
        val armL = p.armL
        val armR = p.armR
        val armLDeg = p.armLDeg
        val armRDeg = p.armRDeg
        val shift = p.shiftX
        val heart = p.heart
    }

    /**
     * Nothing cuts (SPEC principle 4): every millisecond, no part moves more than 1 px, 1 degree or 3 % of its size. The
     * fastest real motions stay under that (the selfie's launch, 20 px in 180 ms, peaks at 0.7 px a ms; a dart at 0.5),
     * so a step over it is a jump. An arm cut changes only inside its tuck ([armsChangeOnlyInsideATuck]): the frame where
     * the cut changes is not compared. Light (the eyes' glow) may change at once. [on] tells him what happens at each
     * millisecond (a stop, a state change) before its frame.
     */
    private fun BobDirector.assertNothingCuts(from: Long, ms: Long, what: String, on: BobDirector.(Long) -> Unit = {}) {
        var last: Frame? = null
        var t = from
        while (t <= from + ms) {
            on(t)
            val now = Frame(at(t))
            val prev = last
            if (prev != null) {
                val at = "$what at ${t - from} ms"
                for (i in now.px.indices) assertEquals("$at px $i", prev.px[i], now.px[i], 1f)
                for (i in now.gaze.indices) assertEquals("$at gaze $i", prev.gaze[i], now.gaze[i], 1f)
                for (i in now.deg.indices) assertEquals("$at deg $i", prev.deg[i], now.deg[i], 1f)
                for (i in now.scale.indices) assertEquals("$at scale $i", prev.scale[i], now.scale[i], 0.03f)
                if (prev.armL == now.armL) assertEquals("$at arm L", prev.armLDeg, now.armLDeg, 1f)
                if (prev.armR == now.armR) assertEquals("$at arm R", prev.armRDeg, now.armRDeg, 1f)
            }
            last = now
            t++
        }
    }

    @Test fun heBreathesBetween0985And1WithHisFeetPlanted() {
        val d = bob()
        var low = 1f
        var high = 0f
        d.sweep(t0, 7_200) { t, p ->
            assertNeverUpscaled(p, "t=$t")
            if (abs(p.liftY) < 1e-4f) {
                low = minOf(low, p.rootSy)
                high = maxOf(high, p.rootSy)
            }
            assertEquals(0f, p.footLY, 0f)
            assertEquals(0f, p.footRY, 0f)
        }
        assertEquals(1f - BobDirector.BREATH, low, 0.004f)
        assertEquals(1f, high, 0.002f)
    }

    @Test fun neverAboveHisOwnPixelsWhateverHeDoes() {
        for (act in Act.entries) {
            val d = bob(act, age = 0, before = Act.READY, quiet = false)
            d.tap(t0 + 100)
            d.press(t0 + 2_000)
            d.release(t0 + 2_600)
            d.cheer(t0 + 3_000, celebrate = true)
            d.selfie(t0 + 5_000)
            d.selfieDone(t0 + 6_000)
            d.gift(t0 + 6_500)
            d.ring(t0 + 6_000)
            d.ringDone(t0 + 7_500)
            d.sweep(t0, 8_000, step = 5, mic = 1f, speak = 1f) { t, p -> assertNeverUpscaled(p, "$act t=${t - t0}") }
        }
    }

    /** Row 16 (owner O15 a): each personality's resting blink interval; talking keeps 2–4 s for all four. */
    @Test fun blinksAtEachPersonalitysRestingIntervalClosingFastOpeningSlow() {
        val ranges = listOf(
            Personality.CHEERFUL to 3_000L..10_000L,
            Personality.CALM to 7_000L..12_000L,
            Personality.PLAYFUL to 3_000L..6_000L,
            Personality.GENTLE to 8_000L..14_000L,
        )
        for ((personality, range) in ranges) {
            val d = bob().also { it.personality = personality; it.quiet = false }
            val starts = generateSequence(d.nextBlink(t0)) { d.nextBlink(it + 1) }.take(80).toList()
            val gaps = starts.zipWithNext { a, b -> b - a }
            assertTrue("$personality $gaps", gaps.all { it in range })
        }
        // One blink, about 0.3 s: shut to 12 % in the first 100 ms, then twice as long to open.
        assertEquals(1f, blinkCurve(0), 1e-4f)
        assertTrue(blinkCurve(99) > BobDirector.SHUT)
        assertEquals(BobDirector.SHUT, blinkCurve(100), 1e-4f)
        assertTrue(blinkCurve(299) < 1f)
        assertEquals(1f, blinkCurve(300), 1e-4f)
        // On the rig: the painted eyes squish at the blink and are open between blinks.
        val d = bob()
        val s = d.nextBlink(t0)
        assertEquals(BobDirector.SHUT, d.at(s + 100).eyeLOpen, 0.01f)
        assertEquals(1f, d.at(s + 1_000).eyeLOpen, 0.05f)
    }

    /** Row 16: the hop's lift follows the table; Playful adds one more, smaller hop after the first. */
    @Test fun thePersonalitySetsTheHopsSizeAndPlayfulAddsOne() {
        val hops = listOf(
            Personality.CHEERFUL to 1f,
            Personality.CALM to 0.45f,
            Personality.PLAYFUL to 1.35f,
            Personality.GENTLE to 0.6f,
        )
        for ((personality, scale) in hops) {
            val d = BobDirector(SEED).also { it.quiet = false; it.personality = personality }
            val p = RigPose()
            d.cheerMove(260, p)
            // The peak of the house hop is 14 px up (hopLift's -14), scaled by the personality.
            assertEquals("$personality lift", -14f * scale, p.liftY, 0.6f)
        }
        // Playful's extra hop starts after the first and is about half its size; the others have none there.
        val extraAt = HOP_MS + EXTRA_HOP_GAP_MS + HOP_CROUCH_MS + HOP_AIR_MS / 2
        val playful = BobDirector(SEED).also { it.quiet = false; it.personality = Personality.PLAYFUL }
        val extra = RigPose().also { playful.cheerMove(extraAt, it) }
        assertTrue("Playful adds one ${extra.liftY}", extra.liftY < -8f)
        val cheerful = BobDirector(SEED).also { it.quiet = false; it.personality = Personality.CHEERFUL }
        val none = RigPose().also { cheerful.cheerMove(extraAt, it) }
        assertEquals("Cheerful's hop has already landed", 0f, none.liftY, 0.01f)
    }

    /** Row 16: Calm leans half as far into a voice, Playful a fifth more; the base pose is never scaled away. */
    @Test fun thePersonalityScalesTheLeanIntoAVoice() {
        fun lean(personality: Personality): Float {
            val d = BobDirector(SEED).also { it.quiet = false; it.personality = personality; it.physics.micLean.snap(1f) }
            val a = Attitude()
            d.aimFor(a, Act.LISTENING, 1_000)
            return a.headDeg
        }
        assertEquals(-4f, lean(Personality.CHEERFUL), 0.01f)
        assertEquals(-3.25f, lean(Personality.CALM), 0.01f)
        assertEquals(-4.3f, lean(Personality.PLAYFUL), 0.01f)
        assertEquals(-3.55f, lean(Personality.GENTLE), 0.01f)
    }

    /** Row 16: reduced motion keeps the baseline; the personality is still set for when it ends. */
    @Test fun reducedMotionKeepsTheBaseline() {
        val d = BobDirector(SEED).also { it.quiet = false; it.personality = Personality.PLAYFUL }
        assertEquals(PersonalityMotion.PLAYFUL, d.effectiveMotion)
        d.reduced = true
        assertEquals("reduced motion", PersonalityMotion.BASELINE, d.effectiveMotion)
        assertEquals("the choice waits", PersonalityMotion.PLAYFUL, d.motion)
        d.reduced = false
        assertEquals(PersonalityMotion.PLAYFUL, d.effectiveMotion)
        // The body spring is the baseline while reduced, the personality's after.
        assertEquals(Feel.BODY_K * 1.25f, d.bodyK, 0.01f)
        d.reduced = true
        assertEquals(Feel.BODY_K, d.bodyK, 0.01f)
        assertEquals(Feel.BODY_Z, d.bodyZ, 1e-4f)
    }

    /** Row 16: the night keeps its own rules whatever the personality: he is asleep, eyes shut, no idle delight. */
    @Test fun theNightIsAsleepWhateverThePersonality() {
        val d = BobDirector(SEED).also { it.quiet = true; it.personality = Personality.PLAYFUL }
        d.place(Act.ASLEEP, t0, 60_000)
        var lifted = false
        d.sweep(t0, 20_000, step = 500) { _, p ->
            assertEquals("eyes shut", BobDirector.SHUT, p.eyeLOpen, 1e-4f)
            if (p.liftY < -1f) lifted = true
        }
        assertFalse("no idle delight at night", lifted)
    }

    /** Row 16: Calm's body spring is softer and slower, Playful's firmer and quicker, Gentle's in between. */
    @Test fun thePersonalitySetsTheBodySpring() {
        fun spring(personality: Personality): Pair<Float, Float> =
            BobDirector(SEED).also { it.quiet = false; it.personality = personality }.let { it.bodyK to it.bodyZ }
        val (cheerfulK, cheerfulZ) = spring(Personality.CHEERFUL)
        val (calmK, calmZ) = spring(Personality.CALM)
        val (playfulK, playfulZ) = spring(Personality.PLAYFUL)
        val (gentleK, gentleZ) = spring(Personality.GENTLE)
        assertEquals(Feel.BODY_K, cheerfulK, 0.01f)
        assertEquals(Feel.BODY_Z, cheerfulZ, 1e-4f)
        assertEquals(Feel.BODY_K * 0.7f, calmK, 0.01f)
        assertEquals(Feel.BODY_Z * 1.25f, calmZ, 1e-4f)
        assertEquals(Feel.BODY_K * 1.25f, playfulK, 0.01f)
        assertEquals(Feel.BODY_Z * 0.85f, playfulZ, 1e-4f)
        assertEquals(Feel.BODY_K * 0.8f, gentleK, 0.01f)
        assertEquals(Feel.BODY_Z * 1.15f, gentleZ, 1e-4f)
    }

    @Test fun hisEyesGlanceEveryOneToTwoSecondsAndStayInTheVisor() {
        val d = bob()
        val moves = ArrayList<Long>()
        var last = d.at(t0).eyeX
        var still = true
        d.sweep(t0 + 1, 60_000, step = 5) { t, p ->
            assertTrue(abs(p.eyeX) <= Rig.GAZE_X && abs(p.eyeY) <= Rig.GAZE_Y)
            val moving = abs(p.eyeX - last) > 0.05f
            if (moving && still) moves += t
            still = !moving
            last = p.eyeX
        }
        val gaps = moves.zipWithNext { a, b -> b - a }
        assertTrue("${gaps.size} glances", gaps.size >= 25)
        assertTrue(gaps.toString(), gaps.all { it in 950L..2_300L })
    }

    @Test fun theWakeAcknowledgementMovesHimOnTheNextFrame() {
        val calm = bob()
        val woken = bob()
        val ack = t0 + 5_000
        val before = woken.at(ack - 16)
        val beforeSy = before.rootSy
        woken.at(ack, ack = ack)
        val next = woken.at(ack + 16, ack = ack)
        val base = calm.at(ack + 16)
        // 16 ms after the wake word is verified, he has already started to perk (squash, light in his eyes).
        assertTrue("sy ${next.rootSy} vs ${base.rootSy}", base.rootSy - next.rootSy > 0.008f)
        assertTrue(next.glow > base.glow + 0.3f)
        assertTrue(beforeSy > 0f)
        // and is up on his toes by 220 ms.
        assertTrue(woken.at(ack + 220, ack = ack).rootY < calm.at(ack + 220).rootY - 4f)
    }

    @Test fun aWakeCandidatePricksHisEarsAndSettlesWhenNotConfirmed() {
        val d = bob()
        val c = t0 + 5_000
        d.at(c, candidate = c)
        val prick = d.at(c + 300, candidate = c)
        val calm = bob().at(c + 300)
        assertTrue(prick.glow > calm.glow + 0.2f)
        assertEquals(calm.headDeg, d.at(c + 1_200, candidate = c).headDeg + 0f, 1.5f)
    }

    @Test fun listeningHeLeansInWithTheVoiceHeHears() {
        var lastHead = Float.MAX_VALUE
        var lastHalo = -1f
        // Up to a voice's full level (BobPhysics.MIC_FULL) he leans further and glows brighter with each step.
        for (mic in listOf(0f, 0.1f, 0.2f, 0.3f, 0.4f)) {
            val p = bob(Act.LISTENING).at(t0 + 7, mic = mic)
            assertTrue("head $mic", p.headDeg < lastHead)
            assertTrue("halo $mic", p.halo > lastHalo)
            assertEquals(Part.ARM_L_EAR, p.armL)
            lastHead = p.headDeg
            lastHalo = p.halo
        }
        assertEquals(0.35f, bob(Act.LISTENING).at(t0 + 7, mic = 1f).halo, 0.01f)
        assertEquals(lastHalo, bob(Act.LISTENING).at(t0 + 7, mic = 1f).halo, 0.001f)
        // In silence the halo is faint, never off and never pulsing on its own.
        val quiet = bob(Act.LISTENING)
        quiet.sweep(t0, 3_000) { _, p -> assertEquals(0.10f, p.halo, 0.001f) }
    }

    @Test fun thinkingHeStaysThenTakesTheThoughtfulPoseAfterASecondAndTheDotsAppear() {
        val early = bob(Act.THINKING, age = 600, before = Act.LISTENING).at(t0)
        assertEquals(Part.ARM_L_EAR, early.armL)
        assertEquals(0f, early.dots, 0f)
        assertTrue("eyes drift up and right", early.eyeX > 2f)
        val late = bob(Act.THINKING, age = 1_600, before = Act.LISTENING).at(t0)
        assertEquals(Part.ARM_L_CHIN, late.armL)
        assertEquals(Part.ARM_R_DOWN2, late.armR)
        assertEquals(1f, late.dots, 0.001f)
        assertTrue(late.headDeg < -2f)
    }

    @Test fun speakingHeBouncesAndHisBellyPulsesWithHisVoice() {
        val quiet = bob(Act.SPEAKING).at(t0 + 7, speak = 0f)
        val loud = bob(Act.SPEAKING).at(t0 + 7, speak = 1f)
        assertTrue(loud.rootY < quiet.rootY - 5f)
        assertTrue(loud.bellyS > quiet.bellyS)
        assertTrue(loud.bellyS <= 1f)
        assertEquals(Part.ARM_L_DOWN, loud.armL)
        assertEquals(Part.ARM_R_DOWN, loud.armR)
    }

    /** With the system's animations off a voice only lights him: no bounce, pulse, beat nods or lean (PR #1468 review). */
    @Test fun withAnimationsOffAVoiceLightsHimAndMovesNothing() {
        fun still(act: Act) = bob(act).also { it.reduced = true }
        val quiet = still(Act.SPEAKING).at(t0 + 7, speak = 0f)
        val loud = still(Act.SPEAKING).at(t0 + 7, speak = 1f)
        assertEquals(quiet.rootY, loud.rootY, 0f)
        assertEquals(quiet.bellyS, loud.bellyS, 0f)
        // Stressed beats (a voice rising over its slower envelope, again and again) nod him only with animations on.
        val beats = still(Act.SPEAKING)
        val moving = bob(Act.SPEAKING)
        var nodded = 0f
        for (i in 0 until 120) {
            val t = t0 + i * 16L
            val speak = if ((i / 20) % 2 == 0) 1f else 0f
            assertEquals("t=${t - t0}", 0f, beats.at(t, speak = speak).headY, 0f)
            nodded = maxOf(nodded, moving.at(t, speak = speak).headY)
        }
        assertTrue("with animations on the beats nod him: $nodded", nodded > 0.5f)
        // Listening: the halo still follows the voice he hears, his body does not lean in.
        val calm = still(Act.LISTENING).at(t0 + 7, mic = 0f)
        val heard = still(Act.LISTENING).at(t0 + 7, mic = 1f)
        assertEquals(calm.headDeg, heard.headDeg, 0f)
        assertEquals(calm.rootDeg, heard.rootDeg, 0f)
        assertEquals(calm.rootY, heard.rootY, 0f)
        assertTrue(heard.halo > calm.halo)
        assertTrue(heard.glow > calm.glow)
    }

    @Test fun pushToTalkLightsHisButtonAndClearingItTurnsItOff() {
        val d = bob()
        assertEquals(0f, d.at(t0).buttonGlow, 0f)
        d.pushToTalk = true
        var lo = 1f
        var hi = 0f
        d.sweep(t0 + 8, 4_000) { _, p -> lo = minOf(lo, p.buttonGlow); hi = maxOf(hi, p.buttonGlow) }
        assertTrue("a gentle breath, never dark: $lo..$hi", lo > 0.5f && hi <= 1f && hi - lo > 0.1f)
        d.pushToTalk = false
        assertEquals(0f, d.at(t0 + 4_100).buttonGlow, 0f)
        val still = bob().also { it.reduced = true; it.pushToTalk = true }
        val glows = mutableSetOf<Float>()
        still.sweep(t0, 4_000) { _, p -> glows += p.buttonGlow }
        assertEquals("steady with animations off", setOf(BobDirector.PTT_GLOW), glows)
    }

    @Test fun armsChangeOnlyInsideATuck() {
        val d = bob(Act.LISTENING)
        val swap = t0 + 1_000
        d.setAct(Act.THINKING, t0)
        var lastDeg = Float.NaN
        var lastArm: Part? = null
        var swaps = 0
        d.sweep(swap - 50, 900, step = 2) { t, p ->
            if (lastArm != null && p.armL != lastArm) {
                // The cut happens with both arms folded in toward the body (sway and the head's tilt ride on top).
                assertTrue("swap at ${t - swap}: ${p.armLDeg}", abs(p.armLDeg) > BobDirector.TUCK_DEG - 4f)
                assertTrue("before the swap: $lastDeg", abs(lastDeg) > BobDirector.TUCK_DEG - 4f)
                swaps++
            }
            lastArm = p.armL
            lastDeg = p.armLDeg
        }
        assertEquals(1, swaps)
        assertEquals(Part.ARM_L_CHIN, d.at(swap + 1_000).armL)
        // Settled, the new arm rests near its cut's own angle.
        assertTrue(abs(d.at(swap + 1_200).armLDeg) < 6f)
    }

    /** The server's express (BoxMachine.poseFor): while it lasts Bob wears that pose's own arms, the owner's four originals. */
    @Test fun anExpressionWearsItsPoseWhileItLastsThenTheStatesArmsAgain() {
        val pairs = mapOf(Pose.HELPER to Arms.WAVE, Pose.CURIOUS to Arms.EAR, Pose.THOUGHTFUL to Arms.CHIN, Pose.PLAYFUL to Arms.UP)
        for ((pose, arms) in pairs) {
            val d = bob(Act.SPEAKING)
            d.express(pose, t0)
            val during = d.at(t0 + 1_000)
            assertEquals("$pose", arms.left, during.armL)
            assertEquals("$pose", arms.right, during.armR)
            d.express(null, t0 + 3_000)
            // Out the way it came in, inside a tuck: nothing cuts.
            val leaving = d.at(t0 + 3_050)
            assertEquals("$pose", arms.left, leaving.armL)
            assertEquals("$pose", arms.right, leaving.armR)
            val after = d.at(t0 + 4_000)
            assertEquals("$pose", Part.ARM_L_DOWN, after.armL)
            assertEquals("$pose", Part.ARM_R_DOWN, after.armR)
        }
        // With the system's animations off he still shows it, without the tuck.
        val still = bob(Act.SPEAKING).also { it.reduced = true }
        still.express(Pose.PLAYFUL, t0)
        assertEquals(Part.ARM_L_UP, still.at(t0 + 1).armL)
    }

    @Test fun backAtRestHeSettlesWithASpringThenStandsStill() {
        val d = bob(Act.READY, age = 0, before = Act.SPEAKING)
        var deepest = 0f
        d.sweep(t0, 1_400) { _, p -> deepest = maxOf(deepest, p.rootY) }
        assertTrue("the exhale sinks him ${deepest}px", deepest > 1.5f)
        assertEquals(0f, d.at(t0 + 2_500).rootY, 0.2f)
    }

    /**
     * Row 3.2: a tap on Bob at rest talks, so he perks up exactly as he does for the wake word, from the tap's own frame,
     * with no giggle or heart; the turn's Listening right after does not perk him a second time.
     */
    @Test fun aTapAtRestPerksExactlyAsTheWakeWordDoes() {
        for (act in listOf(Act.READY, Act.FOLLOW_UP)) {
            val tapped = bob(act)
            val called = bob(act)
            val tap = t0 + 4_000
            tapped.at(tap - 16)
            called.at(tap - 16)
            tapped.tap(tap)
            var t = tap
            var deepest = 1f
            while (t <= tap + 1_200) {
                if (t == tap + 120) { tapped.setAct(Act.LISTENING, t); called.setAct(Act.LISTENING, t) }
                val a = tapped.at(t)
                val b = called.at(t, ack = tap)
                deepest = minOf(deepest, a.rootSy)
                assertEquals("$act sy at ${t - tap}", b.rootSy, a.rootSy, 1e-5f)
                assertEquals("$act y at ${t - tap}", b.rootY, a.rootY, 1e-5f)
                assertEquals("$act deg at ${t - tap}", b.rootDeg, a.rootDeg, 1e-5f)
                assertEquals("$act eyes at ${t - tap}", b.eyeLOpen, a.eyeLOpen, 1e-5f)
                assertEquals("$act no heart at ${t - tap}", -1f, a.heart, 0f)
                t += 8
            }
            assertTrue("$act he perks (sy $deepest)", deepest < 0.995f)
        }
    }

    /** Elsewhere (here while he speaks) a tap is a giggle with its heart. */
    @Test fun aTapGetsAGiggleAndAHeart() {
        val d = bob(Act.SPEAKING)
        val tap = t0 + 4_000
        d.tap(tap)
        var signs = 0
        var last = 0f
        d.sweep(tap, 1_000, step = 10) { _, p ->
            val s = p.rootDeg - 0.5f * 0f
            if (last != 0f && (s > 0.6f && last < -0.6f || s < -0.6f && last > 0.6f)) signs++
            if (abs(s) > 0.6f) last = s
        }
        assertTrue("wiggles $signs", signs >= 2)
        assertEquals(0.5f, d.at(tap + 750).heart, 0.01f)
        assertTrue(d.at(tap + 200).eyeLOpen < 0.7f)
        assertEquals(-1f, d.at(tap + 1_600).heart, 0f)
    }

    @Test fun holdingSquishesHimAndAQuickTapDoesNot() {
        val d = bob()
        d.press(t0 + 1_000)
        assertTrue(d.at(t0 + 1_500).rootSy < 0.94f)
        d.release(t0 + 1_600)
        assertEquals(1f, d.at(t0 + 2_600).rootSy, 0.02f)
        val tap = bob()
        tap.press(t0 + 1_000)
        tap.release(t0 + 1_080)
        tap.sweep(t0 + 1_000, 800) { _, p -> assertTrue("sy ${p.rootSy}", p.rootSy > 0.975f) }
    }

    @Test fun atNightHeSleepsWithHisEyesShutAndBreathesSlowly() {
        val d = bob(Act.ASLEEP, quiet = false)
        var lowAt = 0L
        var low = 1f
        d.sweep(t0, 60_000, step = 10) { t, p ->
            assertEquals(BobDirector.SHUT, p.eyeLOpen, 1e-4f)
            assertEquals(BobDirector.SHUT, p.eyeROpen, 1e-4f)
            assertEquals(0f, p.eyeX, 1e-4f)
            if (t < t0 + 5_000 && p.rootSy < low) { low = p.rootSy; lowAt = t }
        }
        val phase = Math.floorMod(lowAt, BobDirector.NIGHT_BREATH_MS.toLong())
        assertTrue("deepest at $phase ms of the breath", abs(phase - BobDirector.NIGHT_BREATH_MS / 2L) <= 30L)
    }

    @Test fun aTapAtNightGetsAOneEyedPeek() {
        val d = bob(Act.ASLEEP)
        d.tap(t0 + 1_000)
        val peek = d.at(t0 + 1_600)
        assertEquals(BobDirector.SHUT, peek.eyeLOpen, 1e-4f)
        assertTrue(peek.eyeROpen > 0.95f)
        assertEquals(BobDirector.SHUT, d.at(t0 + 3_000).eyeROpen, 1e-4f)
    }

    /** SelfiePose (components/SelfiePose): the short pose before the camera opens, and the landing when it goes. */
    @Test fun beforeTheSelfieHeCrouchesTo094ThenJumps20pxArmsUp() {
        val ref = bob()
        val d = bob()
        val s = t0 + 4_000
        d.selfie(s)
        // The crouch: 0.94 tall by 300 ms, the arms drawn in, happy eyes; still on the floor.
        val crouch = d.at(s + 300)
        val r0 = ref.at(s + 300)
        assertEquals(0.94f, crouch.rootSy / r0.rootSy, 0.002f)
        assertEquals(0f, crouch.liftY, 0f)
        assertEquals(-4.8f, crouch.armLDeg - r0.armLDeg, 0.05f)
        assertEquals(4.8f, crouch.armRDeg - r0.armRDeg, 0.05f)
        assertEquals(1f - BobDirector.HAPPY, crouch.eyeLOpen, 0.01f)
        // The shot: a stretch (narrower: he is never taller than his pixels), the whole figure up 20 px in 180 ms with
        // his arms up and a sparkle in his eyes, drifting 2 px higher through the flash.
        val stretch = d.at(s + 380)
        assertEquals(1f - 0.3f * 0.06f, stretch.rootSx / ref.at(s + 380).rootSx, 0.002f)
        assertTrue(stretch.rootSy <= 1f)
        assertEquals(-20f, d.at(s + 480).liftY, 0.05f)
        val up = d.at(s + 930)
        val r1 = ref.at(s + 930)
        assertEquals(-22f, up.liftY, 0.05f)
        assertEquals(0f, up.footLY, 0f)
        assertEquals(Part.ARM_L_UP, up.armL)
        assertEquals(Part.ARM_R_UP, up.armR)
        assertTrue("sparkle ${up.glow}", up.glow > r1.glow + 0.3f)
        assertEquals(1f, up.eyeLOpen / r1.eyeLOpen, 0.01f)
        // The contact shadow narrows and fades with the jump.
        assertTrue(up.shadowS < r1.shadowS && up.shadowA < 1f)
    }

    @Test fun whenTheCameraGoesHeLandsWithASquashAndAGiggleThenArmsDown() {
        val ref = bob()
        val d = bob()
        val s = t0 + 4_000
        val end = s + 5_000
        d.selfie(s)
        d.at(end - 8)
        d.selfieDone(end)
        // Down in 160 ms, falling faster as he goes.
        var last = d.at(end).liftY
        d.sweep(end + 4, 156, step = 4) { _, p ->
            assertTrue("falls ${p.liftY} after $last", p.liftY >= last)
            last = p.liftY
        }
        assertEquals(0f, d.at(end + 160).liftY, 0.01f)
        // An 8 % squash as he lands, then a two-wiggle giggle (3 degrees, 400 ms) with happy eyes.
        var squash = 1f
        var wiggles = 0
        var side = 0f
        d.sweep(end + 160, 440, step = 4) { t, p ->
            val c = ref.at(t)
            squash = minOf(squash, p.rootSy / c.rootSy)
            val w = p.rootDeg - c.rootDeg
            assertTrue("wiggle $w", abs(w) <= 3.01f)
            if (abs(w) > 1f) {
                if (w * side < 0f) wiggles++
                side = w
            }
        }
        assertEquals(0.92f, squash, 0.005f)
        assertEquals(2, wiggles)
        assertEquals(1f - BobDirector.HAPPY, d.at(end + 500).eyeLOpen, 0.01f)
        // The arms stay up through the landing and come down after it.
        assertEquals(Part.ARM_L_UP, d.at(end + 700).armL)
        assertEquals(Part.ARM_L_DOWN, d.at(end + 1_000).armL)
        assertEquals(1f, d.at(end + 1_200).eyeLOpen / ref.at(end + 1_200).eyeLOpen, 0.01f)
    }

    @Test fun withAnimationsOffTheSelfieIsHappyEyesAndASparkleWithNoJump() {
        val ref = bob().also { it.reduced = true }
        val d = bob().also { it.reduced = true }
        val s = t0 + 4_000
        d.selfie(s)
        d.sweep(s, 1_500) { t, p ->
            val c = ref.at(t)
            assertEquals(c.liftY, p.liftY, 0f)
            assertEquals(c.rootSy, p.rootSy, 0f)
            assertEquals(c.rootSx, p.rootSx, 0f)
            assertEquals(c.armLDeg, p.armLDeg, 0f)
            assertEquals(Part.ARM_L_DOWN, p.armL)
        }
        assertEquals(1f - BobDirector.HAPPY, d.at(s + 250).eyeLOpen, 0.01f)
        assertTrue(d.at(s + 600).glow > ref.at(s + 600).glow + 0.3f)
    }

    @Test fun nothingCutsInTheSelfiePose() {
        val d = bob()
        val s = t0 + 4_000
        d.selfie(s)
        d.selfieDone(s + 3_000)
        d.assertNothingCuts(s - 100, 4_700, "the selfie pose")
    }

    @Test fun aSelfieThatEndsBeforeItsShotNeverJumpsOrRaisesTheArms() {
        val ref = bob()
        val d = bob()
        val s = t0 + 4_000
        d.selfie(s)
        d.at(s + 142)
        d.selfieDone(s + 150)
        d.sweep(s + 150, 1_500) { t, p ->
            val c = ref.at(t)
            assertEquals(0f, p.liftY, 0f)
            assertEquals(Part.ARM_L_DOWN, p.armL)
            assertEquals(c.rootDeg, p.rootDeg, 0.001f)
            assertTrue(p.glow <= c.glow + 0.001f)
        }
        // The crouch lets go, and nothing lands.
        assertEquals(1f, d.at(s + 400).rootSy / ref.at(s + 400).rootSy, 0.001f)
        val again = bob()
        again.selfie(s)
        again.at(s + 142)
        again.selfieDone(s + 150)
        again.assertNothingCuts(s + 142, 1_500, "a selfie cut short")
    }

    /** Gift (data/bob-ds-v2 components/Gift): the update sheet rises and he presents it like a present, eyes first. */
    @Test fun theGiftLooksAtTheSheetFirstThenSwingsHisRightArmOutTowardIt() {
        val calm = bob()
        val d = bob()
        val g = t0 + 4_000
        d.gift(g)
        // The eyes lead: on the sheet (6 px right, 3 down) in 110 ms, held still there; the arm has not moved yet at 80 ms.
        val early = d.at(g + 80)
        assertEquals(calm.at(g + 80).armRDeg, early.armRDeg, 0.001f)
        assertTrue("eyes on their way ${early.eyeX}", early.eyeX > 4f)
        val look = d.at(g + 110)
        assertEquals(6f, look.eyeX, 0.01f)
        assertEquals(3f, look.eyeY, 0.01f)
        // The present: the right arm out 42 degrees toward the sheet (overshooting on the follow spring), the left 6, the
        // body leaning 2 and the head 3 degrees into it.
        var widest = 0f
        d.sweep(g, 1_700) { t, p -> widest = minOf(widest, p.armRDeg - calm.at(t).armRDeg) }
        assertTrue("the arm swings out past 42: $widest", widest < -42.5f && widest > -55f)
        val held = d.at(g + 1_300)
        val rest = calm.at(g + 1_300)
        assertEquals(-42f, held.armRDeg - rest.armRDeg, 0.05f)
        assertEquals(6f, held.armLDeg - rest.armLDeg, 0.05f)
        assertEquals(2f, held.rootDeg - rest.rootDeg, 0.05f)
        assertEquals(3f, held.headDeg - rest.headDeg, 0.05f)
        assertEquals(6f, held.eyeX, 0.01f)
        // Never held as a state: everything is back at rest by 2.6 s, the eyes last.
        val after = d.at(g + 2_600)
        val back = calm.at(g + 2_600)
        assertEquals(back.armRDeg, after.armRDeg, 0.1f)
        assertEquals(back.armLDeg, after.armLDeg, 0.1f)
        assertEquals(back.rootDeg, after.rootDeg, 0.05f)
        assertEquals(back.headDeg, after.headDeg, 0.05f)
        assertEquals(back.eyeX, after.eyeX, 0.01f)
        assertEquals(Part.ARM_R_DOWN, after.armR)
    }

    @Test fun theGiftBobsTwiceWithHappyEyesAndTheButtonWiggles() {
        val calm = bob()
        val d = bob()
        val g = t0 + 4_000
        d.gift(g)
        // Two happy bobs over planted feet (never more than 4 px up: the feet's cut tops would show).
        var bobs = 0
        var armed = true
        var wiggle = 0f
        d.sweep(g, 1_300) { t, p ->
            val c = calm.at(t)
            val lift = p.rootY - c.rootY
            assertTrue("$lift px up", lift >= -4f)
            if (armed && lift < -1.5f) { bobs++; armed = false }
            if (lift > -0.5f) armed = true
            if (t in g + 200..g + 1_100) wiggle = maxOf(wiggle, abs(p.buttonDeg - c.buttonDeg))
            assertEquals(c.liftY, p.liftY, 0f)
        }
        assertEquals(2, bobs)
        assertTrue("the button wiggles $wiggle", wiggle > 6f)
        assertEquals(calm.at(g + 1_250).buttonDeg, d.at(g + 1_250).buttonDeg, 0.01f)
        // Happy eyes (^ ^) while he presents, open again after.
        assertEquals(1f - BobDirector.HAPPY, d.at(g + 800).eyeLOpen, 0.01f)
        assertEquals(1f, d.at(g + 2_000).eyeLOpen / calm.at(g + 2_000).eyeLOpen, 0.01f)
        assertTrue(d.busy)
    }

    @Test fun withAnimationsOffTheGiftIsTheLookAndHappyEyesOnly() {
        val calm = bob().also { it.reduced = true }
        val d = bob().also { it.reduced = true }
        val g = t0 + 4_000
        d.gift(g)
        d.sweep(g, 2_600) { t, p ->
            val c = calm.at(t)
            assertEquals(c.armRDeg, p.armRDeg, 0f)
            assertEquals(c.armLDeg, p.armLDeg, 0f)
            assertEquals(c.rootDeg, p.rootDeg, 0f)
            assertEquals(c.rootY, p.rootY, 0f)
            assertEquals(c.headDeg, p.headDeg, 0f)
            assertEquals(c.buttonDeg, p.buttonDeg, 0f)
        }
        val p = d.at(g + 800)
        assertEquals(6f, p.eyeX, 0.01f)
        assertEquals(1f - BobDirector.HAPPY, p.eyeLOpen, 0.01f)
    }

    @Test fun nothingCutsInTheGift() {
        val d = bob()
        d.gift(t0 + 4_000)
        d.assertNothingCuts(t0 + 3_900, 2_900, "gift")
    }

    /** A kind error from his answer: Bob placed speaking (his rest arms), then the error at [e]. */
    private fun sorry(e: Long, reduced: Boolean = false): BobDirector = bob(Act.SPEAKING).also {
        it.reduced = reduced
        it.at(e - 8)
        it.setAct(Act.SORRY, e)
    }

    /** Shrug (components/Shrug): a kind error is worried eyes, a small sheepish shrug, a firm droop, then hope. */
    @Test fun aKindErrorIsWorriedEyesThenASheepishShrugThenAFirmDroop() {
        val ref = bob(Act.SORRY)
        val e = t0 + 4_000
        val d = sorry(e)
        // Worried first: the eyes a little higher and held still, before anything else moves.
        val worried = d.at(e + 200)
        val r0 = ref.at(e + 200)
        assertEquals(-1.5f, worried.eyeY, 0.01f)
        assertEquals(r0.armLDeg, worried.armLDeg, 0.001f)
        assertEquals(r0.rootY, worried.rootY, 0.001f)
        // The shrug at its top: both arms out 22 degrees, the head sinking 2.5 px between them, the body up 1.5, the
        // button tipping back, half lids.
        val top = d.at(e + 600)
        val r1 = ref.at(e + 600)
        assertEquals(22f, top.armLDeg - r1.armLDeg, 0.05f)
        assertEquals(-22f, top.armRDeg - r1.armRDeg, 0.05f)
        assertEquals(2.5f, top.headY - r1.headY, 0.05f)
        assertEquals(-1.5f, top.rootY - r1.rootY, 0.05f)
        assertEquals(-5f, top.buttonDeg - r1.buttonDeg, 0.05f)
        assertEquals(BobDirector.HALF, top.eyeLOpen / r1.eyeLOpen, 0.01f)
        // Then a 6 px droop into his feet, the arms back down, firm.
        val droop = d.at(e + 1_150)
        val r2 = ref.at(e + 1_150)
        assertEquals(6f, droop.rootY - r2.rootY, 0.1f)
        assertEquals(0f, droop.armLDeg - r2.armLDeg, 0.1f)
        assertEquals(BobDirector.HALF, droop.eyeLOpen / r2.eyeLOpen, 0.01f)
    }

    @Test fun sorryLastsUnderTwoSecondsThenHeLooksBackUpHopefully() {
        val ref = bob(Act.SORRY)
        val e = t0 + 4_000
        val d = sorry(e)
        // Hope: back up (firm), the eyes open and a little up, a small nod.
        val hope = d.at(e + 1_500)
        assertEquals(1f, hope.eyeLOpen / ref.at(e + 1_500).eyeLOpen, 0.02f)
        assertTrue("looking up ${hope.eyeY}", hope.eyeY < -1f)
        var nod = 0f
        d.sweep(e + 1_280, 700) { t, p -> nod = maxOf(nod, p.headY - ref.at(t).headY) }
        assertTrue("a small nod $nod", nod in 1f..2.6f)
        // At rest well inside the error's 4 s: sad for under 2 s, never sulking.
        d.sweep(e + 2_600, 1_400) { t, p ->
            val c = ref.at(t)
            assertEquals(c.rootY, p.rootY, 0.01f)
            assertEquals(c.headY, p.headY, 0.01f)
            assertEquals(c.headDeg, p.headDeg, 0.01f)
            assertEquals(c.armLDeg, p.armLDeg, 0.01f)
            assertEquals(c.eyeX, p.eyeX, 0.01f)
            assertEquals(c.eyeY, p.eyeY, 0.01f)
            assertEquals(c.eyeLOpen, p.eyeLOpen, 0.01f)
        }
    }

    @Test fun theShrugIsFirmWithNoOvershootAndNoShake() {
        val ref = bob(Act.SORRY)
        val e = t0 + 4_000
        val d = sorry(e)
        d.sweep(e, 2_600) { t, p ->
            val c = ref.at(t)
            // Never a shake: the body and the head never turn (the head dips; a tilt would read as one).
            assertEquals(c.rootDeg, p.rootDeg, 0.001f)
            assertEquals(c.headDeg, p.headDeg, 0.001f)
            // Firm: the arms never swing past rest on the way back, the body never rises past the shrug's 1.5 px.
            assertTrue("t=${t - e} arm L ${p.armLDeg - c.armLDeg}", p.armLDeg - c.armLDeg >= -0.01f)
            assertTrue("t=${t - e} arm R ${p.armRDeg - c.armRDeg}", p.armRDeg - c.armRDeg <= 0.01f)
            assertTrue("t=${t - e} up ${p.rootY - c.rootY}", p.rootY - c.rootY >= -1.55f)
        }
        sorry(e).assertNothingCuts(e - 8, 2_700, "the shrug")
    }

    @Test fun withAnimationsOffASorryIsWorriedEyesHalfLidsThenOpenAndNoBodyMotion() {
        val ref = bob(Act.SORRY).also { it.reduced = true }
        val e = t0 + 4_000
        val d = sorry(e, reduced = true)
        d.sweep(e, 2_600) { t, p ->
            val c = ref.at(t)
            assertEquals(c.rootY, p.rootY, 0f)
            assertEquals(c.headY, p.headY, 0f)
            assertEquals(c.armLDeg, p.armLDeg, 0f)
            assertEquals(c.armRDeg, p.armRDeg, 0f)
            assertEquals(c.buttonDeg, p.buttonDeg, 0f)
        }
        assertEquals(-1.5f, d.at(e + 200).eyeY, 0.01f)
        assertEquals(BobDirector.HALF, d.at(e + 800).eyeLOpen / ref.at(e + 800).eyeLOpen, 0.01f)
        assertEquals(1f, d.at(e + 1_600).eyeLOpen / ref.at(e + 1_600).eyeLOpen, 0.02f)
        assertTrue(d.at(e + 1_500).eyeY < -1f)
    }

    @Test fun theErrorScreenGoingBringsTheHopeAtOnce() {
        val e = t0 + 4_000
        // His eyes: without hope coming forward the half lids would hold until 1.28 s.
        val ref = bob(Act.READY).also { it.reduced = true }
        val d = sorry(e, reduced = true)
        d.at(e + 592)
        d.setAct(Act.READY, e + 600)
        assertEquals(1f, d.at(e + 800).eyeLOpen / ref.at(e + 800).eyeLOpen, 0.02f)
        assertEquals(1f, d.at(e + 1_100).eyeLOpen / ref.at(e + 1_100).eyeLOpen, 0.02f)
        // His body: gone before the shrug, the shrug never comes, nor a droop or the turn's exhale.
        val calm = bob(Act.READY)
        val early = sorry(e)
        early.at(e + 192)
        early.setAct(Act.READY, e + 200)
        early.sweep(e + 200, 2_400) { t, p ->
            val c = calm.at(t)
            assertEquals("t=${t - e}", c.armLDeg, p.armLDeg, 0.01f)
            assertTrue("t=${t - e} droop ${p.rootY - c.rootY}", p.rootY - c.rootY < 1f)
        }
        // Gone in the middle of it, he comes back up firm: no jump, no bounce.
        sorry(e).assertNothingCuts(e - 8, 2_700, "the error screen going mid-shrug") { t -> if (t == e + 600) setAct(Act.READY, t) }
    }

    /** The real path: the error comes while he thinks, his hand on his cheek, so the hand comes down as he shrugs. */
    @Test fun aKindErrorWhileHeThinksBringsTheHandDownThenShrugs() {
        val ref = bob(Act.SORRY)
        val e = t0 + 4_000
        fun thinking() = bob(Act.THINKING).also {
            it.at(e - 8)
            it.setAct(Act.SORRY, e)
        }
        val d = thinking()
        val top = d.at(e + 650)
        val r = ref.at(e + 650)
        assertEquals(Part.ARM_L_DOWN, top.armL)
        assertEquals(Part.ARM_R_DOWN, top.armR)
        assertEquals(22f, top.armLDeg - r.armLDeg, 1f)
        assertEquals(-22f, top.armRDeg - r.armRDeg, 1f)
        // The swap settles the hand in on its own follow spring; then the shrug comes down firm, never past rest.
        d.sweep(e + 700, 1_900) { t, p ->
            val c = ref.at(t)
            assertTrue("t=${t - e} arm L ${p.armLDeg - c.armLDeg}", p.armLDeg - c.armLDeg >= -0.01f)
            assertTrue("t=${t - e} arm R ${p.armRDeg - c.armRDeg}", p.armRDeg - c.armRDeg <= 0.01f)
        }
        thinking().assertNothingCuts(e - 8, 2_700, "a shrug while he thinks")
    }

    /** RingDance (components/RingDance): a timer or alarm rings and he dances to it until someone stops it. */
    @Test fun hisRingDanceHopsOnEveryBeatAndSwaysOverTwoWithTheFarFootStepping() {
        val calm = bob()
        val d = bob()
        val r = t0 + 4_000
        d.ring(r)
        // He starts from the floor: the first frame is his rest pose.
        val first = d.at(r)
        val c0 = calm.at(r)
        assertEquals(c0.liftY, first.liftY, 0f)
        assertEquals(c0.rootSy, first.rootSy, 1e-6f)
        assertEquals(c0.rootDeg, first.rootDeg, 1e-6f)
        for (beat in listOf(0, 1, 6, 7, 8, 9)) {
            val mid = r + beat * 400L + 200
            val p = d.at(mid)
            val c = calm.at(mid)
            val side = if (beat % 2 == 0) 1f else -1f
            // Up 6 px mid-beat, the whole figure: the feet leave the floor with him.
            assertEquals("beat $beat", -6f, p.liftY, 0.01f)
            // Swaying 5 degrees about the feet, one way a beat, the foot opposite the lean 6 px higher.
            assertEquals("beat $beat", 5f * side, p.rootDeg - c.rootDeg, 0.01f)
            assertEquals("beat $beat", if (side > 0) -6f else 0f, p.footLY, 0.01f)
            assertEquals("beat $beat", if (side > 0) 0f else -6f, p.footRY, 0.01f)
            // The arms swing 14 degrees with the sway; the button follows 80 ms behind the beat.
            assertEquals("beat $beat", -14f * side, p.armLDeg - c.armLDeg, 0.01f)
            assertEquals("beat $beat", 8f * side * sin(0.3 * PI).toFloat(), p.buttonDeg - c.buttonDeg, 0.01f)
            // On the next beat he lands, with a 2 % squash.
            val land = r + (beat + 1) * 400L
            val down = d.at(land)
            assertEquals("beat $beat", 0f, down.liftY, 0.01f)
            assertEquals("beat $beat", 0.98f, down.rootSy / calm.at(land).rootSy, 0.001f)
        }
        assertTrue(d.busy)
    }

    @Test fun fourBeatsInTenHeWavesWithTheWaveCutAtHalfSize() {
        val calm = bob()
        val d = bob()
        val r = t0 + 4_000
        d.ring(r)
        assertEquals(Part.ARM_R_DOWN, d.at(r + 600).armR)
        // Beats 2 to 5: the right arm swaps to the wave cut (inside its tuck) and waves, 16 degrees each way, halving.
        var low = 0f
        var high = 0f
        d.sweep(r + 1_000, 1_300) { t, p ->
            assertEquals(Part.ARM_R_WAVE, p.armR)
            if (t >= r + 1_600) {
                val w = p.armRDeg - calm.at(t).armRDeg
                low = minOf(low, w)
                high = maxOf(high, w)
            }
        }
        assertTrue("waves $low..$high", high > 8f && low < -8f)
        // The hops and the sway at half size meanwhile.
        val mid = r + 3 * 400L + 200
        assertEquals(-3f, d.at(mid).liftY, 0.01f)
        assertEquals(-2.5f, d.at(mid).rootDeg - calm.at(mid).rootDeg, 0.01f)
        // Down again by the seventh beat, and the next ten waves again.
        assertEquals(Part.ARM_R_DOWN, d.at(r + 2_800).armR)
        assertEquals(Part.ARM_R_WAVE, d.at(r + 5_300).armR)
        // His eyes: happy (^ ^) while he dances, bright (the sparkle) while he waves.
        assertEquals(1f - BobDirector.HAPPY, d.at(r + 200).eyeLOpen, 0.01f)
        val waving = d.at(r + 1_600)
        val rest = calm.at(r + 1_600)
        assertEquals(1f, waving.eyeLOpen / rest.eyeLOpen, 0.01f)
        assertTrue("sparkle ${waving.glow}", waving.glow > rest.glow + 0.3f)
    }

    /** Joy never reads as sorry: happy eyes sit higher and never blink, half lids sit lower (both squeeze the eyes). */
    @Test fun happyEyesAndSorryEyesNeverLookTheSame() {
        val r = t0 + 4_000
        val dancing = bob().also { it.ring(r) }
        dancing.sweep(r + 100, 12_000, step = 20) { t, p ->
            // Outside the wave beats (2 to 6 of each ten, his eyes bright then): ten seconds hold several blink slots.
            val inTen = (t - r) % 4_000
            if (inTen in 100L..800L || inTen in 2_550L..3_950L) {
                assertEquals("t=${t - r}", 1f - BobDirector.HAPPY, p.eyeLOpen, 0.001f)
                assertEquals("t=${t - r}", -BobDirector.HAPPY_LIFT, p.eyeY, 0.001f)
            }
        }
        val sorry = sorry(r, reduced = true).at(r + 800)
        assertEquals(BobDirector.HALF_DROP, sorry.eyeY, 0.001f)
    }

    /** Interruptions never snap him: a stop mid-wave, Ready and back within a blend, a second gift, a cheer, a tap. */
    @Test fun interruptionsNeverSnapAndNeverStackHeroMotions() {
        val r = t0 + 4_000
        bob().also { it.ring(r) }.assertNothingCuts(r + 1_400, 1_000, "a stop mid-wave") { t -> if (t == r + 1_500) ringDone(t) }
        bob().also { it.ring(r) }.assertNothingCuts(r + 2_900, 1_000, "Ready, Thinking and back") { t ->
            if (t == r + 3_000) setAct(Act.THINKING, t)
            if (t == r + 3_150) setAct(Act.READY, t)
        }
        bob().also { it.gift(r) }.assertNothingCuts(r - 100, 3_000, "a second gift mid-present") { t -> if (t == r + 1_000) gift(t) }
        // A success while he dances is not a hop on top of the dance (one hero motion at a time).
        val d = bob()
        d.ring(r)
        d.cheer(r + 1_000, celebrate = false)
        d.sweep(r + 1_000, 1_300) { t, p -> assertTrue("t=${t - r} ${p.liftY}", p.liftY >= -6.01f) }
        // The tap that stops the ring is no giggle, whether the screen says the tap or the stop first.
        for (tapFirst in listOf(true, false)) {
            val s = bob()
            s.ring(r)
            if (tapFirst) s.tap(r + 1_000)
            s.ringDone(r + 1_000)
            if (!tapFirst) s.tap(r + 1_000)
            s.sweep(r + 1_000, 1_600) { _, p -> assertEquals("tap first $tapFirst", -1f, p.heart, 0f) }
        }
    }

    /** A change of arms that starts while the last one is still folding starts from the cut on show (review blocker). */
    @Test fun aRingStoppedAsTheWaveBeginsNeverFlashesTheWaveArm() {
        val d = bob()
        val r = t0 + 4_000
        d.ring(r)
        val wave = r + 2 * 400L
        d.at(wave + 92)
        d.ringDone(wave + 100)
        d.sweep(wave + 92, 900, step = 1) { t, p -> assertEquals("t=${t - wave}", Part.ARM_R_DOWN, p.armR) }
        val again = bob()
        again.ring(r)
        again.at(wave + 92)
        again.ringDone(wave + 100)
        again.assertNothingCuts(wave + 92, 900, "a stop as the wave begins")
    }

    @Test fun afterThirtySecondsHeDancesAtHalfSizeOnSlowerBeats() {
        val d = bob()
        val r = t0 + 4_000
        d.ring(r)
        // From 30 s the beat is 600 ms: beats 76 and 77 (neither waves) hop 3 px and land 600 ms apart.
        for (beat in listOf(76, 77)) {
            val from = r + 30_000 + (beat - 75) * 600L
            assertEquals("beat $beat", -3f, d.at(from + 300).liftY, 0.01f)
            assertEquals("beat $beat", 0f, d.at(from + 600).liftY, 0.01f)
        }
        d.assertNothingCuts(r + 29_000, 3_000, "calming down")
    }

    @Test fun theStopIsAThankYouNodWithHappyEyesThenTheSettle() {
        val calm = bob()
        val d = bob()
        val r = t0 + 4_000
        d.ring(r)
        val stop = r + 4_200
        assertEquals(-6f, d.at(stop).liftY, 0.01f)
        d.ringDone(stop)
        // Stopped mid-hop: he comes down without a snap.
        d.assertNothingCuts(stop, 1_600, "the stop")
        var nod = 0f
        d.sweep(stop, 400) { t, p -> nod = maxOf(nod, p.headY - calm.at(t).headY) }
        assertTrue("a thank-you nod $nod", nod > 2f)
        assertEquals(1f - BobDirector.HAPPY, d.at(stop + 250).eyeLOpen, 0.02f)
        // Then the settle's small exhale.
        var exhale = 0f
        d.sweep(stop + 450, 400) { t, p -> exhale = maxOf(exhale, p.rootY - calm.at(t).rootY) }
        assertTrue("the exhale sinks him $exhale px", exhale > 1.5f)
        // Then rest: no hop, sway or step, open eyes.
        val after = d.at(stop + 1_600)
        val c = calm.at(stop + 1_600)
        assertEquals(0f, after.liftY, 0f)
        assertEquals(c.rootDeg, after.rootDeg, 0.01f)
        assertEquals(c.rootY, after.rootY, 0.1f)
        assertEquals(0f, after.footLY, 0f)
        assertEquals(c.armLDeg, after.armLDeg, 0.01f)
        assertEquals(c.eyeLOpen, after.eyeLOpen, 0.01f)
        // An hour at most, even if nobody stops it.
        val left = bob()
        left.ring(r)
        assertEquals(0f, left.at(r + 3_600_000L + 1_000).liftY, 0f)
        left.at(r + 3_600_000L + 2_000)
        assertFalse(left.busy)
    }

    @Test fun hisRingDanceStaysSmallAndNeverBackflips() {
        val calm = bob()
        val d = bob()
        val r = t0 + 4_000
        d.ring(r)
        d.sweep(r, 60_000, step = 20) { t, p ->
            val c = calm.at(t)
            assertEquals(0f, p.flipDeg, 0f)
            // His eyes stay on you while he dances: no darting (the spec's dance has none).
            if (t >= r + 100) assertEquals("t=${t - r} darts", 0f, p.eyeX, 0.001f)
            assertTrue("t=${t - r} lift ${p.liftY}", p.liftY >= -6.01f)
            assertTrue("t=${t - r} sway ${p.rootDeg - c.rootDeg}", abs(p.rootDeg - c.rootDeg) <= 5.01f)
            assertNeverUpscaled(p, "t=${t - r}")
        }
        d.assertNothingCuts(r - 100, 4_600, "a whole ten beats")
    }

    @Test fun withAnimationsOffHeDoesNotDanceButHisEyesAreHappyAndBright() {
        val calm = bob().also { it.reduced = true }
        val d = bob().also { it.reduced = true }
        val r = t0 + 4_000
        d.ring(r)
        d.sweep(r, 4_000) { t, p ->
            val c = calm.at(t)
            assertEquals(c.liftY, p.liftY, 0f)
            assertEquals(c.rootDeg, p.rootDeg, 0f)
            assertEquals(c.rootSy, p.rootSy, 0f)
            assertEquals(c.footLY, p.footLY, 0f)
            assertEquals(c.footRY, p.footRY, 0f)
            assertEquals(c.armRDeg, p.armRDeg, 0f)
            assertEquals(c.buttonDeg, p.buttonDeg, 0f)
            assertEquals(Part.ARM_R_DOWN, p.armR)
        }
        assertEquals(1f - BobDirector.HAPPY, d.at(r + 200).eyeLOpen, 0.01f)
        assertTrue(d.at(r + 1_600).glow > calm.at(r + 1_600).glow + 0.3f)
    }

    @Test fun whileItRingsATapIsNoGiggleAndLeavingReadyLetsTheDanceGo() {
        val d = bob()
        val dancing = bob()
        val r = t0 + 4_000
        d.ring(r)
        dancing.ring(r)
        // The tap is the ring's stop (the box ends it): no giggle on top of the dance.
        d.tap(r + 1_000)
        d.sweep(r + 1_000, 1_500) { t, p ->
            val q = dancing.at(t)
            assertEquals(-1f, p.heart, 0f)
            assertEquals(q.rootDeg, p.rootDeg, 0f)
            assertEquals(q.eyeLOpen, p.eyeLOpen, 0f)
        }
        // The dance is for Ready: another state lets it go over a body blend (through one without a perk, whose button
        // pluck is a flick by design).
        d.at(r + 2_992)
        d.setAct(Act.THINKING, r + 3_000)
        d.assertNothingCuts(r + 2_992, 600, "dance to thinking")
        assertEquals(0f, d.at(r + 3_400).liftY, 0f)
    }

    @Test fun theBackflipIsRare() {
        val d = bob()
        d.cheer(t0, celebrate = true)
        var turned = 0f
        d.sweep(t0, 1_300) { _, p -> turned = minOf(turned, p.flipDeg) }
        assertEquals(-360f, turned, 1f)
        // Five minutes later another success gets a hop, not a second flip; after ten, a flip again.
        d.cheer(t0 + 300_000, celebrate = true)
        var hop = 0f
        var flip = 0f
        d.sweep(t0 + 300_000, 1_300) { _, p -> hop = minOf(hop, p.liftY); flip = minOf(flip, p.flipDeg) }
        assertEquals(0f, flip, 0f)
        assertTrue("hop $hop", hop < -10f)
        d.cheer(t0 + 700_000, celebrate = true)
        turned = 0f
        d.sweep(t0 + 700_000, 1_300) { _, p -> turned = minOf(turned, p.flipDeg) }
        assertEquals(-360f, turned, 1f)
    }

    @Test fun idleMicrosPlayAtReadyAndNeverWhileSomethingIsToRead() {
        val free = bob(quiet = false)
        var buttonMoves = 0
        var lastButton = 0f
        free.sweep(t0, 300_000, step = 20) { _, p ->
            if (abs(p.buttonDeg - lastButton) > 3f) buttonMoves++
            lastButton = p.buttonDeg
        }
        val busy = bob(quiet = true)
        var maxEye = 0f
        busy.sweep(t0, 300_000, step = 20) { _, p -> maxEye = maxOf(maxEye, abs(p.eyeX)) }
        // Quiet: only the base life (darts stay within 8 px, the button only sways).
        assertTrue(maxEye <= 8.01f)
        assertTrue("the idle bag played", buttonMoves > 0)
    }

    @Test fun theSameSeedAndInputsGiveTheSameFrames() {
        val a = bob(quiet = false)
        val b = bob(quiet = false)
        a.sweep(t0, 120_000, step = 37) { t, p ->
            val q = b.at(t)
            assertEquals(p.rootSy, q.rootSy, 0f)
            assertEquals(p.eyeX, q.eyeX, 0f)
            assertEquals(p.headDeg, q.headDeg, 0f)
            assertEquals(p.eyeLOpen, q.eyeLOpen, 0f)
        }
    }

    @Test fun aFrameAllocatesNothing() {
        // java.lang.management is not on the Android unit tests' compile classpath: the HotSpot counter by reflection.
        val bean = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
        val counter = Class.forName("com.sun.management.ThreadMXBean").getMethod("getThreadAllocatedBytes", Long::class.javaPrimitiveType)
        val id = Thread.currentThread().id
        fun allocated(): Long = counter.invoke(bean, id) as Long
        val d = bob(Act.LISTENING, quiet = false)
        // His stage on a sheet: each frame its layer block asks where he stands, riding the sheet's live edge.
        val stage = BobState(SEED, pinned = null)
        stage.aim(1280, 800, Spot.SHEET, 800f, t0)
        stage.sheetTop = SheetTopAt { height -> height - 353f }
        // His stage in Bob OS, on the dock's raised line: idle at home beside the tiles, and at Ready forward to centre stage,
        // into an app's corner and home again. Each frame its loop steps the trip and his body and publishes his arms, and
        // its layer block asks where he stands.
        val shell = BobState(SEED, pinned = null)
        val raise = dockLift(docked = true, 1280, 800)
        val home = BobLayout.place(1280, 800, Spot.HOME, lift = raise)
        shell.aim(1280, 800, Spot.HOME, 800f, t0, raise)
        val still = BoxVisuals()
        val levels = { still }
        var lifted = 0f
        var walked = 0f
        // Warm up every path (states, gestures, micros), then count the bytes one minute of frames allocates.
        fun run(from: Long) {
            var t = from
            for (act in listOf(Act.LISTENING, Act.THINKING, Act.SPEAKING, Act.SORRY, Act.FOLLOW_UP, Act.READY, Act.ASLEEP)) {
                d.setAct(act, t)
                if (act == Act.READY) {
                    d.tap(t + 100)
                    d.selfie(t + 300)
                    d.selfieDone(t + 1_500)
                    d.cheer(t + 2_000, celebrate = false)
                    d.gift(t + 4_000)
                    d.ring(t + 6_000)
                    d.ringDone(t + 9_000)
                }
                for (i in 0 until 600) {
                    t += 16
                    if (act == Act.READY) {
                        touchAndTravel(d, i, t)
                        when (i) {
                            60 -> shell.aim(1280, 800, Spot.CENTRE, 800f, t, raise)
                            240 -> shell.aim(1280, 800, Spot.PEEK, 800f, t, raise)
                            420 -> shell.aim(1280, 800, Spot.HOME, 800f, t, raise)
                        }
                    }
                    if (act == Act.LISTENING && i == 100) d.heardFinal(t)
                    d.frame(t, t, 12, 0.4f + 0.3f * (i % 7) / 7f, 0.5f, 0, 0)
                    lifted += stage.top()
                    shell.advance(t, levels)
                    lifted += shell.top() + shell.travel.scale
                    walked = maxOf(walked, abs(shell.travel.left - home.left))
                }
            }
        }
        run(t0)
        run(t0 + 1_000_000)
        val before = allocated()
        run(t0 + 2_000_000)
        val bytes = allocated() - before
        // 4200 frames: a few hundred bytes of incidental JVM noise at most (216 measured: 144 before the shell's stage, and a
        // placement for each of its three aims), never per-frame objects: one small object a frame through any one move (a
        // ring's 3 s, a gift, a rub, a trip) would pass 2 KB, and one on every frame is 101 KB.
        assertTrue("$bytes bytes for 4200 frames", bytes < 2_048)
        assertTrue("the shell's Bob went to the far corner and back ($walked px)", walked > 600f)
        assertEquals("and stands at home again", home.left, shell.travel.left, 0.5f)
    }

    /**
     * At Ready's frame [i] (time [t]): a poke on his head, a drag from it, a rub across his belly, a trip with a wind-up,
     * its steps and a turn mid-way, the landing, and a point at a banner.
     */
    private fun touchAndTravel(d: BobDirector, i: Int, t: Long) {
        when (i) {
            20 -> d.touchDown(240f, 60f, t)
            26 -> d.touchUp(t)
            40 -> d.touchDown(240f, 80f, t)
            in 41..69 -> d.touchMove(240f + 6f * (i - 40), 80f, t)
            70 -> d.touchUp(t)
            100 -> d.touchDown(240f, 320f, t)
            in 101..159 -> d.touchMove(if (i / 5 % 2 == 0) 200f else 280f, 320f, t)
            160 -> d.touchUp(t)
            200 -> d.travel(t, -1f)
            230 -> d.turn(t, 1f, walking = true, k = 0f, vx = 0.5f, lift = 3f)
            in 207..260 -> d.moving(walking = true, k = (i - 207) / 53f, vx = -1.2f, lift = 4f)
            261 -> {
                d.moving(walking = false, k = 1f, vx = 0f, lift = 0f)
                d.arrive(t)
            }
            300 -> d.pointAt(1f, t)
        }
    }

    // ------------------------------------------------------------------------------------------------ the physical layer

    /** The frames from [from] for [ms] every [step], with [on] told each one's time first (an event, a finger). */
    private fun BobDirector.frames(from: Long, ms: Long, step: Long = 8, mic: (Long) -> Float = { 0f }, speak: (Long) -> Float = { 0f },
        on: BobDirector.(Long) -> Unit = {}): List<Pair<Long, Frame>> {
        val out = ArrayList<Pair<Long, Frame>>()
        var t = from
        while (t <= from + ms) {
            on(t)
            out += t to Frame(at(t, mic(t), speak(t)))
            t += step
        }
        return out
    }

    /** A finger near him: his eyes go first, then his head, then his body; it lifts and they come home in that order. */
    @Test fun aFingerNearHimLeadsWithTheEyesThenTheHeadThenTheBody() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        val down = t0 + 16
        // A finger on the screen to his right, at the height of his eyes (canvas px).
        val held = d.frames(down, 1_200) { t -> if (t == down) touchDown(620f, 124f, t) }
        val calm = ref.frames(down, 1_200)
        val head = held.zip(calm) { (t, f), (_, c) -> t to f.deg[2] - c.deg[2] }
        val lean = held.zip(calm) { (t, f), (_, c) -> t to f.deg[1] - c.deg[1] }
        val eyesAt = held.first { (_, f) -> f.gaze[0] >= 0.8f * Rig.GAZE_X }.first - down
        val headAt = head.first { it.second >= 0.5f * head.last().second }.first - down
        val leanAt = lean.first { it.second >= 0.5f * lean.last().second }.first - down
        assertTrue("eyes $eyesAt ms, head $headAt ms, body $leanAt ms", eyesAt < headAt && headAt < leanAt)
        assertTrue("eyes there by $eyesAt ms", eyesAt <= 200)
        // Where it ends: his eyes as far as the visor lets them, his head tilted a couple of degrees, his body about one.
        assertEquals(Rig.GAZE_X, held.last().second.gaze[0], 0.01f)
        assertTrue("head ${head.last().second}", head.last().second in 1.5f..3f)
        assertTrue("lean ${lean.last().second}", lean.last().second in 0.5f..1.2f)
        // It lifts: home on the springs, eyes first; nothing cuts on the way.
        val up = down + 1_200
        d.touchUp(up)
        d.assertNothingCuts(up, 1_400, "the finger lifting")
        val back = d.at(up + 1_600)
        val c = ref.at(up + 1_600)
        assertEquals(c.headDeg, back.headDeg, 0.02f)
        assertEquals(c.rootDeg, back.rootDeg, 0.02f)
        assertEquals(c.eyeX, back.eyeX, 0.02f)
    }

    /** A poke on top of his head: a jelly squish (shorter, then a little narrower), the head dipping, and back. */
    @Test fun aPokeOnHisHeadSquishesHimLikeJellyAndHeSpringsBack() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        val down = t0 + 16
        val poked = d.frames(down, 900) { t ->
            if (t == down) touchDown(240f, 60f, t)
            if (t == down + 96) touchUp(t)
        }
        val calm = ref.frames(down, 900)
        val sy = poked.zip(calm) { (t, f), (_, c) -> t to f.scale[1] / c.scale[1] }
        val sx = poked.zip(calm) { (t, f), (_, c) -> t to f.scale[0] / c.scale[0] }
        // The first frame after the poke is already the reaction; the deepest about 5 % within 100 ms.
        assertTrue("first frame ${sy[1].second}", sy[1].second < 0.99f)
        val deepest = sy.minBy { it.second }
        assertTrue("squash ${deepest.second} at ${deepest.first - down}", deepest.second in 0.93f..0.97f && deepest.first - down <= 100)
        assertTrue("the head dips", poked.zip(calm).maxOf { (f, c) -> f.second.px[4] - c.second.px[4] } > 1.5f)
        // The rebound: a little narrower (a stretch never makes him taller), then rest.
        assertTrue("rebound ${sx.minOf { it.second }}", sx.minOf { it.second } < 0.996f)
        assertTrue(poked.all { (_, f) -> f.scale[0] <= 1f && f.scale[1] <= 1f })
        assertEquals(1f, sy.last().second, 0.002f)
        assertEquals(1f, sx.last().second, 0.002f)
        bob().also { it.at(t0) }.assertNothingCutsAfter(t0, 900, "the poke") { t ->
            if (t == down) touchDown(240f, 60f, t)
            if (t == down + 96) touchUp(t)
        }
    }

    /** A poke on his side pushes him over, away from the finger, and he wobbles back like a weeble; his arms swing late. */
    @Test fun aPokeOnHisSideLeansHimAwayAndHeWobblesBack() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        val down = t0 + 16
        val poked = d.frames(down, 1_200) { t ->
            if (t == down) touchDown(390f, 300f, t)
            if (t == down + 96) touchUp(t)
        }
        val calm = ref.frames(down, 1_200)
        val lean = poked.zip(calm) { (t, f), (_, c) -> t to f.deg[1] - c.deg[1] }
        val away = lean.minBy { it.second }
        assertTrue("away ${away.second}", away.second < -1.5f)
        assertTrue("wobbles back past rest", lean.any { it.first > away.first && it.second > 0.3f })
        assertEquals(0f, lean.last().second, 0.05f)
        // His arms swing a beat after the body: the peak of their swing comes later.
        val arm = poked.zip(calm) { (t, f), (_, c) -> t to abs(f.armRDeg - c.armRDeg) }.maxBy { it.second }
        assertTrue("arm ${arm.second} at ${arm.first}", arm.second > 2f)
        // A poke at his left pushes him the other way.
        val other = bob()
        other.at(t0)
        val left = other.frames(down, 300) { t -> if (t == down) touchDown(90f, 300f, t) }
        assertTrue(left.zip(ref.frames(down, 300)).maxOf { (f, c) -> f.second.deg[1] - c.second.deg[1] } > 1.5f)
    }

    /** A drag that starts on him: he leans and slides with the finger (bounded), and wobbles back when it lets go. */
    @Test fun aDragLeansHimWithTheFingerAndHeWobblesBackWhenItLetsGo() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        val down = t0 + 16
        val release = down + 800
        val dragged = d.frames(down, 2_000) { t ->
            if (t == down) touchDown(240f, 80f, t)
            if (t in down + 8..release) touchMove(240f + 200f * ((t - down) / 300f).coerceAtMost(1f), 80f, t)
            if (t == release) touchUp(t)
        }
        val calm = ref.frames(down, 2_000)
        val lean = dragged.zip(calm) { (t, f), (_, c) -> t to f.deg[1] - c.deg[1] }
        val head = dragged.zip(calm) { (t, f), (_, c) -> t to f.deg[2] - c.deg[2] }
        val shift = dragged.map { (t, f) -> t to f.shift }
        // Held: leaning and sliding with the finger, bounded, the head tilting with it (and never past the seam's limit).
        val held = lean.first { it.first == release - 8 }.second
        assertTrue("held lean $held", held in 3f..6f)
        assertTrue("held slide ${shift.first { it.first == release - 8 }.second}", shift.first { it.first == release - 8 }.second in 4f..6.6f)
        assertTrue(head.first { it.first == release - 8 }.second > 1.5f)
        assertTrue(dragged.all { (_, f) -> abs(f.deg[2]) <= 4.01f + 1f })
        // Let go: back through rest and a little past it (a wobble, with the speed it had), then still.
        assertTrue("wobbles past rest", lean.any { it.first > release && it.second < -0.3f })
        assertEquals(0f, lean.last().second, 0.05f)
        assertEquals(0f, shift.last().second, 0.05f)
        // The head's wobble comes after the body's: overlap.
        val leanLow = lean.filter { it.first > release }.minBy { it.second }.first
        val headLow = head.filter { it.first > release }.minBy { it.second }.first
        assertTrue("head after body: $headLow vs $leanLow", headLow > leanLow)
        bob().also { it.at(t0) }.assertNothingCutsAfter(t0, 2_000, "a drag and its release") { t ->
            if (t == down) touchDown(240f, 80f, t)
            if (t in down + 1..release) touchMove(240f + 200f * ((t - down) / 300f).coerceAtMost(1f), 80f, t)
            if (t == release) touchUp(t)
        }
    }

    /** A tap on Bob means "talk" (D20): quick taps in a row are each a giggle, never a tickle (that is a rub). */
    @Test fun quickTapsAreGigglesNeverATickle() {
        val ref = bob(Act.SPEAKING)
        val quick = bob(Act.SPEAKING)
        val slow = bob(Act.SPEAKING)
        val r = t0 + 4_000
        for (d in listOf(ref, quick, slow)) d.at(r - 16)
        quick.tap(r)
        quick.tap(r + 300)
        quick.tap(r + 600)
        slow.tap(r)
        slow.tap(r + 700)
        slow.tap(r + 1_400)
        val quickly = quick.frames(r + 600, 1_200).zip(ref.frames(r + 600, 1_200))
        val slowly = slow.frames(r + 1_400, 1_200).zip(ref.frames(r + 1_400, 1_200))
        val a = quickly.maxOf { (f, c) -> abs(f.second.deg[1] - c.second.deg[1]) }
        val b = slowly.maxOf { (f, c) -> abs(f.second.deg[1] - c.second.deg[1]) }
        assertEquals("the last of quick taps ($a degrees) squirms as one giggle does ($b)", b, a, 0.65f)
        val again = bob(Act.SPEAKING)
        again.at(r - 16)
        again.assertNothingCutsAfter(r - 8, 2_400, "three quick taps") { t -> if (t == r || t == r + 300 || t == r + 600) tap(t) }
    }

    /**
     * A rub on him (back and forth across his belly, strokes of 80 px every 160 ms) tickles him: a squirm bigger than a
     * giggle with happy eyes (^ ^) and the heart, as long as the rub goes on; it fades once it stops, and nothing cuts.
     */
    @Test fun aRubOnHimTicklesHim() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        val down = t0 + 16
        val until = down + 800
        val rubbed = d.frames(down, 2_400) { t -> rub(t, down, until) }
        val calm = ref.frames(down, 2_400)
        val squirm = rubbed.zip(calm).maxOf { (f, c) -> abs(f.second.deg[1] - c.second.deg[1]) }
        assertTrue("squirm $squirm", squirm > 4f)
        val mid = rubbed.first { it.first == down + 600 }.second
        assertEquals(1f - BobDirector.HAPPY, mid.scale[3], 0.02f)
        assertTrue(mid.heart > 0f)
        // Gone a little after the rub: the eyes open and the body still.
        val end = rubbed.last().second
        assertEquals(1f, end.scale[3], 0.02f)
        assertEquals(calm.last().second.deg[1], end.deg[1], 0.05f)
        bob().also { it.at(t0) }.assertNothingCutsAfter(t0, 2_400, "a rub") { t -> rub(t, down, until) }
    }

    /** A finger rubbing across his belly from [down] until [until]: down, strokes of 80 px every 160 ms, up. */
    private fun BobDirector.rub(t: Long, down: Long, until: Long) {
        if (t == down) touchDown(240f, 320f, t)
        if (t > down && t <= until) {
            val phase = ((t - down) % 320L) / 320f
            touchMove(240f + 40f * (if (phase < 0.5f) 4f * phase - 1f else 3f - 4f * phase), 320f, t)
        }
        if (t == until) touchUp(t)
    }

    /** While he listens, his lean follows the voice on a spring: a level coming 30 times a second never makes him step. */
    @Test fun listeningHisLeanFollowsTheVoiceWithoutSteps() {
        val d = bob(Act.LISTENING)
        // A staircase rising from 0 to 0.8 over 600 ms in 33 ms steps, held.
        val level = { t: Long -> 0.8f * (((t - t0) / 33L) * 33L).coerceAtMost(600L) / 600f }
        val frames = d.frames(t0, 1_600, step = 16, mic = level)
        for ((a, b) in frames.zipWithNext()) {
            assertTrue("head steps ${b.second.deg[2] - a.second.deg[2]} at ${b.first - t0}", abs(b.second.deg[2] - a.second.deg[2]) < 0.1f)
            // The body's lean spans 1.5 degrees (row 7.1): under 0.1 a 16 ms frame is a glide, not a step.
            assertTrue("lean steps ${b.second.deg[1] - a.second.deg[1]} at ${b.first - t0}", abs(b.second.deg[1] - a.second.deg[1]) < 0.1f)
        }
        // And it gets there: leaning in as far as the voice says.
        assertEquals(-2.5f - 1.5f * 0.8f, d.at(t0 + 2_500, mic = 0.8f).headDeg, 0.9f)
        // His top button perks up with the voice he hears (his ear), and the halo swells with it.
        val quiet = bob(Act.LISTENING)
        assertTrue(d.at(t0 + 2_600, mic = 0.8f).buttonY < quiet.at(t0 + 2_600).buttonY - 1f)
    }

    /**
     * Portal 2026-12-01 (row 7.1): a voice moved him no more than his own breath did. Now a speaking-level voice (a
     * syllable-paced 0.15..0.45, as the box hears one across the room) lifts his top button at least twice as far as his
     * breath and sway move it in a silent listen, on a spring (no jitter), and his breath and sway hush while he hears it.
     */
    @Test fun listeningAVoiceMovesHimClearlyMoreThanHisIdleSway() {
        /** The top button's height on the rig (art px, below 0 up): the body's lift, its breath about the feet, the perk. */
        fun button(f: Frame): Float = f.px[1] + (1f - f.scale[1]) * (Rig.ROOT_PIVOT_Y - Part.BUTTON.y) + f.px[5]
        val voice = { t: Long -> 0.3f + 0.15f * sin(2 * PI * (t - t0) / 250.0).toFloat() }
        val quiet = bob(Act.LISTENING).frames(t0, 8_000, step = 16).drop(60).map { button(it.second) }
        val heard = bob(Act.LISTENING).frames(t0, 8_000, step = 16, mic = voice).drop(60).map { button(it.second) }
        val idleSway = (quiet.max() - quiet.min()) / 2f
        val lift = quiet.average() - heard.average()
        assertTrue("idle sway $idleSway px", idleSway > 1f)
        assertTrue("a voice lifts him $lift px, his idle sway is $idleSway px", lift >= 2f * idleSway)
        // A lean, not a jitter: the syllables ripple him less than his breath does, and no frame steps.
        val ripple = (heard.max() - heard.min()) / 2f
        assertTrue("ripple $ripple px vs idle sway $idleSway px", ripple < idleSway)
        for ((a, b) in heard.zipWithNext()) assertTrue("step ${b - a} px", abs(b - a) < 0.5f)
    }

    /** He follows the speaker: a small nod at each pause of 350 ms after at least 600 ms of speech, one every 2.5 s at most. */
    @Test fun aPauseInTheSpeakersVoiceGetsASmallNod() {
        /** When each nod's dip passes 1 px, ms from the start, the voice at 0.6 inside [speech] and silent outside. */
        fun nods(speech: List<LongRange>, ms: Long): List<Long> {
            val d = bob(Act.LISTENING)
            val out = ArrayList<Long>()
            var nodding = false
            var t = t0
            while (t <= t0 + ms) {
                val m = if (speech.any { (t - t0) in it }) 0.6f else 0f
                // His face only dips (headY) when he nods while he listens.
                val dip = d.at(t, mic = m).headY
                // A nod counts once its dip passes 1 px, and is over once the dip is back under 0.3 px.
                if (!nodding && dip > 1f) {
                    out += t - t0
                    nodding = true
                } else if (nodding && dip < 0.3f) nodding = false
                t += 8
            }
            return out
        }
        // 800 ms of speech, then quiet: a small nod once the pause has lasted 350 ms (the dip passes 1 px ~140 ms in).
        val one = nods(listOf(0L..800L), 3_000)
        assertEquals(1, one.size)
        assertTrue("nod at ${one[0]}", one[0] in 1_150L..1_400L)
        // Too short to be a sentence: no nod.
        assertEquals(emptyList<Long>(), nods(listOf(0L..400L), 3_000))
        // Two pauses 1 s apart (each after enough speech): one nod, never two within 2.5 s.
        val close = nods(listOf(0L..700L, 1_100L..1_800L), 4_000)
        assertEquals("$close", 1, close.size)
        // Two pauses 3 s apart: a nod at each, each 350 ms into its pause.
        val apart = nods(listOf(0L..700L, 3_000L..3_700L), 5_000)
        assertEquals("$apart", 2, apart.size)
        assertTrue("$apart", apart[1] in 4_050L..4_300L)
    }

    /**
     * A sound nobody said to him moves nothing (D23: never "always listening"): outside a turn the box's mic level is 0
     * anyway, and a loud level at Ready (a clap) leaves him exactly as his twin who heard nothing.
     */
    @Test fun aLoudSoundNobodySaidToHimMovesNothing() {
        val clap = { t: Long -> if (t - t0 in 2_000L..2_250L) 0.9f else 0f }
        val heard = bob().frames(t0, 3_000, step = 16, mic = clap)
        val calm = bob().frames(t0, 3_000, step = 16)
        for ((f, c) in heard.zip(calm)) {
            val at = "at ${f.first - t0} ms"
            for (i in f.second.px.indices) assertEquals("$at px $i", c.second.px[i], f.second.px[i], 0f)
            for (i in f.second.scale.indices) assertEquals("$at scale $i", c.second.scale[i], f.second.scale[i], 0f)
            for (i in f.second.deg.indices) assertEquals("$at deg $i", c.second.deg[i], f.second.deg[i], 0f)
            assertEquals("$at arm L", c.second.armLDeg, f.second.armLDeg, 0f)
        }
    }

    /** While he talks his arms lift out with his voice, a beat late, and his button pops with his bounce. */
    @Test fun whileHeTalksHisArmsAndButtonFollowHisBounce() {
        val d = bob(Act.SPEAKING)
        val ref = bob(Act.SPEAKING)
        // A pause of 400 ms, then a syllable every 300 ms (150 ms loud, 150 ms soft).
        val voice = { t: Long ->
            val u = t - t0 - 400
            when {
                u < 0 -> 0f
                (u / 150L) % 2L == 0L -> 0.9f
                else -> 0.1f
            }
        }
        val talking = d.frames(t0, 1_600, step = 8, speak = voice).zip(ref.frames(t0, 1_600, step = 8))
        val out = talking.maxOf { (f, c) -> f.second.armLDeg - c.second.armLDeg }
        val pop = talking.maxOf { (f, c) -> abs(f.second.px[5] - c.second.px[5]) }
        assertTrue("arms out $out", out > 2f)
        assertTrue("button pop $pop", pop > 0.5f)
        // The first syllable (from 400 ms): his bounce peaks with his voice and his arms' lift after it (follow-through,
        // not lockstep).
        val first = talking.filter { (f, _) -> f.first - t0 in 400L..700L }
        val bounceAt = first.minBy { (f, c) -> f.second.px[1] - c.second.px[1] }.first.first - t0
        val armAt = first.maxBy { (f, c) -> f.second.armLDeg - c.second.armLDeg }.first.first - t0
        assertTrue("arm $armAt ms after the bounce $bounceAt ms", armAt > bounceAt)
        // With the system's animations off, none of it.
        val still = bob(Act.SPEAKING).also { it.reduced = true }
        val stillRef = bob(Act.SPEAKING).also { it.reduced = true }
        for ((f, c) in still.frames(t0, 600, speak = voice).zip(stillRef.frames(t0, 600))) {
            assertEquals(c.second.armLDeg, f.second.armLDeg, 0f)
            assertEquals(c.second.px[5], f.second.px[5], 0f)
        }
    }

    /**
     * Interruptions never jump (inertia): a tap cutting an idle look short, a tap mid-giggle, a turn ending while his voice
     * still bounces him, a feeling ending mid-way. Once it has died out the performance shows exactly as authored.
     */
    @Test fun anInterruptionNeverJumpsAndLeavesNoTrace() {
        // An idle look: find one, and tap in the middle of it.
        val free = bob(quiet = false)
        var look = -1L
        free.sweep(t0, 120_000, step = 20) { t, p -> if (look < 0 && abs(p.eyeX) > 6f && abs(p.headDeg) > 1f) look = t }
        assertTrue("an idle look played", look > 0)
        val d = bob(quiet = false)
        d.sweep(t0, look - t0 - 20, step = 20) { _, _ -> }
        d.assertNothingCutsAfter(look - 20, 1_500, "a tap in the middle of an idle look") { t -> if (t == look) tap(t) }
        // Taps mid-giggle restart it from where he is.
        val g = bob(Act.SPEAKING)
        g.at(t0 + 3_992)
        g.assertNothingCutsAfter(t0 + 3_992, 2_000, "taps mid-giggle") { t -> if (t == t0 + 4_000 || t == t0 + 4_520) tap(t) }
        // His answer ends while his voice still bounces him: no drop.
        val s = bob(Act.SPEAKING)
        var t = t0
        while (t < t0 + 1_000) { s.at(t, speak = 0.8f); t += 8 }
        s.assertNothingCutsAfter(t, 800, "the turn ending mid-bounce", speak = { 0f }) { u -> if (u == t + 8) setAct(Act.READY, u) }
        // Afterwards: exactly the authored performance (a twin that had the same events and never an offset).
        val twin = bob(Act.SPEAKING)
        twin.setAct(Act.READY, t + 8)
        val a = s.at(t + 4_000)
        val b = twin.at(t + 4_000)
        assertEquals(b.rootY, a.rootY, 1e-5f)
        assertEquals(b.headY, a.headY, 1e-5f)
        assertEquals(b.bellyS, a.bellyS, 1e-5f)
        assertEquals(b.rootDeg, a.rootDeg, 1e-5f)
    }

    /**
     * Secondary motion is kicked from rest: his button's wobble after a giggle, a perk (the wake word), an ear prick (a
     * wake candidate) and an idle wobble swings out from where the button stands, never snapping to its first swing.
     */
    @Test fun hisButtonsWobblesAreKickedFromRest() {
        bob(Act.SPEAKING).also { it.at(t0) }.assertNothingCutsAfter(t0, 1_200, "a giggle") { t -> if (t == t0 + 8) tap(t) }
        bob().also { it.at(t0) }.assertNothingCutsAfter(t0, 900, "a tap's perk") { t -> if (t == t0 + 8) tap(t) }
        bob().also { it.at(t0) }.assertNothingCutsAfter(t0, 900, "a perk") { t -> if (t == t0 + 8) setAct(Act.LISTENING, t) }
        bob().also { it.at(t0) }.assertNothingCutsAfter(t0, 800, "an ear prick") { t -> if (t == t0 + 8) at(t, candidate = t) }
        // An idle wobble, found in his seeded idle life (the director asks the same scheduler with the same stretch).
        val since = t0 - 60_000
        val idle = IdleScheduler(SEED)
        var t = t0 + 4_000
        var wobble: Micro? = null
        while (wobble == null && t < t0 + 3_600_000) {
            idle.at(since, t, 12)?.let { if (it.body == BodyMicro.WOBBLE) wobble = it }
            t += 100
        }
        val w = wobble ?: throw AssertionError("no idle wobble in an hour")
        assertTrue("the wobble is big enough to see", w.amp > 0.5f)
        bob(quiet = false).assertNothingCutsAfter(w.start - 50, w.ms + 100L, "an idle wobble")
    }

    /**
     * Only events change him, each through an interruption (no jump): outside the director his state is read-only, but for
     * quiet, reduced and card, whose own setters interrupt (or calm him), personality, which only retunes the springs
     * (row 16), prop, which fades its slot (never a jump), and pushToTalk, which only lights his button (no part moves).
     */
    @Test fun nothingOutsideTheDirectorWritesItsState() {
        val setters = BobDirector::class.java.declaredMethods
            .filter { it.name.startsWith("set") && it.parameterCount == 1 && !java.lang.reflect.Modifier.isPrivate(it.modifiers) && !it.isSynthetic }
            .map { it.name.substringBefore('$') }
            .sorted()
        assertEquals(listOf("setCard", "setPersonality", "setProp", "setPushToTalk", "setQuiet", "setReduced"), setters)
    }

    /** [kicked] starts where the part stands and its first swing is 1 (so "6 * kicked" swings 6 degrees); [damped] starts at 1. */
    @Test fun aKickedWobbleStartsAtRestAndFirstSwingsToOne() {
        assertEquals(0f, kicked(-0.1f, 0.25f, 250f), 0f)
        assertEquals(0f, kicked(0f, 0.25f, 250f), 0f)
        var peak = 0f
        var peakAt = 0f
        var s = 0f
        while (s < 1f) {
            val k = kicked(s, 0.25f, 250f)
            if (k > peak) { peak = k; peakAt = s }
            s += 0.0005f
        }
        assertEquals(1f, peak, 1e-3f)
        // A quarter period or so after the kick (the giggle's button: about 86 ms), and dying out within the second.
        assertEquals(0.086f, peakAt, 0.005f)
        assertTrue(abs(kicked(1f, 0.25f, 250f)) < 0.05f)
        assertEquals(1f, damped(0f, 0.25f, 250f), 0f)
    }

    /**
     * Row 32.1: the server's final transcript reaches him as BoxVisuals.heardAt, held on every frame after; he looks up
     * once, exactly as heardFinal at that moment, and never again for the same sentence.
     */
    @Test fun aFinalTranscriptMakesBobLookUpOnce() {
        val ref = bob(Act.LISTENING)
        val d = bob(Act.LISTENING)
        ref.at(t0)
        d.at(t0)
        ref.heardFinal(t0 + 8)
        val heard = t0 + 8
        var t = t0 + 8
        while (t <= t0 + 3_000) {
            val want = ref.at(t)
            val got = d.at(t, heard = heard)
            assertEquals("eyes at ${t - t0}", want.eyeY, got.eyeY, 0.001f)
            assertEquals("glow at ${t - t0}", want.glow, got.glow, 0.001f)
            t += 8
        }
        // None (0) and an old one never look up.
        val none = bob(Act.LISTENING).also { it.at(t0) }
        val plain = bob(Act.LISTENING).also { it.at(t0) }
        assertEquals(plain.at(t0 + 150).eyeY, none.at(t0 + 150, heard = 0).eyeY, 0f)
        val late = bob(Act.LISTENING).also { it.at(t0) }
        assertEquals(plain.at(t0 + 5_000).eyeY, late.at(t0 + 5_000, heard = t0 + 8).eyeY, 0f)
    }

    /** Heard: the final sentence lands and he looks up quickly with brighter eyes, then home. */
    @Test fun heardFinalIsAQuickLookUpWithBrighterEyes() {
        val ref = bob(Act.LISTENING)
        val d = bob(Act.LISTENING)
        ref.at(t0)
        d.at(t0)
        d.heardFinal(t0 + 8)
        val up = d.at(t0 + 150)
        val c = ref.at(t0 + 150)
        assertTrue("eyes up ${up.eyeY} vs ${c.eyeY}", up.eyeY < c.eyeY - 2.5f)
        assertTrue("brighter ${up.glow} vs ${c.glow}", up.glow > c.glow + 0.3f)
        assertTrue(d.at(t0 + 300).headY < ref.at(t0 + 300).headY - 0.5f)
        assertEquals(ref.at(t0 + 1_000).eyeY, d.at(t0 + 1_000).eyeY, 0.01f)
        bob(Act.LISTENING).also { it.at(t0) }.assertNothingCutsAfter(t0, 1_100, "heard") { t -> if (t == t0 + 8) heardFinal(t) }
        // With the system's animations off: the eyes and their light only.
        val still = bob(Act.LISTENING).also { it.reduced = true }
        val stillRef = bob(Act.LISTENING).also { it.reduced = true }
        still.at(t0)
        still.heardFinal(t0 + 8)
        assertTrue(still.at(t0 + 150).eyeY < stillRef.at(t0 + 150).eyeY - 2.5f)
        assertEquals(stillRef.at(t0 + 300).headY, still.at(t0 + 300).headY, 0f)
    }

    /**
     * E-34-c: Meet Bob's moves. The greeting is his wave — the wave cut up, swaying both ways, his rest arms back by its
     * end — and each of the other cards points at what it asks for (Home and the left/top edges are all to his left).
     */
    @Test fun meetBobWavesAtTheGreetingAndPointsAtEachCardsTarget() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        d.tourMove(0, t0 + 8)
        var hi = 0f
        var lo = 0f
        d.sweep(t0 + 300, 1_100) { t, p ->
            assertEquals(Part.ARM_R_WAVE, p.armR)
            val w = p.armRDeg - ref.at(t).armRDeg
            hi = maxOf(hi, w)
            lo = minOf(lo, w)
        }
        assertTrue("the wave sways both ways: $lo..$hi", hi > 1.5f && lo < -1.5f)
        val end = t0 + BobDirector.TOUR_WAVE_MS + 800
        assertEquals("his rest arms are back", ref.at(end).armR, d.at(end).armR)
        // A quick Next before the wave ends cuts it at that moment, so the point is not made by a still-waving arm.
        val quick = bob()
        val calmQuick = bob()
        quick.at(t0)
        calmQuick.at(t0)
        quick.tourMove(0, t0 + 8)
        quick.tourMove(1, t0 + 300)
        val pointing = quick.at(t0 + 900)
        assertEquals("the wave is down at the point", Part.ARM_R_DOWN, pointing.armR)
        assertTrue("and the left arm makes it", pointing.armLDeg - calmQuick.at(t0 + 900).armLDeg > 25f)
        // The other cards point: eyes first, the head after, and the left arm toward the left where Home and both edges are.
        for (card in listOf(1, 2)) {
            val point = bob()
            val calm = bob()
            point.at(t0)
            calm.at(t0)
            point.tourMove(card, t0 + 8)
            val p = point.at(t0 + 500)
            val c = calm.at(t0 + 500)
            assertTrue("card $card: eyes left ${p.eyeX}", p.eyeX < -5f && p.eyeY < -2f)
            assertTrue("card $card: the left arm out ${p.armLDeg - c.armLDeg}", p.armLDeg - c.armLDeg > 25f)
            assertTrue("card $card: his head toward it", p.headDeg - c.headDeg < -0.8f)
            point.assertNothingCutsAfter(t0, 2_200, "Meet Bob's point for card $card") { t -> if (t == t0 + 8) tourMove(card, t) }
        }
    }

    /** A banner arrives up to one side: a glance up at it and a small point with the arm on that side, then back. */
    @Test fun pointAtGlancesAndPointsTowardABanner() {
        for (side in listOf(1f, -1f)) {
            val ref = bob()
            val d = bob()
            ref.at(t0)
            d.at(t0)
            d.pointAt(side, t0 + 8)
            val p = d.at(t0 + 500)
            val c = ref.at(t0 + 500)
            assertTrue("eyes to the side $side: ${p.eyeX}", p.eyeX * side > 5f && p.eyeY < -2f)
            if (side > 0) assertTrue("right arm out ${p.armRDeg - c.armRDeg}", p.armRDeg - c.armRDeg < -25f)
            else assertTrue("left arm out ${p.armLDeg - c.armLDeg}", p.armLDeg - c.armLDeg > 25f)
            assertTrue("head toward it", (p.headDeg - c.headDeg) * side > 0.8f)
            val after = d.at(t0 + BobDirector.POINT_MS + 100)
            val c2 = ref.at(t0 + BobDirector.POINT_MS + 100)
            assertEquals(c2.armRDeg, after.armRDeg, 0.3f)
            assertEquals(c2.armLDeg, after.armLDeg, 0.3f)
            assertEquals(c2.eyeX, after.eyeX, 0.01f)
            val again = bob()
            again.at(t0)
            again.assertNothingCutsAfter(t0, 2_200, "a point $side") { t -> if (t == t0 + 8) pointAt(side, t) }
        }
        // A hand at his ear (listening) stays there: only his eyes go.
        val ear = bob(Act.LISTENING)
        val earRef = bob(Act.LISTENING)
        ear.at(t0)
        ear.pointAt(-1f, t0 + 8)
        assertEquals(earRef.at(t0 + 500).armLDeg, ear.at(t0 + 500).armLDeg, 1.6f)
        assertTrue(ear.at(t0 + 500).eyeX < -5f)
    }

    /**
     * E-3.3-c: a walk-up's light makes Bob glance up (the card's glance: his eyes go, and his head after them), once, and
     * he settles; the same move again is new only when the box asks again. Nothing cuts.
     */
    @Test fun aWalkUpGlancesUpOnce() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        d.glance(t0 + 8)
        val p = d.at(t0 + 400)
        val c = ref.at(t0 + 400)
        assertTrue("eyes to the side ${p.eyeX} vs ${c.eyeX}", p.eyeX > 5f)
        assertTrue("head after them ${p.headDeg} vs ${c.headDeg}", p.headDeg - c.headDeg > 0.5f)
        assertEquals("settled", ref.at(t0 + 2_000).eyeX, d.at(t0 + 2_000).eyeX, 0.01f)
        bob().also { it.at(t0) }.assertNothingCutsAfter(t0, 1_200, "a walk-up") { t -> if (t == t0 + 8) glance(t) }
    }

    /** A trip between spots: the wind-up (a crouch, a lean back), then leaning into it, two steps, the settle on arrival. */
    @Test fun aTripWindsUpThenStepsAndLeansIntoItThenSettles() {
        val ref = bob()
        val d = bob()
        ref.at(t0)
        d.at(t0)
        val go = t0 + 8
        d.travel(go, -1f)
        // The wind-up: about 3 % down and a lean back, away from where he is going (right, for a trip left).
        val wound = d.at(go + Travel.WIND_UP_MS - 8)
        val c = ref.at(go + Travel.WIND_UP_MS - 8)
        assertEquals(0.97f, wound.rootSy / c.rootSy, 0.006f)
        assertTrue("leans back ${wound.rootDeg - c.rootDeg}", wound.rootDeg - c.rootDeg > 1f)
        assertTrue("eyes ahead ${wound.eyeX - c.eyeX}", wound.eyeX < c.eyeX - 3f)
        // Under way (the stage tells him each frame): leaning into the trip, the leading (left) foot first.
        var leftAt = -1L
        var rightAt = -1L
        var lean = 0f
        var t = go + Travel.WIND_UP_MS
        while (t < go + 600) {
            val k = ((t - go - Travel.WIND_UP_MS) / 400f).coerceIn(0f, 1f)
            d.moving(walking = true, k = k, vx = -1.4f * sin(PI * k).toFloat(), lift = 0f)
            val p = d.at(t)
            val q = ref.at(t)
            lean = minOf(lean, p.rootDeg - q.rootDeg)
            if (leftAt < 0 && p.footLY < -3f) leftAt = t
            if (rightAt < 0 && p.footRY < -3f) rightAt = t
            t += 8
        }
        assertTrue("leans into the trip $lean", lean < -1.2f)
        assertTrue("left foot $leftAt then right $rightAt", leftAt in 1 until rightAt)
        d.moving(walking = false, k = 1f, vx = 0f, lift = 0f)
        d.arrive(t)
        var sink = 0f
        d.sweep(t, 600) { u, p -> sink = maxOf(sink, p.rootY - ref.at(u).rootY) }
        assertTrue("the settle as he lands $sink", sink > 1.5f)
    }

    /** With the system's animations off a finger moves only his eyes: no poke, lean, drag or squish. */
    @Test fun withAnimationsOffAFingerMovesOnlyHisEyes() {
        val ref = bob().also { it.reduced = true }
        val d = bob().also { it.reduced = true }
        ref.at(t0)
        d.at(t0)
        val down = t0 + 16
        val touched = d.frames(down, 1_000) { t ->
            if (t == down) touchDown(240f, 80f, t)
            if (t > down && t < down + 600) touchMove(240f + (t - down) * 0.3f, 80f, t)
            if (t == down + 600) touchUp(t)
        }
        for ((f, c) in touched.zip(ref.frames(down, 1_000))) {
            assertEquals(c.second.deg[1], f.second.deg[1], 0f)
            assertEquals(c.second.deg[2], f.second.deg[2], 0f)
            assertEquals(c.second.scale[1], f.second.scale[1], 0f)
            assertEquals(0f, f.second.shift, 0f)
        }
        assertTrue("the eyes follow it", touched.any { abs(it.second.gaze[0]) > 6f })
    }

    @Test fun awakeEachBreathIsALittleDifferentAndNeverAboveHisPixels() {
        val d = bob()
        // The breath alone: no idle micro (a stretch, a yawn) masks a low.
        d.quiet = true
        val lows = ArrayList<Long>()
        val depths = ArrayList<Float>()
        var last = Float.NaN
        var falling = false
        d.sweep(t0, 60_000, step = 10) { t, p ->
            assertTrue(p.rootSy <= 1f)
            // A low is where a fall turns into a rise (the first frame has nothing before it to compare).
            if (!last.isNaN()) {
                if (falling && p.rootSy > last) { lows += t - 10; depths += 1f - last }
                // A flat step at the bottom (two equal floats) is still the fall, not its end.
                falling = p.rootSy < last || (falling && p.rootSy == last)
            }
            last = p.rootSy
        }
        val gaps = lows.zipWithNext { a, b -> b - a }
        // About one every 4 s, each within 8 % (pairs of breaths share 8 s), and not all the same.
        assertTrue(gaps.toString(), gaps.all { it in 3_500L..4_550L })
        assertTrue("lengths vary: ${gaps.toSet()}", gaps.toSet().size > 5)
        assertTrue("depths vary: ${depths.min()}..${depths.max()}", depths.max() - depths.min() > 0.0008f)
        assertTrue(depths.all { it in 0.0173f..0.0227f })
    }

    /**
     * One frame of the whole director (performance, inertia, touch, voice, a trip) costs far under the frame budget, at
     * 60 Hz's real frame times (16 and 17 ms by turns, so a spring's cached transition misses every other frame).
     */
    @Test fun aFrameOfTheWholeDirectorIsCheap() {
        val d = bob(Act.READY, quiet = false)
        fun run(from: Long, n: Int): Long {
            var t = from
            val start = System.nanoTime()
            for (i in 0 until n) {
                t += if (i % 2 == 0) 16 else 17
                when (i % 2_000) {
                    0 -> d.touchDown(300f, 200f, t)
                    300 -> d.touchUp(t)
                    500 -> d.tap(t)
                    900 -> d.travel(t, 1f)
                    1_400 -> d.setAct(Act.LISTENING, t)
                    1_700 -> d.setAct(Act.READY, t)
                }
                if (i % 2_000 in 1..299) d.touchMove(300f + (i % 300), 200f, t)
                d.moving(walking = i % 2_000 in 910..1_300, k = (i % 2_000 - 910) / 390f, vx = 1f, lift = 2f)
                d.frame(t, t, 12, 0.3f + 0.3f * ((i / 3) % 2), 0f, 0, 0)
            }
            return System.nanoTime() - start
        }
        run(t0, 20_000)
        val ns = run(t0 + 1_000_000, 40_000) / 40_000.0
        println("BobDirector frame: %.2f us".format(ns / 1_000.0))
        assertTrue("$ns ns a frame", ns < 300_000.0)
    }

    /**
     * [assertNothingCuts] with his voice's level and the drag's slide, for the body and the gaze: the lids may move at once
     * (a giggle's squint and a blink are crisp by design: the face's fast channels stay direct).
     */
    private fun BobDirector.assertNothingCutsAfter(from: Long, ms: Long, what: String, speak: (Long) -> Float = { 0f },
        on: BobDirector.(Long) -> Unit = {}) {
        var last: Frame? = null
        var t = from
        while (t <= from + ms) {
            on(t)
            val now = Frame(at(t, speak = speak(t)))
            val prev = last
            if (prev != null) {
                val at = "$what at ${t - from} ms"
                for (i in now.px.indices) assertEquals("$at px $i", prev.px[i], now.px[i], 1f)
                for (i in now.gaze.indices) assertEquals("$at gaze $i", prev.gaze[i], now.gaze[i], 1f)
                for (i in now.deg.indices) assertEquals("$at deg $i", prev.deg[i], now.deg[i], 1f)
                for (i in now.scale.indices) if (i != 3 && i != 4) assertEquals("$at scale $i", prev.scale[i], now.scale[i], 0.03f)
                if (prev.armL == now.armL) assertEquals("$at arm L", prev.armLDeg, now.armLDeg, 1f)
                if (prev.armR == now.armR) assertEquals("$at arm R", prev.armRDeg, now.armRDeg, 1f)
                assertEquals("$at shift", prev.shift, now.shift, 1f)
            }
            last = now
            t++
        }
    }

    private companion object {
        const val SEED = 0x0B0B
    }
}
