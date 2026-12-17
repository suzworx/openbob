package `fun`.openbob.box.ui

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import `fun`.openbob.box.BoxEvent
import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Effect
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * E-10-b: the review on screen ([PolaroidPrint]'s paper) is the machine's own choice, reached by a tap. The real
 * [fun.openbob.box.ui.BoxView] is hosted at the Portal Go's size, every tap goes through [BoxMachine] as
 * [fun.openbob.box.BoxController]'s dispatch does, and the clock is pinned, so the waiting line reads the same here as
 * in a render.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
class SelfieReviewUiTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private var scenario: ActivityScenario<ComponentActivity>? = null

    private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef")
    /** The screen as the review shows it. */
    private var model by mutableStateOf(review())
    /** The photo's trip to the chat: one upload per review, however many taps land on Keep. */
    private var sends = 0
    /** The screen's own tap ([BoxView]'s onTap): a stray one in the review must reach the machine and decide nothing. */
    private var taps = 0
    private var fx: List<Effect> = emptyList()

    private fun dispatch(event: BoxEvent) {
        val step = machine.step(model, event, CLOCK_AT, null)
        model = step.model
        fx = step.effects
        sends += step.effects.count { it is Effect.UploadPhoto }
    }

    @Test
    fun aTapOnKeepSendsThePhotoOnce() {
        show()
        rule.onNodeWithText(CUE).assertExists()

        rule.onNodeWithText(KEEP).performClick()
        rule.waitForIdle()
        assertEquals("the tap reached Keep: the photo is on its way", SelfieStage.PREVIEW, model.selfie?.stage)
        assertEquals("one upload for one review", 1, sends)
        assertTrue("it went up as the preview's own upload", fx.any { it is Effect.UploadPhoto })

        // The buttons are the review's: with it gone, no second tap can land on them.
        rule.onNodeWithText(KEEP).assertDoesNotExist()
        rule.onNodeWithText(RETAKE).assertDoesNotExist()
        rule.onNodeWithText(CUE).assertDoesNotExist()
        // The print's own band replaces them, and a screen reader hears where the photo went.
        rule.onNodeWithContentDescription(PrintLine.SENDING.description).assertExists()

        // And a second Keep, should one ever be dispatched, decides nothing (E-10-a: one photo, one upload).
        dispatch(BoxEvent.SelfieKeep)
        assertEquals("a second Keep sends nothing", 1, sends)
        assertEquals(SelfieStage.PREVIEW, model.selfie?.stage)
    }

    @Test
    fun aTapOnRetakeCountsDownForANewShotAndSendsNothing() {
        show()

        rule.onNodeWithText(RETAKE).performClick()
        rule.waitForIdle()
        assertEquals("back to the count", SelfieStage.COUNTDOWN, model.selfie?.stage)
        assertEquals("the discarded shot is never sent", 0, sends)
        assertTrue("the camera opens again for the new shot", fx.any { it is Effect.StartSelfieCamera })
        assertTrue(fx.none { it is Effect.UploadPhoto })
        // With the review gone the countdown's own overlay takes the screen back.
        rule.onNodeWithText(KEEP).assertDoesNotExist()
        rule.onNodeWithText(CUE).assertDoesNotExist()
    }

    @Test
    fun aTapAnywhereElseInTheReviewDecidesNothing() {
        show()

        // The screen's own tap, away from both pills: it reaches the machine and leaves the review exactly as it was.
        rule.onRoot().performClick()
        rule.waitForIdle()
        assertEquals("the tap reached the screen", 1, taps)
        assertEquals(SelfieStage.REVIEW, model.selfie?.stage)
        assertEquals(0, sends)
        rule.onNodeWithText(KEEP).assertExists()
        rule.onNodeWithText(RETAKE).assertExists()
        rule.onNodeWithText(CUE).assertExists()
    }

    @Test
    fun theWaitingCueIsOnlyInTheReview() {
        show()
        rule.onNodeWithText(CUE).assertExists()

        // Keep ends the review: the print's own line replaces the countdown, and nothing else counts down on screen.
        rule.onNodeWithText(KEEP).performClick()
        rule.waitForIdle()
        rule.onNodeWithText(CUE).assertDoesNotExist()
        rule.onNodeWithContentDescription(PrintLine.SENDING.description).assertExists()
    }

    /** The review as the machine leaves it after a shot: photo in hand, ten quiet seconds to choose. */
    private fun review() = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true,
        selfie = Selfie("selfie-1", countdownS = 3, previewS = 4, stage = SelfieStage.REVIEW,
            reviewUntilMs = CLOCK_AT + BoxMachine.REVIEW_KEEP_MS))

    /**
     * Hosts [BoxView] in a plain ComponentActivity, registered here (the unit tests have no merged test manifest),
     * with Bob's clock and the wall clock pinned: his frame loop and the waiting line stand still, as in a render.
     */
    private fun show() {
        val app = RuntimeEnvironment.getApplication()
        val host = ComponentName(app, ComponentActivity::class.java)
        shadowOf(app.packageManager).addActivityIfNotPresent(host)
        shadowOf(app.packageManager).addIntentFilterForActivity(host,
            IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        scenario = ActivityScenario.launch(ComponentActivity::class.java).onActivity { activity ->
            activity.setContent {
                Pinned(PinnedTime(T0)) {
                    WithPhoto { photo ->
                        BoxView(model, LIVE.copy(selfiePhoto = photo), onTap = { taps++; dispatch(BoxEvent.Tap) },
                            onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {}, visuals = { BoxVisuals() },
                            onSelfieKeep = { dispatch(BoxEvent.SelfieKeep) }, onSelfieRetake = { dispatch(BoxEvent.SelfieRetake) })
                    }
                }
            }
        }
        rule.waitForIdle()
    }

    /**
     * The whole box keeps Bob's frame loop running, so Compose's shared main dispatcher always has a frame queued; a
     * looper cleared under it starves every later Compose test in this sandbox. Close the host, then let the last frames run.
     */
    @After
    fun drained() {
        scenario?.close()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    private companion object {
        /** The render clock (ShotClock): the pinned wall time the waiting line counts down from. */
        private const val T0 = 1_000_000_000L
        private val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
        const val KEEP = "Keep"
        const val RETAKE = "Retake"
        const val CUE = "I'll keep it in 10…"
    }
}
