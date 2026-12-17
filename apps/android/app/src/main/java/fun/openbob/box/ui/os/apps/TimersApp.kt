package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.ui.wallNow
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.net.DeviceHttp
import `fun`.openbob.box.ui.countdown
import `fun`.openbob.box.ui.hm
import `fun`.openbob.box.ui.kitchenTimerSteps
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import `fun`.openbob.box.ui.os.components.fitStyle
import `fun`.openbob.box.ui.os.timerLabel
import `fun`.openbob.box.ui.secondsLeft
import `fun`.openbob.box.ui.spokenTime
import `fun`.openbob.box.ui.ticking
import `fun`.openbob.box.ui.timerName

/*
 * Timers (Bob OS row 39.3): timers with names, alarms at a time of day, and a stopwatch. Timers and alarms live on the
 * server (bob.reminders: they survive a Bob restart, ring through the box's announce and the D30 rules, and voice reaches
 * the same ones), so every button that sets one speaks for the person ([LocalAsk]: "Set a 2 minute timer called Teeth") and
 * Bob answers as he would aloud. A row's Stop cancels that timer by its id ([BobApps.cancelTimer]): no model turn and no
 * speech, and the server's timers_state push takes the row away. The stopwatch is the box's own and needs nobody.
 */

/** The three parts of the app, one at a time (one focus per screen). */
internal enum class TimersTab(val label: String) { TIMERS("Timers"), ALARMS("Alarms"), STOPWATCH("Stopwatch") }

/** A timer one tap starts: its button's words, how long, and its name (null: a plain timer). */
internal data class TimerPreset(val label: String, val minutes: Int, val name: String? = null)

/** The household's everyday timers, and two with names a child knows. */
internal val TIMER_PRESETS = listOf(
    TimerPreset("1 min", 1), TimerPreset("5 min", 5), TimerPreset("10 min", 10),
    TimerPreset("Teeth 2 min", 2, "Teeth"), TimerPreset("Tidy up 5 min", 5, "Tidy up"),
)

/** What a preset's tap says for the person: "Set a 2 minute timer called Teeth". */
internal fun timerAsk(p: TimerPreset): String =
    "Set a ${p.minutes} minute timer" + (p.name?.let { " called $it" } ?: "")

/** A time of day ([minuteOfDay], 0..1439) as the alarm picker shows it and says it: "7:05 AM". */
internal fun alarmLabel(minuteOfDay: Int): String {
    val h = minuteOfDay / 60
    val hour12 = if (h % 12 == 0) 12 else h % 12
    return "%d:%02d %s".format(hour12, minuteOfDay % 60, if (h < 12) "AM" else "PM")
}

/** What the picker's Set says: "Set an alarm for 7:05 AM" (the server takes the next such time in the account's zone). */
internal fun alarmAsk(minuteOfDay: Int): String = "Set an alarm for ${alarmLabel(minuteOfDay)}"

/** The picker moved [by] minutes, round the clock. */
internal fun stepAlarm(minuteOfDay: Int, by: Int): Int = Math.floorMod(minuteOfDay + by, MINUTES_A_DAY)

/** Where a Stop goes: DELETE /v2/device/timers/:id on the socket's origin (wss -> https). */
internal fun timerCancelUrl(serverUrl: String, id: String): String = DeviceHttp.url(serverUrl, "/v2/device/timers/$id").toString()

/** One [kind]'s rows (timer or alarm): the soonest first, [ROWS_SHOWN] at most, and how many more there are. */
internal fun timerRows(timers: List<TimerChip>, kind: String): Pair<List<TimerChip>, Int> {
    val soonest = timers.filter { it.kind == kind }.sortedBy { it.firesAtMs }
    return soonest.take(ROWS_SHOWN) to (soonest.size - ROWS_SHOWN).coerceAtLeast(0)
}

/** What a screen reader hears for a timer's row, as the answer card says it: "Pasta timer: 4 minutes 12 seconds left, done at 7:42". */
internal fun timerSpoken(t: TimerChip, now: Long, hm: (Long) -> String): String =
    "${timerName(t.label, t.kind)}: ${spokenTime(secondsLeft(t.firesAtMs, now))} left, done at ${hm(t.firesAtMs)}"

/** The stopwatch: running since [startedAtMs] (null: stopped) on top of [keptMs] from before. */
internal data class Stopwatch(val startedAtMs: Long? = null, val keptMs: Long = 0) {
    val running: Boolean get() = startedAtMs != null
    fun elapsedMs(now: Long): Long = keptMs + (startedAtMs?.let { (now - it).coerceAtLeast(0) } ?: 0)
    fun start(now: Long): Stopwatch = if (running) this else copy(startedAtMs = now)
    fun pause(now: Long): Stopwatch = if (running) Stopwatch(null, elapsedMs(now)) else this
    fun reset(): Stopwatch = Stopwatch()
}

/** The stopwatch keeps running while the app is closed (until Bob restarts): it belongs to the box, not the screen. */
private var stopwatch by mutableStateOf(Stopwatch())

private const val ROWS_SHOWN = 2
private const val MINUTES_A_DAY = 24 * 60
private const val HOUR = 60
private const val ALARM_STEP = 5
/** 7:00 AM: where the picker starts. */
private const val ALARM_START = 7 * HOUR

@Composable
internal fun TimersApp(timers: List<TimerChip>, kitchen: Boolean = false) {
    var tab by rememberSaveable { mutableStateOf(TimersTab.TIMERS) }
    Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
            for (t in TimersTab.entries) OsButton(t.label, { tab = t }, style = if (t == tab) OsButtonStyle.PRIMARY else OsButtonStyle.QUIET)
        }
        when (tab) {
            TimersTab.TIMERS -> TimersPart(timers, kitchen)
            TimersTab.ALARMS -> AlarmsPart(timers, kitchen)
            TimersTab.STOPWATCH -> StopwatchPart()
        }
    }
}

/** The running timers, then the presets; with none running, one kind line. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TimersPart(timers: List<TimerChip>, kitchen: Boolean) {
    val ask = LocalAsk.current
    Rows(timers, "timer", empty = "No timers yet. Tap one, or ask Bob!", kitchen = kitchen)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12), verticalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
        for (p in TIMER_PRESETS) OsButton(p.label, { ask(timerAsk(p), false, null) }, style = OsButtonStyle.QUIET)
    }
}

/** The alarms set, then the picker: an hour and five minutes at a time, and Set. */
@Composable
private fun AlarmsPart(timers: List<TimerChip>, kitchen: Boolean) {
    val ask = LocalAsk.current
    var at by rememberSaveable { mutableIntStateOf(ALARM_START) }
    Rows(timers, "alarm", empty = "No alarms yet. Pick a time!", kitchen = kitchen)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        OneLine(alarmLabel(at), OsType.timerValue)
        OsButton("Set alarm", { ask(alarmAsk(at), false, null) }, style = OsButtonStyle.QUIET, big = true)
    }
    Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
        OsButton("- hour", { at = stepAlarm(at, -HOUR) }, style = OsButtonStyle.QUIET)
        OsButton("+ hour", { at = stepAlarm(at, HOUR) }, style = OsButtonStyle.QUIET)
        OsButton("- 5 min", { at = stepAlarm(at, -ALARM_STEP) }, style = OsButtonStyle.QUIET)
        OsButton("+ 5 min", { at = stepAlarm(at, ALARM_STEP) }, style = OsButtonStyle.QUIET)
    }
}

/** The stopwatch: the time in big figures, Start or Pause, and Reset. */
@Composable
private fun StopwatchPart() {
    val sw = stopwatch
    val now = if (sw.running) ticking(1_000).value else wallNow()
    OneLine(countdown(sw.elapsedMs(now) / 1000), OsType.timerValue)
    Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
        OsButton(if (sw.running) "Pause" else "Start", {
            val t = System.currentTimeMillis()
            stopwatch = if (stopwatch.running) stopwatch.pause(t) else stopwatch.start(t)
        }, style = OsButtonStyle.QUIET, big = true)
        OsButton("Reset", { stopwatch = stopwatch.reset() }, style = OsButtonStyle.QUIET, big = true)
    }
}

/** One kind's rows, each counting down with its Stop; [empty] when there are none. In the Kitchen scene the countdown reads huge (E-9.1-c). */
@Composable
private fun Rows(timers: List<TimerChip>, kind: String, empty: String, kitchen: Boolean = false) {
    val (shown, more) = timerRows(timers, kind)
    if (shown.isEmpty()) {
        OneLine(empty, OsType.tileLine)
        return
    }
    val apps = LocalBobApps.current
    val now by ticking(1_000)
    Column(verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        for (t in shown) key(t.id) {
            val text = countdown(secondsLeft(t.firesAtMs, now))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
                Column(Modifier.weight(1f).clearAndSetSemantics { contentDescription = timerSpoken(t, now, ::hm) }) {
                    OneLine(timerLabel(t.label, t.kind), OsType.tileTitle)
                    OneLine(if (kind == "alarm") "At ${hm(t.firesAtMs)}" else "Done at ${hm(t.firesAtMs)}", OsType.tileLine)
                }
                if (kitchen) {
                    // The largest numeric token that still sets on one line (numericXl, else numeric for "1:02:03").
                    BoxWithConstraints(Modifier.weight(1f)) {
                        val style = fitStyle(rememberTextMeasurer(), text, kitchenTimerSteps(), 1, constraints.maxWidth)
                        Text(text, style = style, maxLines = 1, softWrap = false, textAlign = TextAlign.End,
                            modifier = Modifier.fillMaxWidth().lineBox(style.lineHeight))
                    }
                } else OneLine(text, OsType.timerValue)
                OsButton("Stop", { apps.cancelTimer(t.id) }, style = OsButtonStyle.QUIET)
            }
        }
        if (more > 0) OneLine("and $more more", OsType.tileLine)
    }
}
