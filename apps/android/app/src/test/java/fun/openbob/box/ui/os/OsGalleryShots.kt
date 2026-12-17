package `fun`.openbob.box.ui.os

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.Snapshot
import app.cash.paparazzi.SnapshotHandler
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.HeldReply
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.Live
import `fun`.openbob.box.Moment
import `fun`.openbob.box.Ring
import `fun`.openbob.box.SceneCard
import `fun`.openbob.box.Screen
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.UpdatePrompt
import `fun`.openbob.box.audio.RingTone
import `fun`.openbob.box.moment
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.InstalledApp
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Pending
import `fun`.openbob.box.os.Slide
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.os.WalkUp
import `fun`.openbob.box.os.WhoPicker
import `fun`.openbob.box.os.WorldClocks
import `fun`.openbob.box.ui.os.apps.Calm
import `fun`.openbob.box.ui.os.apps.CalmApp
import `fun`.openbob.box.ui.os.apps.WEATHER
import `fun`.openbob.box.ui.os.apps.Weather
import `fun`.openbob.box.ui.os.apps.WeatherPicture
import `fun`.openbob.box.ui.os.apps.WeatherTest
import `fun`.openbob.box.ui.os.apps.WeatherToday
import `fun`.openbob.box.ui.os.apps.WeatherLoading
import `fun`.openbob.box.ui.os.apps.DrawApp
import `fun`.openbob.box.ui.os.apps.DrawSave
import `fun`.openbob.box.os.TargetKind
import `fun`.openbob.box.ui.Act
import `fun`.openbob.box.wire.Server
import `fun`.openbob.box.ui.Attention
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.BobLayout
import `fun`.openbob.box.ui.LocalBobTime
import `fun`.openbob.box.ui.CLOCK_AT
import `fun`.openbob.box.ui.LocalReducedMotion
import `fun`.openbob.box.ui.LocalWallTime
import `fun`.openbob.box.ui.Nunito
import `fun`.openbob.box.ui.PinnedTime
import `fun`.openbob.box.ui.Spot
import `fun`.openbob.box.ui.Type
import `fun`.openbob.box.ui.kitchenCaption
import `fun`.openbob.box.ui.kitchenTimerSteps
import `fun`.openbob.box.ui.os.components.HOME
import `fun`.openbob.box.ui.os.components.RECENTS
import `fun`.openbob.box.ui.os.components.BannerSpec
import `fun`.openbob.box.ui.os.components.BannerStack
import `fun`.openbob.box.ui.os.components.Banner
import `fun`.openbob.box.ui.os.components.BatteryState
import `fun`.openbob.box.ui.os.components.ChipOption
import `fun`.openbob.box.ui.os.components.ChipRow
import `fun`.openbob.box.ui.os.components.ConfirmCard
import `fun`.openbob.box.ui.os.components.bigLineSteps
import `fun`.openbob.box.ui.os.components.fitStyle
import `fun`.openbob.box.ui.os.components.Dock
import `fun`.openbob.box.ui.os.components.DOCK_ITEM_W
import `fun`.openbob.box.ui.os.components.DockItem
import `fun`.openbob.box.ui.os.components.EdgeGlow
import `fun`.openbob.box.ui.os.components.RemoteGlow
import `fun`.openbob.box.ui.os.components.LocalPressPreview
import `fun`.openbob.box.ui.os.components.OfflineBanner
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import `fun`.openbob.box.ui.os.components.OsChip
import `fun`.openbob.box.ui.os.components.OsSheet
import `fun`.openbob.box.ui.os.components.OsSlider
import `fun`.openbob.box.ui.os.components.GateCard
import `fun`.openbob.box.ui.os.components.GateKey
import `fun`.openbob.box.ui.os.components.GatePad
import `fun`.openbob.box.ui.os.components.OsToggle
import `fun`.openbob.box.os.Sum
import `fun`.openbob.box.ui.os.components.PrivacyDot
import `fun`.openbob.box.ui.os.components.PrivacyState
import `fun`.openbob.box.ui.os.components.RemoteNotice
import `fun`.openbob.box.ui.os.components.StatusStrip
import `fun`.openbob.box.ui.os.components.Tile
import `fun`.openbob.box.ui.os.components.WhoCard
import `fun`.openbob.box.ui.os.components.WifiState
import `fun`.openbob.box.ui.os.components.AppScaffold
import `fun`.openbob.box.net.RoutineItem
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.ui.os.components.TITLE_ROW_H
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.lang.reflect.Proxy

/** The centre (x, dp) of the strip's open padlock on the home's strip, as the gallery measures it: where a scenario's finger goes. */
internal const val PADLOCK_X = 1059

/** The dock's top edge (dp). */
private const val DOCK_TOP = OsLayout.HEIGHT - OsLayout.DOCK_H

/**
 * The Bob OS design system v3 gallery (docs/portal/bob-os-design-system.md): every shell component in every state at the
 * Portal Go's 1280 x 800 / 160 dpi, plus a home frame and quick settings composed from them, so the shell unit sees the
 * intended layout. PNGs land in build/bob-screens/os-*.png beside the box's own renders (`bobScreens` copies them out).
 * Sample data only: no real names, codes or networks.
 */
class OsGalleryShots {
    @get:Rule
    val paparazzi = Paparazzi(deviceConfig = PORTAL_GO, theme = "android:Theme.Material.NoActionBar.Fullscreen", snapshotHandler = Shots,
        useDeviceResolution = true)

    /** Every test starts by day: a night shot must never tint another test's renders or its colour checks. */
    @Before
    fun day() {
        OsTheme.palette = OsPalette.DAY
    }

    @Test
    fun gallery() {
        shot("os-01-colours") { Colours() }
        shot("os-02-type") { TypeScale() }
        shot("os-03-icons") { IconSheet() }
        shot("os-04-status-strip") { Strips() }
        shot("os-05-privacy-dot") { PrivacyDots() }
        val dockWords = mutableMapOf<String, Int>()
        val tileWords = mutableMapOf<String, Int>()
        shot("os-06-dock") { Docks(); Measure(DOCK_WORDS, OsType.dockLabel, dockWords) }
        shot("os-07-tiles") { Tiles(); Measure(APP_LABELS, OsType.tileTitle, tileWords) }
        shot("os-08-app-scaffold") { AppFrame() }
        shot("os-09-controls") { Controls() }
        shot("os-10-banners") { Banners() }
        shot("os-11-banner-baby") { BabyBanners() }
        shot("os-12-confirm") { Confirm() }
        shot("os-13-notices") { Notices() }
        // Row 26.1: the "Who's this?" greeting, and the home with it up beside Bob.
        shot("os-16-who") { Ground(); Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { WhoCard(listOf("Grandma", "Sam"), {}, {}, {}, {}) } }
        shot("os-17-home-who") {
            Home()
            Box(Modifier.fillMaxSize().padding(end = OsLayout.MARGIN.dp, bottom = (OsLayout.DOCK_H + OsLayout.GRID_GAP).dp),
                contentAlignment = Alignment.BottomEnd) { WhoCard(listOf("Grandma", "Sam"), {}, {}, {}, {}) }
        }
        shot("os-15-gate") { Gates() }
        for (tone in Tone.entries) shot("os-14-glow-${tone.name.lowercase()}") { Home(); EdgeGlow(tone, breathing = true, reduced = false) }
        shot("os-20-home") { Home() }
        shot("os-21-quick-settings") { Home(); QuickSettings() }
        shot("os-22-home-banners") { Home(); BannerStack(STACK, {}, {}, reduced = false) }
        shot("os-23-home-baby-alert") {
            Home()
            EdgeGlow(Tone.BABY, breathing = true, reduced = false)
            BannerStack(listOf(BABY.copy(live = { LivePicture() })), {}, {}, reduced = false)
        }
        shot("os-24-home-remote") {
            Home()
            RemoteGlow(on = true, night = false, reduced = true)
            ShellTop(emptyList(), null, {}, {}, "Sam", {}, reduced = true, Modifier.align(Alignment.TopCenter))
        }
        // The notice in its own slot under an urgent alert: the alert's X and the notice's Stop both in the clear.
        shot("os-25-home-urgent-remote") {
            Home()
            RemoteGlow(on = true, night = false, reduced = true)
            ShellTop(listOf(URGENT), null, {}, {}, "Sam", {}, reduced = true, Modifier.align(Alignment.TopCenter))
        }
        // D-37-f: a voice move held for a moment, its bar half run, where the first banner would be.
        val held = { Pending("app:media:gallery", null, "Photos", CLOCK_AT + OsMachine.ANNOUNCE_MS / 2, armed = true) }
        shot("os-26-home-announce") {
            Home()
            ShellTop(emptyList(), null, {}, {}, null, {}, reduced = true, Modifier.align(Alignment.TopCenter), pending = held())
        }
        placements()
        // The real catalog's labels, measured as laid out: each fits its dock button and its tile on one line.
        val room = DOCK_ITEM_W - 2 * OsSpace.s8.value.toInt()
        assertEquals(DOCK_WORDS.toSet(), dockWords.keys)
        for ((word, w) in dockWords) assertTrue("dock word \"$word\" is $w wide, its button holds $room", w <= room)
        val title = OsLayout.TILE_W - 2 * OsSpace.space4.value.toInt()
        assertEquals(APP_LABELS.toSet(), tileWords.keys)
        for ((word, w) in tileWords) assertTrue("tile title \"$word\" is $w wide, its tile holds $title", w <= title)
        // Last (it leaves the night palette in force; @Before resets it): at night, through Bob OS itself (its own palette switch, no test-side theme write), held while Bob is busy: bar full.
        shell("os-26-home-announce-night", OsModel(pending = Pending("app:media:gallery", null, "Photos", Long.MAX_VALUE, armed = false)),
            live = LIVE.copy(night = true, nightCalm = true))
    }

    /**
     * E-11.2-b: the shell lights its edge from [OsMachine.edgeTone], the top alert's tone, through the one glow host
     * ([EdgeGlow]) the remote notice's glow also uses. The mid-left edge (Bob's side, clear of banners) leans to the tone.
     */
    @Test
    fun edgeGlow() {
        // E-11.2-c: on its own ground, by day and at night (the night palette last: @Before resets it), each glow's edge must
        // read: a colour clearly apart from the ground and from grey, at least 0.08 brighter; the remote's blue dimmer than the alert's.
        val misses = mutableListOf<String>()
        fun check(ok: Boolean, what: String) { if (!ok) misses += what }
        val byTheme = mutableMapOf<String, Map<String, Double>>()
        for ((theme, live) in listOf("day" to LIVE, "night" to LIVE.copy(night = true, nightCalm = true))) {
            shell("os-27-shell-glow-none-$theme", live = live)
            for (kind in AlertKind.entries) shell("os-27-shell-glow-${kind.name.lowercase()}-$theme", OsModel(alerts = listOf(Alert("a", kind, "Hello"))), live = live)
            shell("os-27-shell-glow-remote-$theme", OsModel(remote = "Sam"), live = live)
            val ground = Png("os-27-shell-glow-none-$theme").at(2, 400)
            val gaps = mutableMapOf<String, Double>()
            for ((name, tone) in AlertKind.entries.map { it.name.lowercase() to it.tone } + ("remote" to Tone.INFO)) {
                val lit = Png("os-27-shell-glow-$name-$theme").at(2, 400)
                val gap = luminance(lit) - luminance(ground)
                gaps[name] = gap
                println("edge-glow $theme $name: luminance gap %.3f, colour from ground %.3f, from grey %.3f".format(gap, chroma(lit, ground), chroma(lit)))
                check(gap >= 0.08, "$theme $name: luminance gap %.3f < 0.08".format(gap))
                check(chroma(lit, ground) >= 0.04, "$theme $name: too close to the ground's colour")
                check(chroma(lit) >= 0.06, "$theme $name: too close to grey")
                check(rgbGap(lit, tone.color()) < rgbGap(ground, tone.color()), "$theme $name: leans away from its tone")
            }
            check(gaps.getValue("remote") < gaps.getValue("info"), "$theme: the remote glow is not dimmer than the info notice's")
            byTheme[theme] = gaps
        }
        // E-11.2-c2: at night info and timer are clearly softer than by day (past the grounds' own 0.015 drift); urgent and baby hold.
        val (day, night) = byTheme.getValue("day") to byTheme.getValue("night")
        for (name in listOf("info", "timer")) check(night.getValue(name) < day.getValue(name) - 0.015, "night $name is not dimmer than day")
        for (name in listOf("urgent", "baby")) check(kotlin.math.abs(night.getValue(name) - day.getValue(name)) <= 0.015, "night $name is not as strong as day")
        assertTrue(misses.joinToString("; "), misses.isEmpty())
    }

    /** E-3.3-c: a walk-up's light along the edge for 20 s in the info tone, by day and with the system's animations off. */
    @Test
    fun walkUpGlow() {
        // The bar is the edge glow's own (E-11.2-c): at least 0.08 of relative luminance over the ground, and leaning to its tone.
        val misses = mutableListOf<String>()
        fun check(ok: Boolean, what: String) { if (!ok) misses += what }
        fun lit(name: String, ground: Int, tone: Tone) {
            val edge = Png(name).at(2, 400)
            val gap = luminance(edge) - luminance(ground)
            println("walk-up glow $name: luminance gap %.3f, colour from grey %.3f".format(gap, chroma(edge)))
            check(gap >= 0.08, "$name: luminance gap %.3f < 0.08".format(gap))
            check(chroma(edge, tone.color().toArgb()) < chroma(ground, tone.color().toArgb()), "$name: leans away from its tone")
        }
        // The shell, threaded from OsController.glow through Frame into the shell's edge light...
        shell("os-27-shell-walk-glow-none")
        shell("os-27-shell-walk-glow", glow = CLOCK_AT)
        lit("os-27-shell-walk-glow", Png("os-27-shell-walk-glow-none").at(2, 400), Tone.INFO)
        // ...and the light itself, one slow breath, and steady with the animations off.
        shot("os-27-walk-glow-none") { Ground() }
        val ground = Png("os-27-walk-glow-none").at(2, 400)
        shot("os-27-walk-glow") { Ground(); CompositionLocalProvider(LocalWallTime provides CLOCK_AT) { WalkGlow(CLOCK_AT, reduced = false) } }
        shot("os-27-walk-glow-reduced") { Ground(); CompositionLocalProvider(LocalWallTime provides CLOCK_AT) { WalkGlow(CLOCK_AT, reduced = true) } }
        // E-3.3-c: a glow older than its 20 s is dark on the frame it is first seen (never a replay of a screen coming back).
        shot("os-27-walk-glow-old") { Ground(); CompositionLocalProvider(LocalWallTime provides CLOCK_AT) { WalkGlow(CLOCK_AT - WalkUp.GLOW_MS, reduced = false) } }
        lit("os-27-walk-glow", ground, Tone.INFO)
        lit("os-27-walk-glow-reduced", ground, Tone.INFO)
        assertTrue("an old walk-up is dark", Png("os-27-walk-glow-old").at(2, 400) == ground)
        assertTrue(misses.joinToString("; "), misses.isEmpty())
    }

    private fun rgbGap(argb: Int, c: Color): Int = c.toArgb().let { t -> listOf(16, 8, 0).sumOf { kotlin.math.abs((argb shr it and 0xFF) - (t shr it and 0xFF)) } }

    private fun linear(argb: Int, shift: Int): Double =
        ((argb shr shift and 0xFF) / 255.0).let { if (it <= 0.04045) it / 12.92 else Math.pow((it + 0.055) / 1.055, 2.4) }

    /** WCAG relative luminance of an sRGB pixel. */
    private fun luminance(argb: Int): Double = 0.2126 * linear(argb, 16) + 0.7152 * linear(argb, 8) + 0.0722 * linear(argb, 0)

    /** The OKLab (a, b) of a pixel: its colour without its lightness. */
    private fun ab(argb: Int): Pair<Double, Double> {
        val (r, g, b) = listOf(16, 8, 0).map { linear(argb, it) }
        val l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        val m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        val s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return (1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s) to (0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s)
    }

    /** How far apart two pixels' colours are, lightness aside (OKLab a-b distance); against grey when [from] is null. */
    private fun chroma(argb: Int, from: Int? = null): Double {
        val (a, b) = ab(argb)
        val (a0, b0) = from?.let(::ab) ?: (0.0 to 0.0)
        return Math.hypot(a - a0, b - b0)
    }

    /**
     * Bob OS as the app shows it: [BobOs] itself, from real models (OsMachine's stack, the catalog's apps, the box's own
     * state), Bob drawn from his rig with his clock pinned. Every surface and every face of the shell.
     */
    @Test
    fun shell() {
        val pasta = { t: Long -> TimerChip("t1", "timer", "Pasta", t + 252_000) }
        val tea = { t: Long -> TimerChip("t2", "timer", "Tea", t + 754_000) }
        val cake = { t: Long -> TimerChip("t3", "alarm", "", t + 3_725_000) }
        shell("os-30-shell-home")
        shell("os-30-shell-who", os = OsModel(people = listOf("Grandma", "Sam"), who = WhoPicker(listOf("Grandma", "Sam"), T0)))
        shell("os-31-shell-home-timer", box = { t -> READY.copy(timers = listOf(tea(t), pasta(t))) })
        shell("os-32-shell-timers", os = os("app:time:timers"), box = { t -> READY.copy(timers = listOf(tea(t), pasta(t), cake(t))) })
        shell("os-33-shell-timers-empty", os = os("app:time:timers"))
        shell("os-34-shell-settings", os = os("app:settings").let { OsMachine.step(it, OsEvent.BoxSettingsChanged(6, "wake", true), 0).model },
            box = { READY.copy(settings = DeviceSettings(volume = 6, dnd = true)) })
        shell("os-34b-shell-settings-people", os = settingsPeople())
        shell("os-35-shell-apps", os = os("app:apps"))
        shell("os-36-shell-recents", os = os("app:time:timers", "app:settings", "recents"))
        shell("os-37-shell-recents-empty", os = os("recents"))
        // Bob's moments over the shell: he comes centre stage, the surface makes way, the dock stays.
        shell("os-38-shell-listening", box = { READY.copy(screen = Screen.Listening, turnHandle = 1) }, v = BoxVisuals(micLevel = 0.6f),
            pin = PinnedTime(T0, age = 4_000))
        // Row 3.1: the wake word just verified: the edge's sky breathes once as he perks, by day and at night alike.
        shell("os-38-shell-wake-glow", box = { t -> READY.copy(screen = Screen.Listening, turnHandle = 1, wakeAckAt = t) },
            v = BoxVisuals(micLevel = 0.3f), pin = PinnedTime(T0, age = 400))
        shell("os-38-shell-wake-glow-night", box = { t -> READY.copy(screen = Screen.Listening, turnHandle = 1, wakeAckAt = t) },
            live = LIVE.copy(night = true), v = BoxVisuals(micLevel = 0.3f), pin = PinnedTime(T0, age = 400))
        // Row 3.2: after the day's first tap on Bob the home's line drops "or tap me".
        shell("os-30-shell-home-tapped", live = LIVE.copy(tappedDay = java.time.LocalDate.now().toEpochDay()))
        shell("os-39-shell-speaking", os = os("app:time:timers"), box = { READY.copy(screen = Screen.Speaking, turnHandle = 1,
            reply = "Your favourite colour is green, like the grass in spring. Great choice!") }, v = BoxVisuals(speakLevel = 0.6f),
            pin = PinnedTime(T0, age = 1_500, before = Act.THINKING))
        // Silent (row 6.1): no voice, so his answer stays up as the caption to read, from home, then he rests.
        shell("os-39b-shell-silent-reply", box = { t -> READY.copy(silent = true, turnHandle = 1, held = HeldReply(t, t + 10_000, read = true),
            reply = "Two plus two is four.") })
        // Row 8: a Timers button's answer (a tapped turn, no window) stays at rest a few seconds, its last line up.
        shell("os-39c-shell-held-reply", os = os("app:time:timers"), box = { t -> READY.copy(turnHandle = 1,
            held = HeldReply(t, t + BoxMachine.REPLY_HOLD_MS, read = false),
            reply = "Pasta timer set for ten minutes. Enjoy your dinner!") })
        shell("os-40-shell-timer-card", box = { t -> READY.copy(screen = Screen.Speaking, turnHandle = 1, reply = "Pasta timer set.",
            timers = listOf(pasta(t)), scene = SceneCard("timer_set", "Pasta", 600, t + 8_000)) }, v = BoxVisuals(speakLevel = 0.3f))
        // A ring wants any tap and its card is as tall as the screen: the dock is gone, the strip stays.
        shell("os-41-shell-ringing", os = os("app:time:timers"), box = { t -> READY.copy(rings = listOf(Ring("tm_0123456789abcdef", "timer", "Pasta",
            startedAtMs = t - RingTone.NOTE_MS))) }, pin = PinnedTime(T0, idle = false, cue = { d, t -> d.ring(t - 1_100) }))
        // The same ring under notification privacy (C-19-o): the card says what the private banner says, "Timer's done".
        shell("os-41b-shell-ringing-private", os = os("app:time:timers").copy(notificationPrivacy = NotificationPrivacy.PRIVATE),
            box = { t -> READY.copy(rings = listOf(Ring("tm_0123456789abcdef", "timer", "Pasta", startedAtMs = t - RingTone.NOTE_MS))) },
            pin = PinnedTime(T0, idle = false, cue = { d, t -> d.ring(t - 1_100) }))
        shell("os-42-shell-offline", box = { t -> READY.copy(screen = Screen.Offline(t + 4_000)) }, live = LIVE.copy(online = false))
        // E-17-c: offline with a timer running: the banner under the strip says timers and photos still work, the chip under Bob.
        shell("os-42b-shell-offline-timer", box = { t -> READY.copy(screen = Screen.Offline(t + 4_000), timers = listOf(pasta(t))) },
            live = LIVE.copy(online = false))
        shell("os-43-shell-pairing", box = { t -> BoxModel(screen = Screen.Pairing("BXQK-7MRT", "https://heybob.xyz/pair", t + 600_000)) })
        // A person stepped past his line (they opened Settings to reach the Portal's Wi-Fi): he rests, drooping, and says no more.
        val offline = READY.copy(screen = Screen.Offline(0))
        shell("os-44-shell-offline-aside", os = os("app:settings"), box = { offline }, live = LIVE.copy(online = false), aside = offline.moment())
        // The night's calm and the selfie's camera: of the strip only the privacy dot, where it always is.
        shell("os-45-shell-night", os = os("app:time:timers"), live = LIVE.copy(calm = true))
        // E-11.3-a: the baby's banner by day and under the night's calm, where the info alert beside it waits.
        val babyAlerts = OsModel(alerts = listOf(Alert("b1", AlertKind.BABY, "Baby is stirring", atMs = 5),
            Alert("n1", AlertKind.INFO, "Family note", atMs = 9)))
        shell("os-46-shell-baby-day", os = babyAlerts)
        shell("os-46-shell-baby-night", os = babyAlerts, live = LIVE.copy(night = true, calm = true))
        shell("os-46-shell-camera", box = { t -> READY.copy(selfie = Selfie("selfie-1", countdownS = 3, previewS = 4, stage = SelfieStage.COUNTDOWN,
            countdownAtMs = t - 400, seen = true)) }, live = LIVE.copy(cameraOn = true))
        shell("os-47-shell-update", live = LIVE.copy(update = UpdatePrompt("0.2.0")))
        // A guest's home: only what a guest may open, and the strip says who is here.
        shell("os-48-shell-guest", os = guestIn(EVERY_APP, "Grandma"))
        // Every app the catalog knows, as the home will hold them: nine tiles, All apps the last, four pins.
        shell("os-49-shell-every-app", os = EVERY_APP)
        shell("os-50-shell-all-apps", os = OsMachine.step(EVERY_APP, OsEvent.Go("app:apps", null, Source.TOUCH), 0).model)
        // What the corner icons said: Bob's server out of reach with the Wi-Fi up, the sound off, an update waiting.
        shell("os-51-shell-notes", box = { t -> READY.copy(screen = Screen.Offline(t + 4_000), settings = DeviceSettings(volume = 5, muted = true)) },
            live = LIVE.copy(update = UpdatePrompt("0.2.0", later = true)))
        // The grown-up gate (D28): its card over the home with the first digit typed, and the box unlocked with Settings open.
        val asked = OsMachine.step(OsModel(), OsEvent.Go("app:settings", null, Source.TOUCH), 0).model
        shell("os-52-shell-gate", os = OsMachine.step(asked, OsEvent.GateDigit(asked.gate!!.sum.answer / 10), 0).model)
        shell("os-53-shell-unlocked", os = os("app:settings"))
        // Quick settings (S2a): a child's sheet, the mic off, privacy on, its confirm, the gate over the sheet, do not disturb's end.
        val qs = os("qs")
        shell("os-54-shell-quick-settings", os = qs)
        // Plan 9.1: the Scene row, Kitchen chosen, and the strip naming it.
        shell("os-87-shell-qs-scene", os = qs.copy(scene = "kitchen", sceneManual = true))
        val micOff = os("qs").let { OsMachine.step(it.copy(unlockedUntilMs = OsMachine.UNLOCK_MS), OsEvent.Go("qs:mic", "off", Source.TOUCH), 0).model }
        shell("os-55-shell-qs-mic-off", os = micOff, live = LIVE.copy(micOn = false))
        val privacy = OsMachine.step(qs.copy(unlockedUntilMs = OsMachine.UNLOCK_MS), OsEvent.Go("privacy", "on", Source.TOUCH), 0).model
        shell("os-56-shell-qs-privacy", os = privacy, live = LIVE.copy(micOn = false))
        shell("os-57-shell-qs-confirm", os = OsMachine.step(privacy, OsEvent.Go("privacy", "off", Source.TOUCH), 0).model, live = LIVE.copy(micOn = false))
        shell("os-58-shell-qs-gate", os = OsMachine.step(qs, OsEvent.Go("qs:mic", "off", Source.TOUCH), 0).model)
        shell("os-59-shell-qs-dnd", os = qs.copy(dndUntilMs = CLOCK_AT + 15 * 60_000), box = { READY.copy(settings = DeviceSettings(dnd = true)) })
        // The sheet closed again: the strip says it in words, the mic's off and then privacy on.
        shell("os-60-shell-mic-off", os = micOff.copy(quickSettings = false), box = { READY.copy(micOff = true) }, live = LIVE.copy(micOn = false))
        shell("os-61-shell-privacy-on", os = privacy.copy(quickSettings = false), box = { READY.copy(micOff = true, cameraOff = true) }, live = LIVE.copy(micOn = false))
        // Guest mode (owner requirement 26): the household's sheet asks before it starts; a nameless guest's home as the box
        // ships (Timers and Photos); a guest's quick settings (the volume, the way out, Home).
        shell("os-62-shell-qs-guest-confirm", os = OsMachine.step(qs.copy(unlockedUntilMs = OsMachine.UNLOCK_MS), OsEvent.Go("guest", "on", Source.TOUCH), 0).model)
        shell("os-63-shell-guest-home", os = guestIn(OsModel(), "on"))
        shell("os-64-shell-guest-qs", os = guestIn(OsModel(), "Grandma").copy(quickSettings = true))
        // A server that does not keep guests private (no os_settings): Guest mode faded with why; and a guest's sheet after a
        // restart on such a server says so.
        shell("os-65-shell-qs-guest-unsupported", os = qs.copy(guestServer = false))
        shell("os-66-shell-guest-qs-unguarded", os = guestIn(OsModel(), "Grandma").copy(quickSettings = true, guestServer = false))
        // Row 26.3: Guest mode's picker, the guests the box has met (most recent first) and a new one, in the bottom row's place.
        // Full (PastGuests.MAX, C-26.3-h): every chip still inside the 1280 x 800 sheet and tappable.
        shot("os-69-qs-guest-picker") {
            Home()
            QuickSettingsLayer(QS_SAMPLE.copy(guestServer = true, unlockedUntilMs = OsMachine.UNLOCK_MS,
                pastGuests = listOf("Grandma", "Sam", "Uncle Raj", "Aunt Priya", "Mia", "Leo", "Grandpa Joe", "Nana")), LIVE, reduced = false,
                onGo = { _, _ -> }, picking = true)
        }
        // C-26.3-c: New guest's name entry, one field on the system keyboard and Start (faded until there is a name).
        shot("os-81-qs-guest-new-name") {
            Home()
            QuickSettingsLayer(QS_SAMPLE.copy(guestServer = true, unlockedUntilMs = OsMachine.UNLOCK_MS), LIVE, reduced = false,
                onGo = { _, _ -> }, picking = true, entering = true)
        }
        // An unpin (a grown-up's long-press): the Undo banner under the strip for six seconds (plan section 4).
        shell("os-67-shell-undo-unpin", os = OsMachine.step(os("app:settings", "home"), OsEvent.Go("unpin", "app:time:timers", Source.TOUCH), 0).model)
        // A blank screen (the companion app's screen off) still listens: only the privacy dot, on black (row 13.1).
        shell("os-68-shell-blank", live = LIVE.copy(blank = true))
        // Bob's apps (rows 39.5, 39.9, 39.7): Draw, Calm, Clock bare and with two world clocks, and adding one asking the sum.
        shell("os-70-shell-draw", os = os("app:play:draw"))
        shell("os-71-shell-calm", os = os("app:calm:breathe"))
        shell("os-72-shell-clock", os = os("app:time:clock"))
        shell("os-73-shell-clock-world", os = os("app:time:clock").copy(worldClocks = listOf("Asia/Kolkata", "America/New_York")))
        shell("os-74-shell-clock-gate", os = OsMachine.step(os("app:time:clock"), OsEvent.Go(WorldClocks.TARGET, "Asia/Tokyo", Source.TOUCH), 0).model)
        // Inside the apps: Draw's Show Bob (his cheer), Calm at the top of a breath and at its happy end.
        shot("os-75-draw-show-bob") { CompositionLocalProvider(LocalInspectionMode provides true) { DrawApp(reduced = false, showBob = true) } }
        shot("os-75-draw-saved") { CompositionLocalProvider(LocalInspectionMode provides true) { DrawApp(reduced = false, saved = DrawSave.SAVED) } }
        shot("os-75-draw-save-failed") { CompositionLocalProvider(LocalInspectionMode provides true) { DrawApp(reduced = false, saved = DrawSave.FAILED) } }
        shot("os-76-calm-full") { CompositionLocalProvider(LocalInspectionMode provides true) { CalmApp(reduced = false, fromMs = Calm.IN_MS) } }
        shot("os-77-calm-done") { CompositionLocalProvider(LocalInspectionMode provides true) { CalmApp(reduced = false, fromMs = Calm.TOTAL_MS) } }
        // Weather (row 39.6): no forecast to be had (a kind Bob), and today with the next three days (a rainy day's umbrella).
        shell("os-78-shell-weather-offline", os = os(WEATHER))
        // The first forecast on its way (a slow network): Bob looking up at the sky from the first frame, never blank.
        shot("os-78-weather-loading") { WeatherLoading() }
        shot("os-79-weather") { WeatherToday(Weather.parse(WeatherTest.SAMPLE)!!) }
        shot("os-79-weather-rain") { Weather.parse(WeatherTest.SAMPLE)!!.let { f -> WeatherToday(f.copy(now = WeatherPicture.RAIN, days = f.days.drop(1) + f.days.first())) } }
        // Tasks (row 4.1): three from the feed (one due, one overdue), and none left (Bob and one cheerful line).
        shell("os-80-shell-tasks", os = tasks(listOf(TaskItem("t1", "Water the plants", null), TaskItem("t2", "Call Grandma", "2099-01-15"), TaskItem("t3", "Return library books", "2020-01-03"))))
        shell("os-80-shell-tasks-done", os = tasks(emptyList()))
        shell("os-81-shell-weather-empty", os = os(`fun`.openbob.box.ui.os.apps.WEATHER))
        emptyStateHasTheStage()
        shellPlacements()
        gatePlacements()
        qsPlacements()
        guestPlacements()
        undoPlacements()
    }

    /**
     * All apps holds more apps than fit between the title and the dock (the Portal found the 11th under the dock, out of
     * reach): it scrolls, and at its end the last tile sits whole above the dock, a grid gap clear of it.
     */
    @Test
    fun allAppsScrollsToItsLastTileClearOfTheDock() {
        val apps = EVERY_APP.apps
        assertTrue("${apps.size} apps: more than one screen's worth", apps.size >= 12)
        paparazzi.snapshot("os-50-all-apps-end") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                Box(Modifier.fillMaxSize().background(OsColor.ground)) {
                    AppScaffold("All apps", {}, Modifier.padding(top = OsLayout.STRIP_H.dp, bottom = OsLayout.DOCK_H.dp)) {
                        // Scrolled past its end: the scroll stops at the last row.
                        AppsApp(EVERY_APP, READY, { _, _ -> }, rememberScrollState(Int.MAX_VALUE))
                    }
                }
            }
        }
        val png = Png("os-50-all-apps-end")
        val col = apps.lastIndex % APPS_COLS
        val x0 = OsLayout.MARGIN + col * (OsLayout.TILE_W + OsLayout.GRID_GAP)
        val tileTop = OsLayout.STRIP_H + TITLE_ROW_H
        val last = png.box(x0 = x0 + 8, x1 = x0 + OsLayout.TILE_W - 8, y0 = tileTop, y1 = OsLayout.HEIGHT, min = 20) { r, g, b -> near(r, g, b, OsColor.tile) }
        assertTrue("the last app's tile shows", last != null)
        assertEquals("the last tile ends a grid gap above the dock", DOCK_TOP - OsLayout.GRID_GAP - 1f, last!![3].toFloat(), 2f)
        // Nothing of any tile reaches the dock.
        val any = png.box(x0 = OsLayout.MARGIN, x1 = OsLayout.MARGIN + APPS_COLS * (OsLayout.TILE_W + OsLayout.GRID_GAP), y0 = DOCK_TOP,
            y1 = OsLayout.HEIGHT) { r, g, b -> near(r, g, b, OsColor.tile) }
        assertNull("no tile under the dock: $any", any)
    }

    /** D-1.3-c: All apps scrolled to its end, the Installed apps section under Bob's own apps (two fake apps). */
    @Test
    fun allAppsShowsInstalledApps() {
        val installed = listOf(InstalledApp("Atlas", "com.example.atlas"), InstalledApp("Zoo Tycoon", "com.example.zoo"))
        paparazzi.snapshot("os-50-all-apps-installed") {
            CompositionLocalProvider(LocalInspectionMode provides true, LocalInstalledApps provides { installed }) {
                Box(Modifier.fillMaxSize().background(OsColor.ground)) {
                    AppScaffold("All apps", {}, Modifier.padding(top = OsLayout.STRIP_H.dp, bottom = OsLayout.DOCK_H.dp)) {
                        AppsApp(EVERY_APP, READY, { _, _ -> }, rememberScrollState(Int.MAX_VALUE))
                    }
                }
            }
        }
    }

    /** The Undo banner and its Undo where UndoBannerMap (the scenario's finger, DebugBusTest) says they are. */
    private fun undoPlacements() {
        val png = Png("os-67-shell-undo-unpin")
        // Its raised glass card, right of the 10 dp accent bar down its left edge.
        val banner = png.box(y1 = 260, min = 60) { r, g, b -> near(r, g, b, OsColor.banner, 3) }!!.also { it[0] -= 10 }
        val undo = png.box(x0 = 700, y0 = OsLayout.STRIP_H, y1 = 260, min = 20) { r, g, b -> r > 200 && g > 160 && b < 130 }!!
        for ((what, at, box) in listOf(Triple("banner", UndoBannerMap.BANNER, banner), Triple("Undo", UndoBannerMap.UNDO, undo))) {
            assertTrue("$what ${box.toList()} against ${at.toList()}", (0..3).all { kotlin.math.abs(box[it] - (if (it < 2) at[it] else at[it] - 1)) <= 6 })
        }
    }

    /** Guest mode as the household starts it (the box unlocked): the move, then the confirm card's yes. */
    private fun guestIn(os: OsModel, name: String): OsModel {
        val asked = OsMachine.step(os.copy(unlockedUntilMs = OsMachine.UNLOCK_MS, guestServer = true), OsEvent.Go("guest", name, Source.TOUCH), 0).model
        return OsMachine.step(asked, OsEvent.ConfirmAnswer(true), 0).model
    }

    /**
     * Guest mode, measured where it rendered: the strip's chip says who is here, the home holds only the guest set (as the box
     * ships, Timers and Photos), and quick settings hold the volume where it always is and the way out where a finger finds it.
     */
    private fun guestPlacements() {
        val home = Png("os-30-shell-home")
        // A sheet's button (raised glass on the sheet's glass).
        val button = over(OsColor.glass2, OsColor.confirm)
        val guest = Png("os-63-shell-guest-home")
        val tile = { render: Png -> render.box(x0 = 600, y0 = OsLayout.STRIP_H, y1 = OsLayout.HEIGHT - OsLayout.DOCK_H, min = 40) { r, g, b -> near(r, g, b, OsColor.tile) }!! }
        assertEquals("the guest's first tile starts where the home's first does", tile(home)[0].toFloat(), tile(guest)[0].toFloat(), 2f)
        assertEquals("first row top", OsLayout.GRID_TOP.toFloat(), tile(guest)[1].toFloat(), 2f)
        assertEquals("two tiles, Timers and Photos", (tile(guest)[0] + 2 * OsLayout.TILE_W + OsLayout.GRID_GAP - 1).toFloat(), tile(guest)[2].toFloat(), 3f)
        // The chip: in the strip, left of the privacy pill, its words inside the screen.
        // The chip's quiet words between the tiles' edge and the Wi-Fi glyph (which the household's strip has alone there).
        val chip = { render: Png -> render.box(x0 = 640, x1 = 1100, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, OsColor.textMuted, 30) } }
        assertEquals("no guest chip for the household", null, chip(home)?.toList())
        for (name in listOf("os-48-shell-guest", "os-63-shell-guest-home")) {
            val c = chip(Png(name))
            assertTrue("$name: a guest chip ${c?.toList()} in the strip", c != null && c[1] >= 0 && c[3] < OsLayout.STRIP_H)
        }
        // Started by a grown-up, but locked again at once: no open padlock for the guest.
        for (name in listOf("os-48-shell-guest", "os-63-shell-guest-home")) {
            assertEquals("$name: no open padlock", null, Png(name).box(x0 = 640, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, Bob.yellow, 24) }?.toList())
        }
        assertTrue("\"Guest Grandma\" is wider than \"Guest\"", chip(Png("os-48-shell-guest"))!![0] < chip(guest)!![0] - 40)
        // The guest's sheet: the volume where the household's is, and the way out and Home where the map says.
        val qs = Png("os-64-shell-guest-qs")
        // A shorter sheet: its round corners leave fewer glass pixels in its outermost columns than the household's.
        val sheet = qs.box(min = 200) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        assertEquals("sheet left", 48f, sheet[0].toFloat(), 1f)
        assertEquals("sheet top", 0f, sheet[1].toFloat(), 1f)
        val paperish = { r: Int, g: Int, b: Int -> !near(r, g, b, OsColor.confirm, 6) }
        val track = qs.box(x0 = 60, x1 = 640, y0 = 66, y1 = 134, min = 4, like = paperish)!!
        assertTrue("guest volume ${track.toList()} at ${QsSheetMap.VOLUME.toList()}", (0..3).all { kotlin.math.abs(track[it] - QsSheetMap.VOLUME[it] + (if (it < 2) 0 else 1)) <= 2 })
        assertEquals("no brightness for a guest", null, qs.box(x0 = 660, x1 = 1220, y0 = 66, y1 = 134, min = 4, like = paperish)?.toList())
        val buttons = qs.box(x0 = 600, y0 = 140, y1 = sheet[3] - 64, min = 4) { r, g, b -> near(r, g, b, button, 6) }!!
        assertEquals("the way out starts where the map says", QsSheetMap.GUEST_OFF[0].toFloat(), buttons[0].toFloat(), 3f)
        assertEquals("Home ends where the map says", QsSheetMap.GUEST_HOME[2] - 1f, buttons[2].toFloat(), 3f)
        assertEquals("their row", QsSheetMap.GUEST_OFF[1].toFloat(), buttons[1].toFloat(), 3f)
        assertEquals("the guest's sheet ends where the map says", QsSheetMap.GUEST_SHEET[3] - 1f, sheet[3].toFloat(), 2f)
        val x = qs.box(x0 = 1130, x1 = 1210, y0 = 230, y1 = 290, min = 2) { r, g, b -> near(r, g, b, OsColor.textMuted, 40) }!!
        assertEquals("the X centred in its target", (QsSheetMap.GUEST_CLOSE[0] + QsSheetMap.GUEST_CLOSE[2]) / 2f, (x[0] + x[2]) / 2f, 3f)
        assertEquals("the X centred in its target", (QsSheetMap.GUEST_CLOSE[1] + QsSheetMap.GUEST_CLOSE[3]) / 2f, (x[1] + x[3]) / 2f, 3f)
        // The household's sheet carries Guest mode beside Home; its yes is the confirm card's, which says what a guest gets.
        val household = Png("os-54-shell-quick-settings")
        val row = household.box(x0 = 600, y0 = 588, y1 = 660, min = 4) { r, g, b -> near(r, g, b, button, 6) }!!
        assertEquals("Guest mode starts where the map says", QsSheetMap.GUEST_ON[0].toFloat(), row[0].toFloat(), 3f)
        // On a server that does not keep guests private: the why, in quiet words, sits left of the faded Guest mode (which
        // keeps its place), and Home stays where the map says; a guest's sheet says it left of End guest mode.
        val quiet = { r: Int, g: Int, b: Int -> near(r, g, b, OsColor.onSheetQuiet, 40) }
        val faded = Png("os-65-shell-qs-guest-unsupported")
        val why = faded.box(x0 = 300, x1 = QsSheetMap.GUEST_ON[0], y0 = QsSheetMap.GUEST_ON[1], y1 = QsSheetMap.GUEST_ON[3], min = 2, like = quiet)
        assertTrue("the why ${why?.toList()} left of Guest mode", why != null && why[2] < QsSheetMap.GUEST_ON[0] - 8)
        val fadedHome = faded.box(x0 = QsSheetMap.HOME[0] - 8, y0 = 588, y1 = 660, min = 4) { r, g, b -> near(r, g, b, button, 6) }!!
        assertEquals("Home stays where the map says", QsSheetMap.HOME[0].toFloat(), fadedHome[0].toFloat(), 2f)
        assertEquals("Guest mode is faded, not a full button", null,
            faded.box(x0 = QsSheetMap.GUEST_ON[0], x1 = QsSheetMap.GUEST_ON[2], y0 = QsSheetMap.GUEST_ON[1], y1 = QsSheetMap.GUEST_ON[3], min = 30) { r, g, b -> near(r, g, b, button, 6) }?.toList())
        val unguarded = Png("os-66-shell-guest-qs-unguarded")
        val said = unguarded.box(x0 = 88, x1 = QsSheetMap.GUEST_OFF[0], y0 = QsSheetMap.GUEST_OFF[1], y1 = QsSheetMap.GUEST_OFF[3], min = 2, like = quiet)
        assertTrue("the guest's sheet says it ${said?.toList()}", said != null && said[0] >= 86 && said[2] < QsSheetMap.GUEST_OFF[0] - 8)
        val confirm = Png("os-62-shell-qs-guest-confirm").box(min = 100) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        assertEquals("confirm centred", 640f, (confirm[0] + confirm[2]) / 2f, 2f)
        assertTrue("confirm inside the screen ${confirm.toList()}", confirm[0] > 48 && confirm[2] < 1232 && confirm[1] > OsLayout.STRIP_H)
    }

    /** Quick settings, measured where they rendered: the sheet from the top edge, its rows inside it, the strip after it. */
    private fun qsPlacements() {
        val home = Png("os-30-shell-home")
        val controls = listOf(OsColor.glass1, OsColor.glass2, OsColor.glass3).map { over(it, OsColor.confirm) }
        val button = controls[1]
        val off = controls[0]
        val on = controls[2]
        for (name in listOf("os-54-shell-quick-settings", "os-55-shell-qs-mic-off", "os-56-shell-qs-privacy", "os-59-shell-qs-dnd")) {
            val render = Png(name)
            val sheet = render.box(min = 300) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
            assertEquals("$name sheet left", 48f, sheet[0].toFloat(), 1f)
            assertEquals("$name sheet right", 1231f, sheet[2].toFloat(), 1f)
            assertEquals("$name sheet top", 0f, sheet[1].toFloat(), 1f)
            assertTrue("$name sheet ends at ${sheet[3]}, clear of the bottom", sheet[3] < OsLayout.HEIGHT - 40)
            // Its controls (the glass of the tracks, switches, chips and buttons) stay 40 inside it, as v2's sheets keep their content.
            val ink = render.box(x0 = sheet[0], x1 = sheet[2], y1 = sheet[3], min = 4) { r, g, b -> controls.any { near(r, g, b, it, 3) } }!!
            assertTrue("$name ink ${ink.toList()} inside the sheet's padding", ink[0] >= sheet[0] + 38 && ink[2] <= sheet[2] - 38)
            assertTrue("$name: the last row ${ink[3]} ends clear of the X's row", ink[3] < sheet[3] - 64)
        }
        // Where a scenario's finger and DebugBusTest put each target (QsSheetMap), as the sheet rendered them (os-54: the mic
        // and camera on, Hands-free chosen).
        val qs = Png("os-54-shell-quick-settings")
        // A pill's round ends hold fewer pixels than [min] in their outermost columns: [tol] allows for them.
        fun near(at: IntArray, box: IntArray?, what: String, tol: Int = 2) {
            assertTrue("$what ${box?.toList()} against ${at.toList()}", box != null &&
                (0..3).all { kotlin.math.abs(box[it] - (if (it < 2) at[it] else at[it] - 1)) <= tol })
        }
        val paperish = { r: Int, g: Int, b: Int -> !near(r, g, b, OsColor.confirm, 6) }
        near(QsSheetMap.VOLUME, qs.box(x0 = 60, x1 = 640, y0 = 66, y1 = 134, min = 4, like = paperish), "volume track")
        near(QsSheetMap.BRIGHTNESS, qs.box(x0 = 640, x1 = 1220, y0 = 66, y1 = 134, min = 4, like = paperish), "brightness track")
        val switches = intArrayOf(QsSheetMap.TOGGLES.getValue("qs:mic")[0], QsSheetMap.TOGGLES.getValue("qs:mic")[1], QsSheetMap.TOGGLES.getValue("qs:camera")[2], QsSheetMap.TOGGLES.getValue("qs:mic")[3])
        near(switches, qs.box(y0 = 140, y1 = 280, min = 60) { r, g, b -> near(r, g, b, on, 3) }, "the mic's and the camera's switches (on)")
        near(intArrayOf(QsSheetMap.TOGGLES.getValue("dnd")[0], QsSheetMap.TOGGLES.getValue("dnd")[1], QsSheetMap.TOGGLES.getValue("privacy")[2], QsSheetMap.TOGGLES.getValue("dnd")[3]),
            qs.box(x0 = 640, x1 = 1220, y0 = 140, y1 = 280, min = 20) { r, g, b -> near(r, g, b, off, 3) }, "do not disturb's and privacy's switches (off)")
        near(QsSheetMap.MODES.getValue("hands_free"), qs.box(x0 = 200, y0 = 280, y1 = 350, min = 20) { r, g, b -> near(r, g, b, on, 3) }, "Hands-free", tol = 3)
        near(intArrayOf(QsSheetMap.MODES.getValue("push_to_talk")[0], QsSheetMap.MODES.getValue("silent")[1], QsSheetMap.MODES.getValue("silent")[2], QsSheetMap.MODES.getValue("silent")[3]),
            qs.box(x0 = 200, x1 = 1200, y0 = 280, y1 = 350, min = 4) { r, g, b -> near(r, g, b, off, 3) }, "the rest of the mode row", tol = 3)
        near(intArrayOf(QsSheetMap.LENGTHS.getValue("15")[0], QsSheetMap.LENGTHS.getValue("15")[1], QsSheetMap.LENGTHS.getValue("morning")[2], QsSheetMap.LENGTHS.getValue("15")[3]),
            qs.box(x0 = 200, x1 = 1200, y0 = 350, y1 = 425, min = 4) { r, g, b -> near(r, g, b, off, 3) }, "do not disturb's lengths", tol = 3)
        near(intArrayOf(QsSheetMap.PERSONALITIES.getValue("cheerful")[0], QsSheetMap.PERSONALITIES.getValue("cheerful")[1], QsSheetMap.PERSONALITIES.getValue("gentle")[2], QsSheetMap.PERSONALITIES.getValue("cheerful")[3]),
            qs.box(x0 = 200, x1 = 1200, y0 = 425, y1 = 500, min = 4) { r, g, b -> near(r, g, b, off, 3) }, "the personality row", tol = 3)
        near(QsSheetMap.SCENES.getValue("conversation"), qs.box(x0 = 200, y0 = 500, y1 = 570, min = 20) { r, g, b -> near(r, g, b, on, 3) }, "Talk", tol = 3)
        near(intArrayOf(QsSheetMap.SCENES.getValue("game")[0], QsSheetMap.SCENES.getValue("game")[1], QsSheetMap.SCENES.getValue("kitchen")[2], QsSheetMap.SCENES.getValue("game")[3]),
            qs.box(x0 = 300, x1 = 1200, y0 = 500, y1 = 570, min = 4) { r, g, b -> near(r, g, b, off, 3) }, "the rest of the scene row", tol = 3)
        near(QsSheetMap.HOME, qs.box(x0 = QsSheetMap.HOME[0] - 8, y0 = 588, y1 = 660, min = 4) { r, g, b -> near(r, g, b, button, 6) }, "Home")
        near(QsSheetMap.GUEST_ON, qs.box(x0 = 600, x1 = QsSheetMap.HOME[0] - 8, y0 = 588, y1 = 660, min = 4) { r, g, b -> near(r, g, b, button, 6) }, "Guest mode")
        val x = qs.box(x0 = 1130, x1 = 1210, y0 = 660, y1 = 732, min = 2) { r, g, b -> near(r, g, b, OsColor.textMuted, 40) }!!
        assertEquals("the X centred in its target", (QsSheetMap.CLOSE[0] + QsSheetMap.CLOSE[2]) / 2f, (x[0] + x[2]) / 2f, 3f)
        assertEquals("the X centred in its target", (QsSheetMap.CLOSE[1] + QsSheetMap.CLOSE[3]) / 2f, (x[1] + x[3]) / 2f, 3f)
        near(QsSheetMap.CONFIRM_YES, Png("os-57-shell-qs-confirm").box(min = 20) { r, g, b -> near(r, g, b, Bob.yellow, 12) }, "the confirm's yes")
        // A child's tap on the mic: the gate's card over the sheet, where the pad says.
        val gate = Png("os-58-shell-qs-gate").box(min = 100) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        val at = GatePad.card(OsLayout.WIDTH, OsLayout.HEIGHT)
        assertEquals("gate card left", at[0].toFloat(), gate[0].toFloat(), 2f)
        assertEquals("gate card top", at[1].toFloat(), gate[1].toFloat(), 2f)
        // The confirm card in the middle of the screen, over the sheet.
        val confirm = Png("os-57-shell-qs-confirm").box(min = 100) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        assertEquals("confirm centred", 640f, (confirm[0] + confirm[2]) / 2f, 2f)
        assertEquals("confirm centred", 400f, (confirm[1] + confirm[3]) / 2f, 4f)
        // Closed again: the dot ends on the safe margin; with the mic off it says so in words (a wider pill, no green), and
        // with privacy on the coral shield.
        val micOff = Png("os-60-shell-mic-off")
        assertEquals("privacy dot right", 1231f, pill(micOff)[2].toFloat(), 2f)
        assertTrue("\"Mic off\" in words widens the pill: ${pill(micOff).toList()} against ${pill(home).toList()}", pill(micOff)[0] < pill(home)[0] - 40)
        assertEquals("no live mic", null, micOff.box(x0 = 1000, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, OsColor.micLive, 24) }?.toList())
        val privacy = Png("os-61-shell-privacy-on")
        val shield = privacy.box(x0 = 900, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, OsColor.coral, 24) }!!
        assertTrue("the shield ${shield.toList()} is in the pill ${pill(privacy).toList()}", shield[0] > pill(privacy)[0] && shield[2] < pill(privacy)[2])
    }

    /** The gate's card and the strip's padlock, measured where they rendered: a finger, a test and the render agree. */
    private fun gatePlacements() {
        val gate = Png("os-52-shell-gate")
        val w = OsLayout.WIDTH
        val h = OsLayout.HEIGHT
        // The card, raised glass as the confirm card is, in the middle of the screen (the home's tiles behind it are under the dim).
        val card = gate.box(min = 100) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        val at = GatePad.card(w, h)
        assertEquals("card left", at[0].toFloat(), card[0].toFloat(), 2f)
        assertEquals("card top", at[1].toFloat(), card[1].toFloat(), 2f)
        assertEquals("card right", at[2] - 1f, card[2].toFloat(), 2f)
        assertEquals("card bottom", at[3] - 1f, card[3].toFloat(), 2f)
        assertTrue("clear of the strip", card[1] > OsLayout.STRIP_H)
        // The pad: twelve glass keys, from the 1 to the close key, each at least the 72 dp target. The answer's two places are
        // the same glass but only 128 wide a row, under [min].
        val key = over(OsColor.glass1, OsColor.confirm)
        val pad = gate.box(x0 = at[0], y0 = at[1], x1 = at[2], y1 = at[3], min = 200) { r, g, b -> near(r, g, b, key, 3) }!!
        val first = GatePad.box(GateKey.K1, w, h)
        val last = GatePad.box(GateKey.CLOSE, w, h)
        assertEquals("pad left", first[0].toFloat(), pad[0].toFloat(), 2f)
        assertEquals("pad top", first[1].toFloat(), pad[1].toFloat(), 2f)
        assertEquals("pad right", last[2] - 1f, pad[2].toFloat(), 2f)
        assertEquals("pad bottom", last[3] - 1f, pad[3].toFloat(), 2f)
        assertTrue(GatePad.KEY_W >= OsLayout.TARGET && GatePad.KEY_H >= OsLayout.TARGET)
        for (k in GateKey.entries) assertEquals(k, GatePad.keyAt(GatePad.box(k, w, h)[0] + 5, GatePad.box(k, w, h)[1] + 5, w, h))
        assertEquals("between two keys is no key", null, GatePad.keyAt(first[2] + 3, first[1] + 5, w, h))
        // Locked, the strip has no padlock; unlocked, a yellow one stands left of the Wi-Fi glyph, which stays where it was,
        // as the privacy dot does. Its glyph is centred in the strip (its 72 dp target reaches past it).
        val home = Png("os-30-shell-home")
        val open = Png("os-53-shell-unlocked")
        val yellow = { render: Png -> render.box(x0 = 640, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, Bob.yellow, 24) } }
        assertEquals("no padlock while locked", null, yellow(home)?.toList())
        assertEquals("nor under the gate's card", null, yellow(gate)?.toList())
        val padlock = yellow(open)!!
        val wifi = { render: Png -> render.box(x0 = 1080, x1 = pill(render)[0], y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, OsColor.textMuted, 30) }!! }
        assertEquals("the Wi-Fi glyph stays", wifi(home).toList(), wifi(open).toList())
        assertEquals("the privacy dot stays", pill(home).toList(), pill(open).toList())
        assertTrue("the padlock ${padlock.toList()} is left of the Wi-Fi ${wifi(open).toList()}", padlock[2] < wifi(open)[0] - 16)
        val cx = (padlock[0] + padlock[2]) / 2
        val cy = (padlock[1] + padlock[3]) / 2
        assertEquals("the padlock's target is centred in the strip", OsLayout.STRIP_H / 2f, cy.toFloat(), 3f)
        // Where a scenario's finger goes (os-gate-adult taps it there).
        assertEquals("padlock x", PADLOCK_X.toFloat(), cx.toFloat(), 4f)
    }

    /** Where the shell landed, measured on its renders (px; 1 px = 1 dp on the Portal). */
    private fun shellPlacements() {
        val home = Png("os-30-shell-home")
        // The home as it ships: the full grid of nine glass tiles, ending at the safe margin.
        val tiles = home.box(x0 = 600, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 40) { r, g, b -> near(r, g, b, OsColor.tile) }!!
        assertEquals("first tile left", OsLayout.GRID_LEFT.toFloat(), tiles[0].toFloat(), 2f)
        assertEquals("first row top", OsLayout.GRID_TOP.toFloat(), tiles[1].toFloat(), 2f)
        assertEquals("third tile right", 1231f, tiles[2].toFloat(), 2f)
        assertEquals("third row bottom", OsLayout.GRID_BOTTOM - 1f, tiles[3].toFloat(), 2f)
        // Bob stands beside them, clear of them, his body's middle at 30 % of the width, over the dock.
        val bob = home.box(x1 = 640, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 20, like = ::clay)!!
        assertEquals("Bob beside the tiles", 384f, (bob[0] + bob[2]) / 2f, 25f)
        assertTrue("Bob ends at ${bob[2]}, before the tiles", bob[2] < OsLayout.GRID_LEFT)
        assertTrue("his head ${bob[1]} is under the strip", bob[1] >= OsLayout.STRIP_H + 16)
        // His invitation under him: one line, centred on him, a clear line above the dock.
        val hint = home.box(x1 = 640, y0 = bob[3] + 12, y1 = DOCK_TOP, min = 2) { r, g, b -> near(r, g, b, Bob.sky, 24) }!!
        assertEquals("the hint is centred under Bob", 384f, (hint[0] + hint[2]) / 2f, 12f)
        assertTrue("the hint ends at ${hint[3]}, above the dock", hint[3] <= DOCK_TOP - 8)
        // The dock, edge to edge along the bottom, and the strip's privacy dot on the safe margin.
        val dock = home.box(y0 = DOCK_TOP - 24, min = 80) { r, g, b -> near(r, g, b, OsColor.dock) }!!
        assertEquals("dock edge to edge", 1279, dock[2] - dock[0])
        assertEquals("dock top", DOCK_TOP.toFloat(), dock[1].toFloat(), 2f)
        assertEquals("privacy dot right", 1231f, pill(home)[2].toFloat(), 2f)
        // Every app: the whole grid, three rows of three.
        val grid = Png("os-49-shell-every-app").box(x0 = 600, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 40) { r, g, b ->
            near(r, g, b, OsColor.tile)
        }!!
        assertEquals("grid", listOf(OsLayout.GRID_LEFT, OsLayout.GRID_TOP, OsLayout.GRID_RIGHT - 1, OsLayout.GRID_BOTTOM - 1), grid.toList())
        // His reply's caption: one line across the screen, a clear line above the dock; centre stage he stands under the strip.
        val speaking = Png("os-39-shell-speaking")
        val caption = speaking.box(y0 = 600, y1 = DOCK_TOP, min = 2) { r, g, b -> near(r, g, b, Bob.paper, 24) }!!
        assertEquals("caption centred", 640f, (caption[0] + caption[2]) / 2f, 12f)
        assertTrue("caption ${caption[1]} to ${caption[3]}: a clear line above the dock", caption[1] >= 626 && caption[3] <= DOCK_TOP - 16)
        val centre = speaking.box(y0 = OsLayout.STRIP_H, y1 = 620, min = 20, like = ::clay)!!
        assertEquals("Bob centre stage", 640f, (centre[0] + centre[2]) / 2f, 25f)
        assertTrue("his head ${centre[1]} is under the strip", centre[1] >= OsLayout.STRIP_H + 16)
        assertTrue("his feet ${centre[3]} are over his caption", centre[3] < caption[1] - 24)
        // A timer's card beside him (v2's AnswerCard, its own raised card), with the dock on screen: between the strip and the dock.
        val card = Png("os-40-shell-timer-card").box(x0 = 700, y1 = DOCK_TOP, min = 100) { r, g, b -> near(r, g, b, Bob.card) }!!
        assertEquals("card left", 768f, card[0].toFloat(), 1f)
        assertTrue("card ${card[1]} to ${card[3]}", card[1] >= OsLayout.STRIP_H && card[3] < DOCK_TOP)
        // A ring takes the dock away (no Home glyph down there) and keeps the strip.
        val ringing = Png("os-41-shell-ringing")
        assertEquals("no dock under a ring", null, ringing.box(x1 = 240, y0 = DOCK_TOP + 2, min = 2) { r, g, b -> near(r, g, b, Bob.paper, 12) }?.toList())
        assertEquals("privacy dot right", 1231f, pill(ringing)[2].toFloat(), 2f)
        // C-19-o, the wiring (BobOs's Frame carries os.notificationPrivacy to the ringing card): under PRIVATE the card's
        // label is the private line, "Timer's done", visibly shorter than "Pasta timer done" from the same left edge.
        fun ringLabel(png: Png): IntArray = png.box(x0 = 790, y0 = 120, x1 = 1210, y1 = 190) { r, g, b -> near(r, g, b, Bob.sky, 40) }!!
        val full = ringLabel(ringing)
        val private = ringLabel(Png("os-41b-shell-ringing-private"))
        assertEquals("the private label starts where the full one does", full[0].toFloat(), private[0].toFloat(), 2f)
        assertTrue("the private label (${private[2]}) is shorter than \"Pasta timer done\" (${full[2]})", private[2] < full[2] - 30)
        // At night and under the camera only the privacy dot is left of the strip, where it always is: the live mic's green
        // at night exactly where the home has it, and over the camera the camera's sky glyph ending 12 inside the pill, whose
        // right edge is the safe margin (the mic's green has moved left to make room for the camera's dot).
        val night = Png("os-45-shell-night")
        assertEquals("the dot at night is where it is by day", liveMic(home).toList(), liveMic(night).toList())
        val camera = Png("os-46-shell-camera")
        val lens = camera.box(x0 = 1000, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, OsColor.cameraLive, 24) }!!
        assertEquals("the camera's glyph ends 12 inside the pill", 1218f, lens[2].toFloat(), 2f)
        assertTrue("the mic's green is still there, left of the camera", liveMic(camera)[2] < lens[0])
        for ((name, face) in listOf("night" to night, "camera" to camera)) {
            assertEquals("$name: no clock in the strip", null, face.box(x1 = 400, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, Bob.paper, 24) }?.toList())
            assertEquals("$name: no dock", null, face.box(x1 = 240, y0 = DOCK_TOP + 2, min = 2) { r, g, b -> near(r, g, b, Bob.paper, 12) }?.toList())
        }
        // The strip's notes stand left of the Wi-Fi glyph, which stays where the home has it: the server out of reach in coral
        // (the Wi-Fi is up, so its own glyph is not slashed), then the sound off and the waiting update in the quiet ink.
        val notes = Png("os-51-shell-notes")
        val coral = notes.box(x0 = 640, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, Bob.coral, 24) }!!
        val wifi = { render: Png -> render.box(x0 = 640, x1 = pill(render)[0], y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, OsColor.textMuted, 30) }!! }
        assertEquals("no coral on the home's strip", null, home.box(x0 = 640, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, Bob.coral, 24) }?.toList())
        assertEquals("the Wi-Fi glyph ends where it does at home", wifi(home)[2], wifi(notes)[2])
        assertTrue("three glyphs, 24 wide and 16 apart, left of the Wi-Fi: ${coral[0]} to ${wifi(notes)[2]}", wifi(notes)[2] - coral[0] in 134..144)
        assertEquals("the privacy dot stays", pill(home).toList(), pill(notes).toList())
        // In an app he peeks from the bottom right corner, on the dock's top edge, clear of the content.
        val peek = Png("os-32-shell-timers").box(x0 = 1040, y0 = 500, y1 = DOCK_TOP + 2, min = 6, like = ::clay)!!
        assertEquals("his feet on the dock", DOCK_TOP.toFloat(), peek[3].toFloat(), 4f)
        assertTrue("he peeks from ${peek[0]}", peek[0] > OsLayout.MARGIN + CONTENT_W)
    }

    /** The privacy dot's glass pill in the strip, right of the padlock's glass disc (which ends by x 1080). */
    private fun pill(render: Png): IntArray = render.box(x0 = 1080, y1 = OsLayout.STRIP_H, min = 8) { r, g, b -> near(r, g, b, OsColor.glass1) }!!

    /** The privacy dot's live mic (its green dot and glyph), which nothing else in the strip's corner has. */
    private fun liveMic(render: Png): IntArray =
        render.box(x0 = 1000, y1 = OsLayout.STRIP_H, min = 2) { r, g, b -> near(r, g, b, OsColor.micLive, 24) }!!

    /**
     * Plan section 34 (E-34-b): the tour's three cards over the home, and a guest's one card (a guest never sees the
     * household's three). Measured where they landed: raised glass on the safe margin, above the dock and right of Bob,
     * with Next (the one yellow) in the card and Skip's quiet pill beside it.
     */
    @Test
    fun meetBob() {
        val welcome = OsMachine.step(OsModel(), OsEvent.Welcomed, 0).model
        val second = OsMachine.step(welcome, OsEvent.Go(Catalog.MEET_NEXT, null, Source.TOUCH), 0).model
        val third = OsMachine.step(second, OsEvent.Go(Catalog.MEET_NEXT, null, Source.TOUCH), 0).model
        shell("os-82-shell-meet-0", os = welcome)
        shell("os-82-shell-meet-1", os = second)
        shell("os-82-shell-meet-2", os = third)
        val guest = OsMachine.step(guestIn(OsModel(guestServer = true), "Grandma"), OsEvent.Welcomed, 0).model
        shell("os-83-shell-meet-guest", os = guest)
        // E-34-c: his own moves for the cards, played on the pinned clock: the greeting's wave, and the point at what the
        // Home card asks for (the dock's Home, to his lower left).
        shell("os-84-shell-meet-wave", os = welcome, pin = PinnedTime(T0, cue = { d, t -> d.tourMove(0, t - 700) }))
        shell("os-84-shell-meet-point", os = second, pin = PinnedTime(T0, cue = { d, t -> d.tourMove(1, t - 500) }))
        val png = Png("os-82-shell-meet-0")
        val card = png.box(x0 = 560, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 60) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        assertEquals("the card's right edge on the safe margin", 1231f, card[2].toFloat(), 2f)
        assertEquals("the card's left edge", 592f, card[0].toFloat(), 2f)
        assertTrue("the card ends clear of the dock (${card[3]})", card[3] <= DOCK_TOP - 16)
        assertTrue("the card starts right of Bob (${card[0]})", card[0] > 576)
        val next = png.box(x0 = card[0], y0 = card[1], x1 = card[2], y1 = card[3], min = 20) { r, g, b -> near(r, g, b, Bob.yellow, 12) }!!
        assertTrue("Next's yellow is in the card: ${next.toList()}", next[0] > card[0] && next[2] < card[2])
        val skipFill = over(OsColor.glass1, OsColor.confirm)
        val skip = png.box(x0 = card[0], x1 = next[0] - 8, y0 = next[1], y1 = next[3], min = 12) { r, g, b -> near(r, g, b, skipFill, 3) }!!
        assertTrue("Skip's quiet pill is left of Next: ${skip.toList()}", skip[0] > card[0] && skip[2] < next[0])
        // The guest's one card is drawn the same way, and its Next is there too.
        val guestPng = Png("os-83-shell-meet-guest")
        val guestCard = guestPng.box(x0 = 560, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 60) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        assertEquals("the guest's card on the safe margin", 1231f, guestCard[2].toFloat(), 2f)
        assertTrue("the guest's Next is drawn", guestPng.box(x0 = guestCard[0], y0 = guestCard[1], x1 = guestCard[2], y1 = guestCard[3], min = 20) {
            r, g, b -> near(r, g, b, Bob.yellow, 12)
        } != null)
    }

    /**
     * Plan 9.1 (E-9.1-c): the Kitchen scene's own layout — the running timers read huge (the largest numeric token that
     * fits one line) and his reply's caption steps up one size. Another scene keeps the stage's sizes.
     */
    @Test
    fun kitchen() {
        val timers = OsModel(scene = "kitchen", sceneManual = true)
            .let { OsMachine.step(it, OsEvent.Go("app:time:timers", null, Source.TOUCH), 0).model }
        val fits = mutableMapOf<String, Float>()
        shell("os-86-shell-kitchen-timers", os = timers, box = { t ->
            READY.copy(timers = listOf(TimerChip("t1", "timer", "Pasta", t + 252_000), TimerChip("t2", "timer", "Tea", t + 3_723_000)))
        }) { KitchenTimerFits(fits) }
        assertEquals("a four-minute countdown sets in numericXl", 96f, fits.getValue("4:12"), 0f)
        assertTrue("an hour-long countdown has a smaller step that fits: $fits", fits.getValue("1:02:03") < 96f)
        // His reply in the Kitchen scene: the caption at 44/56, the stage's own colour (the render shows it under him).
        shell("os-86-shell-kitchen-caption", os = OsModel(scene = "kitchen", sceneManual = true),
            box = { READY.copy(screen = Screen.Speaking, turnHandle = 1, reply = "Pasta timer set for ten minutes. Enjoy your dinner!") },
            v = BoxVisuals(speakLevel = 0.4f))
        assertEquals("the caption's one step up", 44f, kitchenCaption(Type.caption, kitchen = true).fontSize.value, 0f)
    }

    /** The Kitchen timer's type for each countdown at the row's countdown width (about half the 960 content): the token it picks. */
    @Composable
    private fun KitchenTimerFits(into: MutableMap<String, Float>) {
        val measurer = rememberTextMeasurer()
        SideEffect {
            for (text in listOf("4:12", "1:02:03")) {
                into[text] = fitStyle(measurer, text, kitchenTimerSteps(), 1, KITCHEN_TIMER_W).fontSize.value
            }
        }
    }

    /**
     * Plan 9.2 (E-9.2-c): the shell's two scene chips — "Kitchen mode?" with Yes / Not now under the strip, and
     * "Back to normal" for the short window after an automatic switch; neither shows on the plain home.
     */
    @Test
    fun sceneChips() {
        shell("os-88-shell-scene-suggest", os = OsModel(sceneSuggest = "kitchen"))
        shell("os-88-shell-scene-back", os = OsModel(scene = OsMachine.KITCHEN, sceneAuto = OsMachine.KITCHEN, sceneAutoAt = CLOCK_AT - 1_000))
        // An alert stacks under the chips rather than covering them (both in the shell's top column, E-9.2-c).
        shell("os-88-shell-scene-suggest-banner", os = OsModel(sceneSuggest = "kitchen", alerts = listOf(Alert("a1", AlertKind.INFO, "Family note", atMs = 5))))
        val both = Png("os-88-shell-scene-suggest-banner")
        val yesBoth = both.box(x0 = 500, y0 = OsLayout.STRIP_H, y1 = 400, min = 20) { r, g, b -> near(r, g, b, Bob.yellow, 12) }!!
        val banner = both.box(x0 = 260, x1 = 1020, y0 = 140, y1 = 500, min = 60) { r, g, b -> near(r, g, b, OsColor.banner, 3) }!!
        assertTrue("the chip ends above the banner (${yesBoth[3]} < ${banner[1]})", yesBoth[3] < banner[1])
        val suggest = Png("os-88-shell-scene-suggest")
        // The suggestion's own glass and its yellow Yes, in the shell's slot under the strip (not over Bob).
        assertTrue("the suggestion chip is drawn", suggest.box(x0 = 480, y0 = OsLayout.STRIP_H, y1 = 260, min = 20) {
            r, g, b -> near(r, g, b, OsColor.glass1, 4)
        } != null)
        val yes = suggest.box(x0 = 500, y0 = OsLayout.STRIP_H, y1 = 260, min = 20) { r, g, b -> near(r, g, b, Bob.yellow, 12) }
        assertTrue("its Yes is there: ${yes?.toList()}", yes != null && yes[0] > 480)
        val back = Png("os-88-shell-scene-back")
        assertTrue("Back to normal's ink chip is drawn", back.box(x0 = 480, y0 = OsLayout.STRIP_H, y1 = 160, x1 = 630, min = 20) {
            r, g, b -> near(r, g, b, OsColor.confirm, 4)
        } != null)
        val plain = Png("os-30-shell-home")
        assertNull("the plain home has no Back to normal", plain.box(x0 = 480, y0 = OsLayout.STRIP_H, y1 = 160, x1 = 630, min = 20) {
            r, g, b -> near(r, g, b, OsColor.confirm, 4)
        })
        assertNull("nor a suggestion's Yes", plain.box(x0 = 500, y0 = OsLayout.STRIP_H, y1 = 260, min = 20) { r, g, b -> near(r, g, b, Bob.yellow, 12) })
    }

    /**
     * Plan 9.1 (E-9.1-g): the Game scene's scoreboard beside Bob — playing, paused and ended all draw it (an ended board
     * stays until a new game), and with no game there is no card at all.
     */
    @Test
    fun gameBoard() {
        val playing = Server.Game(Server.Game.Status.PLAYING, listOf(3, 2), 0, "animal_riddles")
        val scene = OsModel(scene = OsMachine.GAME, sceneManual = true)
        shell("os-85-shell-game-playing", os = scene, box = { READY.copy(game = playing) })
        shell("os-85-shell-game-paused", os = scene, box = { READY.copy(game = playing.copy(status = Server.Game.Status.PAUSED)) })
        shell("os-85-shell-game-ended", os = scene,
            box = { READY.copy(game = playing.copy(status = Server.Game.Status.ENDED, turnIndex = null)) })
        shell("os-85-shell-game-none", os = scene)
        fun card(name: String) = Png(name).box(x0 = 700, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 100) { r, g, b -> near(r, g, b, Bob.card) }
        val board = card("os-85-shell-game-playing")!!
        assertEquals("the card zone's left edge", 768f, board[0].toFloat(), 2f)
        assertTrue("the board is above the dock (${board[3]})", board[3] < DOCK_TOP)
        assertTrue("the board is under the strip (${board[1]})", board[1] > OsLayout.STRIP_H)
        for (name in listOf("os-85-shell-game-paused", "os-85-shell-game-ended")) assertTrue(name, card(name) != null)
        assertNull("no game, no card", card("os-85-shell-game-none"))
    }

    /**
     * C-4.1-g: an app's own empty state (its own Bob) hides the corner Bob, and the dock's yellow Talk stands in for him so
     * a tap to talk always has a target; with tasks to show, the corner Bob is back and (hands-free) the dock has no Talk.
     */
    private fun emptyStateHasTheStage() {
        // The corner Bob's place: bottom right, above the dock ([Spot.PEEK]).
        fun cornerBob(png: Png) = png.box(x0 = 1040, y0 = DOCK_TOP - 200, y1 = DOCK_TOP, min = 20) { r, g, b -> clay(r, g, b) }
        fun talk(png: Png) = png.box(y0 = DOCK_TOP, min = 20) { r, g, b -> near(r, g, b, OsColor.yellow, 12) }
        val full = Png("os-80-shell-tasks")
        assertTrue("tasks to show: the corner Bob is there", cornerBob(full) != null)
        assertNull("tasks to show, hands-free: no Talk in the dock", talk(full))
        for (name in listOf("os-80-shell-tasks-done", "os-81-shell-weather-empty")) {
            val empty = Png(name)
            assertNull("$name: no corner Bob", cornerBob(empty))
            assertTrue("$name: the dock's Talk stands in for him", talk(empty) != null)
        }
    }

    /** E-2.1-e: the slideshow on a fixture photo (never a household one): full-bleed, the clock, Bob small in the corner. */
    @Test
    fun ambientShowsThePhotoTheClockAndBobInTheCorner() {
        val fixture = File(javaClass.getResource("/ambient/fixture-photo.jpg")!!.toURI())
        val os = OsModel(stack = listOf(`fun`.openbob.box.os.Surface.Home, `fun`.openbob.box.os.Surface.Ambient))
        shell("os-90-ambient-photo", os = os, slides = listOf(`fun`.openbob.box.os.Slide.Photo("fixture")), photo = { fixture })
        val png = Png("os-90-ambient-photo")
        // The fixture's green hills fill the middle: the photo is drawn full-bleed under the chrome.
        assertTrue("the photo shows", png.box(x0 = 400, x1 = 900, y0 = 600, y1 = DOCK_TOP, min = 50) { r, g, b -> near(r, g, b, androidx.compose.ui.graphics.Color(0xFF5A8C55), 24) } != null)
        assertTrue("Bob rests in the corner", png.box(x0 = 1040, y0 = DOCK_TOP - 200, y1 = DOCK_TOP, min = 20) { r, g, b -> clay(r, g, b) } != null)
        // E-2.1-e3: full-bleed. The sky (under its scrim) reaches the strip's row, never the ground's ink...
        assertTrue("the photo reaches the strip", png.box(x0 = 700, x1 = 900, y0 = 0, y1 = OsLayout.STRIP_H, min = 20) { r, _, b -> b > 100 && b > r + 30 } != null)
        // ...and the hills (under the dock's glass and scrim) its row.
        assertTrue("the photo reaches the dock", png.box(x0 = 700, x1 = 900, y0 = DOCK_TOP, y1 = OsLayout.HEIGHT, min = 40) { r, g, b -> g > r + 20 && g > b } != null)
        // The clock (paper, the big bright figures on the left; right of the dock's Home glyph) stands above the dock, never on it.
        val clock = png.box(x0 = 150, x1 = 520, y0 = OsLayout.STRIP_H, y1 = OsLayout.HEIGHT, min = 12) { r, g, b -> r > 230 && g > 230 && b > 220 }
        assertTrue("the clock shows", clock != null)
        assertTrue("the clock clears the dock (bottom ${clock!![3]})", clock[3] < DOCK_TOP)
    }

    /** E-2.1-f: each card slide is its home tile, big on the ground, while the show plays (no strip, no dock). */
    @Test
    fun ambientCardSlidesAreTheirTiles() {
        val os = OsModel(stack = listOf(`fun`.openbob.box.os.Surface.Home, `fun`.openbob.box.os.Surface.Ambient))
        val cards = listOf(
            "tasks" to `fun`.openbob.box.os.Slide.Tasks(3),
            "timer" to `fun`.openbob.box.os.Slide.Timer(TimerChip("t1", "timer", "Pasta", CLOCK_AT + 252_000)),
            "routine" to `fun`.openbob.box.os.Slide.Routine(`fun`.openbob.box.net.RoutineItem("Morning news", "Sunny, 18 degrees", 1)),
            "agenda" to `fun`.openbob.box.os.Slide.Agenda(`fun`.openbob.box.net.AgendaItem("Dentist", "15:30", allDay = false)),
            "no-photos" to `fun`.openbob.box.os.Slide.NoPhotos,
            // E-2.1-f3: a ~40-character line and an hour-long countdown, never cut off.
            "routine-long" to `fun`.openbob.box.os.Slide.Routine(`fun`.openbob.box.net.RoutineItem("Morning news", LONG_LINE, 1)),
            "timer-hour" to `fun`.openbob.box.os.Slide.Timer(TimerChip("t2", "timer", "Roast", CLOCK_AT + 3_723_000)),
        )
        val fits = mutableMapOf<String, Boolean>()
        for ((name, slide) in cards) {
            shell("os-91-ambient-card-$name", os = os, slides = listOf(slide)) { if (name == "timer-hour") FitsBigTile(fits) }
            val png = Png("os-91-ambient-card-$name")
            // The tile's title (paper) stands in the middle of the screen; the dock's row is bare ground (immersive).
            assertTrue("$name: the card's words show", png.box(x0 = 400, x1 = 880, y0 = 200, y1 = 600, min = 6) { r, g, b -> r > 220 && g > 220 && b > 210 } != null)
            assertNull("$name: no dock while it plays", png.box(x0 = 560, x1 = 720, y0 = DOCK_TOP, y1 = OsLayout.HEIGHT, min = 6) { r, g, b -> r > 220 && g > 220 && b > 210 })
            // E-2.1-f2: the words scale with the tile (title in title, the line in display): they read across the room.
            val words = png.box(x0 = 444, x1 = 836, y0 = 400, y1 = 600, min = 6) { r, g, b -> lit(r, g, b) || (r > 200 && g > 140 && b < 140) }
            assertTrue("$name: the card's words are big (${words?.let { it[3] - it[1] }} px tall)", words != null && words[3] - words[1] >= 70)
            assertTrue("$name: the show's clock shows while it plays", bigClock(png) != null)
            // E-2.1-f3: the words stay inside the tile's padding (468 to 812), never past its edge.
            assertTrue("$name: the words stay inside the tile (${words!![0]} to ${words[2]})", words[0] >= 466 && words[2] <= 814)
        }
        // E-2.1-f3: the long line wraps (two lines tall) and nothing is cut off at the size each line is set in.
        val long = Png("os-91-ambient-card-routine-long").box(x0 = 444, x1 = 836, y0 = 300, y1 = 600, min = 6) { r, g, b -> lit(r, g, b) }!!
        assertTrue("the long line takes two lines (${long[3] - long[1]} px tall)", long[3] - long[1] >= 100)
        assertEquals("nothing cut off", mapOf(LONG_LINE to true, "Sunny, 18 degrees" to true, "1:02:03" to true), fits)
        // Paused by a tap: the strip and the dock are back over the card, and the time shows once (the strip's), never twice.
        shell("os-92-ambient-paused", os = os.copy(ambient = `fun`.openbob.box.os.AmbientSettings(paused = true)), slides = listOf(cards[0].second))
        assertNull("paused: no big clock", bigClock(Png("os-92-ambient-paused")))
    }

    /**
     * Rows 2.1/17: a socket loss over the cached slideshow keeps the show on screen under its banner — the Ambient surface
     * stays (Bob's offline face does not cover it), Bob peeks from his corner and the v2 reason line is gone. By day and
     * with the system's animations off.
     */
    @Test
    fun ambientKeepsPlayingUnderTheOfflineBanner() {
        val os = OsModel(stack = listOf(Surface.Home, Surface.Ambient))
        val offline = { t: Long -> READY.copy(screen = Screen.Offline(t + 4_000)) }
        val slides = listOf(Slide.Routine(RoutineItem("Morning news", "Sunny, 18 degrees", 1)))
        for (reduced in listOf(false, true)) {
            val name = if (reduced) "os-93-ambient-offline-reduced" else "os-93-ambient-offline"
            shell(name, os = os, box = offline, live = LIVE.copy(online = false), slides = slides, reduced = reduced)
            val png = Png(name)
            // The show's big tile is on screen: the surface is not hidden under Bob's offline face.
            assertNotNull("$name: the show's tile shows",
                png.box(x0 = 400, x1 = 880, y0 = 150, y1 = DOCK_TOP, min = 40) { r, g, b -> near(r, g, b, OsColor.tile) })
            // The offline banner is above it: the one message, not the banner plus the reason under Bob.
            assertNotNull("$name: the offline banner shows",
                png.box(x0 = 350, x1 = 930, y0 = 0, y1 = 150, min = 45) { r, g, b -> near(r, g, b, OsColor.offline, 3) })
            // Bob peeks from his corner, not centre stage (his offline face's place).
            assertNotNull("$name: Bob peeks from the corner",
                png.box(x0 = 1040, y0 = DOCK_TOP - 200, y1 = DOCK_TOP, min = 20) { r, g, b -> clay(r, g, b) })
            assertNull("$name: no Bob centre stage",
                png.box(x0 = 480, x1 = 800, y0 = 180, y1 = 560, min = 20) { r, g, b -> clay(r, g, b) })
        }
    }

    /** Whether each big line sets in its stepped token, inside a big tile's padding, with nothing cut off (E-2.1-f3). */
    @Composable
    private fun FitsBigTile(into: MutableMap<String, Boolean>) {
        val measurer = rememberTextMeasurer()
        val width = OsLayout.TILE_BIG - 2 * OsSpace.space4.value.toInt()
        SideEffect {
            for ((line, toned) in listOf(LONG_LINE to false, "Sunny, 18 degrees" to false, "1:02:03" to true)) {
                val (styles, lines) = bigLineSteps(toned)
                val style = fitStyle(measurer, line, styles, lines, width)
                into[line] = !measurer.measure(line, style, maxLines = lines, softWrap = lines > 1,
                    constraints = androidx.compose.ui.unit.Constraints(maxWidth = width)).hasVisualOverflow
            }
        }
    }

    /** The paper words on a dark ground. */
    private fun lit(r: Int, g: Int, b: Int): Boolean = r > 220 && g > 220 && b > 210

    /** The show's big clock: paper figures left of the centred card, between the strip and the dock. */
    private fun bigClock(png: Png): IntArray? =
        png.box(x0 = 0, x1 = 420, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 12) { r, g, b -> lit(r, g, b) }

    /** Bob OS itself under a pinned clock: [box] makes the box's model from the time it renders (what counts down from now). */
    private fun shell(name: String, os: OsModel = OsModel(), box: (Long) -> BoxModel = { READY }, live: Live = LIVE, aside: Moment? = null,
        v: BoxVisuals = BoxVisuals(), pin: PinnedTime = PinnedTime(T0), slides: List<`fun`.openbob.box.os.Slide> = emptyList(),
        photo: (String) -> File? = { null }, glow: Long = 0, reduced: Boolean? = null, also: @Composable () -> Unit = {}) {
        paparazzi.snapshot(name) {
            val model = remember { box(CLOCK_AT) }
            CompositionLocalProvider(LocalInspectionMode provides true, LocalBobTime provides pin, LocalWallTime provides CLOCK_AT,
                LocalReducedMotion provides reduced) {
                BobOs(os, aside, model, live, visuals = { v }, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {}, onTap = {}, onNightCalm = {},
                    onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {},
                    slides = slides, photo = photo, onGesture = {}, glow = glow)
                also()
            }
        }
    }

    /**
     * The shell after a person went to each of [targets] in turn (OsMachine, as a tap). Where one of them is for grown-ups
     * the box is unlocked, as it must be for that tap to open it: its render shows the strip's open padlock.
     */
    private fun os(vararg targets: String): OsModel {
        val unlocked = targets.any { Catalog.find(it)?.gated == true }
        // Welcomed by a server that keeps guests private (os_settings): the box as it normally runs.
        return targets.fold(OsModel(unlockedUntilMs = if (unlocked) OsMachine.UNLOCK_MS else 0, guestServer = true)) { m, target ->
            OsMachine.step(m, OsEvent.Go(target, null, Source.TOUCH), 0).model
        }
    }

    /** Settings, People (row 26.1) with its names: a render of the page's chips, Add and Forget names. */
    private fun settingsPeople(): OsModel {
        val open = OsMachine.step(OsModel(unlockedUntilMs = OsMachine.UNLOCK_MS, guestServer = true),
            OsEvent.Go("app:settings", null, Source.TOUCH), 0).model
        val withNames = open.copy(people = listOf("Grandma", "Sam"), person = "Grandma")
        return OsMachine.step(withNames, OsEvent.Go("app:settings", "people", Source.TOUCH), 0).model
    }

    /** Where the composed home landed (px; 1 px = 1 dp on the Portal), measured on its render. */
    private fun placements() {
        val home = Png("os-20-home")
        // The tile grid: three rows of three glass tiles, ending at the safe margin (1232).
        val tiles = home.box(x0 = 600, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 40) { r, g, b -> near(r, g, b, OsColor.tile) }!!
        assertEquals("grid left", OsLayout.GRID_LEFT.toFloat(), tiles[0].toFloat(), 2f)
        assertEquals("grid right", 1231f, tiles[2].toFloat(), 2f)
        assertEquals("grid top", OsLayout.GRID_TOP.toFloat(), tiles[1].toFloat(), 2f)
        assertEquals("grid bottom", OsLayout.GRID_BOTTOM - 1f, tiles[3].toFloat(), 2f)
        // Nothing of the grid in front of Bob: his side stays clear of tile colour.
        assertEquals("Bob's side clear", null, home.box(x1 = 600, y0 = OsLayout.STRIP_H, y1 = DOCK_TOP, min = 40) { r, g, b ->
            near(r, g, b, OsColor.tile)
        })
        // The dock: its glass from y 712 to the bottom, edge to edge.
        val dock = home.box(y0 = DOCK_TOP - 24, min = 80) { r, g, b -> near(r, g, b, OsColor.dock) }!!
        assertEquals("dock edge to edge", 1279, dock[2] - dock[0])
        assertEquals("dock top", DOCK_TOP.toFloat(), dock[1].toFloat(), 2f)
        assertEquals("dock bottom", 799f, dock[3].toFloat(), 1f)
        // Its Home button's glyph is in the safe margin's button.
        val homeGlyph = home.box(x1 = 240, y0 = DOCK_TOP + 2, min = 2) { r, g, b -> near(r, g, b, Bob.paper, 12) }!!
        assertTrue("Home glyph in its button", homeGlyph[0] >= OsLayout.MARGIN && homeGlyph[2] <= OsLayout.MARGIN + DOCK_ITEM_W)
        // The strip's privacy dot ends on the safe margin.
        assertEquals("privacy dot right", 1231f, pill(home)[2].toFloat(), 2f)
        // Quick settings hang from the top edge across the safe width.
        val sheet = Png("os-21-quick-settings").box(min = 300) { r, g, b -> near(r, g, b, OsColor.confirm) }!!
        assertEquals("sheet left", 48f, sheet[0].toFloat(), 1f)
        assertEquals("sheet right", 1231f, sheet[2].toFloat(), 1f)
        assertEquals("sheet top", 0f, sheet[1].toFloat(), 1f)
        assertTrue("sheet fits above the bottom", sheet[3] < OsLayout.HEIGHT - 40)
    }

    /** [top] over [bottom], as the screen blends them. */
    private fun over(top: Color, bottom: Color): Color = Color(
        red = top.red * top.alpha + bottom.red * (1 - top.alpha), green = top.green * top.alpha + bottom.green * (1 - top.alpha),
        blue = top.blue * top.alpha + bottom.blue * (1 - top.alpha))

    /** Tasks open with [list] as the feed's answer. */
    private fun tasks(list: List<TaskItem>): OsModel =
        OsMachine.step(OsMachine.step(OsModel(guestServer = true), OsEvent.TasksIn(list), 0).model, OsEvent.Go(Catalog.TASKS, null, Source.TOUCH), 0).model

    private fun shot(name: String, content: @Composable BoxScope.() -> Unit) {
        // Apply any state written on the test thread (a palette reset) before the render reads it.
        androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
        paparazzi.snapshot(name) { Box(Modifier.fillMaxSize().background(OsColor.ground), content = content) }
    }

    companion object {
        private val PORTAL_GO = DeviceConfig(screenHeight = 800, screenWidth = 1280, xdpi = 160, ydpi = 160, orientation = ScreenOrientation.LANDSCAPE,
            density = Density.MEDIUM, ratio = ScreenRatio.NOTLONG, size = ScreenSize.XLARGE, keyboard = Keyboard.NOKEY,
            touchScreen = TouchScreen.FINGER, keyboardState = KeyboardState.SOFT, softButtons = false, navigation = Navigation.NONAV,
            released = "September 2021")
        private val OUT = File("build/bob-screens")
        /** The Kitchen timer row's countdown width: about half the 960 content, after the name column and Stop (E-9.1-c). */
        private const val KITCHEN_TIMER_W = 376
    }

    /** Writes each render as build/bob-screens/<name>.png (as BoxScreenShots does: ImageIO by reflection). */
    private object Shots : SnapshotHandler {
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
                    "toString" -> "OsGalleryShots.FrameHandler"
                    else -> null
                }
            } as SnapshotHandler.FrameHandler

        override fun close() = Unit
    }
}

// ---- Sample data ----------------------------------------------------------------------------------------------------

private data class TileSample(val title: String, val line: String?, val icon: ImageVector, val tone: Tone = Tone.NEUTRAL, val stale: Boolean = false)

private val HOME_TILES = listOf(
    TileSample("Tasks", "3 due today", OsIcons.listChecks),
    TileSample("Timers", "Pasta 4:12", OsIcons.timer, Tone.TIMER),
    TileSample("Calendar", "Dentist at 4", OsIcons.calendar),
    TileSample("Photos", "12 new", OsIcons.image),
    TileSample("Music", "Jazz", OsIcons.music),
    TileSample("Lights", "2 on", OsIcons.lightbulb),
    TileSample("Baby", "Asleep 1 h", OsIcons.baby, Tone.BABY),
    TileSample("Calls", "Grandma", OsIcons.video),
    TileSample("Selfie", "Say cheese!", OsIcons.sparkles),
)

private val PINS = listOf(DockItem("app:tasks", "Tasks", OsIcons.listChecks), DockItem("app:time:timers", "Timers", OsIcons.timer),
    DockItem("app:media:gallery", "Photos", OsIcons.image), DockItem("app:music", "Music", OsIcons.music))

private val INFO = BannerSpec("a1", Tone.INFO, OsIcons.bell, "Photos from Sam", "3 new photos in the family album", "View")
private val TIMER = BannerSpec("a2", Tone.TIMER, OsIcons.timer, "Pasta timer done", "It rang at 7:42", "Stop")
private val URGENT = BannerSpec("a3", Tone.URGENT, OsIcons.triangleAlert, "Front door is open", "Since 7:38, nobody is home", "Show")
private val BABY = BannerSpec("a4", Tone.BABY, OsIcons.baby, "Baby is stirring", "Nursery · crying for 30 s", "Watch")
private val STACK = listOf(URGENT, TIMER, INFO)

private val MODES = listOf(ChipOption("mode:hands-free", "Hands-free"), ChipOption("mode:ptt", "Push to talk"),
    ChipOption("mode:announce", "Announce only"), ChipOption("mode:mic-off", "Mic off"), ChipOption("mode:silent", "Silent"))

private val LIVE_MIC = PrivacyState(micOn = true, cameraOn = false)

// The shell's renders: the box at rest and paired, as BoxScreenShots' renders are.
private val READY = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)
/** The microphone open, as it is whenever Bob runs: the privacy dot's green mic. */
private val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
/** A box with every app the catalog knows, for the full grid and the full dock (the box as it ships has three). */
private val EVERY_APP = OsModel(enabledApps = Catalog.appIds, pins = listOf("app:time:timers", "app:media:gallery", "app:music", "app:tasks"))
/** Quick settings' sample: the volume at 6, the brightness at 70, do not disturb for an hour. */
private val QS_SAMPLE get() = OsModel(quickSettings = true, volume = 6, brightness = 70, dndUntilMs = CLOCK_AT + 3_600_000)
/** Bob's pinned clock (ms), as BoxScreenShots'. */
private const val T0 = 1_000_000_000L
/** Bob's clay: the ivory of his body, which nothing else on the shell has. */
private fun clay(r: Int, g: Int, b: Int): Boolean = r > 200 && g > 180 && b > 140 && r - b > 10

/** Every app's label as the catalog has it: what its tile and its pin really say (never a stand-in word). */
private val APP_LABELS = Catalog.all.filter { it.kind == TargetKind.APP }.map { it.label }

/** A routine's line of about 40 characters (E-2.1-f3). */
private const val LONG_LINE = "Sunny, 18 degrees, light rain by evening"

/** Every word a dock button carries: its own two and every app a person can pin. */
private val DOCK_WORDS = listOf(HOME, RECENTS) + APP_LABELS

/** Measures each of [words] in [style] as the render lays it out (px, 1 px = 1 dp here) into [into]. */
@Composable
private fun Measure(words: List<String>, style: TextStyle, into: MutableMap<String, Int>) {
    val measurer = rememberTextMeasurer()
    SideEffect { for (w in words) into[w] = measurer.measure(w, style, maxLines = 1, softWrap = false).size.width }
}

// ---- Frames ---------------------------------------------------------------------------------------------------------

/** The ground (a stand-in for BobStage's Backdrop: the ink field, lighter in the middle). */
@Composable
private fun Ground() {
    Box(Modifier.fillMaxSize().background(OsColor.ground))
}

/** Where Bob stands beside the tiles (BobLayout's beside spot, 30 % of the width): marked, never drawn here. */
@Composable
private fun BobSpot() {
    val x = BobLayout.place(OsLayout.WIDTH, OsLayout.HEIGHT, Spot.BESIDE).bodyX
    Box(Modifier.fillMaxSize().drawBehind {
        drawOval(Bob.deep.copy(alpha = 0.35f), Offset(x - 150f, 600f), Size(300f, 36f))
        drawRoundRect(Bob.icon.copy(alpha = 0.5f), Offset(x - 180f, 236f), Size(360f, 384f), CornerRadius(120f),
            style = Stroke(2f, pathEffect = PathEffect.dashPathEffect(floatArrayOf(14f, 12f))))
    }) {
        Text("Bob stands here", style = NOTE, modifier = Modifier.offset(x = (x - 82).dp, y = 412.dp))
    }
}

@Composable
private fun BoxScope.Home(strip: PrivacyState = LIVE_MIC) {
    Ground()
    BobSpot()
    StatusStrip("8:38", null, "Hands-free", strip, WifiState.CONNECTED, null, BatteryState(82, false), null, noisy = false, onTap = {})
    for ((i, t) in HOME_TILES.withIndex()) {
        Tile(t.title, t.line, t.icon, onClick = {}, tone = t.tone, onLongClick = {}, stale = t.stale,
            modifier = Modifier.offset(OsLayout.tileX(i % 3).dp, OsLayout.tileY(i / 3).dp).size(OsLayout.TILE_W.dp, OsLayout.TILE_H.dp))
    }
    Dock(PINS, {}, {}, {}, null, Modifier.align(Alignment.BottomCenter))
}

/** Quick settings as the shell shows them (QuickSettingsLayer), from a sample model: do not disturb on for an hour. */
@Composable
private fun QuickSettings() {
    QuickSettingsLayer(QS_SAMPLE, LIVE, reduced = false, onGo = { _, _ -> })
}

// ---- Component sheets -----------------------------------------------------------------------------------------------

private val NOTE = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(700), fontSize = 22.sp, lineHeight = 26.sp, color = Bob.icon)

@Composable
private fun Note(text: String, color: Color = Bob.icon) {
    Text(text, style = NOTE.copy(color = color))
}

@Composable
private fun Sheet(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 32.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
}

@Composable
private fun Colours() {
    val rows = listOf(
        "Bob" to listOf("ink" to Bob.ink, "paper" to Bob.paper, "yellow" to Bob.yellow, "sky" to Bob.sky, "grass" to Bob.grass, "coral" to Bob.coral),
        "Tones (D7) and the live sensors" to listOf("info" to OsColor.info, "timer" to OsColor.timer, "urgent" to OsColor.urgent,
            "baby" to OsColor.baby, "neutral" to Tone.NEUTRAL.color(), "mic live" to OsColor.micLive),
        "Surfaces" to listOf("tile" to OsColor.tile, "tile pressed" to OsColor.pressLight.compositeOver(OsColor.tile), "dock" to OsColor.dock,
            "banner" to OsColor.banner,
            "baby card" to OsColor.babyCard, "remote" to OsColor.remote),
        "Paper side, and the pills over the ground" to listOf("sheet" to Bob.paper, "control" to OsColor.control.compositeOverPaper(),
            "control on" to OsColor.controlOn, "slate" to OsColor.onSheetQuiet, "privacy pill" to OsColor.privacyPill.compositeOverInk(),
            "scrim" to OsColor.scrim.compositeOverInk()),
    )
    Ground()
    Column(Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((group, swatches) in rows) {
            Note(group)
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                for ((name, c) in swatches) Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    // A hairline so the ink and the dark ones show on the ground.
                    Box(Modifier.size(180.dp, 72.dp).background(c, OsShape.medium).drawBehind {
                        drawRoundRect(Bob.paper.copy(alpha = 0.25f), cornerRadius = CornerRadius(20.dp.toPx()), style = Stroke(1.dp.toPx()))
                    })
                    Text("$name  #%06X".format(c.toArgb() and 0xFFFFFF), style = NOTE.copy(fontSize = 20.sp, color = Bob.paper), maxLines = 1)
                }
            }
        }
    }
}

private fun Color.compositeOverPaper() = compositeOver(Bob.paper)
private fun Color.compositeOverInk() = compositeOver(Bob.ink)

@Composable
private fun BoxScope.TypeScale() {
    fun TextStyle.size() = "${fontSize.value.toInt()}/${fontWeight?.weight}"
    Ground()
    Column(Modifier.padding(start = 48.dp, top = 32.dp).width(660.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        for ((name, style) in listOf("stripTime" to OsType.stripTime, "stripText" to OsType.stripText, "stripStatus" to OsType.stripStatus,
            "tileTitle" to OsType.tileTitle, "tileLine" to OsType.tileLine, "appTitle" to OsType.appTitle, "dockLabel" to OsType.dockLabel,
            "bannerTitle" to OsType.bannerTitle, "bannerBody" to OsType.bannerBody, "confirm" to OsType.confirm)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.width(250.dp)) { Note("$name ${style.size()}") }
                OneLine("Bob is here", style)
            }
        }
    }
    Column(Modifier.align(Alignment.TopEnd).padding(top = 32.dp, end = 48.dp).width(500.dp).background(Bob.paper, OsShape.large)
        .padding(32.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        for ((name, style) in listOf("qsLabel" to OsType.qsLabel, "qsValue" to OsType.qsValue, "chip" to OsType.chip,
            "notice" to OsType.notice, "buttonSmall" to OsType.buttonSmall, "button (v2)" to Type.button)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.width(230.dp)) { Note("$name ${style.size()}", OsColor.onSheetQuiet) }
                OneLine("Bob is here", style)
            }
        }
    }
}

@Composable
private fun IconSheet() {
    val icons = listOf("home" to OsIcons.home, "chevronLeft" to OsIcons.chevronLeft, "layoutGrid" to OsIcons.layoutGrid,
        "history" to OsIcons.history, "sun" to OsIcons.sun, "sunDim" to OsIcons.sunDim, "camera" to OsIcons.camera,
        "cameraOff" to OsIcons.cameraOff, "mic" to OsIcons.mic, "micOff" to OsIcons.micOff, "wifi" to OsIcons.wifi, "wifiOff" to OsIcons.wifiOff,
        "shieldCheck" to OsIcons.shieldCheck, "listChecks" to OsIcons.listChecks, "calendar" to OsIcons.calendar, "image" to OsIcons.image,
        "music" to OsIcons.music, "lightbulb" to OsIcons.lightbulb, "baby" to OsIcons.baby, "video" to OsIcons.video,
        "sparkles" to OsIcons.sparkles, "userRound" to OsIcons.userRound, "bell" to OsIcons.bell, "triangleAlert" to OsIcons.triangleAlert,
        "messageCircle" to OsIcons.messageCircle, "slidersHorizontal" to OsIcons.slidersHorizontal,
        "monitorSmartphone" to OsIcons.monitorSmartphone, "ear" to OsIcons.ear, "x" to OsIcons.x, "batteryCharging" to OsIcons.batteryCharging,
        "batteryLow" to OsIcons.batteryLow, "moon" to OsIcons.moon, "timer" to OsIcons.timer, "volume" to OsIcons.volume, "check" to OsIcons.check,
        "cloudOff" to OsIcons.cloudOff)
    Ground()
    Sheet {
        for (row in icons.chunked(6)) Row {
            for ((name, icon) in row) Column(Modifier.width(197.dp).height(116.dp), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(icon, name, tint = Bob.paper, modifier = Modifier.size(56.dp))
                Text(name, style = NOTE.copy(fontSize = 20.sp), maxLines = 1, softWrap = false)
            }
        }
    }
}

@Composable
private fun Strips() {
    Ground()
    Column(Modifier.fillMaxSize().padding(vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Note("  At rest: the time, the mode, Wi-Fi and the privacy dot (mic live, camera off)")
        StatusStrip("8:38", null, "Hands-free", LIVE_MIC, WifiState.CONNECTED, null, BatteryState(82, false), null, false, {})
        Note("  Kitchen, do not disturb until 7:00, battery low, a guest, a noisy room")
        StatusStrip("8:38", "Kitchen", "Hands-free", LIVE_MIC, WifiState.CONNECTED, "7:00", BatteryState(9, false), "Guest Grandma", true, {})
        Note("  A household person picked on the box (row 26.1): Grandma")
        StatusStrip("8:38", null, "Hands-free", LIVE_MIC, WifiState.CONNECTED, null, BatteryState(82, false), null, false, {}, who = "Grandma")
        Note("  Privacy on (the switch), no Wi-Fi, charging, Silent")
        StatusStrip("10:52", null, "Silent", PrivacyState(micOn = false, cameraOn = false, killed = true), WifiState.OFF, null,
            BatteryState(54, true), null, false, {})
        Note("  Mic off, camera on, push to talk, do not disturb with no end")
        StatusStrip("12:05", "Selfie", "Push to talk", PrivacyState(micOn = false, cameraOn = true), WifiState.CONNECTED, "",
            BatteryState(82, false), null, false, {})
        Note("  Long words: the chips give way, never the time or the dot")
        StatusStrip("12:59", "Family movie night with everyone", "Announce only", LIVE_MIC, WifiState.CONNECTED, "Tomorrow 7:00",
            BatteryState(9, true), "Grandma Josephine-Marguerite", true, {})
        Note("  Bob's server out of reach with the Wi-Fi up, the sound off, an update waiting")
        StatusStrip("8:38", null, "Hands-free", LIVE_MIC, WifiState.CONNECTED, null, BatteryState(82, false), null, false, {},
            notes = listOf(Attention.OFFLINE, Attention.SOUND_OFF, Attention.UPDATE))
        Note("  Unlocked for grown-ups (D28): the open padlock, a target of its own that locks at once")
        StatusStrip("8:38", null, "Hands-free", LIVE_MIC, WifiState.CONNECTED, null, BatteryState(82, false), null, false, null, onLock = {})
        Note("  Pressed (the whole strip is one target: Open quick settings)")
        CompositionLocalProvider(LocalPressPreview provides true) {
            StatusStrip("8:38", null, "Hands-free", LIVE_MIC, WifiState.CONNECTED, null, BatteryState(82, false), null, false, {})
        }
    }
}

@Composable
private fun PrivacyDots() {
    val states = listOf("Mic live, camera off" to LIVE_MIC, "Mic and camera live" to PrivacyState(micOn = true, cameraOn = true),
        "Mic off, camera off" to PrivacyState(micOn = false, cameraOn = false), "Mic off, camera live" to PrivacyState(micOn = false, cameraOn = true),
        "Privacy on" to PrivacyState(micOn = false, cameraOn = false, killed = true))
    Ground()
    Sheet {
        Note("1x, as in the strip")
        Row(horizontalArrangement = Arrangement.spacedBy(32.dp), verticalAlignment = Alignment.CenterVertically) {
            for ((name, s) in states) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { PrivacyDot(s); Note(name) }
        }
        Spacer(Modifier.height(16.dp))
        Note("2x")
        for (pair in states.chunked(2)) Row(Modifier.height(116.dp), horizontalArrangement = Arrangement.spacedBy(48.dp),
            verticalAlignment = Alignment.CenterVertically) {
            for ((_, s) in pair) Box(Modifier.width(520.dp), contentAlignment = Alignment.CenterStart) {
                PrivacyDot(s, Modifier.graphicsLayer { scaleX = 2f; scaleY = 2f; transformOrigin = TransformOrigin(0f, 0.5f) })
            }
        }
    }
}

@Composable
private fun Docks() {
    Ground()
    Column(Modifier.fillMaxSize().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Note("  Home: four pins, none open")
        Dock(PINS, {}, {}, {}, null)
        Note("  In Timers: its pin raised (yellow glyph), and Talk, since Bob is off screen")
        Dock(PINS.map { it.copy(active = it.id == "app:time:timers") }, {}, {}, {}, onTalk = {})
        Note("  Two pins")
        Dock(PINS.take(2), {}, {}, {}, null)
        Note("  Long labels, and six pins given (four show)")
        Dock(listOf(DockItem("app:home", "Smart home lights", OsIcons.lightbulb), PINS[2].copy(label = "Grandma's photos"), PINS[1], PINS[3],
            PINS[0], DockItem("app:baby", "Baby", OsIcons.baby)), {}, {}, {}, null)
        Note("  Pressed")
        CompositionLocalProvider(LocalPressPreview provides true) { Dock(PINS.map { it.copy(active = it.id == "app:tasks") }, {}, {}, {}, {}) }
    }
}

@Composable
private fun Tiles() {
    val rows = listOf(
        listOf("neutral" to HOME_TILES[0], "timer" to HOME_TILES[1], "baby" to HOME_TILES[6], "info" to TileSample("Calendar", "Dentist at 4",
            OsIcons.calendar, Tone.INFO), "urgent" to TileSample("Front door", "Open 2 min", OsIcons.triangleAlert, Tone.URGENT)),
        listOf("stale" to TileSample("Lights", "5 min ago", OsIcons.lightbulb, stale = true), "no line" to TileSample("Apps", null, OsIcons.layoutGrid),
            "long words" to TileSample("Grandma's photo album", "128 new photos from the weekend", OsIcons.image),
            "neutral" to HOME_TILES[3], "selfie" to HOME_TILES[8]),
    )
    Ground()
    Sheet {
        for (row in rows) Row(horizontalArrangement = Arrangement.spacedBy(48.dp)) {
            for ((name, t) in row) Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Tile(t.title, t.line, t.icon, onClick = {}, tone = t.tone, onLongClick = {}, stale = t.stale,
                    modifier = Modifier.size(OsLayout.TILE_W.dp, OsLayout.TILE_H.dp))
                Note(name)
            }
        }
        Note("Pressed (0.96 and a lighter card)")
        CompositionLocalProvider(LocalPressPreview provides true) {
            Row(horizontalArrangement = Arrangement.spacedBy(48.dp)) {
                for (t in listOf(HOME_TILES[0], HOME_TILES[1], HOME_TILES[6])) {
                    Tile(t.title, t.line, t.icon, onClick = {}, tone = t.tone, modifier = Modifier.size(OsLayout.TILE_W.dp, OsLayout.TILE_H.dp))
                }
            }
        }
    }
}

@Composable
private fun BoxScope.AppFrame() {
    Ground()
    Column(Modifier.fillMaxSize()) {
        StatusStrip("8:38", null, "Hands-free", LIVE_MIC, WifiState.CONNECTED, null, null, null, false, {})
        AppScaffold("Timers", onBack = {}, modifier = Modifier.weight(1f), actions = { OsButton("New timer", {}) }) {
            Column(Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                    Tile("Pasta", "4:12 left", OsIcons.timer, onClick = {}, tone = Tone.TIMER, modifier = Modifier.size(280.dp, 184.dp))
                    Tile("Tea", "1:35 left", OsIcons.timer, onClick = {}, tone = Tone.TIMER, modifier = Modifier.size(280.dp, 184.dp))
                    Tile("Laundry", "Done at 9:40", OsIcons.timer, onClick = {}, modifier = Modifier.size(280.dp, 184.dp))
                }
                Note("AppScaffold: Back and the title under the strip, actions at the end; the dock is the shell's")
            }
        }
        Dock(PINS.map { it.copy(active = it.id == "app:time:timers") }, {}, {}, {}, onTalk = {})
    }
}

@Composable
private fun Controls() {
    Box(Modifier.fillMaxSize().background(Bob.paper))
    Sheet {
        Row(horizontalArrangement = Arrangement.spacedBy(48.dp)) {
            OsSlider(0, 0..10, OsIcons.volume, "Volume at 0", {}, Modifier.width(360.dp))
            OsSlider(6, 0..10, OsIcons.volume, "Volume at 6", {}, Modifier.width(360.dp))
            OsSlider(10, 1..10, OsIcons.sun, "Brightness at 10", {}, Modifier.width(360.dp))
        }
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            OsToggle(true, "Mic on", OsIcons.mic, {}, Modifier.width(260.dp))
            OsToggle(false, "Camera off", OsIcons.cameraOff, {}, Modifier.width(260.dp))
            OsToggle(true, "Disabled on", OsIcons.moon, {}, Modifier.width(260.dp), enabled = false)
            OsToggle(false, "Disabled off", OsIcons.shieldCheck, {}, Modifier.width(260.dp), enabled = false)
        }
        CompositionLocalProvider(LocalPressPreview provides true) {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                OsToggle(true, "Pressed on", OsIcons.mic, {}, Modifier.width(260.dp))
                OsToggle(false, "Pressed off", OsIcons.camera, {}, Modifier.width(260.dp))
                OsChip("Pressed", false, {})
                OsChip("Pressed", true, {})
            }
        }
        Spacer(Modifier.height(8.dp))
        OneLine("Mode (one of five)", OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        ChipRow(MODES, "mode:announce", {})
        OneLine("Chips with glyphs, and a long word", OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OsChip("Kitchen", false, {}, icon = OsIcons.timer)
            OsChip("Movie night", true, {}, icon = OsIcons.video)
            OsChip("A very long scene name for a chip", false, {}, Modifier.width(360.dp), icon = OsIcons.sparkles)
        }
    }
}

@Composable
private fun Banners() {
    Ground()
    Column(Modifier.fillMaxSize().padding(vertical = 24.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(20.dp)) {
        for (b in listOf(INFO, TIMER, URGENT)) Banner(b.tone, b.icon, b.title, b.body, b.actionLabel, {}, {}, Modifier.width(OsLayout.BANNER_W.dp))
        Banner(Tone.NEUTRAL, OsIcons.sparkles, "Saved to Photos", null, null, {}, {}, Modifier.width(OsLayout.BANNER_W.dp))
        Banner(Tone.INFO, OsIcons.bell, "A very long title that will not fit on one line of this banner",
            "And a body long enough to need its second line before it is cut off with an ellipsis at the very end of it all",
            "Open", {}, {}, Modifier.width(OsLayout.BANNER_W.dp))
    }
}

@Composable
private fun BabyBanners() {
    Box(Modifier.fillMaxSize().background(Bob.night))
    Column(Modifier.fillMaxSize().padding(vertical = 48.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(32.dp)) {
        Note("The baby's own look, on the night ground: a lavender pill, the baby in a soft circle, lavender words")
        Banner(BABY.tone, BABY.icon, BABY.title, BABY.body, BABY.actionLabel, {}, {}, Modifier.width(OsLayout.BANNER_W.dp))
        Note("With the live picture")
        Banner(BABY.tone, BABY.icon, BABY.title, BABY.body, BABY.actionLabel, {}, {}, Modifier.width(OsLayout.BANNER_W.dp)) { LivePicture() }
        Note("Quiet: no action, no body")
        Banner(Tone.BABY, OsIcons.baby, "Baby is asleep again", null, null, {}, {}, Modifier.width(OsLayout.BANNER_W.dp))
    }
}

/** A stand-in for the baby camera's picture: a dim nursery and a cot. */
@Composable
private fun LivePicture() {
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0xFF3A3F55), Color(0xFF23263A)))).drawBehind {
        drawRoundRect(Color(0xFF6B6F86), Offset(40f, 52f), Size(112f, 46f), CornerRadius(14f))
        drawCircle(Color(0xFF8C8FA6), 14f, Offset(66f, 64f))
    })
}

@Composable
private fun BoxScope.Confirm() {
    Home()
    Box(Modifier.fillMaxSize().background(OsColor.scrim))
    ConfirmCard("Unlock the front door?", onYes = {}, onNo = {}, modifier = Modifier.align(Alignment.Center))
}

/** The grown-up gate's card (D28): as it arrives, with the first digit typed, and every key held. */
@Composable
private fun BoxScope.Gates() {
    Ground()
    Row(Modifier.align(Alignment.Center), horizontalArrangement = Arrangement.spacedBy(48.dp)) {
        GateCard(Sum(7, 6), "", {})
        GateCard(Sum(9, 8), "7", {})
    }
}

@Composable
private fun BoxScope.Notices() {
    Ground()
    Column(Modifier.fillMaxSize()) {
        StatusStrip("8:38", null, "Hands-free", LIVE_MIC, WifiState.OFF, null, null, null, false, {})
        Column(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp)) {
            OfflineBanner()
            RemoteNotice("Sam", {}, Modifier.width(OsLayout.BANNER_W.dp))
            RemoteNotice("Grandma Josephine-Marguerite Featherstonehaugh on the iPhone", {}, Modifier.width(OsLayout.BANNER_W.dp))
            ConfirmCard("Turn privacy off? Bob will hear and see again, and the camera light comes on.", yesLabel = "Turn off",
                noLabel = "Keep it on", onYes = {}, onNo = {})
        }
    }
}

/**
 * A render read back from build/bob-screens (java.awt by reflection, as the handler writes it), to measure where things
 * landed: the box (left, top, right, bottom) of the columns and rows inside the region holding at least [min] pixels
 * [like] a colour, or null.
 */
private class Png(name: String) {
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

    fun at(x: Int, y: Int): Int = argb[y * w + x]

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

/** Within [tolerance] of [c] in every channel; a translucent [c] (glass) as it shows over the ground. */
private fun near(r: Int, g: Int, b: Int, c: Color, tolerance: Int = 2): Boolean {
    val rgb = (if (c.alpha < 1f) c.compositeOver(OsColor.ground) else c).toArgb()
    return kotlin.math.abs(r - (rgb shr 16 and 0xFF)) <= tolerance && kotlin.math.abs(g - (rgb shr 8 and 0xFF)) <= tolerance &&
        kotlin.math.abs(b - (rgb and 0xFF)) <= tolerance
}
