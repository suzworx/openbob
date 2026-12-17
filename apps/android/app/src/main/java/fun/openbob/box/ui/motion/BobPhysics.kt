package `fun`.openbob.box.ui.motion

import `fun`.openbob.box.ui.Part
import `fun`.openbob.box.ui.Rig
import `fun`.openbob.box.ui.RigPose
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.tanh

/**
 * Bob's body answering people, as springs on top of his keyed performance (data/bob-ds-v2 performance.md: "then gaze
 * and touch on top"). Everything here is 0 until someone touches him, and goes back to 0 on its springs:
 *
 * - **A finger on the screen:** his eyes go to it first (a fast spring), his head tilts after them, then his body leans
 *   a little after his head (each follows the one before, so the lag is real, not timed). When it lifts they come home
 *   on the same springs.
 * - **A poke on him:** a jelly squish (shorter, then a little narrower on the rebound: he is never drawn taller than his
 *   pixels), a lean away from the finger, the head dipping under a poke on top, the belly under a poke below the seam.
 * - **A drag that starts on him:** he leans, tilts and slides a few pixels with the finger (bounded), and when it lets go
 *   he wobbles back from where he is with the speed he had, a weeble on its spring. A drag back and forth across him is
 *   a rub ([move] says so; the director tickles him). A drag or a rub is never a tap ([dragged]).
 * - **Secondary motion:** his arms hang and his top button stands on a spring, so the body's swings reach them late
 *   (they are kicked by the change in its speed, as a pendulum on a moving pivot is); while he talks the button pops
 *   with his bounce and his arms lift out a little with his voice; while he listens the button perks up with the voice
 *   he hears.
 * - **The mic level,** which arrives 30 times a second, smoothed by springs for the lean ([micLean]) and the halo
 *   ([micHalo]), so neither steps.
 *
 * Positions are Bob's canvas px (art px, his 480 x 480 canvas), angles degrees, times the stage clock in ms. Nothing
 * allocates.
 */
internal class BobPhysics {
    /** A finger is down, at ([fingerX], [fingerY]). */
    var touching = false
        private set
    var fingerX = 0f
        private set
    var fingerY = 0f
        private set
    /** The finger went down on him and has moved since: he is being dragged. */
    var grabbed = false
        private set
    /** The last finger on him became a drag or a rub (until the next one comes down): it was not a tap. */
    var dragged = false
        private set
    private var onBody = false
    /** A rub: the stroke's way across him (-1, 0 before the first, 1), how far along it is, its turns and the last one's time. */
    private var rubWay = 0f
    private var rubX = 0f
    private var rubTurns = 0
    private var rubAt = 0L
    private var downX = 0f
    private var downY = 0f
    /** Where the last poke landed: 1 on top of his head, 0 from the seam down. */
    private var pokeTop = 0f
    /** His talk bounce last frame, its speed, and whether he was talking then. */
    private var talkY = 0f
    private var talkV = 0f
    private var talked = false

    /** How much his eyes, and his head and body, attend to the finger (0..1): the eyes first. */
    val attnEye = Spring(400f, 1f)
    val attnBody = Spring(160f, 1f)
    /** His eyes on the finger, art px in the visor. */
    val eye = Spring2(1_000f, 0.9f)
    /** His head's tilt toward the finger, following where his eyes are now. */
    val look = Spring(200f, 0.75f)
    /** His body's lean about his feet, after his head when he looks; a weeble, so a push wobbles back. */
    val lean = Spring(220f, 0.4f)
    /** His head carrying on his lean a little later (overlap and follow-through). */
    val head = Spring(200f, 0.5f)
    /** The whole figure sideways, art px: only while someone holds him. */
    val shift = Spring(220f, 0.5f)
    /** Squash: above 0 shorter, below 0 narrower (the rebound). */
    val squash = Spring(Feel.FOLLOW)
    /** Both arms turning with the body's swing, and both out from his sides. */
    val arms = Spring(Feel.FOLLOW)
    val armsOut = Spring(Feel.FOLLOW)
    /** The top button's wobble (degrees) and pop (px, below 0 up). */
    val button = Spring(Feel.FOLLOW)
    val pop = Spring(Feel.FOLLOW)
    /**
     * The voice he hears (0..1, full at [MIC_FULL]) as his lean follows it, on a soft spring that rides over syllables
     * (a lean, never a jitter), and as his halo and the ear perk do (faster).
     */
    val micLean = Spring(36f, 1f)
    val micHalo = Spring(1_600f, 1f)

    /**
     * The body's springs (not the eyes', the levels' or the trailing arms and button) take a personality's body
     * multipliers (row 16): the same reactions, slower and softer for Calm and Gentle, quicker and springier for Playful.
     * Values and speeds carry on; it costs nothing a frame.
     */
    fun tune(profile: MotionProfile) {
        attnBody.tune(profile.body(ATTN_BODY))
        look.tune(profile.body(LOOK))
        lean.tune(profile.body(LEAN))
        head.tune(profile.body(HEAD))
        shift.tune(profile.body(SHIFT))
    }

    /** Everything at rest, no finger, as long settled. */
    fun reset() {
        touching = false
        grabbed = false
        dragged = false
        onBody = false
        for (s in moving) s.snap(0f)
        eye.snap(0f, 0f)
        micLean.snap(0f)
        micHalo.snap(0f)
        talkY = 0f
        talkV = 0f
        talked = false
    }

    /** The body's springs at rest where they are aimed (the system's animations went off); his eyes and levels keep on. */
    fun calm() {
        grabbed = false
        for (s in moving) if (s !== attnEye) s.snap(0f)
    }

    /** A finger down at ([x], [y]); on him (and awake, animations on) it pokes him. */
    fun down(x: Float, y: Float, awake: Boolean, reduced: Boolean) {
        touching = true
        fingerX = x
        fingerY = y
        downX = x
        downY = y
        grabbed = false
        dragged = false
        rubWay = 0f
        rubX = x
        rubTurns = 0
        onBody = Rig.onBody(x, y)
        if (onBody && awake && !reduced) poke(x, y)
    }

    /**
     * The finger moved to ([x], [y]) at [t]. True when it turns back across him for the second time or more within
     * [RUB_GAP_MS] a turn (there, back and there again, each stroke [RUB_STROKE] or more): a rub, going on.
     */
    fun move(x: Float, y: Float, t: Long): Boolean {
        if (!touching) return false
        fingerX = x
        fingerY = y
        if (onBody && !grabbed && hypot(x - downX, y - downY) > DRAG_SLOP) {
            grabbed = true
            dragged = true
        }
        if (!grabbed) return false
        if (rubWay == 0f) {
            if (abs(x - rubX) >= RUB_STROKE) {
                rubWay = if (x > rubX) 1f else -1f
                rubX = x
                rubAt = t
            }
            return false
        }
        if ((x - rubX) * rubWay > 0f) {
            rubX = x
            return false
        }
        if ((rubX - x) * rubWay < RUB_STROKE) return false
        rubTurns = if (t - rubAt <= RUB_GAP_MS) rubTurns + 1 else 1
        rubWay = -rubWay
        rubX = x
        rubAt = t
        return rubTurns >= 2
    }

    /** The finger lifted (or the gesture was cancelled): a drag lets go with the speed it has. */
    fun up() {
        touching = false
        grabbed = false
        onBody = false
    }

    /**
     * A poke: squish, lean away from the finger, and the parts that hang off him swing late. The kicks are speeds, so the
     * first frame after the poke is the reaction (data/bob-ds-v2 Giggle: "none: the first frame is the reaction").
     */
    private fun poke(x: Float, y: Float) {
        val side = ((x - Rig.BODY_X) / POKE_HALF_W).coerceIn(-1f, 1f)
        pokeTop = ((Part.HEAD.pivotY - y) / (Part.HEAD.pivotY - Part.HEAD.y)).coerceIn(0f, 1f)
        squash.kick(POKE_SQUASH * (0.6f + 0.4f * pokeTop))
        val dv = -POKE_LEAN * side
        lean.kick(dv)
        arms.kick(-ARM_COUPLE * dv)
        button.kick(-BUTTON_COUPLE * dv)
        armsOut.kick(POKE_ARMS)
    }

    /** The mic level [mic] at a frame [dtMs] after the last; the first frame ([dtMs] < 0) takes it as it is. */
    fun levels(dtMs: Float, mic: Float) {
        val heard = (mic / MIC_FULL).coerceIn(0f, 1f)
        micLean.target = heard
        micHalo.target = heard
        if (dtMs < 0f) {
            micLean.snap(heard)
            micHalo.snap(heard)
        } else {
            micLean.step(dtMs)
            micHalo.step(dtMs)
        }
    }

    /**
     * One frame [dtMs] after the last. [awake]: not asleep; [eyesOpen]: awake or peeking; [reduced]: the system's
     * animations are off (his eyes still follow the finger, nothing else moves). [talking]: he is talking, [talkY] his talk
     * bounce this frame (px, below 0 up), [armsTalk] how far his voice lifts his arms out (degrees), [earPerk] how far the
     * voice he hears perks his button up (px).
     */
    fun step(dtMs: Float, awake: Boolean, eyesOpen: Boolean, reduced: Boolean, talking: Boolean, talkY: Float, armsTalk: Float,
        earPerk: Float) {
        val body = awake && !reduced
        attnEye.target = if (touching && eyesOpen) 1f else 0f
        attnBody.target = if (touching && body) 1f else 0f
        if (touching) {
            eye.target(Rig.GAZE_X * ((fingerX - Rig.EYES_X) / REACH_X).coerceIn(-1f, 1f),
                Rig.GAZE_Y * ((fingerY - Rig.EYES_Y) / REACH_Y).coerceIn(-1f, 1f))
        }
        // The chain: the head turns to where the eyes are now, the body leans to where the head is now, and the head
        // carries the lean on a little after it.
        look.target = HEAD_LOOK * eye.x.value / Rig.GAZE_X * attnBody.value.coerceIn(0f, 1f)
        val held = grabbed && body
        val dx = if (held) fingerX - downX else 0f
        val dy = if (held) fingerY - downY else 0f
        lean.target = BODY_LOOK * look.value / HEAD_LOOK + (DRAG_LEAN * dx).coerceIn(-LEAN_MAX, LEAN_MAX)
        shift.target = (DRAG_SHIFT * dx).coerceIn(-SHIFT_MAX, SHIFT_MAX)
        squash.target = (DRAG_SQUASH * dy).coerceIn(-0.02f, 0.04f)
        head.target = HEAD_FOLLOW * lean.value
        armsOut.target = if (body) armsTalk else 0f
        pop.target = if (body) -earPerk else 0f
        if (dtMs < 0f) {
            // The first frame: the voice's parts where the voice has them, as long settled.
            armsOut.snap(armsOut.target)
            pop.snap(pop.target)
            this.talkY = talkY
            talkV = 0f
            talked = talking
            return
        }
        if (dtMs == 0f) return
        val lv = lean.velocity
        val hv = look.velocity + head.velocity
        attnEye.step(dtMs)
        attnBody.step(dtMs)
        eye.step(dtMs)
        look.step(dtMs)
        lean.step(dtMs)
        head.step(dtMs)
        shift.step(dtMs)
        squash.step(dtMs)
        arms.step(dtMs)
        armsOut.step(dtMs)
        button.step(dtMs)
        pop.step(dtMs)
        // Secondary motion: the body's swing reaches the arms and the button late.
        val dLean = lean.velocity - lv
        arms.kick(-ARM_COUPLE * dLean)
        button.kick(-BUTTON_COUPLE * (dLean + look.velocity + head.velocity - hv))
        // The talk bounce: the button lags the body going up and pops after it. A turn beginning or ending switches the
        // bounce on or off at once (the inertia carries his body through that), so that frame only takes the new start.
        val steady = talking && talked
        val v = if (steady) (talkY - this.talkY) / dtMs * 1_000f else 0f
        if (body && steady) pop.kick(-POP_COUPLE * (v - talkV))
        this.talkY = talkY
        talkV = v
        talked = talking
    }

    /**
     * Adds the springs to [p] (composed, before its clamps). The finger takes over his eyes as far as he attends to it
     * (higher layers override lower ones); the rest adds. His head never tips past 4 degrees on the seam from here (more
     * bares the belly cut's hidden band), nor past what the performance already asked for; a hand on his face follows
     * his head.
     */
    fun apply(p: RigPose) {
        val ae = attnEye.value.coerceIn(0f, 1f)
        if (ae > 0f) {
            p.eyeX += (eye.x.value - p.eyeX) * ae
            p.eyeY += (eye.y.value - p.eyeY) * ae
        }
        // Soft limits, so a hard drag eases into its bound instead of hitting it.
        p.rootDeg += soft(lean.value, LEAN_LIMIT)
        val canned = p.headDeg
        val limit = max(HEAD_LIMIT, abs(canned))
        p.headDeg = (canned + soft(look.value + head.value, HEAD_SOFT)).coerceIn(-limit, limit)
        if (p.armL.front) p.armLDeg += p.headDeg - canned
        p.shiftX += shift.value
        val q = squash.value
        if (q > 0f) {
            p.rootSy *= 1f - q
            p.headY += SQUASH_HEAD * q * pokeTop
            p.bellyS *= 1f - 0.5f * q * (1f - pokeTop)
            val squint = 1f - SQUASH_EYES * q
            p.eyeLOpen *= squint
            p.eyeROpen *= squint
        } else {
            p.rootSx *= 1f + q
        }
        p.armLDeg += arms.value - armsOut.value * p.armL.tuck
        p.armRDeg += arms.value - armsOut.value * p.armR.tuck
        p.buttonDeg += button.value
        p.buttonY += pop.value
    }

    /**
     * Nothing left to settle and no finger down. The eyes' own spring is not counted (with no attention it does not
     * show), nor are the levels' (they follow the voice, which keeps him busy on its own).
     */
    fun atRest(): Boolean {
        if (touching) return false
        for (s in moving) if (!s.isAtRest(REST)) return false
        return true
    }

    private val moving = arrayOf(attnEye, attnBody, look, lean, head, shift, squash, arms, armsOut, button, pop)

    /** [v] eased into ±[limit]: about [v] while small, never past [limit]. */
    private fun soft(v: Float, limit: Float): Float = limit * tanh(v / limit)

    companion object {
        /**
         * The mic level (0..1, fun.openbob.box.audio.Loudness) at which his lean and halo are full: a voice across the room
         * reaches about 0.2 to 0.5 on the Portal (its loudest frames about 0.7), so it all but fills them; silence stays 0.
         */
        const val MIC_FULL = 0.4f
        /** A finger 240 px to his side (200 above or below his eyes) has his eyes as far over as the visor lets them go. */
        const val REACH_X = 240f
        const val REACH_Y = 200f
        /** At the most he looks, his head tilts this much toward the finger and his body leans this much (degrees). */
        const val HEAD_LOOK = 2.2f
        const val BODY_LOOK = 0.9f
        /** His head continues his lean by this much, a little after it. */
        const val HEAD_FOLLOW = 0.6f
        /** A poke's kicks: squash a second (about 5 % shorter under a poke on his head), lean, arms out (degrees a second). */
        const val POKE_SQUASH = 1.5f
        const val POKE_LEAN = 60f
        const val POKE_ARMS = 160f
        /** A poke this far from his middle (art px) pushes him over the most. */
        const val POKE_HALF_W = 155f
        /** A drag begins once the finger has moved this far (art px): before it, a press is still a poke or a tap. */
        const val DRAG_SLOP = 18f
        /** A rub: strokes across him of at least this much (art px), each turning back within [RUB_GAP_MS] of the last. */
        const val RUB_STROKE = 24f
        const val RUB_GAP_MS = 450L
        /** A drag: degrees of lean and px of slide per px the finger moved, and their bounds. */
        const val DRAG_LEAN = 0.03f
        const val LEAN_MAX = 5f
        const val DRAG_SHIFT = 0.05f
        const val SHIFT_MAX = 6f
        /** Pulling down squashes him a little (per px), pulling up makes him narrower. */
        const val DRAG_SQUASH = 0.00025f
        /**
         * Applied limits: the lean with its wobble, what the springs add to his head's tilt (soft), and his head's tilt on
         * the seam in all (hard, unless the performance itself asks for more).
         */
        const val LEAN_LIMIT = 6f
        const val HEAD_SOFT = 4f
        const val HEAD_LIMIT = 4f
        /** A squash dips the head this far under a poke on top (px per unit of squash) and narrows the eyes. */
        const val SQUASH_HEAD = 50f
        const val SQUASH_EYES = 4f
        /** How much of the body's swing reaches the arms and the button (kicks per change of its speed). */
        const val ARM_COUPLE = 0.8f
        const val BUTTON_COUPLE = 1.2f
        const val POP_COUPLE = 0.5f
        private const val REST = 0.01f
        /** The body springs' house tunings, before a personality's multipliers ([tune]). */
        private val ATTN_BODY = SpringTuning(160f, 1f)
        private val LOOK = SpringTuning(200f, 0.75f)
        private val LEAN = SpringTuning(220f, 0.4f)
        private val HEAD = SpringTuning(200f, 0.5f)
        private val SHIFT = SpringTuning(220f, 0.5f)
    }
}
