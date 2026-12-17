package `fun`.openbob.box.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.Snapshot
import app.cash.paparazzi.SnapshotHandler
import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.FollowUp
import `fun`.openbob.box.Live
import `fun`.openbob.box.Pose
import `fun`.openbob.box.Ring
import `fun`.openbob.box.SceneCard
import `fun`.openbob.box.Screen
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.UpdatePrompt
import `fun`.openbob.box.audio.RingTone
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Personality
import com.android.resources.Density
import com.android.resources.Keyboard
import com.android.resources.KeyboardState
import com.android.resources.Navigation
import com.android.resources.ScreenOrientation
import com.android.resources.ScreenRatio
import com.android.resources.ScreenSize
import com.android.resources.TouchScreen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.lang.reflect.Proxy

/**
 * Every Bob box state rendered on the JVM (layoutlib) at the Portal Go's 1280 x 800 / 160 dpi, for self-QA without a
 * device, and strips of his moves (blink, breathe, talk, lean-in, settle, sleep, gift, ring dance and its stop, shrug,
 * selfie pose): full-size PNGs in
 * app/build/bob-screens; `./gradlew bobScreens` adds the contact sheet and the strips and copies them out. Bob's clock is
 * pinned per render ([PinnedTime]): the renders do not run Compose's frame clock. Sample data only: no real names,
 * codes or networks.
 */
class BoxScreenShots {
    @get:Rule
    val paparazzi = Paparazzi(deviceConfig = PORTAL_GO, theme = "android:Theme.Material.NoActionBar.Fullscreen", snapshotHandler = Shots,
        useDeviceResolution = true)

    private val now = CLOCK_AT
    private val home = Live(wakePhrase = "Hey Bob", batteryPct = 82)
    private val ready = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)
    private val pasta = TimerChip("t1", "timer", "Pasta", now + 462_000)
    private val tea = TimerChip("t2", "timer", "Tea", now + 95_000)

    @Test
    fun everyState() {
        shot("01-ready", ready)
        shot("02-ready-timer", ready.copy(timers = listOf(pasta)))
        shot("03-wake-perk", ready.copy(screen = Screen.Listening), v = BoxVisuals(micLevel = 0.2f, wakeAckAt = T0 - 140),
            pin = PinnedTime(T0, age = 140, before = Act.READY))
        shot("04-listening", ready.copy(screen = Screen.Listening), v = BoxVisuals(micLevel = 0.6f), pin = PinnedTime(T0, age = 4_000))
        // D-7.2-b: the words so far, one muted line while he listens.
        shot("04a-listening-partial", ready.copy(screen = Screen.Listening, partial = "what's the weather like on Saturday morning"),
            v = BoxVisuals(micLevel = 0.6f), pin = PinnedTime(T0, age = 4_000))
        // D-7.3-a: the person's whole sentence, white, held as he starts to think.
        shot("04b-thinking-heard", ready.copy(screen = Screen.Thinking, turnRef = "turn_0000000000000001",
            finalRef = "turn_0000000000000001", heard = "what's the weather like on Saturday morning", heardAt = CLOCK_AT - 300),
            pin = PinnedTime(T0, age = 300, before = Act.LISTENING))
        // D-7.3-b2: inside Bob OS (docked, the shell's default) the heard sentence sits where a caption sits, above the
        // dock (here a plain band of its height); its tap stops at the dock's top edge.
        shot("04c-docked-caption", ready.copy(lastNotice = "I didn't hear anything"), frame = DOCKED)
        shot("04d-docked-heard", ready.copy(screen = Screen.Thinking, turnRef = "turn_0000000000000001",
            finalRef = "turn_0000000000000001", heard = "what's the weather like on Saturday morning", heardAt = CLOCK_AT - 300),
            pin = PinnedTime(T0, age = 300, before = Act.LISTENING), frame = DOCKED)
        shot("05-thinking-early", ready.copy(screen = Screen.Thinking, heard = "what's my favourite colour"), pin = PinnedTime(T0, age = 650, before = Act.LISTENING))
        shot("06-thinking", ready.copy(screen = Screen.Thinking, heard = "what's my favourite colour"), pin = PinnedTime(T0, age = 1_800, before = Act.LISTENING))
        shot("07-speaking", ready.copy(screen = Screen.Speaking, reply = "Your favourite colour is green, like the grass in spring. Great choice!"),
            v = BoxVisuals(speakLevel = 0.6f), pin = PinnedTime(T0, age = 1_500, before = Act.THINKING))
        shot("08-follow-up", ready.copy(screen = Screen.Reply(now + FollowUp.WINDOW_MS), reply = "Great choice!"),
            v = BoxVisuals(followUpUntil = now + FollowUp.WINDOW_MS), pin = PinnedTime(T0, age = 1_500, before = Act.SPEAKING))
        // Two timers: the card counts down the one it names (Pasta), not the soonest (Tea). Built at render time, so the
        // ring and the digits read what they say (7:42 of 10:00) however long the renders before it took.
        shotNow("09-answer-timer", v = BoxVisuals(speakLevel = 0.3f)) { t ->
            ready.copy(screen = Screen.Speaking, reply = "Pasta timer set.", timers = listOf(tea.copy(firesAtMs = t + 95_000),
                pasta.copy(firesAtMs = t + 462_000)), scene = SceneCard("timer_set", "Pasta", 600, t + 8_000))
        }
        // The TimerRing as the card arrives (full, before timers_state names its timer) and in its last seconds.
        shotNow("09a-timer-set") { t -> ready.copy(screen = Screen.Speaking, reply = "Tea timer set.", scene = SceneCard("timer_set", "Tea", 300, t + 8_000)) }
        shotNow("09b-timer-last-seconds") { t ->
            ready.copy(timers = listOf(TimerChip("t3", "timer", "Egg", t + 9_000)), scene = SceneCard("timer_set", "Egg", 300, t + 8_000))
        }
        // Ringing: "Pasta timer done", the full ring at 0:00 at its swell (a note began as it rendered) and Stop, with Bob
        // dancing beside it (1.1 s in: his wave). An unnamed alarm says "Alarm", Bob mid-hop.
        shotNow("09c-timer-ringing", pin = PinnedTime(T0, idle = false, cue = { d, t -> d.ring(t - 1_100) })) { t ->
            ready.copy(rings = listOf(Ring("tm_0123456789abcdef", "timer", "Pasta", startedAtMs = t - RingTone.NOTE_MS)))
        }
        shotNow("09d-alarm-ringing", pin = PinnedTime(T0, idle = false, cue = { d, t -> d.ring(t - 200) })) { t ->
            ready.copy(rings = listOf(Ring("tm_00000000000000aa", "alarm", "Timer", startedAtMs = t)))
        }
        shot("10-answer-weather", ready.copy(scene = SceneCard("weather_sun", "Sunny all afternoon", 21, now + 8_000)))
        shot("11-ready-notice", ready.copy(lastNotice = "I didn't hear anything"))
        shot("12-ready-tap", ready.copy(settings = DeviceSettings(mode = DeviceMode.PTT)))
        // Four exceptions: three show, the most serious in the corner; the waiting update waits for one to clear.
        shot("13-attention", ready.copy(settings = DeviceSettings(muted = true, dnd = true)),
            live = home.copy(batteryPct = 9, update = UpdatePrompt("0.2.0", later = true)))
        shot("13a-attention-update-later", ready, live = home.copy(update = UpdatePrompt("0.2.0", later = true)))
        shot("14-sorry", ready.copy(screen = Screen.Error("turn_failed", now + 4_000)), pin = PinnedTime(T0, age = 350, before = Act.THINKING))
        shot("15-offline", ready.copy(screen = Screen.Offline(now + 4_000)))
        // E-17-b: offline, the running timer's chip stays under Bob.
        shot("15a-offline-timer", ready.copy(screen = Screen.Offline(now + 4_000), timers = listOf(pasta)))
        shot("16-connecting", BoxModel())
        shot("17-pairing", BoxModel(screen = Screen.Pairing("BXQK-7MRT", "https://heybob.xyz/pair", now + 600_000)))
        shot("18-pairing-wait", BoxModel(screen = Screen.Pairing(null, null)))
        shot("19-update-required", ready.copy(screen = Screen.UpdateRequired))
        // Night calm with do not disturb on: the NightClock and Bob asleep, nothing else (the quiet moon waits for day).
        shot("20-night", ready.copy(settings = DeviceSettings(dnd = true)), live = home.copy(calm = true))
        shot("21-night-peek", ready, live = home.copy(calm = true), pin = PinnedTime(T0, cue = { d, t -> d.tap(t - 600) }))
        shot("22-update", ready, live = home.copy(update = UpdatePrompt("0.2.0")))
        shot("23-update-blocked", ready, live = home.copy(update = UpdatePrompt("0.2.0", blocked = true)))
        // The update's sheet rising while an answer's card is still up beside him.
        shot("24-update-over-card", ready.copy(scene = SceneCard("weather_sun", "Sunny all afternoon", 21, now + 8_000)),
            live = home.copy(update = UpdatePrompt("0.2.0")))
        // Row 3.2: a tap at rest perks him as the wake word does (the giggle is for a tap while he is busy).
        shot("25-tap-perk", ready, pin = PinnedTime(T0, idle = false, cue = { d, t -> d.tap(t - 140) }))
        shot("26-squish", ready, pin = PinnedTime(T0, idle = false, cue = { d, t -> d.press(t - 450) }))
        // The rare backflip, mid-air.
        shot("27-celebrate", ready, pin = PinnedTime(T0, idle = false, cue = { d, t -> d.cheer(t - 420, celebrate = true) }))
        shot("28-selfie-pose", ready, pin = PinnedTime(T0, idle = false, cue = { d, t -> d.selfie(t - 560) }))
        val selfie = Selfie("selfie-1", countdownS = 3, previewS = 4, stage = SelfieStage.COUNTDOWN, countdownAtMs = now + 500, seen = true)
        // 400 ms into the count, built at render time: the 3 has settled (it was gone by the time this rendered).
        shotNow("29-selfie-countdown") { t -> ready.copy(selfie = selfie.copy(countdownAtMs = t - 400)) }
        val sent = selfie.copy(stage = SelfieStage.PREVIEW, previewUntilMs = now + 4_000, caption = BoxMachine.SELFIE_SENT)
        paparazzi.snapshot("30-selfie-sent") { Pinned(PinnedTime(T0)) { WithPhoto { BoxView(ready.copy(selfie = sent), home.copy(selfiePhoto = it), {}, {}, {}, {}) } } }
        paparazzi.snapshot("31-selfie-sending") {
            Pinned(PinnedTime(T0)) { WithPhoto { BoxView(ready.copy(selfie = sent.copy(caption = BoxMachine.SELFIE_SENDING)), home.copy(selfiePhoto = it), {}, {}, {}, {}) } }
        }
        // It did not send: one kind line, no coral, and Bob thoughtful beside it (his pose settled a second ago).
        paparazzi.snapshot("31a-selfie-not-sent") {
            Pinned(PinnedTime(T0, cue = { d, t -> d.express(Pose.THOUGHTFUL, t - 1_000) })) {
                WithPhoto { BoxView(ready.copy(selfie = sent.copy(caption = BoxMachine.SELFIE_NOT_SENT)), home.copy(selfiePhoto = it), {}, {}, {}, {}) }
            }
        }
        // E-10-b: the review — the shot big with Keep and Retake under it, and the quiet line counting down to the keep
        // nobody answers (ten seconds from the pinned clock), so a screen that waits never looks stuck.
        val reviewing = selfie.copy(stage = SelfieStage.REVIEW, reviewUntilMs = now + BoxMachine.REVIEW_KEEP_MS, caption = null)
        paparazzi.snapshot("31b-selfie-review") {
            Pinned(PinnedTime(T0)) { WithPhoto { BoxView(ready.copy(selfie = reviewing), home.copy(selfiePhoto = it), {}, {}, {}, {}) } }
        }
        // -Pbob.shots: the review goes to docs/plans/evidence/ for self-QA; routine runs write nothing.
        if (System.getProperty("bob.shots") != null) {
            File(OUT, "31b-selfie-review.png").copyTo(File("../../../docs/plans/evidence/10/31b-selfie-review.png").apply { parentFile?.mkdirs() }, overwrite = true)
        }
        shot("32-blank", ready, live = home.copy(blank = true))
        // A feeling the server asked for (express) while he talks: that pose's own arms.
        for ((i, pose) in Pose.entries.withIndex()) {
            shot("${33 + i}-express-${pose.name.lowercase()}", ready.copy(screen = Screen.Speaking, reply = "Oh, I love that idea!", pose = pose),
                v = BoxVisuals(speakLevel = 0.4f), pin = PinnedTime(T0, age = 4_000, cue = { d, t -> d.express(pose, t - 1_000) }))
        }
        placements()
    }

    /** Where things landed on the v2 grid, measured on the renders above (px; 1 px = 1 dp on the Portal). */
    private fun placements() {
        val bob = BobLayout.place(1280, 800, Spot.BESIDE)
        val torso = bob.feetY - 250 * bob.scale
        // The bottom line (D-shots-1, D-shots-2): the lowest row of its paper words at 800 - 62 - 4 = 734 along the bottom
        // and 800 - 104 - 4 = 692 over the dock, caption and heard sentence alike, and its top row 29 px above (the words'
        // ink is 29-30 rows tall). A docked caption once dropped 88 px with every render green. Only the caption column
        // (x 160 to 1119, the sheet's width) counts, so a dock icon or Bob's highlight in paper never does, and the words
        // stay centred on it. The 4 px gap under the text box and the 29 px height belong to the caption font (Sora at
        // Type.caption) and to these strings having descenders and capitals: change either and re-measure.
        for ((name, lowest) in listOf("04b-thinking-heard" to 734, "11-ready-notice" to 734, "04c-docked-caption" to 692,
            "04d-docked-heard" to 692)) {
            val words = Png(name).box(x0 = 160, x1 = 1120, y0 = 640, min = 2) { r, g, b -> near(r, g, b, 0xFFFDF6, 6) }
            assertNotNull("$name bottom line", words)
            assertEquals("$name bottom line", lowest.toFloat(), words!![3].toFloat(), 2f)
            assertEquals("$name top line", lowest - 29f, words[1].toFloat(), 2f)
            assertEquals("$name line centred", 640f, (words[0] + words[2]) / 2f, 3f)
        }
        // The AnswerCard: the card zone (x 768) to the safe margin (x 1232), centred on Bob's torso line beside it.
        val card = Png("10-answer-weather").box(min = 100) { r, g, b -> near(r, g, b, 0x2A5775) }!!
        assertEquals("card left", 768f, card[0].toFloat(), 1f)
        assertEquals("card right", 1231f, card[2].toFloat(), 1f)
        assertEquals("card centre", torso, (card[1] + card[3]) / 2f, 2f)
        // Ringing, the tallest card (about 610, TimerRing spec): the same zone and centre, inside the safe margins, with its
        // Stop pill (84 px, centred under the ring) 40 px above the card's bottom edge and clear of the ring at its swell.
        val ringing = Png("09c-timer-ringing")
        val ringCard = ringing.box(x0 = 700, min = 100) { r, g, b -> near(r, g, b, 0x2A5775) }!!
        assertEquals("ringing card left", 768f, ringCard[0].toFloat(), 1f)
        assertEquals("ringing card right", 1231f, ringCard[2].toFloat(), 1f)
        assertEquals("ringing card centre", torso, (ringCard[1] + ringCard[3]) / 2f, 2f)
        assertTrue("ringing card inside the margins", ringCard[1] >= BobLayout.MARGIN && ringCard[3] < 800 - BobLayout.MARGIN)
        val stop = ringing.box(x0 = 768, y0 = ringCard[3] - 40 - 84 - 6, min = 10) { r, g, b -> near(r, g, b, 0xF0C75E) }!!
        assertEquals("stop height", 84f, (stop[3] - stop[1] + 1).toFloat(), 2f)
        assertEquals("stop centred under the ring", 1000f, (stop[0] + stop[2]) / 2f, 2f)
        assertEquals("stop bottom", ringCard[3] - 40f, stop[3].toFloat(), 2f)
        val arc = ringing.box(x0 = 768, y0 = ringCard[1], y1 = stop[1] - 1, min = 4) { r, g, b -> near(r, g, b, 0xF0C75E) }!!
        assertTrue("the ring clears its Stop", arc[3] < stop[1] - 4)
        assertEquals("the ring is centred on the card", 1000f, (arc[0] + arc[2]) / 2f, 2f)
        // AttentionIcons: three 32 px glyphs 24 apart, the row's right edge on the safe margin (x 1232), centred on y 82.
        val icons = Png("13-attention").box(x0 = 900, y1 = 200) { r, _, _ -> r > 90 }!!
        assertEquals("icons right", 1230f, icons[2].toFloat(), 2f)
        assertEquals("icons left", 1090f, icons[0].toFloat(), 3f)
        assertEquals("icons centre", 82f, (icons[1] + icons[3]) / 2f, 2f)
        // The UpdateSheet: paper as wide as the caption column (x 160 to 1119), its top at y 447.
        val sheet = Png("22-update").box(y0 = 300, min = 200) { r, g, b -> near(r, g, b, 0xFFFDF6) }!!
        assertEquals("sheet left", 160f, sheet[0].toFloat(), 1f)
        assertEquals("sheet right", 1119f, sheet[2].toFloat(), 1f)
        assertEquals("sheet top", 447f, sheet[1].toFloat(), 1f)
        // Its Install pill: 84 px tall, 40 px above the bottom edge (the first render had it cut off by the edge).
        val install = Png("22-update").box(y0 = 447, min = 10) { r, g, b -> near(r, g, b, 0xF0C75E) }!!
        assertEquals("install height", 84f, (install[3] - install[1] + 1).toFloat(), 2f)
        assertEquals("install bottom", 759f, install[3].toFloat(), 2f)
        // The PolaroidPrint: paper with its right edge on the safe margin before its -2.5 degree turn (its lower right
        // corner then reaches about x 1240), centred on Bob's torso line, and Bob standing beside it at x 384.
        val print = Png("30-selfie-sent").box(x0 = 600, min = 50) { r, g, b -> near(r, g, b, 0xFFFDF6) }!!
        assertEquals("print right", 1238f, print[2].toFloat(), 4f)
        assertEquals("print centre", torso, (print[1] + print[3]) / 2f, 3f)
        val bobBeside = Png("30-selfie-sent").box(x1 = 640, y0 = 150, y1 = 650, min = 20) { r, g, b -> r > 200 && g > 180 && b > 140 && r - b > 10 }!!
        assertEquals("Bob beside the print", 384f, (bobBeside[0] + bobBeside[2]) / 2f, 25f)
        // The review (E-10-b): the same paper a beat earlier — its top on the print's (so the photo never moves when a
        // tap turns the band into the print's line), its band hanging below, and both pills and the waiting line inside
        // it, all clear of the safe margins.
        val reviewing = Png("31b-selfie-review").box(x0 = 600, min = 50) { r, g, b -> near(r, g, b, 0xFFFDF6) }!!
        assertEquals("review right", print[2].toFloat(), reviewing[2].toFloat(), 4f)
        assertEquals("review top = print top", print[1].toFloat(), reviewing[1].toFloat(), 4f)
        assertTrue("the review's band hangs below the print", reviewing[3] - print[3] > 80)
        assertTrue("the review fits the screen", reviewing[3] < 800 - BobLayout.MARGIN)
        // Its two pills on the paper, Keep (the accent) left of Retake (the quiet tint). The paper is turned -2.5
        // degrees, so their boxes measure a few px taller than the 84 px the pills are (the sheets' own, upright, do not).
        val keep = Png("31b-selfie-review").box(y0 = reviewing[1] + 380, min = 10) { r, g, b -> near(r, g, b, 0xF0C75E) }!!
        assertTrue("Keep is a full-size pill", keep[3] - keep[1] + 1 in 84..96)
        assertTrue("Keep on the paper", keep[0] > reviewing[0] && keep[3] < reviewing[3])
        val retake = Png("31b-selfie-review").box(x0 = keep[2], y0 = reviewing[1] + 380, min = 10) { r, g, b -> near(r, g, b, 0xECEEE9, 5) }!!
        assertTrue("Retake is a full-size pill", retake[3] - retake[1] + 1 in 84..96)
        assertTrue("Retake right of Keep, still on the paper", retake[0] > keep[2] && retake[2] < reviewing[2])
        // The waiting line between the photo and the pills (slate on paper, never coral).
        val cue = Png("31b-selfie-review").box(x0 = reviewing[0], x1 = reviewing[2], y0 = reviewing[1] + 350, y1 = keep[1] - 4, min = 4) { r, g, b -> near(r, g, b, 0x4D6B7E, 6) }
        assertNotNull("the review's waiting line", cue)
        assertEquals("no coral in the review", null, Png("31b-selfie-review").box(x0 = reviewing[0], y0 = reviewing[1], x1 = reviewing[2], y1 = reviewing[3]) { r, g, b -> near(r, g, b, 0xF07A6A, 8) })
        // The SelfieOverlay: the numeral's figures centred on x 640 and countdown-y (600), low and clear of faces; the
        // "Camera on" pill top right, its sky dot centred on icons-y (82); no coral anywhere up there.
        val countdown = Png("29-selfie-countdown")
        val numeral = countdown.box(y0 = 400, min = 4) { r, g, b -> near(r, g, b, 0xFFFDF6, 6) }!!
        assertEquals("numeral x", 640f, (numeral[0] + numeral[2]) / 2f, 4f)
        assertEquals("numeral y", 600f, (numeral[1] + numeral[3]) / 2f, 4f)
        val dot = countdown.box(x0 = 900, y1 = 200, min = 4) { r, g, b -> near(r, g, b, 0xBBDDF0, 6) }!!
        assertEquals("camera dot y", 82f, (dot[1] + dot[3]) / 2f, 2f)
        assertEquals("no coral by the camera", null, countdown.box(x0 = 900, y1 = 200) { r, g, b -> near(r, g, b, 0xF07A6A, 12) })
        // The NightClock: solid yellow figures centred on x 640 from night-clock-y (96) to about 214; nothing else up there.
        val night = Png("20-night")
        val figures = night.box(y1 = 280, min = 2) { r, g, b -> near(r, g, b, 0xF0C75E, 6) }!!
        assertEquals("night clock top", 96f, figures[1].toFloat(), 3f)
        assertEquals("night clock bottom", 214f, figures[3].toFloat(), 3f)
        assertEquals("night clock centre", 640f, (figures[0] + figures[2]) / 2f, 3f)
        assertEquals("no glyph at night", null, night.box(x0 = 1000, y1 = 200) { r, _, _ -> r > 90 })
        // A card left up when a sheet opens is dimmed like the rest (the sheet's scrim over the card's colour: about
        // 0x1A3A4F), never left bright; Bob, over the dim, stays bright.
        val underSheet = Png("24-update-over-card")
        assertEquals("the card bright under the sheet's dim", null,
            underSheet.box(x0 = 768, y1 = 440, min = 20) { r, g, b -> near(r, g, b, 0x2A5775) }?.toList())
        assertTrue("the card dimmed like the rest", underSheet.box(x0 = 768, y1 = 440, min = 20) { r, g, b -> near(r, g, b, 0x1A3A4F, 3) } != null)
        assertTrue("Bob bright on the sheet", underSheet.box(x0 = 500, x1 = 780, y1 = 440, min = 20) { r, g, b ->
            r > 200 && g > 180 && b > 140 && r - b > 10
        } != null)
        // On the sheet his right arm reaches past the card's left edge (x 768) to about 774: with the card dimmed, he is over
        // it (only its rounded corner lets 768 and 769 show through either way).
        assertTrue("Bob's arm under the dimmed card", underSheet.box(x0 = 770, x1 = 774, y1 = 440, min = 2) { r, g, b ->
            r > 200 && g > 180 && b > 140 && r - b > 10
        } != null)
    }

    /** A few frames of each move, for the strips (bobScreens crops and joins them). */
    @Test
    fun strips() {
        val clock = BobDirector(SEED)
        // A blink: shut fast, open slower.
        val b = clock.nextBlink(T0)
        for ((i, ms) in listOf(0L, 50L, 100L, 150L, 220L, 300L).withIndex()) shot("strip-blink-$i", ready, pin = PinnedTime(b + ms, idle = false))
        // One breath (3.6 s), between two blinks so the eyes stay open.
        val calm = quietStretch(clock, 4_400)
        for (i in 0..5) shot("strip-breathe-$i", ready, pin = PinnedTime(calm + i * 720L, idle = false))
        // His voice rising and falling: the bounce and the belly grille.
        val talk = quietStretch(clock, 200, Act.SPEAKING)
        val speaking = ready.copy(screen = Screen.Speaking, reply = "Here is a little song for you.")
        for ((i, level) in listOf(0f, 0.3f, 0.65f, 1f, 0.5f, 0.1f).withIndex()) {
            shot("strip-talk-$i", speaking, v = BoxVisuals(speakLevel = level), pin = PinnedTime(talk + i * 16L, age = 4_000, idle = false))
        }
        // Listening: he leans in as the voice he hears grows.
        val listen = quietStretch(clock, 200, Act.LISTENING)
        val listening = ready.copy(screen = Screen.Listening)
        for ((i, level) in listOf(0f, 0.2f, 0.4f, 0.6f, 0.8f, 1f).withIndex()) {
            shot("strip-lean-in-$i", listening, v = BoxVisuals(micLevel = level), pin = PinnedTime(listen + i * 16L, age = 4_000, idle = false))
        }
        // Back to rest after his answer: the nod, then the settle on the body spring.
        for ((i, age) in listOf(0L, 250L, 500L, 650L, 850L, 1_300L).withIndex()) {
            shot("strip-settle-$i", ready, pin = PinnedTime(calm + age, age = age, before = Act.SPEAKING, idle = false))
        }
        // Row 16 (owner O15 a): one success hop per personality, the fourth frame where Playful's extra hop is.
        for (personality in Personality.entries) {
            for ((i, age) in listOf(0L, 130L, 260L, 1_310L).withIndex()) {
                shot("strip-personality-${personality.wire}-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t ->
                    d.personality = personality
                    d.cheer(t - age, celebrate = false)
                }))
            }
        }
        // Asleep at night: one slow breath (5 s), eyes shut.
        for (i in 0..5) shot("strip-sleep-$i", ready, live = home.copy(calm = true), pin = PinnedTime(calm + i * 1_000L, idle = false))
        // Gift: the update sheet rises; eyes to it, the arm out like handing over a present, two bobs, the arm back.
        val update = home.copy(update = UpdatePrompt("0.2.0"))
        for ((i, age) in listOf(0L, 110L, 300L, 700L, 1_300L, 2_100L).withIndex()) {
            shot("strip-gift-$i", ready, live = update, pin = PinnedTime(calm + age, idle = false, cue = { d, t -> d.gift(t - age) }))
        }
        // A walk-up (E-3.3-c): his eyes go first, his head after them, and he settles by the end of the glance.
        for ((i, age) in listOf(0L, 110L, 280L, 500L, 900L, 1_200L).withIndex()) {
            shot("strip-walk-up-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t -> d.glance(t - age) }))
        }
        // RingDance: a hop each beat, the sway and the stepping foot, then the wave beats; and the thank-you at the stop.
        for ((i, age) in listOf(0L, 200L, 400L, 600L, 1_100L, 1_500L, 1_900L, 2_600L).withIndex()) {
            shot("strip-ring-dance-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t -> d.ring(t - age) }))
        }
        for ((i, after) in listOf(0L, 120L, 220L, 400L, 700L).withIndex()) {
            shot("strip-ring-stop-$i", ready, pin = PinnedTime(calm + after, idle = false, cue = { d, t -> d.ring(t - after - 4_200); d.ringDone(t - after) }))
        }
        // Shrug: a kind error while he thinks: worried eyes, the sheepish shrug, the firm droop, then hope and a nod.
        val error = ready.copy(screen = Screen.Error("turn_failed", now + 4_000))
        for ((i, age) in listOf(0L, 200L, 600L, 1_100L, 1_450L, 2_400L).withIndex()) {
            shot("strip-shrug-$i", error, pin = PinnedTime(calm + age, age = age, before = Act.THINKING, idle = false))
        }
        // SelfiePose: the crouch, the stretch, up 20 px with the arms; then, when the camera goes, the landing.
        for ((i, age) in listOf(150L, 300L, 380L, 600L).withIndex()) {
            shot("strip-selfie-pose-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t -> d.selfie(t - age) }))
        }
        for ((i, down) in listOf(100L, 230L, 400L, 1_100L).withIndex()) {
            shot("strip-selfie-pose-${4 + i}", ready, pin = PinnedTime(calm + down, idle = false, cue = { d, t ->
                d.selfie(t - down - 3_000)
                d.selfieDone(t - down)
            }))
        }
        // The physical layer (ui/motion): each cue plays the frames before the render, 8 ms apart, for the springs.
        // A finger to his right at his eyes: the eyes first, then the head, then the body; it lifts at 600 ms.
        for ((i, age) in listOf(16L, 64L, 152L, 400L, 704L, 1_200L).withIndex()) {
            shot("strip-finger-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t ->
                val down = t - age
                d.play(down - 200, t) { u ->
                    if (u == down) touchDown(620f, 124f, u)
                    if (u == down + 600) touchUp(u)
                }
            }))
        }
        // A poke on top of his head (the finger down 96 ms): the jelly squish, the narrower rebound, rest.
        for ((i, age) in listOf(16L, 48L, 96L, 160L, 264L, 600L).withIndex()) {
            shot("strip-poke-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t ->
                val down = t - age
                d.play(down - 200, t) { u ->
                    if (u == down) touchDown(240f, 60f, u)
                    if (u == down + 96) touchUp(u)
                }
            }))
        }
        // A drag from his head 200 px to his right, held, let go at 800 ms: he leans and slides with it, then wobbles back.
        for ((i, age) in listOf(200L, 704L, 856L, 960L, 1_104L, 1_504L).withIndex()) {
            shot("strip-drag-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t ->
                val down = t - age
                d.play(down - 200, t) { u ->
                    if (u == down) touchDown(240f, 80f, u)
                    if (u > down && u <= down + 800) touchMove(240f + 200f * ((u - down) / 300f).coerceAtMost(1f), 80f, u)
                    if (u == down + 800) touchUp(u)
                }
            }))
        }
        // A rub across his belly (strokes of 80 px every 160 ms for 800 ms): he is tickled, a squirm with happy eyes and
        // the heart, and it fades once the rub stops.
        for ((i, age) in listOf(96L, 320L, 560L, 800L, 1_360L, 2_000L).withIndex()) {
            shot("strip-rub-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t ->
                val down = t - age
                d.play(down - 200, t) { u ->
                    if (u == down) touchDown(240f, 320f, u)
                    if (u > down && u <= down + 800) {
                        val phase = ((u - down) % 320L) / 320f
                        touchMove(240f + 40f * (if (phase < 0.5f) 4f * phase - 1f else 3f - 4f * phase), 320f, u)
                    }
                    if (u == down + 800) touchUp(u)
                }
            }))
        }
        // Heard (the final sentence understood) while he listens: a quick look up, the eyes brighter, then home.
        for ((i, age) in listOf(16L, 64L, 152L, 400L, 656L, 904L).withIndex()) {
            shot("strip-heard-$i", listening, pin = PinnedTime(listen + age, age = 4_000, idle = false, cue = { d, t ->
                d.play(t - age - 200, t) { u -> if (u == t - age) heardFinal(u) }
            }))
        }
        // A banner up to his right: a glance up at it and a point with that arm, held, back down.
        for ((i, age) in listOf(16L, 120L, 304L, 800L, 1_256L, 1_704L).withIndex()) {
            shot("strip-point-$i", ready, pin = PinnedTime(calm + age, idle = false, cue = { d, t ->
                d.play(t - age - 200, t) { u -> if (u == t - age) pointAt(1f, u) }
            }))
        }
        // A card arrives: his trip from the middle to beside it (the wind-up, the launch, leaning into two steps on a low
        // arc, the overshoot, the settle).
        val weather = ready.copy(scene = SceneCard("weather_sun", "Sunny all afternoon", 21, now + 8_000))
        for ((i, age) in listOf(64L, 150L, 260L, 380L, 520L, 700L, 1_100L).withIndex()) {
            shot("strip-trip-$i", weather, pin = PinnedTime(calm + age, idle = false, from = Spot.CENTRE, trip = age))
        }
        // Never over the card on his way: winding up in the middle his arm and his belly's edge reach into the card's
        // place, and the card is drawn over them (no part of him shows inside it).
        val windUp = Png("strip-trip-0")
        val card = windUp.box(x0 = 700, min = 100) { r, g, b -> near(r, g, b, 0x2A5775) }!!
        val him = windUp.box(x0 = card[0], y0 = card[1], x1 = card[2] + 1, y1 = card[3] + 1, min = 3) { r, g, b ->
            r > 200 && g > 180 && b > 140 && r - b > 10
        }
        assertEquals("Bob inside the card at the wind-up", null, him?.toList())
    }

    /** The earmuffs (mic off, 32.3): at rest without, then with them, fading in, breathing, nodding off and sorry. */
    @Test
    fun earmuffs() {
        val clock = BobDirector(SEED)
        val calm = quietStretch(clock, 4_400)
        val on: (BobDirector, Long) -> Unit = { d, _ -> d.prop = Prop.EARMUFFS }
        shot("strip-earmuffs-0", ready, pin = PinnedTime(calm, idle = false))
        shot("strip-earmuffs-1", ready, pin = PinnedTime(calm + 400, idle = false, cue = { d, t ->
            d.play(t - 520, t) { u -> if (u == t - 120) d.prop = Prop.EARMUFFS }
        }))
        shot("strip-earmuffs-2", ready, pin = PinnedTime(calm, idle = false, cue = on))
        shot("strip-earmuffs-3", ready, pin = PinnedTime(calm + 1_800, idle = false, cue = on))
        shot("strip-earmuffs-4", ready, live = home.copy(calm = true), pin = PinnedTime(calm + 2_000, idle = false, cue = on))
        shot("strip-earmuffs-5", ready.copy(screen = Screen.Error("turn_failed", now + 4_000)), pin = PinnedTime(calm + 600, idle = false, cue = on))
    }

    /** The moon (do not disturb, 32.3): at rest without, then fading in, on, breathing and calm. */
    @Test
    fun moon() {
        val clock = BobDirector(SEED)
        val calm = quietStretch(clock, 4_400)
        val on: (BobDirector, Long) -> Unit = { d, _ -> d.prop = Prop.MOON }
        shot("strip-moon-0", ready, pin = PinnedTime(calm, idle = false))
        shot("strip-moon-1", ready, pin = PinnedTime(calm + 400, idle = false, cue = { d, t ->
            d.play(t - 520, t) { u -> if (u == t - 120) d.prop = Prop.MOON }
        }))
        shot("strip-moon-2", ready, pin = PinnedTime(calm, idle = false, cue = on))
        shot("strip-moon-3", ready, pin = PinnedTime(calm + 1_800, idle = false, cue = on))
        shot("strip-moon-4", ready, live = home.copy(calm = true), pin = PinnedTime(calm + 2_000, idle = false, cue = on))
    }

    /** The camera (camera on, 32.3): at rest without, then fading in, on, breathing and calm. */
    @Test
    fun camera() {
        val clock = BobDirector(SEED)
        val calm = quietStretch(clock, 4_400)
        val on: (BobDirector, Long) -> Unit = { d, _ -> d.prop = Prop.CAMERA }
        shot("strip-camera-0", ready, pin = PinnedTime(calm, idle = false))
        shot("strip-camera-1", ready, pin = PinnedTime(calm + 400, idle = false, cue = { d, t ->
            d.play(t - 520, t) { u -> if (u == t - 120) d.prop = Prop.CAMERA }
        }))
        shot("strip-camera-2", ready, pin = PinnedTime(calm, idle = false, cue = on))
        shot("strip-camera-3", ready, pin = PinnedTime(calm + 1_800, idle = false, cue = on))
        shot("strip-camera-4", ready, live = home.copy(calm = true), pin = PinnedTime(calm + 2_000, idle = false, cue = on))
    }

    /** The shh (Silent, 32.3): at rest, the hand on its way up, on, breathing, calm, then on its way back down. */
    @Test
    fun shh() {
        val clock = BobDirector(SEED)
        val calm = quietStretch(clock, 4_400)
        val on: (BobDirector, Long) -> Unit = { d, _ -> d.prop = Prop.SHH }
        shot("strip-shh-0", ready, pin = PinnedTime(calm, idle = false))
        shot("strip-shh-1", ready, pin = PinnedTime(calm + 400, idle = false, cue = { d, t ->
            d.play(t - 520, t) { u -> if (u == t - 320) d.prop = Prop.SHH }
        }))
        shot("strip-shh-2", ready, pin = PinnedTime(calm, idle = false, cue = on))
        shot("strip-shh-3", ready, pin = PinnedTime(calm + 1_800, idle = false, cue = on))
        shot("strip-shh-4", ready, live = home.copy(calm = true), pin = PinnedTime(calm + 2_000, idle = false, cue = on))
        shot("strip-shh-5", ready, pin = PinnedTime(calm + 400, idle = false, cue = { d, t ->
            d.play(t - 1_600, t) { u -> d.prop = if (u < t - 300) Prop.SHH else Prop.NONE }
        }))
    }

    /** Push to talk (32.3): at rest without, then the button's glow at the top and the bottom of its breath, and calm. */
    @Test
    fun pushToTalk() {
        val clock = BobDirector(SEED)
        val calm = quietStretch(clock, 4_400)
        val on: (BobDirector, Long) -> Unit = { d, _ -> d.pushToTalk = true }
        shot("strip-ptt-0", ready, pin = PinnedTime(calm, idle = false))
        shot("strip-ptt-1", ready, pin = PinnedTime(calm + 3_200 - Math.floorMod(calm, 3_200L), idle = false, cue = on))
        shot("strip-ptt-2", ready, pin = PinnedTime(calm + 3_200 - Math.floorMod(calm, 3_200L) + 1_600, idle = false, cue = on))
        shot("strip-ptt-3", ready, live = home.copy(calm = true), pin = PinnedTime(calm, idle = false, cue = on))
    }

    /** Plays [this] director's frames every 8 ms from [from] until just before [until], [each] first at each frame. */
    private fun BobDirector.play(from: Long, until: Long, each: BobDirector.(Long) -> Unit = {}) {
        var u = from
        while (u < until) {
            each(u)
            frame(u, u, 12, 0f, 0f, 0, 0)
            u += 8
        }
    }

    /** A time from which the next [ms] have no blink in [act] (clear of a double blink's second one too). */
    private fun quietStretch(d: BobDirector, ms: Long, act: Act = Act.READY): Long {
        var at = d.nextBlink(T0, act)
        while (true) {
            val next = d.nextBlink(at + 1, act)
            if (next - at >= ms + 1_100) return at + 800
            at = next
        }
    }

    /** A shot whose model [build] makes from the time it renders: anything that counts down from now. */
    private fun shotNow(name: String, live: Live = home, v: BoxVisuals = BoxVisuals(), pin: PinnedTime = PinnedTime(T0), build: (Long) -> BoxModel) {
        paparazzi.snapshot(name) {
            val model = remember { build(CLOCK_AT) }
            Pinned(pin) { BoxView(model, live, {}, {}, {}, {}, visuals = { v }) }
        }
    }

    private fun shot(name: String, model: BoxModel, live: Live = home, v: BoxVisuals = BoxVisuals(), pin: PinnedTime = PinnedTime(T0),
        frame: Frame? = null) {
        paparazzi.snapshot(name) { Pinned(pin) { BoxView(model, live, {}, {}, {}, {}, visuals = { v }, frame = frame) } }
    }

    /** Bob OS around him with the floor his (forward): no surface, no strip, the dock a plain band of its height. */
    private val DOCKED = Frame(forward = true, rest = Spot.HOME, surface = {}, strip = {},
        dock = { shown ->
            if (shown) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(BobLayout.DOCK_H.dp).background(Color(0x663F7FBF)))
        })

    companion object {
        private val PORTAL_GO = DeviceConfig(screenHeight = 800, screenWidth = 1280, xdpi = 160, ydpi = 160, orientation = ScreenOrientation.LANDSCAPE,
            density = Density.MEDIUM, ratio = ScreenRatio.NOTLONG, size = ScreenSize.XLARGE, keyboard = Keyboard.NOKEY,
            touchScreen = TouchScreen.FINGER, keyboardState = KeyboardState.SOFT, softButtons = false, navigation = Navigation.NONAV,
            released = "September 2021")
        /** Bob's pinned clock (ms); the screen's seed is "bob" (no device name in the samples). */
        private const val T0 = 1_000_000_000L
        private val SEED = "bob".hashCode()
        private val OUT = File("build/bob-screens")
    }

    /**
     * Writes each render as build/bob-screens/<name>.png at full size. java.awt is not on the Android unit tests' compile
     * classpath, so the frame handler is a proxy and the PNG goes through ImageIO by reflection; the contact sheet and the
     * strips are made by the bobScreens Gradle task.
     */
    internal object Shots : SnapshotHandler {
        private val write = Class.forName("javax.imageio.ImageIO")
            .getMethod("write", Class.forName("java.awt.image.RenderedImage"), String::class.java, File::class.java)

        override fun newFrameHandler(snapshot: Snapshot, frameCount: Int, fps: Int): SnapshotHandler.FrameHandler =
            Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SnapshotHandler.FrameHandler::class.java)) { proxy, method, args ->
                when (method.name) {
                    "handle" -> {
                        OUT.mkdirs()
                        write.invoke(null, args[0], "png", File(OUT, "${snapshot.name ?: "shot"}.png"))
                        null
                    }
                    "hashCode" -> System.identityHashCode(proxy)
                    "equals" -> proxy === args?.get(0)
                    "toString" -> "Shots.FrameHandler"
                    else -> null
                }
            } as SnapshotHandler.FrameHandler

        override fun close() = Unit
    }
}

/**
 * A render read back from build/bob-screens (java.awt by reflection, as [BoxScreenShots]' handler writes it), to measure
 * where things landed.
 */
internal class Png(name: String) {
    private val w: Int
    private val h: Int
    private val argb: IntArray

    init {
        val image = Class.forName("javax.imageio.ImageIO").getMethod("read", File::class.java).invoke(null, File("build/bob-screens/$name.png"))
        val type = image.javaClass
        w = type.getMethod("getWidth").invoke(image) as Int
        h = type.getMethod("getHeight").invoke(image) as Int
        argb = IntArray(w * h)
        type.getMethod("getRGB", Int::class.java, Int::class.java, Int::class.java, Int::class.java, IntArray::class.java, Int::class.java, Int::class.java)
            .invoke(image, 0, 0, w, h, argb, 0, w)
    }

    /**
     * The box (left, top, right, bottom, inclusive) of the columns and rows inside ([x0], [y0])..([x1], [y1]) that hold at
     * least [min] pixels [like] a colour, or null when none do: a few stray pixels of the ground never count.
     */
    fun box(x0: Int = 0, y0: Int = 0, x1: Int = w, y1: Int = h, min: Int = 1, like: (Int, Int, Int) -> Boolean): IntArray? {
        val cols = IntArray(w)
        val rows = IntArray(h)
        for (y in y0 until y1) for (x in x0 until x1) {
            val c = argb[y * w + x]
            if (like(c shr 16 and 0xFF, c shr 8 and 0xFF, c and 0xFF)) { cols[x]++; rows[y]++ }
        }
        val xs = cols.indices.filter { cols[it] >= min }
        val ys = rows.indices.filter { rows[it] >= min }
        return if (xs.isEmpty() || ys.isEmpty()) null else intArrayOf(xs.first(), ys.first(), xs.last(), ys.last())
    }
}

/** Within [tolerance] of [rgb] in every channel. */
internal fun near(r: Int, g: Int, b: Int, rgb: Int, tolerance: Int = 2): Boolean =
    kotlin.math.abs(r - (rgb shr 16 and 0xFF)) <= tolerance && kotlin.math.abs(g - (rgb shr 8 and 0xFF)) <= tolerance &&
        kotlin.math.abs(b - (rgb and 0xFF)) <= tolerance

/** As a tool renders (the camera and the window's backlight stay out of the JVM), with Bob's clock and the wall clock pinned. */
@Composable
internal fun Pinned(pin: PinnedTime, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalInspectionMode provides true, LocalBobTime provides pin, LocalWallTime provides CLOCK_AT, content = content)
}

/** A stand-in photo for the print (a soft wall and a face-coloured shape), made inside the render. */
@Composable
internal fun WithPhoto(content: @Composable (Bitmap) -> Unit) {
    val photo = remember {
        Bitmap.createBitmap(1280, 720, Bitmap.Config.ARGB_8888).also { b ->
            val c = Canvas(b)
            c.drawRect(0f, 0f, 1280f, 720f, Paint().apply { shader = LinearGradient(0f, 0f, 0f, 720f, 0xFF8A9DA8.toInt(), 0xFF56697A.toInt(), Shader.TileMode.CLAMP) })
            c.drawOval(500f, 170f, 780f, 560f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFC99A7C.toInt() })
            c.drawOval(380f, 560f, 900f, 900f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF3E5A6E.toInt() })
        }
    }
    content(photo)
}
