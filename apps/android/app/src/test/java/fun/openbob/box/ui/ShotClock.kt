package `fun`.openbob.box.ui

/**
 * The wall clock in every render: Tuesday 1 December 2026, 8:38 UTC, a fixed instant, so a render never depends on the
 * day or the machine it ran on. bobScreensTest runs with user.timezone=UTC, so the clocks read 8:38 in it. An 8 at both
 * ends keeps the figures' ink as wide on each side, so the night clock's measured centre is its layout's.
 */
internal const val CLOCK_AT: Long = 1_796_114_280_000L
