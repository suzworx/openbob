package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.BobDirector.Companion.BODY_MS
import `fun`.openbob.box.ui.BobDirector.Companion.FACE_MS
import `fun`.openbob.box.ui.BobDirector.Companion.SHUT

/** The part of a pose that blends from one state to the next (face in 100 ms, body in 350 ms). */
internal class Attitude {
    var rootY = 0f; var rootDeg = 0f; var headDeg = 0f; var eyeX = 0f; var eyeY = 0f; var open = 1f
    var focus = 1f; var halo = 0f; var glow = 0f; var dots = 0f; var belly = 1f

    fun rest() {
        rootY = 0f; rootDeg = 0f; headDeg = 0f; eyeX = 0f; eyeY = 0f; open = 1f; focus = 1f; halo = 0f; glow = 0f; dots = 0f; belly = 1f
    }

    fun set(o: Attitude) {
        rootY = o.rootY; rootDeg = o.rootDeg; headDeg = o.headDeg; eyeX = o.eyeX; eyeY = o.eyeY; open = o.open; focus = o.focus
        halo = o.halo; glow = o.glow; dots = o.dots; belly = o.belly
    }

    /** This = [a] blended toward [b]: the body by [body], the face by [face]. */
    fun blend(a: Attitude, b: Attitude, body: Float, face: Float) {
        rootY = lerp(a.rootY, b.rootY, body); rootDeg = lerp(a.rootDeg, b.rootDeg, body); headDeg = lerp(a.headDeg, b.headDeg, body)
        belly = lerp(a.belly, b.belly, body); halo = lerp(a.halo, b.halo, body); dots = lerp(a.dots, b.dots, body)
        eyeX = lerp(a.eyeX, b.eyeX, face); eyeY = lerp(a.eyeY, b.eyeY, face); open = lerp(a.open, b.open, face)
        focus = lerp(a.focus, b.focus, face); glow = lerp(a.glow, b.glow, face)
    }
}

/** The blended attitude at [t], into [now]. */
internal fun BobDirector.attitudeAt(t: Long) {
    aimFor(aim, act, t - actAt)
    val age = (t - actAt).toFloat()
    val faceMs = if (prevAct == Act.ASLEEP) 650f else FACE_MS
    now.blend(from, aim, ease(age / BODY_MS), ease(age / faceMs))
}

internal fun BobDirector.aimFor(a: Attitude, act: Act, age: Long) {
    a.rest()
    when (act) {
        Act.READY, Act.WAITING -> Unit
        // Head tilts stay within 4 degrees: at his own pixels a bigger one shows the head's edge over the seam.
        Act.LISTENING -> {
            // He leans in with the voice he hears, and the halo swells with it, both on springs (the level comes 30
            // times a second: they never step); his eyes' light follows it at once. The lean is at least twice his
            // breath and sway (which hush while he hears a voice: BobDirector.compose), so a voice visibly moves him.
            // With the system's animations off only his light follows it. The personality scales the extra lean (row 16:
            // Calm half, Playful a fifth more, Gentle a little less), never the base pose.
            val lean = if (reduced) 0f else physics.micLean.value * effectiveMotion.lean
            a.headDeg = -2.5f - 1.5f * lean
            a.rootDeg = -0.6f - 1.5f * lean
            a.rootY = -2f - 8f * lean
            a.halo = 0.10f + 0.25f * physics.micHalo.value
            a.glow = 0.35f + 0.45f * levels.mic
            a.focus = 0.15f
            a.eyeY = -0.5f
        }
        Act.THINKING -> {
            val drift = ramp(age, 300f, 700f)
            val chin = ramp(age, 1_000f, 1_450f)
            a.eyeX = 6f * drift - 2f * chin
            a.eyeY = -3f * drift + 1f * chin
            a.headDeg = -3f * chin
            a.dots = ramp(age, 1_000f, 1_300f)
            a.focus = 0.3f
            a.glow = 0.12f
        }
        Act.SPEAKING -> {
            a.focus = 0.15f
            a.belly = 0.985f
            a.glow = 0.1f
        }
        Act.FOLLOW_UP -> {
            // The follow-up window keeps the listening lean, scaled by the personality (row 16) and never at reduced motion.
            val k = if (reduced) 0f else effectiveMotion.lean
            a.headDeg = -2.5f * k
            a.rootDeg = -0.4f * k
            a.rootY = -2f * k
            a.halo = 0.14f + 0.2f * physics.micHalo.value
            a.glow = 0.15f + 0.3f * levels.mic
            a.focus = 0.3f
        }
        // Sorry is a gesture (shrug and sorryFace), not a pose to hold: after it he is hopeful, at rest.
        Act.SORRY -> Unit
        Act.OFFLINE -> {
            a.headDeg = 2f
            a.rootY = 3f
            a.open = 0.7f
            a.focus = 0.7f
        }
        Act.ASLEEP -> {
            a.open = SHUT
            a.headDeg = 2f
            a.rootY = 2f
            a.focus = 0f
        }
    }
}
