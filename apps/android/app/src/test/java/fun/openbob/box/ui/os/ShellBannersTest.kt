package `fun`.openbob.box.ui.os

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Unpinned
import `fun`.openbob.box.ui.os.components.DISMISS
import `fun`.openbob.box.ui.os.components.OFFLINE_LINE
import `fun`.openbob.box.ui.os.components.STOP
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration

/**
 * C-19-i: the shell's banner stack shows [OsModel.alerts], not only the Undo banner. An alert's X sends its own id to
 * onDismissAlert (OsEvent.DismissAlert), the Undo banner still undoes and its X keeps the unpin, and a tap on an empty spot
 * beside the stack still reaches the stage's handler around it (KeptGuardTest's style, on the Portal's screen).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class ShellBannersTest {
    private val note = Alert("n1", AlertKind.INFO, "Family note", body = "Back at six", atMs = 10)
    private val baby = Alert("b1", AlertKind.BABY, "Baby's awake", atMs = 5)
    private val unpin = Unpinned("app:timers", at = 1, untilMs = 99)

    @Test fun anAlertShowsAndItsXDismissesItById() {
        val r = render(OsModel(alerts = listOf(note)))
        assertTrue(r.words().toString(), r.words().any { "Family note" in it })
        r.dismiss()
        assertEquals(listOf("n1"), r.dismissed)
        assertEquals(emptyList<Boolean>(), r.undos)
    }

    /** Row 15.4: the remote notice shows while someone controls the box from afar, and its Stop is the person's. */
    @Test fun theRemoteNoticeShowsWhileSomeoneControlsTheBoxAndStopEndsIt() {
        val r = render(OsModel(remote = "Sam"))
        assertTrue(r.words().toString(), r.words().any { "Sam is controlling Bob remotely" in it })
        r.click(STOP)
        assertEquals(1, r.stops)
    }

    /**
     * Review of C-15.4-d: the notice has its own slot under the banners, never over the first one. An urgent alert and the
     * notice both show, and a real tap on the alert's X and on the notice's Stop each reach their own handler.
     */
    @Test fun anUrgentAlertAndTheRemoteNoticeBothShowAndBothAreTappable() {
        val urgent = Alert("u1", AlertKind.URGENT, "Smoke in the kitchen", atMs = 4)
        val r = render(OsModel(alerts = listOf(urgent), remote = "Sam"))
        assertTrue(r.words().toString(), r.words().any { "Smoke in the kitchen" in it })
        assertTrue(r.words().toString(), r.words().any { "Sam is controlling Bob remotely" in it })
        r.tapOn(DISMISS)
        assertEquals(listOf("u1"), r.dismissed)
        assertEquals(0, r.stops)
        val r2 = render(OsModel(alerts = listOf(urgent), remote = "Sam"))
        r2.tapOn(STOP)
        assertEquals(1, r2.stops)
        assertEquals(emptyList<String>(), r2.dismissed)
    }

    @Test fun noRemoteNoticeWhileNobodyControlsTheBox() {
        val r = render(OsModel())
        assertTrue(r.words().toString(), r.words().none { "remotely" in it })
    }

    @Test fun theUndoBannerStillUndoesAndItsXKeepsTheUnpin() {
        val r = render(OsModel(undo = unpin))
        r.click(UNDO)
        assertEquals(listOf(true), r.undos)
        r.dismiss()
        assertEquals(listOf(true, false), r.undos)
        assertEquals(emptyList<String>(), r.dismissed)
    }

    @Test fun urgentAlertsLeadTheUndoBannerWhichLeadsTheRest() {
        val ids = shellBanners(OsModel(alerts = listOf(baby, note), undo = unpin)).map { it.id }
        assertEquals(listOf("b1", "undo:app:timers", "n1"), ids)
    }

    /** C-19-j: under the night's calm an INFO (or TIMER) alert waits; a wake (calm off) shows it again. */
    @Test fun underTheCalmAnInfoAlertWaitsUntilAWake() {
        val timer = Alert("t1", AlertKind.TIMER, "Pasta", atMs = 8)
        val os = OsModel(alerts = listOf(note, timer))
        assertEquals(emptyList<String>(), shellBanners(os, calm = true).map { it.id })
        assertEquals(listOf("n1", "t1"), shellBanners(os, calm = false).map { it.id })
    }

    /** C-19-j: urgent and baby alerts always show, even under the calm. */
    @Test fun underTheCalmABabyOrUrgentAlertStillShows() {
        val urgent = Alert("u1", AlertKind.URGENT, "Smoke", atMs = 4)
        assertEquals(listOf("b1", "u1"), shellBanners(OsModel(alerts = listOf(baby, urgent, note)), calm = true).map { it.id })
    }

    /** E-11.3-a (1): a baby alert has its own colour (the lilac baby tone, no other kind's) and its own glyph, the baby. */
    @Test fun aBabyAlertHasItsOwnColourAndGlyph() {
        val others = listOf(AlertKind.INFO, AlertKind.TIMER, AlertKind.URGENT).map { alertBanner(Alert(it.name, it, "x"), NotificationPrivacy.FULL) }
        val spec = alertBanner(baby, NotificationPrivacy.FULL)
        assertEquals(Tone.BABY, spec.tone)
        assertEquals(OsColor.baby, spec.tone.color())
        assertEquals(OsIcons.baby, spec.icon)
        assertTrue(others.none { it.tone.color() == OsColor.baby || it.icon == OsIcons.baby })
    }

    /** E-11.3-a (2): the baby's banner never times out on screen; only a touch (its Dismiss) takes it away. */
    @Test fun aBabyBannerStaysUntilTouched() {
        val r = render(OsModel(alerts = listOf(baby), notificationPrivacy = NotificationPrivacy.FULL))
        r.idle(Duration.ofMinutes(10))
        assertTrue(r.words().toString(), r.words().any { "Baby's awake" in it })
        r.dismiss()
        assertEquals(listOf("b1"), r.dismissed)
    }

    /** E-11.3-a (3): under the night's calm the baby's banner is on screen while an info one waits. */
    @Test fun aBabyBannerShowsUnderTheNightsCalm() {
        val r = render(OsModel(alerts = listOf(baby, note), notificationPrivacy = NotificationPrivacy.FULL), calm = true)
        assertTrue(r.words().toString(), r.words().any { "Baby's awake" in it })
        assertTrue(r.words().toString(), r.words().none { "Family note" in it })
    }

    /** E-11.3-a (4): a screen reader hears a baby alert assertively, an info one politely. */
    @Test fun aBabyAlertIsAnAssertiveLiveRegionAndInfoIsPolite() {
        val full = NotificationPrivacy.FULL
        assertEquals(LiveRegionMode.Assertive, render(OsModel(alerts = listOf(baby), notificationPrivacy = full)).liveRegionOf("Baby's awake"))
        assertEquals(LiveRegionMode.Polite, render(OsModel(alerts = listOf(note), notificationPrivacy = full)).liveRegionOf("Family note"))
    }

    @Test fun underPrivateNeitherAnAlertsTitleNorItsBodyReachesTheScreenReader() {
        val secret = Alert("s1", AlertKind.INFO, "Grandma Rose", body = "Your results are in", atMs = 10)
        val r = render(OsModel(alerts = listOf(secret), notificationPrivacy = NotificationPrivacy.PRIVATE))
        val words = r.words()
        assertTrue(words.toString(), words.none { "Grandma" in it || "results" in it })
        assertTrue(words.toString(), words.any { it == "Message" })
        assertTrue(words.toString(), words.any { it == "New message" })
    }

    @Test fun anAlertWhoseIdLooksLikeTheUndoBannersIsStillDismissedAsAnAlert() {
        val r = render(OsModel(alerts = listOf(Alert("undo:x", AlertKind.INFO, "Hi", atMs = 10))))
        r.dismiss()
        assertEquals(listOf("undo:x"), r.dismissed)
        assertEquals(emptyList<Boolean>(), r.undos)
    }

    @Test fun anEmptySpotBesideTheStackReachesTheStage() {
        val r = render(OsModel(alerts = listOf(note), undo = unpin))
        r.tap(40f, 120f)
        r.tap(r.view.width / 2f, r.view.height - 40f)
        assertEquals("taps that reached the stage's handler", 2, r.stage)
        assertEquals(emptyList<String>(), r.dismissed)
    }

    /** The remote notice under the stack takes only its own card: a tap beside it still reaches the stage. */
    @Test fun anEmptySpotBesideTheStackAndTheRemoteNoticeReachesTheStage() {
        val r = render(OsModel(alerts = listOf(note), remote = "Sam"))
        val stop = r.boundsOf(STOP)
        r.tap(40f, stop.center.y)
        r.tap(r.view.width - 40f, stop.center.y)
        r.tap(r.view.width / 2f, r.view.height - 40f)
        assertEquals("taps that reached the stage's handler", 3, r.stage)
        assertEquals(0, r.stops)
        assertEquals(emptyList<String>(), r.dismissed)
    }

    /** E-17-c: while the box is offline its banner says what still works; back online it is gone. */
    @Test fun theOfflineBannerShowsOnlyWhileOffline() {
        assertTrue(render(OsModel(), offline = true).words().any { it == OFFLINE_LINE })
        assertTrue(render(OsModel(), offline = false).words().none { it == OFFLINE_LINE })
    }

    /**
     * E-17-c: the offline banner stacks last, under an urgent alert and the remote notice, never over them: the alert's X
     * and the notice's Stop still take their own taps, and a tap on the banner's words (it has no action) reaches the stage.
     */
    @Test fun theOfflineBannerStacksUnderAnAlertAndTheRemoteNoticeAndTakesNoTouch() {
        val urgent = Alert("u1", AlertKind.URGENT, "Smoke in the kitchen", atMs = 4)
        val r = render(OsModel(alerts = listOf(urgent), remote = "Sam"), offline = true)
        val line = r.textBounds(OFFLINE_LINE)
        assertTrue("under the alert", line.top >= r.boundsOf(DISMISS).bottom)
        assertTrue("under the remote notice", line.top >= r.boundsOf(STOP).bottom)
        r.tapOn(DISMISS)
        assertEquals(listOf("u1"), r.dismissed)
        r.tap(line.center.x, line.center.y)
        assertEquals("the banner's tap reached the stage", 1, r.stage)
        assertEquals(0, r.stops)
    }

    private class Rendered(val view: ComposeView) {
        val dismissed = mutableListOf<String>()
        val undos = mutableListOf<Boolean>()
        var stage = 0
        var stops = 0
        private val looper = shadowOf(Looper.getMainLooper())

        private fun root(): SemanticsNode = (view.getChildAt(0) as RootForTest).semanticsOwner.unmergedRootSemanticsNode
        private fun all(n: SemanticsNode = root()): List<SemanticsNode> = listOf(n) + n.children.flatMap(::all)

        fun words(): List<String> = all().flatMap { n -> n.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } }

        fun idle(d: Duration) = looper.idleFor(d)

        /** The live region of the node that holds (or merges in) the words [text]. */
        fun liveRegionOf(text: String): LiveRegionMode = all().first { n -> n.config.getOrNull(SemanticsProperties.LiveRegion) != null &&
            all(n).any { c -> c.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == text } } }
            .config[SemanticsProperties.LiveRegion]

        /** The top banner's Dismiss (its X, as a screen reader finds it). */
        fun dismiss() {
            val action = all().firstNotNullOf { n -> n.config.getOrNull(SemanticsActions.CustomActions)?.firstOrNull { it.label == DISMISS } }
            action.action()
            looper.idleFor(Duration.ofSeconds(1))
        }

        fun click(label: String) {
            // The button's click sits on the node around its label (unmerged tree).
            val node = all().first { n -> n.config.getOrNull(SemanticsActions.OnClick) != null &&
                all(n).any { c -> c.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == label } } }
            node.config[SemanticsActions.OnClick].action!!.invoke()
            looper.idleFor(Duration.ofSeconds(1))
        }

        /** Where the clickable carrying [label] (its words or its content description) sits, the innermost one. */
        fun boundsOf(label: String): Rect = all().filter { n -> n.config.getOrNull(SemanticsActions.OnClick) != null &&
            all(n).any { c -> c.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == label } ||
                c.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty().any { it == label } } }
            .minBy { it.boundsInRoot.width * it.boundsInRoot.height }.boundsInRoot

        /** Where the words [text] are drawn. */
        fun textBounds(text: String): Rect = all().first { n -> n.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == text } }.boundsInRoot

        /** A real touch at the centre of [label]'s clickable: whatever is drawn on top there takes it. */
        fun tapOn(label: String) = boundsOf(label).center.let { tap(it.x, it.y) }

        fun tap(x: Float, y: Float) {
            val t = SystemClock.uptimeMillis()
            view.dispatchTouchEvent(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0))
            view.dispatchTouchEvent(MotionEvent.obtain(t, t + 40, MotionEvent.ACTION_UP, x, y, 0))
            looper.idleFor(Duration.ofSeconds(1))
        }
    }

    private fun render(os: OsModel, offline: Boolean = false, calm: Boolean = false): Rendered {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        lateinit var r: Rendered
        val view = ComposeView(activity)
        r = Rendered(view)
        view.setContent {
            Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onTap = { r.stage++ }) }) {
                ShellTop(shellBanners(os, calm), os.undo?.let(::undoId), onUndo = { r.undos += it }, onDismissAlert = { r.dismissed += it },
                    os.remote, onStopRemote = { r.stops++ }, reduced = true, Modifier.align(Alignment.TopCenter), offline = offline)
            }
        }
        activity.setContentView(view)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))
        return r
    }
}
