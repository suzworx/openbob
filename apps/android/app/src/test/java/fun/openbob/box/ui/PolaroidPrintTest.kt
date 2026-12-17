package `fun`.openbob.box.ui

import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.Pose
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The PolaroidPrint (data/bob-ds-v2 PolaroidPrint): right after the shot the photo stands beside Bob as a paper print,
 * with one line saying how its trip to the chat went; the camera has closed by then.
 */
class PolaroidPrintTest {
    private val shot = Selfie("selfie-1", countdownS = 3, previewS = 4, stage = SelfieStage.PREVIEW, caption = BoxMachine.SELFIE_SENDING)

    @Test fun thePrintTakesOverFromTheCameraOnceThereIsAPhoto() {
        assertEquals(SelfieView.NONE, selfieView(null, hasPhoto = false))
        for (stage in listOf(SelfieStage.COUNTDOWN, SelfieStage.CAPTURING)) {
            assertEquals(SelfieView.CAMERA, selfieView(shot.copy(stage = stage), hasPhoto = false))
        }
        assertEquals(SelfieView.PRINT, selfieView(shot, hasPhoto = true))
        // A screen that opens on the preview without the photo (a restart) keeps the camera's view until it ends.
        assertEquals(SelfieView.CAMERA, selfieView(shot, hasPhoto = false))
    }

    /** E-10-b: the shot waits in the review with its photo in hand; without one there is nothing to review. */
    @Test fun theReviewShowsThePhotoWhileNobodyHasChosen() {
        val reviewing = shot.copy(stage = SelfieStage.REVIEW, caption = null)
        assertEquals(SelfieView.REVIEW, selfieView(reviewing, hasPhoto = true))
        assertEquals(SelfieView.CAMERA, selfieView(reviewing, hasPhoto = false))
        // Only the review: every other stage keeps the flow it had.
        for (stage in listOf(SelfieStage.PENDING, SelfieStage.ASKING, SelfieStage.COUNTDOWN, SelfieStage.CAPTURING)) {
            assertEquals("$stage", SelfieView.CAMERA, selfieView(shot.copy(stage = stage), hasPhoto = true))
        }
        assertEquals(SelfieView.PRINT, selfieView(shot, hasPhoto = true))
    }

    /** The quiet line counts down only while the review waits, and never reads 0 or a minus. */
    @Test fun theWaitingCueCountsDownOnlyInTheReview() {
        val until = 1_000_000L + BoxMachine.REVIEW_KEEP_MS
        val reviewing = shot.copy(stage = SelfieStage.REVIEW, reviewUntilMs = until, caption = null)
        assertEquals("I'll keep it in 10…", reviewCue(reviewing, 1_000_000L))
        assertEquals("I'll keep it in 6…", reviewCue(reviewing, 1_000_000L + 4_000L))
        assertEquals("I'll keep it in 1…", reviewCue(reviewing, until - 1))
        assertEquals(1, reviewLeft(until, until + 60_000L))
        for (stage in SelfieStage.entries) if (stage != SelfieStage.REVIEW) {
            assertNull("$stage", reviewCue(shot.copy(stage = stage, reviewUntilMs = until), 1_000_000L))
        }
        assertNull("no selfie", reviewCue(null, 1_000_000L))
    }

    /** The review's two words, the primary first, as the update sheet's buttons are; the quiet one never gets the accent. */
    @Test fun theReviewsActionsAreKeepFirstThenRetake() {
        assertEquals(listOf("Keep", "Retake"), ReviewAction.entries.map { it.label })
        assertEquals(listOf(true, false), ReviewAction.entries.map { it.primary })
        assertEquals(Bob.yellow, pillFill(ReviewAction.KEEP.primary))
        assertEquals(Bob.ink.copy(alpha = 0.08f), pillFill(ReviewAction.RETAKE.primary))
    }

    /** The review's paper is the print's photo over a taller band, and both fit the screen beside Bob. */
    @Test fun theReviewsPaperFitsTheScreenWithRoomUnderIt() {
        assertEquals(488, reviewHeight())
        assertTrue("the band holds its line and its two pills", reviewHeight() > printHeight())
        val top = besideTop(1280, 800, printHeight())
        assertTrue("the review's top is the print's, so the photo never moves", top + reviewHeight() <= 800 - BobLayout.MARGIN)
        assertTrue(top >= BobLayout.MARGIN)
    }

    @Test fun itsLineSaysHowTheTripToTheChatWent() {
        assertEquals(PrintLine.SENDING, printLine(BoxMachine.SELFIE_SENDING))
        assertEquals(PrintLine.SENT, printLine(BoxMachine.SELFIE_SENT))
        assertEquals(PrintLine.NOT_SENT, printLine(BoxMachine.SELFIE_NOT_SENT))
        assertEquals(PrintLine.WAITING, printLine(BoxMachine.SELFIE_WAITING))
        assertEquals("Saving it to Photos…", PrintLine.SENDING.text)
        assertEquals("Saved to Photos!", PrintLine.SENT.text)
        // The machine's longer line is the caption's; the print's band holds 28 characters at 36 px.
        assertEquals("That didn't send. Try again?", PrintLine.NOT_SENT.text)
        assertEquals("I'll send it when we're back", PrintLine.WAITING.text)
        for (line in PrintLine.entries) assertTrue(line.text, line.text.length <= 28)
    }

    @Test fun onlySendingIsQuietOnlySentHasTheCheckAndNothingIsCoral() {
        assertEquals(Bob.slate, PrintLine.SENDING.ink)
        assertEquals(Bob.ink, PrintLine.SENT.ink)
        assertEquals(Bob.ink, PrintLine.NOT_SENT.ink)
        assertEquals(Bob.slate, PrintLine.WAITING.ink)
        assertEquals(listOf(PrintLine.SENT), PrintLine.entries.filter { it.check })
        assertTrue(PrintLine.entries.none { it.ink == Bob.coral })
    }

    @Test fun aScreenReaderHearsWhereThePhotoWent() {
        assertEquals("Your selfie, saving it to Photos", PrintLine.SENDING.description)
        assertEquals("Your selfie, saved to Photos", PrintLine.SENT.description)
        assertEquals("Your selfie, not sent", PrintLine.NOT_SENT.description)
        assertEquals("Your selfie, waiting to send", PrintLine.WAITING.description)
    }

    /** The photo never outlives the print (review, 2026-11-27): the last one shows while it fades, then nothing is kept. */
    @Test fun theLastPrintIsKeptOnlyUntilItHasGone() {
        val held = Holder<String>()
        assertEquals("photo", held.keep("photo", gone = false))
        assertEquals("photo", held.keep(null, gone = false))
        assertNull(held.keep(null, gone = true))
        assertNull(held.value)
        assertEquals("next", held.keep("next", gone = false))
    }

    @Test fun bobTurnsThoughtfulOnlyWhenThePhotoDidNotSend() {
        assertEquals(Pose.THOUGHTFUL, screenPose(null, PrintLine.NOT_SENT))
        for (line in listOf(PrintLine.SENDING, PrintLine.SENT, null)) assertNull("$line", screenPose(null, line))
        // A feeling the server asked for wins.
        assertEquals(Pose.PLAYFUL, screenPose(Pose.PLAYFUL, PrintLine.NOT_SENT))
    }

    @Test fun thePrintIsA16By9PhotoOnPaperBesideBob() {
        // 560 wide; the photo 24 in at the top and sides (512 x 288), an 80 px band under it.
        assertEquals(560, PRINT_W)
        assertEquals(392, printHeight())
        // Its right edge on the safe margin, centred on Bob's torso line as he stands beside it, inside the safe area.
        val bob = BobLayout.place(1280, 800, Spot.BESIDE)
        val top = besideTop(1280, 800, printHeight())
        assertEquals(bob.feetY - 250 * bob.scale, top + printHeight() / 2f, 1f)
        assertTrue(top >= BobLayout.MARGIN && top + printHeight() <= 800 - BobLayout.MARGIN)
    }
}
