package `fun`.openbob.box.ui.os.apps

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke as Pen
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Arms
import `fun`.openbob.box.ui.Motion
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.OsApps
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import `fun`.openbob.box.ui.os.components.pressAmount
import `fun`.openbob.box.ui.os.components.pressScale
import java.util.IdentityHashMap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The paint names a screen reader hears, in [OsApps.paints] order. */
private val PAINT_NAMES = listOf("Red", "Orange", "Yellow", "Green", "Leaf green", "Blue", "Purple", "Brown")

/**
 * Draw (row 39.5): finger painting on a paper page with one big brush, eight big paints, undo and clear, and "Show Bob",
 * who comes over the page and cheers. The stroke under the finger goes straight into a Path that only the page's draw
 * pass reads (a redraw per point, never a recomposition); the finished stroke joins the [DrawBoard] when the finger lifts.
 * "Save" sends the page to Photos the Camera's way ([BobApps.saveDrawing]): Bob cheers "Saved to Photos!", higher the more
 * was drawn; a failed save says so kindly and the button offers "Try again". Everyone may save (D39: Draw is for all).
 */
@Composable
internal fun DrawApp(reduced: Boolean, showBob: Boolean = false, saved: DrawSave = DrawSave.IDLE) {
    var board by remember { mutableStateOf(DrawBoard()) }
    var paint by remember { mutableIntStateOf(0) }
    var showing by remember { mutableStateOf(showBob) }
    var save by remember { mutableStateOf(saved) }
    var pageSize by remember { mutableStateOf(IntSize.Zero) }
    val apps = LocalBobApps.current
    val scope = rememberCoroutineScope()
    val brushPx = with(LocalDensity.current) { OsApps.brush.toPx() }
    val saveNow = {
        if (save != DrawSave.SAVING && board.strokes.isNotEmpty()) {
            save = DrawSave.SAVING
            val strokes = board.strokes
            scope.launch {
                val ok = withContext(Dispatchers.IO) {
                    runCatching {
                        drawingJpeg(strokes, pageSize.width, pageSize.height, brushPx, OsApps.page.toArgb(), OsApps.paints.map { it.toArgb() })
                            ?.let(apps::saveDrawing) ?: false
                    }.getOrDefault(false)
                }
                save = if (ok) DrawSave.SAVED else DrawSave.FAILED
            }
        }
    }
    Box(Modifier.fillMaxSize()) {
        Row(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8, bottom = OsSpace.s16).width(CONTENT_W.dp).fillMaxHeight(),
            horizontalArrangement = Arrangement.spacedBy(OsSpace.s32)) {
            Page(board, paint, onStroke = { board = board.add(it) }, Modifier.weight(1f).fillMaxHeight().onSizeChanged { pageSize = it })
            Column(Modifier.fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
                for (row in OsApps.paints.indices.chunked(3)) Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
                    for (i in row) Swatch(i, selected = i == paint, onClick = { paint = i })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
                    RoundIconButton(AppIcons.undo, "Undo", { board = board.undo() }, enabled = board.canUndo)
                    RoundIconButton(AppIcons.trash, "Clear", { board = board.clear() }, enabled = board.strokes.isNotEmpty())
                }
                OsButton(save.label, saveNow, style = OsButtonStyle.PRIMARY)
                if (save == DrawSave.FAILED) OneLine(SAVE_FAILED_LINE, OsType.caption)
                OsButton("Show Bob", { showing = true }, style = OsButtonStyle.QUIET)
            }
        }
        BobLooks(showing, reduced, onDone = { showing = false })
        BobLooks(save == DrawSave.SAVED, reduced, onDone = { save = DrawSave.IDLE }, caption = SAVED_LINE, hopPx = cheerHop(board.strokes.size))
    }
}

/** The paper page: the strokes kept, and the one under the finger. */
@Composable
private fun Page(board: DrawBoard, paint: Int, onStroke: (Stroke) -> Unit, modifier: Modifier) {
    val paintNow by rememberUpdatedState(paint)
    val strokeDone by rememberUpdatedState(onStroke)
    // The live stroke: a Path the draw pass reads, and a counter that asks for a redraw (read only while drawing).
    val live = remember { Path() }
    val liveDot = remember { mutableStateOf<Offset?>(null) }
    val redraw = remember { mutableIntStateOf(0) }
    var liveColor by remember { mutableIntStateOf(0) }
    var drawing by remember { mutableStateOf(false) }
    val paths = remember { IdentityHashMap<Stroke, Path>() }
    val kept = remember(board.strokes) {
        val now = IdentityHashMap<Stroke, Path>()
        for (s in board.strokes) now[s] = paths[s] ?: pathOf(s)
        paths.clear()
        paths.putAll(now)
        board.strokes
    }
    Box(modifier
        .clip(OsShape.large)
        .background(OsApps.page)
        .semantics { contentDescription = "Drawing page" }
        .pointerInput(Unit) {
            awaitEachGesture {
                val down = awaitFirstDown()
                val b = StrokeBuilder(paintNow, down.position.x, down.position.y)
                live.reset()
                live.moveTo(down.position.x, down.position.y)
                liveDot.value = down.position
                liveColor = paintNow
                drawing = true
                redraw.intValue++
                while (true) {
                    val event = awaitPointerEvent()
                    val c = event.changes.firstOrNull { it.id == down.id } ?: break
                    if (!c.pressed) break
                    if (b.add(c.position.x, c.position.y)) {
                        live.lineTo(c.position.x, c.position.y)
                        liveDot.value = null
                        redraw.intValue++
                    }
                    c.consume()
                }
                strokeDone(b.build())
                live.reset()
                liveDot.value = null
                drawing = false
                redraw.intValue++
            }
        }
        .drawBehind {
            redraw.intValue
            val width = OsApps.brush.toPx()
            for (s in kept) drawStroke(s.color, paths[s] ?: return@drawBehind, s.dot, s.points, width)
            if (drawing) {
                val dot = liveDot.value
                if (dot != null) drawCircle(OsApps.paints[liveColor], width / 2, dot)
                else drawPath(live, OsApps.paints[liveColor], style = Pen(width, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        })
}

private fun DrawScope.drawStroke(color: Int, path: Path, dot: Boolean, points: List<Float>, width: Float) {
    val c = OsApps.paints[color.coerceIn(OsApps.paints.indices)]
    if (dot) drawCircle(c, width / 2, Offset(points[0], points[1]))
    else drawPath(path, c, style = Pen(width, cap = StrokeCap.Round, join = StrokeJoin.Round))
}

private fun pathOf(s: Stroke): Path = Path().apply {
    moveTo(s.points[0], s.points[1])
    for (i in 2 until s.points.size step 2) lineTo(s.points[i], s.points[i + 1])
}

/** One paint: a big round button of its colour, a ring round the one in use. */
@Composable
private fun Swatch(index: Int, selected: Boolean, onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(Modifier
        .pressScale(press)
        .size(OsApps.swatch)
        .clip(OsShape.pill)
        .background(OsApps.paints[index])
        .then(if (selected) Modifier.border(OsApps.swatchRing, OsApps.swatchRingColor, OsShape.pill) else Modifier)
        .clickable(interaction, indication = null, role = Role.RadioButton, onClickLabel = PAINT_NAMES[index], onClick = onClick)
        .semantics { contentDescription = PAINT_NAMES[index] + if (selected) ", chosen" else "" })
}

/**
 * "Show Bob": Bob comes over the page, arms up with happy eyes, hops and floats a heart, for [OsApps.CHEER_MS]; a tap
 * sends him back sooner. Under reduced motion he only fades in, still, and happy all the same.
 */
@Composable
private fun BobLooks(showing: Boolean, reduced: Boolean, onDone: () -> Unit, caption: String? = null, hopPx: Float = HOP_PX) {
    if (showing) LaunchedEffect(Unit) {
        delay(OsApps.CHEER_MS.toLong())
        onDone()
    }
    AnimatedVisibility(showing, Modifier.fillMaxSize(),
        enter = if (reduced) fadeIn(OsMotion.fade()) else fadeIn(OsMotion.fade()) + scaleIn(OsMotion.surface(), initialScale = 0.6f),
        exit = if (reduced) fadeOut(OsMotion.fade()) else fadeOut(OsMotion.exit()) + scaleOut(OsMotion.exit(), targetScale = 0.8f),
        label = "show-bob") {
        Box(Modifier
            .fillMaxSize()
            .background(OsColor.scrim)
            .clickable(remember { MutableInteractionSource() }, indication = null, onClickLabel = "Back to drawing", onClick = onDone),
            contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
                AppBob(OsApps.drawBob, moving = !reduced, Modifier.semantics { contentDescription = caption ?: "Bob loves your drawing" }) { ms ->
                    cheer(ms, reduced, hopPx)
                }
                if (caption != null) Box(Modifier.clip(OsShape.pill).background(OsColor.ground).padding(horizontal = OsSpace.s24, vertical = OsSpace.s8)) {
                    OneLine(caption, OsType.title.copy(color = OsColor.text))
                }
            }
        }
    }
}

/** Bob's cheer at [ms]: both arms up, happy eyes, little hops with a squash on landing and a heart floating up each hop. */
private fun `fun`.openbob.box.ui.RigPose.cheer(ms: Long, reduced: Boolean, hopPx: Float) {
    armL = Arms.UP.left
    armR = Arms.UP.right
    happy()
    if (reduced) {
        heart = 0.3f
        return
    }
    val beat = (ms % HOP_MS) / HOP_MS.toFloat()
    val up = sin(PI * beat).toFloat()
    liftY = -hopPx * up
    shadowS = 1f - 0.25f * up
    shadowA = 1f - 0.4f * up
    // A small squash as he lands (never taller than his pixels: narrower and lower only).
    val land = (1f - abs(up)).let { if (beat > 0.85f || beat < 0.1f) it else 0f }
    rootSy = 1f - 0.04f * land
    armLDeg = -8f * up
    armRDeg = 8f * up
    heart = (ms % (HOP_MS * 2)) / (HOP_MS * 2f)
}

/** One hop: a gesture's length (Motion.GESTURE). */
private const val HOP_MS = Motion.GESTURE.toLong()
private const val HOP_PX = 36f
