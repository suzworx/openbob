package `fun`.openbob.box.ui

import android.util.Log
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.invalidateDraw
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Constraints
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.BuildConfig
import `fun`.openbob.box.ui.motion.Travel
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsPalette
import `fun`.openbob.box.wire.Personality
import java.util.TimeZone
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin

/**
 * Pins Bob's clock for the JVM renders, which do not run Compose's frame clock: the time [t] (ms), how long the screen's
 * state has been on ([age]) and the state before it ([before], for a transition), the local [hour], and [cue] for
 * events in the past (a tap, a cheer; a cue may also run the director's frames up to [t], for the springs). With [from],
 * a trip from that spot to the stage's began [trip] ms before [t]: the stage replays it, 8 ms a frame, on the Portal's
 * 1280 x 800.
 */
internal class PinnedTime(val t: Long, val age: Long = 60_000, val before: Act? = null, val hour: Int = 12, val idle: Boolean = true,
    val cue: (BobDirector, Long) -> Unit = { _, _ -> }, val from: Spot? = null, val trip: Long = 0)

internal val LocalBobTime = staticCompositionLocalOf<PinnedTime?> { null }

/**
 * Bob's performance and its clock. The screen tells it what happens (state, taps, presses, cheers, the selfie, every
 * finger: [touchDown], [touchMove], [touchUp]); the stage's frame loop runs his trips between spots ([travel]) and the
 * director once a vsync ([tick]) and publishes the frame to his canvas ([publish]), every frame while something moves,
 * every other at rest and every fourth asleep. Event times use the frame clock's base (System.nanoTime ms), so a tap lands on
 * the frame it happened in.
 */
@Stable
internal class BobState(seed: Int, private val pinned: PinnedTime?) {
    val director = BobDirector(seed)
    /** Where he stands, on springs from spot to spot (the stage's layout aims it, its frame loop steps it). */
    val travel = Travel().also { it.instant = pinned != null }
    /**
     * Where he stands, published only while a trip moves him (his placement's layer reads it): at rest nothing is
     * written, so a frame publishes no state at all.
     */
    val trip = mutableLongStateOf(pinned?.t ?: now())
    /** The published frame's time (the figure draws it); [redraw] asks his canvas to draw it, without writing state. */
    var shown: Long = pinned?.t ?: now()
        private set
    var redraw: () -> Unit = {}
    private var ticks = 0L
    /** How many frames were published, and how many times his canvas drew (a test's counts). */
    var published = 0
        private set
    var drawn = 0
    private val wallOffset: Long = if (pinned != null) 0L else System.currentTimeMillis() - now()
    private var hourUntil = Long.MIN_VALUE
    private var hourNow = 12
    private var stageW = BobLayout.REF_W
    private var stageH = BobLayout.REF_H
    var placed = false
    /**
     * Where a sheet's top edge is now, px from the stage's top, given the stage's height (past its bottom with no sheet):
     * read in the layer block, so he rides a sheet's live edge frame by frame.
     */
    var sheetTop: SheetTopAt = NoSheet

    fun now(): Long = pinned?.t ?: (System.nanoTime() / 1_000_000L)

    fun tap() = director.tap(now())
    fun press() = director.press(now())
    fun release() = director.release(now())

    /**
     * A finger came down at ([x], [y]) in the stage's px (the screen's: the stage fills it): he looks at it, and on him
     * it pokes him. The screen's own taps and long-press are told apart elsewhere; this only feeds his body.
     */
    fun touchDown(x: Float, y: Float) = director.touchDown(canvasX(x), canvasY(y), now())

    /**
     * The finger moved to ([x], [y]): his eyes follow it; if it went down on him he is dragged with it, and back and forth
     * it rubs him (a tickle). True while the finger is his: the screen must not take it as a tap or a long-press.
     */
    fun touchMove(x: Float, y: Float): Boolean = director.touchMove(canvasX(x), canvasY(y), now())

    /**
     * The screen's tap on him, when the finger lifts: a giggle, and true (it talks, D20), unless the finger became a drag
     * or a rub on him, which never talks.
     */
    fun tapped(): Boolean {
        if (director.dragged) return false
        tap()
        return true
    }

    /** The finger lifted (or the gesture was cancelled). */
    fun touchUp() = director.touchUp(now())

    /**
     * Whether the stage's point ([x], [y]) is on him where he stands now: his body's box, at least [BobLayout.MIN_HIT]
     * (scaled with the layout) each way, so small in the corner ([Spot.PEEK]) he is still an easy talk button.
     */
    fun isOnBob(x: Float, y: Float): Boolean = placement().hitBox(BobLayout.MIN_HIT * BobLayout.unit(stageW, stageH)).contains(x, y)

    /** Where he stands now: his trip's place, lifted by a sheet under him. */
    fun placement(): Placement = Placement(travel.left, top(), travel.scale)

    /** His canvas's top on the stage now (px): his trip's, lifted by a sheet under him ([ride]). */
    fun top(): Float = travel.top - ride()

    /**
     * How far a sheet lifts him now (px): his feet never below its live edge ([BobLayout.SHEET_GAP] into it), so as it
     * rises or drops (or is dragged) he rides it and his feet never sink behind it; with no sheet above his feet, 0.
     */
    fun ride(): Float {
        val floor = sheetTop.top(stageH.toFloat()) - BobLayout.SHEET_GAP * BobLayout.unit(stageW, stageH)
        return max(0f, travel.top + Rig.FEET_Y * travel.scale - floor)
    }

    private fun canvasX(x: Float): Float = (x - travel.left) / travel.scale.coerceAtLeast(MIN_SCALE)
    private fun canvasY(y: Float): Float = (y - top()) / travel.scale.coerceAtLeast(MIN_SCALE)

    /**
     * The stage was laid out [w] x [h] with Bob at [spot] ([sheetTop] for a sheet's spot: the stage passes the stage's
     * bottom and lets the sheet's live edge lift him, [ride]), at [t]: a new spot starts a trip, and a trip from a
     * standstill winds him up first. [raise] (px) is how far Bob OS's dock lifts his stage line.
     */
    fun aim(w: Int, h: Int, spot: Spot, sheetTop: Float, t: Long = now(), raise: Float = 0f, density: Float = 1f) {
        stageW = w
        stageH = h
        when (travel.aim(w, h, spot, sheetTop, t, raise, density)) {
            Travel.Start.WIND_UP -> director.travel(t, travel.dirX)
            Travel.Start.AT_ONCE -> director.turn(t, travel.dirX, travel.walking, travel.progress, travel.vx, lift())
            Travel.Start.NONE -> Unit
        }
    }

    /** One frame at [t]: the trip's springs, what they tell his body (the lean, the steps, the arc, the landing), his pose. */
    fun advance(t: Long, visuals: () -> BoxVisuals): RigPose {
        if (travel.step(t)) director.arrive(t)
        director.moving(travel.walking, travel.progress, travel.vx, lift())
        return frame(t, visuals)
    }

    /** The trip's arc in his own art px. */
    private fun lift(): Float = travel.arc / travel.scale.coerceAtLeast(MIN_SCALE)

    /**
     * The JVM renders' trip ([PinnedTime.from]): placed at [from] on the Portal's 1280 x 800, the trip to [to] begins
     * [PinnedTime.trip] ms before the pinned time and plays 8 ms a frame up to it.
     */
    fun replayTrip(from: Spot, to: Spot, visuals: () -> BoxVisuals) {
        val pin = pinned ?: return
        val w = BobLayout.REF_W
        val h = BobLayout.REF_H
        val start = pin.t - pin.trip
        aim(w, h, from, h.toFloat(), start)
        travel.instant = false
        aim(w, h, to, h.toFloat(), start)
        var t = start
        while (t < pin.t) {
            advance(t, visuals)
            t += 8
        }
        advance(pin.t, visuals)
        travel.instant = true
    }

    /**
     * One vsync of the stage's frame loop at [ms]: the trip and the director step, and the frame is published every
     * frame while something moves, every other at rest and every fourth asleep. Where he stands changes only on a trip
     * (and on the frame it lands): only then is state written.
     */
    fun tick(ms: Long, visuals: () -> BoxVisuals) {
        val tripping = travel.moving
        advance(ms, visuals)
        if (tripping || travel.moving) trip.longValue = ms
        ticks++
        val every = if (director.busy || travel.moving) 1L else if (director.currentAct == Act.ASLEEP) 4L else 2L
        if (ticks % every == 0L) publish(ms)
    }

    /** Publishes the frame at [t]: his canvas draws it. */
    fun publish(t: Long) {
        shown = t
        published++
        redraw()
    }

    /** The pose to draw: the latest frame's (the frame loop has stepped it), or the published one before any frame. */
    fun shownPose(): RigPose = if (placed) director.pose else frame(shown, { BoxVisuals() })

    fun frame(t: Long, visuals: () -> BoxVisuals): RigPose {
        if (director.pose.t == t && placed) return director.pose
        val v = visuals()
        val wall = t + wallOffset
        val p = director.frame(t, wall, pinned?.hour ?: hour(wall), v.micLevel, v.speakLevel, v.wakeAckAt, v.wakeCandidateAt, v.heardAt)
        if (BuildConfig.DEBUG) director.listenLine()?.let { Log.i("BobBox", it) }
        placed = true
        return p
    }

    private fun hour(wall: Long): Int {
        if (wall >= hourUntil || wall < hourUntil - 3_600_000L) {
            val local = wall + TimeZone.getDefault().getOffset(wall)
            hourNow = Math.floorMod(local / 3_600_000L, 24L).toInt()
            hourUntil = wall - Math.floorMod(local, 3_600_000L) + 3_600_000L
        }
        return hourNow
    }
}

@Composable
internal fun rememberBobState(seed: Int): BobState {
    val pinned = LocalBobTime.current
    return remember(seed, pinned) { BobState(seed, pinned) }
}

/**
 * The ground under everything: the design system's deep ink, flat (never a picture, a gradient or a glow), in the theme
 * in force; the night's calm darkens it further with [night]. One rectangle, so it costs next to nothing a frame.
 */
@Composable
internal fun Backdrop(night: State<Float>, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxSize().drawBehind {
        drawRect(OsColor.ground)
        val n = night.value
        if (n > 0f) drawRect(OsPalette.NIGHT.ground, alpha = n)
    })
}

/**
 * Bob, assembled from the owner's cut-out parts ([RigArt]) in the rig's nesting: the placement (where he stands,
 * travelling between [spot]s on springs: [Travel], his one layer), and inside it one canvas that draws the flip group
 * (hops, the backflip and a drag's slide, feet too), the ground shadow and the planted feet, then the root (breath,
 * squash, lean) holding the back arms, the belly, the head (head shell, visor with the painted eyes and their glow,
 * button) and the front arms; the listening halo, the thinking dots and the giggle's heart. Every part turns about its
 * own pivot. A frame neither recomposes nor relays out: at rest it is one redraw of his canvas and writes no state; a
 * trip also moves the placement's layer. [sheetTop] is a sheet's live top edge (px from the stage's top, given its height): he rides it. [running] false
 * (a blank screen, the selfie covering him) stops the frame loop. [docked]: Bob OS's dock is under him, so his stage line
 * stands [BobLayout.DOCK_LIFT] higher.
 */
@Composable
internal fun BobStage(bob: BobState, art: RigArt, act: Act, spot: Spot, sheetTop: SheetTopAt, visuals: () -> BoxVisuals,
    running: Boolean, quiet: Boolean, card: Boolean, reduced: Boolean, docked: Boolean = false, prop: Prop = Prop.NONE,
    pushToTalk: Boolean = false, personality: Personality? = null) {
    val d = bob.director
    val pinned = LocalBobTime.current
    val levels by rememberUpdatedState(visuals)
    val read = remember(bob) { { levels() } }
    SideEffect {
        d.quiet = quiet || pinned?.idle == false
        d.card = card
        d.reduced = reduced
        d.prop = prop
        d.pushToTalk = pushToTalk
        // Row 16: the box's personality changes only how he moves; it is retuned once here, never a frame.
        d.personality = personality
        bob.travel.reduced = reduced
        bob.sheetTop = sheetTop
        if (pinned != null) {
            if (!bob.placed) {
                d.place(act, pinned.t, pinned.age, pinned.before ?: act)
                pinned.cue(d, pinned.t)
                val from = pinned.from
                if (from != null) bob.replayTrip(from, spot, read) else bob.frame(pinned.t, read)
            }
        } else d.setAct(act, bob.now())
    }
    LaunchedEffect(bob, running) {
        if (!running || pinned != null) return@LaunchedEffect
        while (true) withFrameMillis { ms -> bob.tick(ms, read) }
    }

    Box(Modifier
        .fillMaxSize()
        .layout { measurable, constraints ->
            val figure = measurable.measure(Constraints.fixed(Rig.CANVAS, Rig.CANVAS))
            val w = constraints.maxWidth
            val h = constraints.maxHeight
            // A new spot starts a trip (to a sheet: to his stage line, and its live edge lifts him); the frame loop steps
            // its springs.
            bob.aim(w, h, spot, h.toFloat(), raise = dockLift(docked, w, h), density = density)
            layout(w, h) {
                figure.placeWithLayer(0, 0) {
                    // Read each frame of a trip (its springs moved) and the sheet's live edge (it moves him).
                    bob.trip.longValue
                    val tr = bob.travel
                    val s = tr.scale
                    transformOrigin = FEET
                    translationX = tr.left - Rig.BODY_X * (1f - s)
                    translationY = bob.top() - Rig.FEET_Y * (1f - s)
                    scaleX = s
                    scaleY = s
                }
            }
        }) {
        Figure(bob, art)
    }
}

/**
 * The rig, on its 480 x 480 canvas (art px): one draw node that draws every part in the rig's nesting, each about its
 * own pivot, from the published pose. Not a layer per part: under an accessibility service (the Portal always runs two)
 * every moving layer's change wakes Compose's accessibility delegate (a semantics walk and events, several a second),
 * and every layer block is a snapshot observer's work each frame. The frame loop asks for a redraw ([BobState.redraw])
 * without writing state, so a published frame is one redraw of his canvas and nothing else.
 */
@Composable
private fun Figure(bob: BobState, art: RigArt) {
    Box(Modifier.canvas().then(RigElement(bob, art)))
}

private class RigElement(val bob: BobState, val art: RigArt) : ModifierNodeElement<RigNode>() {
    override fun create() = RigNode(bob, art)
    override fun update(node: RigNode) {
        node.detach()
        node.bob = bob
        node.art = art
        node.attach()
        node.invalidateDraw()
    }
    override fun equals(other: Any?) = other is RigElement && other.bob === bob && other.art === art
    override fun hashCode() = 31 * System.identityHashCode(bob) + System.identityHashCode(art)
}

private class RigNode(var bob: BobState, var art: RigArt) : Modifier.Node(), DrawModifierNode {
    private val heartPath by lazy { heart(HEART_X, HEART_Y, HEART_SIZE) }

    override fun onAttach() = attach()
    override fun onDetach() = detach()

    /** This node's redraw, one instance, so [detach] can tell whether [BobState.redraw] is still its own. */
    private val redrawMe: () -> Unit = { if (isAttached) invalidateDraw() }

    fun attach() {
        if (isAttached) bob.redraw = redrawMe
    }

    /** Lets go of the redraw only if it is still this node's (another node may hold it now). */
    fun detach() {
        if (bob.redraw === redrawMe) bob.redraw = NoRedraw
    }

    override fun ContentDrawScope.draw() {
        bob.drawn++
        val p = bob.shownPose()
        drawRig(p, art, heartPath)
    }
}

private val NoRedraw: () -> Unit = {}

/** The rig's nesting as the layers had it: placement in the parent, then translation, then rotation and scale about the pivot. */
private inline fun DrawScope.part(x: Float, y: Float, tx: Float = 0f, ty: Float = 0f, deg: Float = 0f, sx: Float = 1f, sy: Float = 1f,
    px: Float = 0f, py: Float = 0f, body: DrawScope.() -> Unit) {
    withTransform({
        translate(x + tx, y + ty)
        if (deg != 0f) rotate(deg, Offset(px, py))
        if (sx != 1f || sy != 1f) scale(sx, sy, Offset(px, py))
    }, body)
}

/** The giggle's heart in the rig's place, for a figure drawn outside the stage (an app's own Bob). */
internal fun rigHeart(): Path = heart(HEART_X, HEART_Y, HEART_SIZE)

/** Bob in pose [p] on his 480 x 480 canvas: the stage's figure, and an app's own Bob (Calm, Draw) from the same parts. */
internal fun DrawScope.drawRig(p: RigPose, art: RigArt, heartPath: Path) {
    // The listening halo behind him, on his chest.
    val halo = p.halo.coerceIn(0f, 1f)
    if (halo > 0f) part(0f, 0f, sx = p.haloS, sy = p.haloS, px = CHEST_X, py = CHEST_Y) {
        scale(1f, HALO_FLAT, Offset(CHEST_X, CHEST_Y)) { drawCircle(HALO_GLOW, HALO_R, Offset(CHEST_X, CHEST_Y), alpha = halo) }
    }
    // The ground shadow: follows his breath and his feet, shrinks and fades as he leaves the ground.
    val shadowA = p.shadowA.coerceIn(0f, 1f)
    if (shadowA > 0f) part(0f, 0f, tx = p.shiftX, sx = p.shadowS, px = SHADOW_X, py = SHADOW_Y) {
        val c = Offset(SHADOW_X, SHADOW_Y)
        scale(1f, SHADOW_RY / SHADOW_RX, c) { drawCircle(SHADOW_SOFT, SHADOW_RX, c, alpha = shadowA) }
        scale(1f, CORE_RY / CORE_RX, c) { drawCircle(SHADOW_CORE, CORE_RX, c, alpha = shadowA) }
    }
    // The flip group: the whole figure, feet included (a drag slides it).
    part(0f, 0f, tx = p.shiftX, ty = p.liftY, deg = p.flipDeg, px = Rig.BODY_X.toFloat(), py = Rig.FLIP_PIVOT_Y) {
        sprite(art, Part.FOOT_L, ty = p.footLY)
        sprite(art, Part.FOOT_R, ty = p.footRY)
        // The root: breath, squash and lean about the top of the feet.
        part(0f, 0f, ty = p.rootY, deg = p.rootDeg, sx = p.rootSx, sy = p.rootSy, px = Rig.BODY_X.toFloat(), py = Rig.ROOT_PIVOT_Y) {
            for (arm in BACK_ARMS) arm(art, arm, p)
            sprite(art, Part.BELLY, sx = p.bellyS, sy = p.bellyS)
            // The head turns about the seam; the visor, the eyes and the button ride it.
            part(0f, 0f, ty = p.headY, deg = p.headDeg, px = Part.HEAD.pivotX, py = Part.HEAD.pivotY) {
                propBehindHead(p.prop, p.propA.coerceIn(0f, 1f))
                sprite(art, Part.HEAD)
                part(Part.VISOR.x.toFloat(), Part.VISOR.y.toFloat(), tx = p.visorX, ty = p.visorY) {
                    drawPart(art[Part.VISOR])
                    eye(art, Part.EYE_L, p, p.eyeLOpen)
                    eye(art, Part.EYE_R, p, p.eyeROpen)
                    // The eyes' amber glow when he hears you: light on the painted eyes, kept inside the visor's glass.
                    val glow = p.glow.coerceIn(0f, 1f)
                    if (glow > 0f) part(0f, 0f, tx = p.eyeX, ty = p.eyeY) {
                        drawCircle(GLOW_L, GLOW_R, GLOW_L_AT, alpha = glow)
                        drawCircle(GLOW_RIGHT, GLOW_R, GLOW_R_AT, alpha = glow)
                    }
                }
                // Push to talk: a soft yellow halo round the button, then a light wash on it ("press me to talk").
                val press = p.buttonGlow.coerceIn(0f, 1f)
                if (press > 0f) part(0f, 0f, ty = p.buttonY) { drawCircle(PRESS_HALO, PRESS_HALO_R, PRESS_AT, alpha = press) }
                sprite(art, Part.BUTTON, ty = p.buttonY, deg = p.buttonDeg, sx = p.buttonSx)
                if (press > 0f) part(0f, 0f, ty = p.buttonY) { drawCircle(PRESS_WASH, PRESS_WASH_R, PRESS_AT, alpha = press) }
                propOnHead(p.prop, p.propA.coerceIn(0f, 1f))
            }
            for (arm in FRONT_ARMS) arm(art, arm, p)
        }
    }
    // Three soft yellow dots at one o'clock above his head while he thinks, hopping in turn.
    if (p.dots > 0f) for (i in 0 until 3) {
        val hop = dotHop(p.t, i)
        val a = (p.dots * (0.4f + 0.6f * hop)).coerceIn(0f, 1f)
        if (a > 0f) part(0f, 0f, ty = -DOT_HOP * hop) { drawCircle(Bob.yellow, DOT_R, Offset(DOT_X + i * DOT_GAP, DOT_Y), alpha = a) }
    }
    // The giggle's heart: a little coral heart floats up from his head and fades.
    val h = p.heart
    if (h >= 0f) {
        val a = (bump(h, 0f, 1f).coerceAtMost(0.6f) / 0.6f).coerceIn(0f, 1f)
        val s = 0.6f + 0.4f * minOf(1f, h * 3f)
        if (a > 0f) part(0f, 0f, tx = HEART_SWAY * sin(2.0 * PI * h).toFloat(), ty = -HEART_RISE * h, sx = s, sy = s, px = HEART_X, py = HEART_Y) {
            drawPath(heartPath, Bob.coral, alpha = a)
        }
    }
}

/** A part at its rest place on the canvas, turning about its pivot. */
private fun DrawScope.sprite(art: RigArt, part: Part, ty: Float = 0f, deg: Float = 0f, sx: Float = 1f, sy: Float = 1f) {
    part(part.x.toFloat(), part.y.toFloat(), ty = ty, deg = deg, sx = sx, sy = sy, px = part.pivotX - part.x, py = part.pivotY - part.y) {
        drawPart(art[part])
    }
}

/** One arm cut, drawn only while Bob wears it; it turns about its shoulder (state's angle, tuck, sway). */
private fun DrawScope.arm(art: RigArt, part: Part, p: RigPose) {
    val left = part.name.startsWith("ARM_L")
    if ((if (left) p.armL else p.armR) != part) return
    if (part != Shh.ARM || p.prop != Prop.SHH) return sprite(art, part, deg = if (left) p.armLDeg else p.armRDeg)
    // Silent's shh: the finger rides the hand's own turn.
    part(part.x.toFloat(), part.y.toFloat(), deg = p.armLDeg, px = part.pivotX - part.x, py = part.pivotY - part.y) {
        drawPart(art[part])
        shhFinger(art[part], p.propA.coerceIn(0f, 1f))
    }
}

/** A painted eye in the visor: blinks squish it about its centre (1 -> 0.12 -> 1), the gaze moves it inside the visor. */
private fun DrawScope.eye(art: RigArt, part: Part, p: RigPose, open: Float) {
    part((part.x - Part.VISOR.x).toFloat(), (part.y - Part.VISOR.y).toFloat(), tx = p.eyeX, ty = p.eyeY, sy = open,
        px = part.pivotX - part.x, py = part.pivotY - part.y) { drawPart(art[part]) }
}

private fun heart(cx: Float, cy: Float, s: Float): Path = Path().apply {
    moveTo(cx, cy + s * 0.32f)
    cubicTo(cx - s * 0.62f, cy - s * 0.08f, cx - s * 0.34f, cy - s * 0.62f, cx, cy - s * 0.26f)
    cubicTo(cx + s * 0.34f, cy - s * 0.62f, cx + s * 0.62f, cy - s * 0.08f, cx, cy + s * 0.32f)
    close()
}

/** A thinking dot's hop, 0 .. 1: up at 40 % of its 1.2 s beat, down by its end, 0.18 s after the one before. */
internal fun dotHop(t: Long, index: Int): Float {
    val beat = Math.floorMod(t - index * 180L, 1_200L) / 1_200f
    return if (beat < 0.4f) sin(PI / 2 * beat / 0.4f).toFloat() else cos(PI / 2 * (beat - 0.4f) / 0.6f).toFloat()
}

private fun DrawScope.drawPart(image: ImageBitmap) {
    drawImage(image, filterQuality = FilterQuality.Medium)
}

/** The 480 x 480 rig canvas at the origin of its parent. */
private fun Modifier.canvas(): Modifier = box(0, 0, Rig.CANVAS, Rig.CANVAS)

/** A child of exactly [w] x [h] px placed at ([x], [y]) in its parent (rig art px are screen px at scale 1). */
private fun Modifier.box(x: Int, y: Int, w: Int, h: Int): Modifier = layout { measurable, _ ->
    val p = measurable.measure(Constraints.fixed(w, h))
    layout(w, h) { p.place(x, y) }
}

private val BACK_ARMS = Part.entries.filter { it.name.startsWith("ARM_") && !it.front }
private val FRONT_ARMS = Part.entries.filter { it.name.startsWith("ARM_") && it.front }

/** Below this his placement's scale is never divided by (a touch before the first layout). */
private const val MIN_SCALE = 0.05f
private val FEET = TransformOrigin(Rig.BODY_X / Rig.CANVAS.toFloat(), Rig.FEET_Y / Rig.CANVAS.toFloat())

/**
 * Where a sheet's top edge is now ([top]: px from the stage's top, on a stage `height` px tall). A float in, a float
 * out: the stage asks every frame he rides a sheet, and a `(Float) -> Float` would box both.
 */
internal fun interface SheetTopAt {
    fun top(height: Float): Float
}

/** No sheet: its edge is past the stage's bottom, so it never lifts him. */
internal val NoSheet = SheetTopAt { height -> height * 2f }
/** The halo on his chest, flattened a little; it grows with the voice it hears. */
private const val CHEST_X = 240f
private const val CHEST_Y = 300f
private const val HALO_R = 330f
private const val HALO_FLAT = 0.82f
private val HALO_GLOW = Brush.radialGradient(0f to Bob.sky.copy(alpha = 0.9f), 0.45f to Bob.sky.copy(alpha = 0.32f), 1f to Color.Transparent,
    center = Offset(CHEST_X, CHEST_Y), radius = HALO_R)
/** The contact shadow: 1.1 x the feet, under their middle, 8 px toward the light's far side, and its darker core. */
private val SHADOW = Color(0xFF03101A)
private const val SHADOW_X = 232f
private const val SHADOW_Y = 470f
private const val SHADOW_RX = 135f
private const val SHADOW_RY = 15f
private const val CORE_RX = 82f
private const val CORE_RY = 5f
private val SHADOW_SOFT = Brush.radialGradient(0f to SHADOW.copy(alpha = 0.5f), 1f to SHADOW.copy(alpha = 0f), center = Offset(SHADOW_X, SHADOW_Y),
    radius = SHADOW_RX)
private val SHADOW_CORE = Brush.radialGradient(0f to SHADOW.copy(alpha = 0.35f), 1f to SHADOW.copy(alpha = 0f), center = Offset(SHADOW_X, SHADOW_Y),
    radius = CORE_RX)
/** The eye glow: Bob's yellow, soft, a little wider than the painted core. */
private val GLOW = Color(0xFFFBE58B)
private const val GLOW_R = 17f
private val GLOW_L_AT = Offset(Part.EYE_L.pivotX - Part.VISOR.x, Part.EYE_L.pivotY - Part.VISOR.y)
private val GLOW_R_AT = Offset(Part.EYE_R.pivotX - Part.VISOR.x, Part.EYE_R.pivotY - Part.VISOR.y)
private val GLOW_L = Brush.radialGradient(0f to GLOW.copy(alpha = 0.55f), 0.55f to GLOW.copy(alpha = 0.18f), 1f to GLOW.copy(alpha = 0f), center = GLOW_L_AT, radius = GLOW_R)
private val GLOW_RIGHT = Brush.radialGradient(0f to GLOW.copy(alpha = 0.55f), 0.55f to GLOW.copy(alpha = 0.18f), 1f to GLOW.copy(alpha = 0f), center = GLOW_R_AT, radius = GLOW_R)
/** Push to talk's button glow: Bob's yellow round the button's middle, a wide halo behind and a light wash over it. */
private val PRESS_AT = Offset(Part.BUTTON.x + Part.BUTTON.w / 2f, Part.BUTTON.y + Part.BUTTON.h / 2f)
private const val PRESS_HALO_R = 96f
private const val PRESS_WASH_R = 58f
private val PRESS_HALO = Brush.radialGradient(0f to Bob.yellow.copy(alpha = 0.7f), 0.5f to Bob.yellow.copy(alpha = 0.22f), 1f to Color.Transparent,
    center = PRESS_AT, radius = PRESS_HALO_R)
private val PRESS_WASH = Brush.radialGradient(0f to Bob.paper.copy(alpha = 0.35f), 1f to Color.Transparent, center = PRESS_AT, radius = PRESS_WASH_R)
/** The thinking dots: 22 px, at one o'clock above his head, 33 px apart; their hop. */
private const val DOT_R = 11f
private const val DOT_X = 352f
private const val DOT_Y = 18f
private const val DOT_GAP = 33f
private const val DOT_HOP = 10f
/** The heart: from above his right temple, rising 90 px with a little sway. */
private const val HEART_X = 352f
private const val HEART_Y = 40f
private const val HEART_SIZE = 34f
private const val HEART_RISE = 90f
private const val HEART_SWAY = 6f
