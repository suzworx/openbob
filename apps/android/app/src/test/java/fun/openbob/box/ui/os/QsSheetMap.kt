package `fun`.openbob.box.ui.os

/**
 * Quick settings' targets where the glass sheet lays them out on the Portal's 1280 x 800 (1 px = 1 dp), each [left, top,
 * right, bottom) — and the confirm card's two buttons over it. The gallery measures the render against these
 * (OsGalleryShots.qsPlacements), so a scenario's finger (os-quick-settings, os-privacy), DebugBusTest and the screen agree.
 */
internal object QsSheetMap {
    val SHEET = intArrayOf(48, 0, 1232, 740)
    val VOLUME = intArrayOf(88, 76, 616, 132)
    val BRIGHTNESS = intArrayOf(664, 76, 1192, 132)
    /** The four switches, 264 wide and 16 apart from the sheet's padding (x 88). */
    val TOGGLES: Map<String, IntArray> = listOf("qs:mic", "qs:camera", "dnd", "privacy").withIndex()
        .associate { (i, id) -> id to intArrayOf(88 + i * 280, 156, 88 + i * 280 + 264, 268) }
    /** The mode chips (their values), as wide as their words. */
    val MODES: Map<String, IntArray> = mapOf("hands_free" to intArrayOf(216, 292, 404, 348), "push_to_talk" to intArrayOf(412, 292, 575, 348),
        "mic_off" to intArrayOf(583, 292, 692, 348), "silent" to intArrayOf(700, 292, 798, 348))
    /** Do not disturb's lengths (the dnd target's values). */
    val LENGTHS: Map<String, IntArray> = mapOf("15" to intArrayOf(216, 364, 319, 420), "60" to intArrayOf(327, 364, 425, 420),
        "morning" to intArrayOf(433, 364, 620, 420))
    /** Bob's personality (row 16, the personality target's values), under the lengths. */
    val PERSONALITIES: Map<String, IntArray> = mapOf("cheerful" to intArrayOf(216, 436, 347, 492), "calm" to intArrayOf(355, 436, 446, 492),
        "playful" to intArrayOf(454, 436, 562, 492), "gentle" to intArrayOf(570, 436, 678, 492))
    /** The scene chips (the scene target's values), under the personality row (plan 9.1), measured on the Talk-chosen os-54 sheet; the scene-row.png render has Kitchen chosen but lays the row out identically. */
    val SCENES: Map<String, IntArray> = mapOf("conversation" to intArrayOf(216, 508, 322, 564), "game" to intArrayOf(331, 508, 429, 564),
        "video_call" to intArrayOf(438, 508, 514, 564), "selfie" to intArrayOf(523, 508, 619, 564), "kitchen" to intArrayOf(628, 508, 746, 564))
    val WIFI = intArrayOf(88, 588, 825, 660)
    val HOME = intArrayOf(1058, 588, 1192, 660)
    /** The household's Guest mode, left of Home. */
    val GUEST_ON = intArrayOf(841, 588, 1042, 660)
    /** A guest's sheet (shorter: the volume, then End guest mode and Home on the row under it) and its X. */
    val GUEST_SHEET = intArrayOf(48, 0, 1232, 308)
    val GUEST_OFF = intArrayOf(797, 156, 1042, 228)
    val GUEST_HOME = intArrayOf(1058, 156, 1192, 228)
    val GUEST_CLOSE = intArrayOf(1132, 228, 1204, 300)
    val CLOSE = intArrayOf(1132, 660, 1204, 732)
    /** The confirm card's No (Keep it on) and Yes (Turn off). */
    val CONFIRM_NO = intArrayOf(300, 419, 628, 491)
    val CONFIRM_YES = intArrayOf(652, 419, 980, 491)

    fun IntArray.has(x: Int, y: Int): Boolean = x in this[0] until this[2] && y in this[1] until this[3]

    /** The track's value under [x] (OsSlider: a tap sets it), as `sliderValueAt` reads it with its 56 dp knob. */
    fun valueAt(track: IntArray, x: Int, range: IntRange): Int =
        `fun`.openbob.box.ui.os.components.sliderValueAt((x - track[0]).toFloat(), (track[2] - track[0]).toFloat(), 56f, range)
}
