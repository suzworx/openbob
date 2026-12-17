package `fun`.openbob.box.ui

import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.ui.os.modeIcon
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.components.BatteryState
import `fun`.openbob.box.ui.os.components.Dock
import `fun`.openbob.box.ui.os.components.DockItem
import `fun`.openbob.box.ui.os.components.MAX_PINS
import `fun`.openbob.box.ui.os.components.PrivacyState
import `fun`.openbob.box.ui.os.components.StatusStrip
import `fun`.openbob.box.ui.os.components.WifiState
import com.android.resources.Density
import com.android.resources.Keyboard
import com.android.resources.KeyboardState
import com.android.resources.Navigation
import com.android.resources.ScreenOrientation
import com.android.resources.ScreenRatio
import com.android.resources.ScreenSize
import com.android.resources.TouchScreen
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * Bob's box in a split half (D-40.2-j, docs/plans/evidence/40.2/mock-split-2026-12-02.md (d)): 635 x 800 dp, portrait.
 * Home and pairing rendered with the real status strip and dock into build/bob-screens (narrow-*.png), and measured: Bob
 * body-centred in the upper area, the caption and the pairing card clear under him, the mode chip a glyph, the dock's
 * buttons glyphs that fit between the margins. The 1280 x 800 layout is untouched ([BoxScreenShots]).
 */
class NarrowShots {
    @get:Rule
    val paparazzi = Paparazzi(deviceConfig = HALF, theme = "android:Theme.Material.NoActionBar.Fullscreen",
        snapshotHandler = BoxScreenShots.Shots, useDeviceResolution = true)

    private val live = Live(wakePhrase = "Hey Bob", batteryPct = 82)
    private val ready = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)

    private val frame = Frame(forward = true, rest = Spot.HOME, surface = {},
        dock = { shown ->
            if (shown) Box(Modifier.align(Alignment.BottomCenter)) {
                Dock(PINS, onHome = {}, onItem = {}, onRecents = {}, onTalk = null)
            }
        },
        strip = { chrome ->
            if (chrome.dot) StatusStrip("8:38", null, "Hands-free", PrivacyState(micOn = true, cameraOn = false), WifiState.CONNECTED, null,
                BatteryState(82, false), null, noisy = false, onTap = {}, dotOnly = !chrome.strip, modeIcon = modeIcon(Mode.HANDS_FREE))
        })

    @Test
    fun halfWindow() {
        shot("narrow-home", ready.copy(lastNotice = "I can't reach the internet right now"))
        shot("narrow-pairing", BoxModel(screen = Screen.Pairing("BXQK-7MRT", "https://heybob.xyz/pair", CLOCK_AT + 600_000)))
        val sent = Selfie("selfie-1", countdownS = 3, previewS = 4, stage = SelfieStage.PREVIEW, countdownAtMs = CLOCK_AT, seen = true,
            previewUntilMs = CLOCK_AT + 4_000, caption = BoxMachine.SELFIE_SENT)
        shot("narrow-print", ready.copy(selfie = sent), withPhoto = true)

        val bob = BobLayout.place(W, H, Spot.HOME, lift = dockLift(true, W, H))
        // Body-centred, in the upper area, under the strip.
        assertTrue("bob centred", kotlin.math.abs(bob.bodyX - W / 2f) <= 1f)
        assertTrue("bob under the strip", bob.headY >= OsLayout.STRIP_H)
        assertTrue("bob in the upper area", bob.feetY <= H * 0.6f)

        // The caption's paper words sit wholly under his feet.
        val words = Png("narrow-home").box(x0 = BobLayout.MARGIN, x1 = W - BobLayout.MARGIN, y0 = bob.feetY.toInt() + 1, y1 = H - OsLayout.DOCK_H, min = 2) { r, g, b ->
            near(r, g, b, 0xFFFDF6, 6)
        }
        assertNotNull("caption below Bob", words)
        assertTrue("caption clear of Bob", words!![1] > bob.feetY)
        // Not ellipsized: a line too long for the half wraps to a second row (one row of these words is about 30 px of ink).
        assertTrue("caption wraps, rows ${words[1]}..${words[3]}", words[3] - words[1] > 45)
        assertTrue("caption above the dock", words[3] < H - OsLayout.DOCK_H - 4)

        // The pairing card stands under him, inside the margins, not over him.
        val pairBob = BobLayout.place(W, H, Spot.BESIDE, lift = dockLift(true, W, H))
        val card = Png("narrow-pairing").box(min = 100) { r, g, b -> near(r, g, b, 0x2A5775) }
        assertNotNull("pairing card", card)
        assertTrue("card under Bob", card!![1] >= pairBob.feetY)
        assertTrue("card inside the margins", card[0] >= BobLayout.MARGIN - 1 && card[2] <= W - BobLayout.MARGIN)
        assertTrue("card above the dock: ${card[3]}", card[3] < H - OsLayout.DOCK_H)

        // The selfie's print (about 392 dp tall) shrinks to fit between his feet and the dock: nothing of its paper over the
        // dock or past the screen's bottom.
        val printPng = Png("narrow-print")
        val paper = printPng.box(y0 = pairBob.feetY.toInt() + 1, y1 = H - OsLayout.DOCK_H, min = 100) { r, g, b -> near(r, g, b, 0xFFFDF6, 6) }
        assertNotNull("print under Bob", paper)
        assertTrue("print inside the margins", paper!![0] >= BobLayout.MARGIN - 1 && paper[2] <= W - BobLayout.MARGIN)
        assertNull("no print over the dock", printPng.box(y0 = H - OsLayout.DOCK_H, min = 100) { r, g, b -> near(r, g, b, 0xFFFDF6, 6) })
    }

    /** The chrome's narrow rules: no word in the strip's mode or the dock can be ellipsized at 635 dp. */
    @Test
    fun narrowChromeFits() {
        assertTrue(narrowWindow(W, H))
        assertFalse(narrowWindow(1280, 800))
        assertFalse(BobLayout.narrow(1280, 800))
        // Home, four pins, Recents and Talk, each a 72 dp glyph, between the margins.
        val dock = (2 + MAX_PINS + 1) * OsLayout.DOCK_BUTTON + 2 * OsLayout.MARGIN
        assertTrue("dock fits: $dock", dock <= W)
    }

    private fun shot(name: String, model: BoxModel, withPhoto: Boolean = false) {
        paparazzi.snapshot(name) {
            // The shell provides the narrowness (MainActivity); here the render does.
            CompositionLocalProvider(LocalNarrow provides true) {
                Pinned(PinnedTime(T0)) {
                    if (withPhoto) WithPhoto { BoxView(model, live.copy(selfiePhoto = it), {}, {}, {}, {}, visuals = { `fun`.openbob.box.BoxVisuals() }, frame = frame) }
                    else BoxView(model, live, {}, {}, {}, {}, visuals = { `fun`.openbob.box.BoxVisuals() }, frame = frame)
                }
            }
        }
    }

    private companion object {
        const val W = 635
        const val H = 800
        const val T0 = 1_000_000_000L
        val PINS = listOf(DockItem("app:tasks", "Tasks", OsIcons.listChecks), DockItem("app:time:timers", "Timers", OsIcons.timer),
            DockItem("app:media:gallery", "Photos", OsIcons.image), DockItem("app:music", "Music", OsIcons.music))
        val HALF = DeviceConfig(screenHeight = H, screenWidth = W, xdpi = 160, ydpi = 160, orientation = ScreenOrientation.PORTRAIT,
            density = Density.MEDIUM, ratio = ScreenRatio.NOTLONG, size = ScreenSize.LARGE, keyboard = Keyboard.NOKEY,
            touchScreen = TouchScreen.FINGER, keyboardState = KeyboardState.SOFT, softButtons = false, navigation = Navigation.NONAV,
            released = "September 2021")
    }
}
