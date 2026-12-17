package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.net.DeviceHttp
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Timers app (row 39.3): what each button says for the person, the rows it shows and the stopwatch. */
class TimersAppTest {
    private val now = 1_800_000_000_000L
    private fun timer(label: String, inS: Long, kind: String = "timer") = TimerChip("t_$label$inS", kind, label, now + inS * 1_000)

    @Test fun aPresetAsksForANamedOrPlainTimer() {
        assertEquals("Set a 2 minute timer called Teeth", timerAsk(TimerPreset("Teeth 2 min", 2, "Teeth")))
        assertEquals("Set a 5 minute timer", timerAsk(TimerPreset("5 min", 5)))
        // Named timers are on the first screen, for a child to start alone.
        assertTrue(TIMER_PRESETS.any { it.name != null })
    }

    @Test fun theAlarmPickerSaysATimeOfDayAndGoesRoundTheClock() {
        assertEquals("Set an alarm for 7:00 AM", alarmAsk(7 * 60))
        assertEquals("12:05 AM", alarmLabel(5))
        assertEquals("12:00 PM", alarmLabel(12 * 60))
        assertEquals("11:55 PM", alarmLabel(stepAlarm(0, -5)))
        assertEquals(30, stepAlarm(23 * 60 + 30, 60))
    }

    /** Stop cancels the timer by its id (no model turn): a DELETE to the socket's origin with the device bearer. */
    @Test fun stopCancelsTheTimerByIdOverHttp() {
        assertEquals("https://api.heybob.xyz/v2/device/timers/0b6f", timerCancelUrl("wss://api.heybob.xyz/v2/cardputer", "0b6f"))
        assertEquals("http://192.0.2.20:7444/v2/device/timers/0b6f", timerCancelUrl("ws://192.0.2.20:7444/v2/cardputer?x=1", "0b6f"))
        val seen = ArrayList<Request>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            seen += chain.request()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK").body("{}".toResponseBody()).build()
        }.build()
        assertEquals(200, DeviceHttp.delete(client, timerCancelUrl("wss://api.heybob.xyz/v2/cardputer", "0b6f"), "olxd_tok", "timer cancel"))
        assertEquals("DELETE", seen.single().method)
        assertEquals("Bearer olxd_tok", seen.single().header("Authorization"))
    }

    /** It runs on a bare thread in Bob's HOME process: a throw comes back as "no answer" (0), retried once. */
    @Test fun aCancelThatThrowsReturnsNoAnswer() {
        var calls = 0
        val client = OkHttpClient.Builder().addInterceptor { calls++; throw IllegalStateException("boom") }.build()
        assertEquals(0, DeviceHttp.delete(client, timerCancelUrl("wss://api.heybob.xyz/v2/cardputer", "0b6f"), "t", "timer cancel"))
        assertEquals(2, calls)
    }

    /** Timers and alarms each have their own part: the soonest first, two rows at most, the rest counted. */
    @Test fun eachPartShowsItsKindSoonestFirst() {
        val all = listOf(timer("Tea", 300), timer("Egg", 100), timer("Pasta", 200), timer("Wake", 900, "alarm"))
        val (shown, more) = timerRows(all, "timer")
        assertEquals(listOf("Egg", "Pasta"), shown.map { it.label })
        assertEquals(1, more)
        assertEquals(listOf("Wake"), timerRows(all, "alarm").first.map { it.label })
        assertEquals(emptyList<TimerChip>() to 0, timerRows(emptyList(), "timer"))
        // What a screen reader hears for a row, as the answer card says it.
        assertEquals("Pasta timer: 4 minutes 12 seconds left, done at 7:42", timerSpoken(timer("pasta", 252), now) { "7:42" })
        assertEquals("Alarm: 1 hour left, done at 8:00", timerSpoken(timer("", 3_600, "alarm"), now) { "8:00" })
    }

    @Test fun theStopwatchStartsPausesKeepsAndResets() {
        var sw = Stopwatch()
        assertFalse(sw.running)
        assertEquals(0, sw.elapsedMs(now))
        sw = sw.start(now)
        assertEquals(sw, sw.start(now + 5))
        assertEquals(3_000, sw.elapsedMs(now + 3_000))
        sw = sw.pause(now + 3_000)
        assertFalse(sw.running)
        assertEquals(3_000, sw.elapsedMs(now + 60_000))
        sw = sw.start(now + 10_000)
        assertEquals(5_000, sw.elapsedMs(now + 12_000))
        assertEquals(Stopwatch(), sw.reset())
    }
}
