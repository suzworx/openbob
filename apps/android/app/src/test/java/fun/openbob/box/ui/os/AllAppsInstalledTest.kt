package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.InstalledApp
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * D-1.3-c: All apps' Installed apps section. A tap asks to launch the app's package (OsMachine.LAUNCH, which OsMachine
 * turns into OsEffect.Launch); the list is read once as the surface opens; a guest never sees the section.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class AllAppsInstalledTest {
    private val gone = ArrayList<Pair<String, String?>>()
    @Volatile private var reads = 0
    @Volatile private var onMain = true
    /** Counted down by the installed-apps provider: the IO read has run. */
    private val read = CountDownLatch(1)
    private val looper = shadowOf(Looper.getMainLooper())
    private lateinit var view: ComposeView

    /** The guest of the model the composition last applied (SideEffect runs once a frame's changes are in the tree). */
    @Volatile private var composedGuest: String? = null

    private fun show(os: OsModel) = show(mutableStateOf(os))

    private fun show(state: MutableState<OsModel>) {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        view = ComposeView(activity).apply {
            setContent {
                CompositionLocalProvider(LocalInstalledApps provides { reads++; onMain = Looper.myLooper() == Looper.getMainLooper(); read.countDown(); APPS }) {
                    val os = state.value
                    AppsApp(os, BOX, { t, v -> gone += t to v })
                    SideEffect { composedGuest = os.guest }
                }
            }
        }
        activity.setContentView(view)
        // Compose the first frame, which starts the read on the IO dispatcher.
        looper.idleFor(Duration.ofSeconds(1))
        if (state.value.guest != null) return // a guest's All apps never reads
        // Wait for the read itself (no real-time polling), then let its result compose (bounded).
        assertTrue("the installed-apps read never ran", read.await(5, TimeUnit.SECONDS))
        for (i in 0 until 50) { looper.idleFor(Duration.ofMillis(100)); if (INSTALLED_TITLE in words()) return }
    }

    private fun root(): SemanticsNode = (view.getChildAt(0) as RootForTest).semanticsOwner.unmergedRootSemanticsNode
    private fun all(n: SemanticsNode = root()): List<SemanticsNode> = listOf(n) + n.children.flatMap(::all)
    private fun texts(n: SemanticsNode) = all(n).flatMap { c -> c.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } }
    private fun words(): List<String> = texts(root())

    private fun click(label: String) {
        val node = all().last { n -> n.config.getOrNull(SemanticsActions.OnClick) != null && label in texts(n) }
        node.config[SemanticsActions.OnClick].action!!.invoke()
        looper.idleFor(Duration.ofSeconds(1))
    }

    @Test fun tappingAnInstalledAppAsksToLaunchIt() {
        show(HOUSEHOLD)
        assertTrue(words().toString(), INSTALLED_TITLE in words())
        click("Zoo Tycoon")
        assertEquals(listOf(OsMachine.LAUNCH to "com.example.zoo"), gone)
        assertEquals("read once as All apps opens, not on every frame", 1, reads)
        assertFalse("read off the main thread", onMain)
    }

    @Test fun aGuestNeverSeesTheSection() {
        show(HOUSEHOLD.copy(guest = "Grandma"))
        assertFalse(words().toString(), INSTALLED_TITLE in words() || "Zoo Tycoon" in words())
        assertEquals("a guest's All apps never reads the household's apps", 0, reads)
    }

    /**
     * D-1.3-c2: guest mode starting while All apps shows takes the section away on the same frame that composes it, never
     * one frame later when the old list's producer catches up. Checked after every main-looper task.
     */
    @Test fun guestModeHidesTheSectionTheFrameItStarts() {
        val state = mutableStateOf(HOUSEHOLD)
        show(state)
        assertTrue(words().toString(), INSTALLED_TITLE in words())
        state.value = HOUSEHOLD.copy(guest = "Grandma")
        Snapshot.sendApplyNotifications()
        repeat(200) {
            if (!looper.isIdle) looper.runOneTask() else looper.idleFor(Duration.ofMillis(16))
            if (composedGuest != null) assertFalse("frame ${it}: ${words()}", INSTALLED_TITLE in words() || "Zoo Tycoon" in words())
        }
        assertEquals("Grandma", composedGuest)
    }

    private companion object {
        val BOX = BoxModel(screen = Screen.Ready, hasToken = true)
        val HOUSEHOLD = OsModel(enabledApps = Catalog.appIds)
        val APPS = listOf(InstalledApp("Atlas", "com.example.atlas"), InstalledApp("Zoo Tycoon", "com.example.zoo"))
    }
}
