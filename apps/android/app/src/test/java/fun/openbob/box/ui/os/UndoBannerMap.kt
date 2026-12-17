package `fun`.openbob.box.ui.os

/**
 * The Undo banner after an unpin where it lays out on the Portal's 1280 x 800 (1 px = 1 dp), each [left, top, right,
 * bottom): the banner (960 wide, centred, under the strip) and its Undo button. The gallery measures os-67 against these
 * (OsGalleryShots.undoPlacements), so a scenario's finger (phase-a-4.1), DebugBusTest and the screen agree.
 */
internal object UndoBannerMap {
    val BANNER = intArrayOf(160, 48, 1120, 168)
    val UNDO = intArrayOf(885, 72, 1006, 144)
}
