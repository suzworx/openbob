package `fun`.openbob.box.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BobLayoutTest {
    private val w = 1280
    private val h = 800

    @Test fun bobIsCentredByHisBodyNotHisArms() {
        assertEquals(w / 2f, BobLayout.place(w, h, Spot.CENTRE).bodyX, 0.5f)
    }

    @Test fun bobIsNeverUpscaled() {
        for ((sw, sh) in listOf(1280 to 800, 1920 to 1200, 2560 to 1600, 800 to 480, 1024 to 600, 1280 to 720)) {
            for (spot in Spot.entries) assertTrue("$sw x $sh $spot", BobLayout.place(sw, sh, spot, sh * 0.5f).scale <= 1f)
        }
        // The Portal shows him at his own pixels.
        assertEquals(1f, BobLayout.place(w, h, Spot.CENTRE).scale)
    }

    /** D-7.3-b2: the heard sentence's target grows down into the bottom margin, never up over Bob's feet, and is a full touch size there. */
    @Test fun theHeardTargetReachesDownNeverUp() {
        val target = `fun`.openbob.box.ui.os.OsLayout.TARGET
        val caption = 44
        val reach = heardReach(caption, target, BobLayout.LINE_BOTTOM)
        assertEquals(target - caption, reach)
        assertTrue("it fits the margin under the words", reach <= BobLayout.LINE_BOTTOM)
        // It starts at the words' top: nothing reaches above them, and the whole is at least the shell's touch size.
        assertTrue(caption + reach >= target)
        val p = BobLayout.place(w, h, Spot.CENTRE)
        assertTrue("its top stays under his feet", h - BobLayout.LINE_BOTTOM - caption >= p.feetY)
        // Words taller than a target need no reach; a tight margin caps it; it is never negative.
        assertEquals(0, heardReach(target + 10, target, BobLayout.LINE_BOTTOM))
        assertEquals(16, heardReach(caption, target, 16))
        assertEquals(0, heardReach(caption, target, -4))
        // TalkBack names what the tap stops.
        assertEquals("Cancel this question", HEARD_TAP_LABEL)
    }

    /**
     * D-7.3-b2 review: the heard sentence's words sit where a [Line.Say] caption's do, docked and not. A caption is padded
     * up by the whole bottom margin; the heard box must be too, though its tap reaches only into the room above the dock.
     */
    @Test fun theHeardSentenceSitsWhereACaptionSits() {
        val caption = 44
        // The composable's own choice (BottomLine takes lineMargin): 62 along the bottom, 16 clear over the 88 dock.
        assertEquals(LineMargin(62, 62), lineMargin(docked = false))
        assertEquals(LineMargin(104, 16), lineMargin(docked = true))
        for (docked in listOf(false, true)) {
            val (bottom, room) = lineMargin(docked)
            assertEquals("docked=$docked", bottom, heardTextBottom(caption, bottom))
            // The tap stops at the dock's top edge: never over its buttons.
            val reach = heardReach(caption, `fun`.openbob.box.ui.os.OsLayout.TARGET, room)
            assertTrue("docked=$docked reach $reach", reach <= room)
            if (docked) assertTrue(bottom - reach >= BobLayout.DOCK_H.toInt())
        }
    }

    @Test fun onThePortalHisFeetStandOnOneLineWithRoomForTheCaption() {
        val p = BobLayout.place(w, h, Spot.CENTRE)
        assertEquals(615f, p.feetY, 1.5f)
        assertTrue("head room ${p.headY}", p.headY >= 140f)
        // The caption (44 px, its box bottom 62 px over the screen's) starts well under the feet.
        assertTrue(h - 62 - 54 - p.feetY >= 20)
    }

    @Test fun besideACardBobStandsAtThirtyPercentClearOfIt() {
        val p = BobLayout.place(w, h, Spot.BESIDE)
        assertEquals(w * 0.3f, p.bodyX, 1f)
        assertTrue(p.scale < 1f)
        val right = p.left + Rig.CANVAS * p.scale
        val card = w - BobLayout.MARGIN - BobLayout.CARD_W
        assertTrue("Bob ends at $right, before the card at $card", right <= card)
        // The same feet line: he glides sideways, he does not jump.
        assertEquals(BobLayout.place(w, h, Spot.CENTRE).feetY, p.feetY, 8f)
    }

    @Test fun onASheetHeStandsOnItsTopEdgeInFullView() {
        val top = 420f
        val p = BobLayout.place(w, h, Spot.SHEET, top)
        assertEquals(top - 4f, p.feetY, 1.5f)
        assertTrue("head at ${p.headY}", p.headY >= 0f)
        assertEquals(w / 2f, p.bodyX, 1f)
    }

    @Test fun atNightHeSleepsLowerAndSmallerClearOfTheBigClock() {
        val p = BobLayout.place(w, h, Spot.NIGHT)
        assertEquals(712f, p.feetY, 1.5f)
        // The night clock's 168 px line ends at 36 + 168 = 204: his head stays well clear of it.
        assertTrue("head at ${p.headY}", p.headY >= 204f + 90f)
    }

    /** Bob OS's Home: he stands where he stands beside a card, so a card on Home never moves him. */
    @Test fun onHomeHeStandsWhereHeStandsBesideACard() {
        for ((sw, sh) in listOf(1280 to 800, 1920 to 1200, 1024 to 600)) {
            assertEquals(BobLayout.place(sw, sh, Spot.BESIDE), BobLayout.place(sw, sh, Spot.HOME))
        }
        val p = BobLayout.place(w, h, Spot.HOME)
        assertEquals(w * 0.3f, p.bodyX, 1f)
        assertEquals(BobLayout.SIDE_SCALE, p.scale, 0f)
    }

    /**
     * While Bob OS's dock is on screen his stage line stands [BobLayout.DOCK_LIFT] higher: at his own size still, his
     * caption a clear line above the dock and well under his feet, his head under the status strip, and the tallest card
     * that shares the screen with the dock (a timer's ring, about 572) between the strip and the dock.
     */
    @Test fun aboveTheDockHisStageLineIsLiftedAndHisCaptionClearsTheDock() {
        val lift = BobLayout.DOCK_LIFT
        for (spot in listOf(Spot.CENTRE, Spot.BESIDE, Spot.HOME)) {
            val plain = BobLayout.place(w, h, spot)
            val lifted = BobLayout.place(w, h, spot, lift = lift)
            assertEquals("$spot", plain.feetY - lift, lifted.feetY, 0.5f)
            assertEquals("$spot", plain.bodyX, lifted.bodyX, 0f)
            assertEquals("$spot", plain.scale, lifted.scale, 0f)
        }
        // Home is still exactly beside a card: one arriving never moves him.
        assertEquals(BobLayout.place(w, h, Spot.BESIDE, lift = lift), BobLayout.place(w, h, Spot.HOME, lift = lift))
        // The night and the peek stand on lines of their own.
        for (spot in listOf(Spot.NIGHT, Spot.PEEK)) assertEquals("$spot", BobLayout.place(w, h, spot), BobLayout.place(w, h, spot, lift = lift))
        val centre = BobLayout.place(w, h, Spot.CENTRE, lift = lift)
        assertEquals(1f, centre.scale)
        val strip = 72f
        val dockTop = h - BobLayout.DOCK_H
        val captionBottom = h - BobLayout.DOCKED_LINE_BOTTOM.toFloat()
        assertEquals("the caption's box ends a clear 16 above the dock (its descenders clear it)", dockTop - 16f, captionBottom, 0.5f)
        assertTrue("the caption starts well under his feet", captionBottom - Type.caption.lineHeight.value - centre.feetY >= 40f)
        assertTrue("his head ${centre.headY} is under the strip", centre.headY >= strip + 16f)
        val top = besideTop(w, h, 572, lift)
        assertTrue("a timer's card runs $top to ${top + 572}", top >= strip && top + 572 <= dockTop)
        assertEquals(besideTop(w, h, 300) - lift.toInt(), besideTop(w, h, 300, lift))
        // Under the bare screen nothing changes.
        assertEquals(BobLayout.place(w, h, Spot.CENTRE), BobLayout.place(w, h, Spot.CENTRE, lift = 0f))
    }

    /**
     * While an app is open he peeks from the bottom right (the dock's Home button owns the bottom left): about a third of
     * his size, his body 120 px in from the right edge, his feet on the dock's top edge, and a tap target of at least
     * 96 x 96 dp (he is the talk button there).
     */
    @Test fun inAnAppHePeeksFromTheBottomRightOnTopOfTheDock() {
        val p = BobLayout.place(w, h, Spot.PEEK)
        assertEquals(BobLayout.PEEK_SCALE, p.scale, 0f)
        assertEquals(1280f - 120f, p.bodyX, 1f)
        assertEquals(800f - BobLayout.DOCK_H, p.feetY, 1f)
        // All of him on the screen, clear of the safe margin's corner.
        assertTrue("right ${p.left + Rig.BODY_RIGHT * p.scale}", p.left + Rig.BODY_RIGHT * p.scale <= w - BobLayout.MARGIN)
        assertTrue(p.top + Rig.BODY_TOP * p.scale > h / 2f)
        val hit = p.hitBox(BobLayout.MIN_HIT)
        assertTrue("hit ${hit.width} x ${hit.height}", hit.width >= 96f && hit.height >= 96f)
        assertTrue("his body is in his tap target", hit.contains(p.bodyX, p.feetY - 100f * p.scale) && hit.contains(p.bodyX, p.headY))
        assertEquals(hit, BobLayout.hitBox(w, h, Spot.PEEK))
        // On other screens too: inside, and a target of at least 96 dp at the layout's scale.
        for ((sw, sh) in listOf(1920 to 1200, 1024 to 600, 2560 to 1600)) {
            val q = BobLayout.place(sw, sh, Spot.PEEK)
            val u = BobLayout.unit(sw, sh)
            assertTrue("$sw x $sh", q.left + Rig.BODY_RIGHT * q.scale < sw && q.feetY < sh)
            val box = BobLayout.hitBox(sw, sh, Spot.PEEK)
            assertTrue("$sw x $sh ${box.width}", box.width >= 96f * u - 0.01f && box.height >= 96f * u - 0.01f)
        }
    }

    @Test fun hisTapTargetGrowsToTheMinimumAboutHisMiddle() {
        // A tiny Bob (0.1): the box is the minimum, centred on his body's box.
        val p = Placement(100f, 100f, 0.1f)
        val box = p.hitBox(96f)
        assertEquals(96f, box.width, 1e-3f)
        assertEquals(96f, box.height, 1e-3f)
        assertEquals(100f + (Rig.BODY_LEFT + Rig.BODY_RIGHT) / 2f * 0.1f, (box.left + box.right) / 2f, 1e-3f)
        // Full size: his own box, already bigger than the minimum.
        val big = BobLayout.place(w, h, Spot.CENTRE).hitBox(96f)
        assertEquals(Rig.BODY_RIGHT - Rig.BODY_LEFT, big.width, 1e-3f)
    }

    @Test fun restingPlacesAreWholePixels() {
        for (spot in Spot.entries) {
            val p = BobLayout.place(w, h, spot, 431.7f)
            assertEquals(Math.round(p.left).toFloat(), p.left)
            assertEquals(Math.round(p.top).toFloat(), p.top)
        }
    }

    /**
     * The captions follow how much of his voice has been heard, never the time since he began (PR #1469 review): Bob
     * plays 1 s, waits 4 s for the rest of a streamed reply, and only then do its words land and the captions mount.
     */
    @Test fun captionsThatMountAfterAGapShowTheLineBeingHeard() {
        val lines = Speech.lines("Hi friend! Guess what? Stars twinkle. Want more?")
        assertEquals(listOf(1_200L, 1_200L, 1_200L, 1_200L), lines.map(Speech::holdMs))
        // 5 s since he began, 1 s of it heard: the first line, not the last.
        val clock = Speech.Clock()
        assertEquals(0, Speech.lineAt(lines, clock.at(heardMs = 1_000)))
        // The gap goes on after they mount (nothing more heard): the line holds.
        for (frame in 1..120) assertEquals("frame $frame", 0, Speech.lineAt(lines, clock.at(heardMs = 1_000)))
        // His voice is back: each line as its words are heard.
        assertEquals(1, Speech.lineAt(lines, clock.at(heardMs = 1_200)))
        assertEquals(2, Speech.lineAt(lines, clock.at(heardMs = 2_400)))
        // A stopped reply (0 heard) keeps its line as it fades out.
        assertEquals(2, Speech.lineAt(lines, clock.at(heardMs = 0)))
        // Words up before his voice (a reply spoken whole): the first line until he is heard.
        val early = Speech.Clock()
        assertEquals(0L, early.at(heardMs = 0))
        assertEquals(1, Speech.lineAt(lines, early.at(heardMs = Speech.holdMs(lines[0]))))
    }

    @Test fun theReplyShowsOneShortLineAtATime() {
        assertEquals(listOf("Your favourite colour is green.", "Great choice!", "Want another?"),
            Speech.lines("  Your favourite colour is green.  Great choice! Want another?"))
        val long = "It should be sunny this afternoon, with a light breeze and warm air until the evening."
        val lines = Speech.lines(long)
        assertTrue(lines.toString(), lines.size >= 2)
        for (l in lines) assertTrue("'$l' is ${l.length}", l.length <= Speech.MAX)
        // Split at the clause, not mid-phrase; nothing lost.
        assertEquals("It should be sunny this afternoon,", lines.first())
        assertEquals(long, lines.joinToString(" "))
        // No clause in reach: between words, never inside one.
        val plain = Speech.lines("The weather today is sunny with a light breeze and it stays warm")
        assertEquals("The weather today is sunny with a light", plain.first())
        assertEquals(emptyList<String>(), Speech.lines("   "))
    }

    @Test fun aLineNeverShowsBeforeTheOnesBeforeItHaveBeenSaid() {
        val lines = Speech.lines("Hi there. This is a slightly longer second sentence. Bye!")
        assertEquals(0, Speech.lineAt(lines, 0))
        val second = Speech.nextAt(lines, 0)
        assertEquals(Speech.holdMs(lines[0]), second)
        assertEquals(0, Speech.lineAt(lines, second - 1))
        assertEquals(1, Speech.lineAt(lines, second))
        assertEquals(2, Speech.lineAt(lines, 600_000))
        assertEquals(Long.MAX_VALUE, Speech.nextAt(lines, 2))
        // About 14 characters a second, never under 1.2 s a line.
        assertEquals(1_200L, Speech.holdMs("Hi."))
        assertEquals(72L * 40, Speech.holdMs("x".repeat(40)))
    }
}
