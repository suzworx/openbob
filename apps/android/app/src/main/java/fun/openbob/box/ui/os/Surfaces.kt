package `fun`.openbob.box.ui.os


import `fun`.openbob.box.ui.LocalImmersiveChrome
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.State
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.layout
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.ObserverModifierNode
import androidx.compose.ui.node.invalidateSemantics
import androidx.compose.ui.node.observeReads
import androidx.compose.ui.node.SemanticsModifierNode
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Live
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.FamilyBoard
import `fun`.openbob.box.ui.os.apps.GamesApp
import `fun`.openbob.box.ui.os.apps.StoriesApp
import `fun`.openbob.box.ui.os.apps.TimersApp
import `fun`.openbob.box.ui.os.apps.TasksApp
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.CloseButton
import `fun`.openbob.box.ui.inKitchen
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.apps.CAMERA
import `fun`.openbob.box.ui.os.apps.CameraApp
import `fun`.openbob.box.ui.os.apps.GalleryApp
import `fun`.openbob.box.ui.os.apps.PHOTOS
import `fun`.openbob.box.ui.os.apps.CalmApp
import `fun`.openbob.box.ui.os.apps.ClockApp
import `fun`.openbob.box.ui.os.apps.WEATHER
import `fun`.openbob.box.ui.os.apps.WeatherApp
import `fun`.openbob.box.ui.os.apps.DrawApp
import `fun`.openbob.box.ui.os.apps.FamilyApp
import `fun`.openbob.box.ui.reducedMotion
import `fun`.openbob.box.ui.os.components.AppScaffold
import `fun`.openbob.box.ui.os.components.Glyph
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.RECENTS
import `fun`.openbob.box.ui.os.components.Tile
import `fun`.openbob.box.ui.os.components.pressAmount
import `fun`.openbob.box.ui.os.components.pressScale
import `fun`.openbob.box.ui.os.components.pressSurface
import `fun`.openbob.box.ui.countdown
import `fun`.openbob.box.ui.secondsLeft
import `fun`.openbob.box.ui.ticking

/** A surface on screen and how deep in the stack it stands: a deeper one arrives by growing, a shallower one by the one over it leaving. */
private data class Showing(val surface: Surface, val depth: Int)

/** What makes two surfaces the same screen: its kind, and for an app which one (its pages change inside it). */
private fun surfaceKey(s: Surface): String = when (s) {
    Surface.Home -> "home"
    Surface.Ambient -> "ambient"
    is Surface.App -> s.app
    Surface.Recents -> "recents"
}

/**
 * The surface on top of the stack ([OsModel.top]), between the strip and the dock: the home's tiles, an app in its frame,
 * or Recents. It makes way (a fade) while Bob has the floor. Opening goes deeper: the new surface grows in from 0.94 on
 * the surface spring (about 350 ms); going back, the one on top shrinks away and the one under it is simply there. Only
 * scale and alpha move, in their layers; under [reduced] motion both only fade. The home, Recents and All apps are [Kept]:
 * they fade the same way (Recents and All apps also grow), composed once (Recents and All apps on first open) and never anew.
 */
@Composable
internal fun OsSurface(shown: Boolean, os: OsModel, box: BoxModel, live: Live, reduced: Boolean, onGo: (String, String?) -> Unit,
    onBack: () -> Unit, onCloseRecent: (String) -> Unit, onNightCalm: (Boolean) -> Unit) {
    Box(Modifier.fillMaxSize()) {
        // Arriving, the home is over the surface leaving it (drawn and touched first), as AnimatedContent's target is.
        val home = shown && atHome(os.top)
        Kept(home) { HomeSurface(os, box, onGo) }
        AnimatedVisibility(shown, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit()), label = "surface") {
            AnimatedContent(Showing(os.top, os.stack.size), transitionSpec = { surfaceChange(reduced) },
                contentKey = { surfaceKey(it.surface) }, label = "surfaces") { showing ->
                when (val surface = showing.surface) {
                    // Kept shows these: here they are only the room the other surfaces leave and come back to.
                    // The slideshow is drawn by the shell, full-bleed behind the strip and the dock ([AmbientSlideshow] in BobOsScreen).
                    Surface.Home, Surface.Recents, Surface.Ambient -> Box(Modifier.fillMaxSize())
                    is Surface.App -> if (surface.app == Catalog.APPS) Box(Modifier.fillMaxSize())
                        else AppSurface(surface.app, os, box, live, onGo, onBack, onNightCalm)
                }
            }
        }
        val grow = !reduced
        KeptOnceOpened(shown && os.top == Surface.Recents, grow) { RecentsSurface(os, onGo, onCloseRecent, onBack) }
        KeptOnceOpened(shown && (os.top as? Surface.App)?.app == Catalog.APPS, grow) {
            AppSurface(Catalog.APPS, os, box, live, onGo, onBack, onNightCalm)
        }
    }
}

/**
 * Whether the [Kept] surface around is shown: a hidden one still recomposes for what changes in the model, but nothing in
 * it ticks (the Timers tile's countdown), so a hidden home or All apps costs no frame a second.
 */
internal val LocalKeptShown = compositionLocalOf { true }

/** [Kept], composed only from the first time it is [visible] (Recents and All apps: a box never opened builds neither). */
@Composable
private fun KeptOnceOpened(visible: Boolean, grow: Boolean, content: @Composable () -> Unit) {
    // A latch, not state: [visible] already recomposes this, and writing state in composition would compose it twice.
    val opened = remember { BooleanArray(1) }
    if (visible) opened[0] = true
    if (opened[0]) Kept(visible, grow, content = content)
}

/** The home's tiles have the surface (the slideshow has its own, [AmbientSlideshow]). */
private fun atHome(top: Surface): Boolean = top == Surface.Home

/**
 * A surface composed once and kept (row 32.2): the home, Recents, All apps. Shown, it fades in on [OsMotion.fade] (and,
 * with [grow], grows from [SURFACE_FROM] as an opening surface does); hidden (another surface over it, or Bob with the
 * floor) it leaves the semantics tree and at once waits a screen to the right, out of reach of every touch, while it is
 * drawn back in place for its fade out on [OsMotion.exit]; it stays there until shown again with nothing to compose, lay
 * out or paint anew. Building the nine
 * home tiles again cost about 60 of the 95 ms that every switch back home spent in one frame on the Portal; Recents about
 * 50 ms and All apps about 64 ms an open. Moved aside, not unplaced: unplaced, the tiles gave their layers up and were
 * painted again on the way back. Shown, it is over the surfaces (drawn and touched first), as AnimatedContent's target is;
 * hidden, it is under them for its whole exit (zIndex -1, below AnimatedContent's 0), so a fading Recents or All apps never
 * draws over the app it opened. Hidden, its tiles are out of reach from the first frame of its exit (a tap on an empty
 * spot of the incoming surface opened the fading tile under it, B-32.2-d3), and a tap that reaches no control goes on to
 * the stage's own handler: tapping Bob, stopping a ring, lifting the night's glow. Only placement and drawing move (no
 * control is disabled, so nothing recomposes), and nothing eats the touch: a guard that consumed every touch of a hidden
 * kept surface covered the screen nearly always and starved the stage (B-32.2-d4).
 */
@Composable
internal fun Kept(visible: Boolean, grow: Boolean = false, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val alpha = animateFloatAsState(if (visible) 1f else 0f, if (visible) OsMotion.fade() else OsMotion.exit(), label = "kept")
    // Read only in placement, drawing and semantics: the chain and the measure policy stay the same objects whether shown or
    // hidden, so a switch places and draws the surface again but never measures it (8 to 11 ms a switch on the Portal, B-32.2-i).
    val shown = rememberUpdatedState(visible)
    val steady = remember(grow) {
        Modifier.layout { m, c -> val p = m.measure(c); layout(p.width, p.height) { p.place(0, 0, if (shown.value) 1f else -1f) } }
            .fillMaxSize().graphicsLayer {
                this.alpha = alpha.value
                if (grow) (SURFACE_FROM + (1f - SURFACE_FROM) * alpha.value).let { scaleX = it; scaleY = it }
            }
            // Placed aside while hidden (out of reach), drawn back in place: hit testing follows placement, not drawing.
            .drawWithContent { if (shown.value) drawContent() else translate(left = -size.width) { this@drawWithContent.drawContent() } }
            .then(KeptSemantics(shown))
    }
    val policy = remember {
        MeasurePolicy { measurables, constraints ->
            val placeables = measurables.map { it.measure(constraints) }
            layout(constraints.maxWidth, constraints.maxHeight) {
                val aside = if (shown.value) 0 else constraints.maxWidth
                placeables.forEach { it.place(aside, 0) }
            }
        }
    }
    Layout({ CompositionLocalProvider(LocalKeptShown provides visible, content = content) }, steady.then(modifier), policy)
}

/** Hidden, the kept surface leaves the semantics tree: one node in the chain either way, so the chain never changes. */
private data class KeptSemantics(val shown: State<Boolean>) : ModifierNodeElement<KeptSemanticsNode>() {
    override fun create(): KeptSemanticsNode = KeptSemanticsNode(shown)
    override fun update(node: KeptSemanticsNode) { node.shown = shown }
}

private class KeptSemanticsNode(var shown: State<Boolean>) : Modifier.Node(), SemanticsModifierNode, ObserverModifierNode {
    override val shouldClearDescendantSemantics: Boolean get() = !shown.value
    override fun SemanticsPropertyReceiver.applySemantics() = Unit
    override fun onAttach() = onObservedReadsChanged()
    // The switch invalidates the semantics only: no layout, no drawing.
    override fun onObservedReadsChanged() = observeReads { shown.value }.also { invalidateSemantics() }
}

private fun AnimatedContentTransitionScope<Showing>.surfaceChange(reduced: Boolean): ContentTransform = when {
    reduced -> fadeIn(OsMotion.fade()) togetherWith fadeOut(OsMotion.fade())
    // Deeper in the stack: an app opens, Recents comes over it.
    targetState.depth > initialState.depth ->
        (fadeIn(OsMotion.fade()) + scaleIn(OsMotion.surface(), initialScale = SURFACE_FROM)) togetherWith fadeOut(OsMotion.exit())
    else -> fadeIn(OsMotion.fade()) togetherWith (fadeOut(OsMotion.exit()) + scaleOut(OsMotion.exit(), targetScale = SURFACE_FROM))
} using null // Every surface fills the screen: no size to animate (B-32.2-e).

private const val SURFACE_FROM = 0.94f

/** The width (dp) an app's content keeps to: v2's sheet width from the safe margin, clear of Bob peeking from the corner. */
internal const val CONTENT_W = 960

/**
 * Home (plan 4): Bob on the left (his stage places him), and to his right the tiles of the apps that work on this box
 * ([OsModel.tiles]: decision D10, never a dead tile; at most nine, All apps the last) on the 3 x 3 grid.
 */
@Composable
internal fun HomeSurface(os: OsModel, box: BoxModel, onGo: (String, String?) -> Unit) {
    Box(Modifier.fillMaxSize()) {
        for ((i, app) in os.tiles.withIndex()) {
            key(app) {
                AppTile(app, app in os.pins, os.allowed("pin"), box, onGo, Modifier
                    .offset(OsLayout.tileX(i % OsLayout.GRID_COLS).dp, OsLayout.tileY(i / OsLayout.GRID_COLS).dp)
                    .size(OsLayout.TILE_W.dp, OsLayout.TILE_H.dp), os.tasks)
            }
        }
    }
}

/** A tile's live line and the tone of its disc: only what the box really knows now. */
internal data class TileLine(val text: String, val tone: Tone = Tone.NEUTRAL)

/**
 * [app]'s live line at [now], or null when it has nothing to say: Timers counts the soonest timer down ("Pasta 4:12";
 * when the name would push the time past the tile's eleven characters the time goes first, so the ellipsis eats the
 * name), Tasks says how many are left ("3 to do", "All done"; [tasks] is OsModel.tasks), and Settings says how loud Bob is.
 */
internal fun tileLine(app: String, box: BoxModel, now: Long, tasks: List<TaskItem> = emptyList()): TileLine? = when (app) {
    TIMERS -> box.timers.minByOrNull { it.firesAtMs }?.let { t ->
        val name = timerLabel(t.label, t.kind)
        val time = countdown(secondsLeft(t.firesAtMs, now))
        TileLine(if (name.length + 1 + time.length <= TILE_LINE_CHARS) "$name $time" else "$time $name", Tone.TIMER)
    }
    Catalog.TASKS -> TileLine(if (tasks.isEmpty()) "All done" else "${tasks.size} to do")
    SETTINGS -> TileLine(if (box.settings.muted || box.settings.volume == 0) "Sound off" else "Volume ${box.settings.volume}")
    else -> null
}

/** A timer as it is named on screen: its own name, else "Timer" or "Alarm". */
internal fun timerLabel(label: String, kind: String): String = label.trim().ifEmpty { kind.replaceFirstChar(Char::uppercaseChar) }

internal const val TIMERS = "app:time:timers"
internal const val SETTINGS = "app:settings"
/** About how many characters a tile's live line holds (Tile). */
private const val TILE_LINE_CHARS = 11

/**
 * One app as a tile (the home and All apps): its catalog label, its glyph and its live line. A tap opens it; a long-press
 * pins it to the dock or takes it out ([canPin]: for the household; a guest has no dock of their own to change). It takes
 * only what it shows, never the whole [OsModel]: every touch stamps the model and every switch changes it, and a tile
 * given the model recomposed on each, all nine of them on a screen switch's first frame (row 32.2).
 */
@Composable
internal fun AppTile(app: String, pinned: Boolean, canPin: Boolean, box: BoxModel, onGo: (String, String?) -> Unit, modifier: Modifier = Modifier,
    tasks: List<TaskItem> = emptyList()) {
    val target = Catalog.find(app) ?: return
    // Only a running timer makes a tile tick, once a second; every other tile is still.
    // Only a shown one: a kept surface out of sight (LocalKeptShown) never ticks.
    val now = if (app == TIMERS && box.timers.isNotEmpty() && LocalKeptShown.current) ticking(1_000).value else 0L
    val line = tileLine(app, box, now, tasks)
    Tile(target.label, line?.text, appIcon(app), onClick = { onGo(app, null) }, modifier = modifier, tone = line?.tone ?: Tone.NEUTRAL,
        onLongClick = if (canPin) ({ onGo(if (pinned) "unpin" else "pin", app) }) else null, pinned = pinned)
}

/** What an app's screen is given. */
internal class AppArgs(val os: OsModel, val box: BoxModel, val live: Live, val onGo: (String, String?) -> Unit, val onNightCalm: (Boolean) -> Unit)

/**
 * Each app's screen, the one place that says so: its keys are [Catalog.working] plus the feed-enabled Tasks (ShellTest),
 * never a dead tile (D10).
 */
internal val appScreens: Map<String, @Composable (AppArgs) -> Unit> = mapOf(
    TIMERS to { a -> TimersApp(a.box.timers, kitchen = inKitchen(a.os.scene)) },
    "app:play:games" to { a -> GamesApp(a.onGo) },
    "app:play:stories" to { a -> StoriesApp(a.onGo) },
    SETTINGS to { a -> SettingsApp(a.os, a.live, a.onGo, a.onNightCalm) },
    Catalog.APPS to { a -> AppsApp(a.os, a.box, a.onGo) },
    PHOTOS to { a -> GalleryApp(a.os, a.onGo) },
    CAMERA to { a -> CameraApp(a.os) },
    "app:play:draw" to { _ -> DrawApp(reducedMotion()) },
    "app:calm:breathe" to { _ -> CalmApp(reducedMotion()) },
    "app:time:clock" to { a -> ClockApp(a.os.worldClocks, a.os.night, a.onGo) },
    "app:family:board" to { a -> FamilyApp(a.os.familyNotes, a.os.allowed(FamilyBoard.DELETE), a.onGo) },
    WEATHER to { _ -> WeatherApp() },
    Catalog.TASKS to { a -> TasksApp(a.os.tasks) },
)

/** An app in its frame (D5: the same Back chevron and title for every app), between the strip and the dock. */
@Composable
internal fun AppSurface(app: String, os: OsModel, box: BoxModel, live: Live, onGo: (String, String?) -> Unit, onBack: () -> Unit,
    onNightCalm: (Boolean) -> Unit) {
    // The same chrome result as the strip and dock: a banner, a sheet or Bob taking the floor brings the header back too.
    val immersive = LocalImmersiveChrome.current && (os.top as? Surface.App)?.app == app
    AppScaffold(Catalog.find(app)?.label.orEmpty(), onBack,
        if (immersive) Modifier else Modifier.padding(top = OsLayout.STRIP_H.dp, bottom = OsLayout.DOCK_H.dp), header = !immersive) {
        appScreens[app]?.invoke(AppArgs(os, box, live, onGo, onNightCalm))
    }
}

/**
 * Recents (plan 4.5): the apps lately opened as cards, the newest first ([OsModel.recents], only what may be opened
 * here). A tap switches to one; its X closes it. In the apps' own frame, so Back leaves it as it leaves an app.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RecentsSurface(os: OsModel, onGo: (String, String?) -> Unit, onCloseRecent: (String) -> Unit, onBack: () -> Unit) {
    AppScaffold(RECENTS, onBack, Modifier.padding(top = OsLayout.STRIP_H.dp, bottom = OsLayout.DOCK_H.dp)) {
        val apps = os.recents.filter(os::allowed)
        if (apps.isEmpty()) {
            EmptyState("Nothing open yet", "Apps you open wait here")
            return@AppScaffold
        }
        FlowRow(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp),
            horizontalArrangement = Arrangement.spacedBy(OsSpace.s24), verticalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
            for (app in apps) key(app) { RecentCard(app, onOpen = { onGo(app, null) }, onClose = { onCloseRecent(app) }) }
        }
    }
}

/** One recent app: its glyph and name on glass (a button, "Switch to Timers", with the shared press), and an X that closes it. */
@Composable
private fun RecentCard(app: String, onOpen: () -> Unit, onClose: () -> Unit) {
    val label = Catalog.find(app)?.label.orEmpty()
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(Modifier
        .size(RECENT_W.dp, RECENT_H.dp)
        .pressScale(press)
        .pressSurface(interaction, press, OsShape.radiusM, OsColor.glass1, glow = true)
        .clickable(interaction, indication = null, role = Role.Button, onClickLabel = "Switch to $label", onClick = onOpen)) {
        Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(OsSpace.space2)) {
            Glyph(appIcon(app), OsColor.text, 28.dp)
            OneLine(label, OsType.label)
        }
        CloseButton("Close $label", Modifier.align(Alignment.TopEnd).padding(OsSpace.s4), tint = OsColor.textMuted, target = OsLayout.TARGET.dp, onClick = onClose)
    }
}

/** Four recent cards across the content's width, 24 apart; two rows hold the eight the model keeps. */
internal const val RECENT_W = (CONTENT_W - 3 * 24) / 4
internal const val RECENT_H = 200

/** A surface with nothing to show yet: one friendly line and what to do about it, quiet, in the middle (Bob is beside it). */
@Composable
internal fun EmptyState(title: String, hint: String) {
    Column(Modifier.fillMaxSize().padding(horizontal = OsLayout.MARGIN.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OsSpace.space2, Alignment.CenterVertically)) {
        Text(title, style = OsType.body, textAlign = TextAlign.Center, maxLines = 1, modifier = Modifier.lineBox(OsType.body.lineHeight))
        Text(hint, style = OsType.caption, textAlign = TextAlign.Center, maxLines = 1, modifier = Modifier.lineBox(OsType.caption.lineHeight))
    }
}
