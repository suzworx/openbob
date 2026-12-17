package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.io.File

/**
 * Android 10 Portals give the mic and camera only to the foreground app (a sideloaded app gets neither in the
 * background, and the :control foreground service does not make Bob's screen foreground; TASKS.md "Do not
 * re-investigate"). So "Hey Bob" works only while Bob's activity is in front: nothing may let the display sleep under
 * him (screen off keeps the panel on, black, at its lowest backlight), and he stops whenever his screen stops.
 */
class ForegroundGuardTest {
    private val main = File("src/main/java")

    @Test
    fun nothingEverClearsKeepScreenOn() {
        val clears = Regex("""clearFlags\([^)]*FLAG_KEEP_SCREEN_ON""")
        main.walk().filter { it.extension == "kt" }.forEach { file ->
            assertFalse("${file.path} clears FLAG_KEEP_SCREEN_ON", clears.containsMatchIn(file.readText()))
        }
    }

    @Test
    fun bobStopsWheneverHisScreenStops() {
        val activity = File(main, "fun/openbob/box/BobHostActivity.kt").readText()
        val onStop = activity.substringAfter("override fun onStop() {").substringBefore("super.onStop()")
        // Plan 40.2: the screen hands its stop to the one Bob of the process, who stops when the last host stops ([BoxRuntime]).
        // I-42.1-c2: a call coming up as the screen stops closes a picture first (BoxController.call), then Bob detaches.
        assertEquals("if (!handedOff) { bob.controller.call(inCall()); bob.detach(this, isChangingConfigurations) }", onStop.trim())
    }
}
