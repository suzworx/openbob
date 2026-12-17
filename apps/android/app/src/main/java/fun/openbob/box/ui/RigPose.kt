package `fun`.openbob.box.ui

/** What Bob is doing, from the screen's state (BoxView decides). */
internal enum class Act { READY, LISTENING, THINKING, SPEAKING, FOLLOW_UP, SORRY, OFFLINE, WAITING, ASLEEP }

/**
 * One frame of Bob's rig: every channel of every part, in art px and degrees. Scales never go above 1 (Bob is never
 * drawn past his own pixels); a stretch is a narrower body, never a taller one. Filled in place each frame.
 */
internal class RigPose {
    var t = 0L
    /** The flip group: the whole figure, feet too (hops and the backflip). Up is negative. */
    var liftY = 0f
    var flipDeg = 0f
    /** The whole figure sideways, feet too (art px): only while someone drags him. */
    var shiftX = 0f
    /** The body over planted feet: breath, squash, lean and bounce, about the top of the feet. */
    var rootY = 0f
    var rootSx = 1f
    var rootSy = 1f
    var rootDeg = 0f
    var footLY = 0f
    var footRY = 0f
    var bellyS = 1f
    var headDeg = 0f
    var headY = 0f
    var visorX = 0f
    var visorY = 0f
    var eyeX = 0f
    var eyeY = 0f
    var eyeLOpen = 1f
    var eyeROpen = 1f
    /** The eyes' amber glow (procedural light on the painted eyes): 0..1. */
    var glow = 0f
    var buttonDeg = 0f
    var buttonY = 0f
    /** The button's spin: |cos|, so it narrows and widens but is never mirrored. */
    var buttonSx = 1f
    /** The button's soft yellow glow while the mode is Push to talk ("press me to talk"): 0..1. */
    var buttonGlow = 0f
    var armL = Part.ARM_L_DOWN
    var armR = Part.ARM_R_DOWN
    var armLDeg = 0f
    var armRDeg = 0f
    var shadowS = 1f
    var shadowA = 1f
    /** The listening halo's alpha and size, the thinking dots' alpha, the giggle heart's float (0..1, or -1). */
    var halo = 0f
    var haloS = 1f
    var dots = 0f
    var heart = -1f
    /** The prop Bob wears to show a state ([Prop]: the rig's one prop slot) and its alpha, 0..1. */
    var prop = Prop.NONE
    var propA = 0f
}
