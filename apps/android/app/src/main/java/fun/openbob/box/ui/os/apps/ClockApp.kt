package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.NightSettings
import `fun`.openbob.box.os.WorldClocks
import `fun`.openbob.box.ui.CLOCK_FORMAT
import `fun`.openbob.box.ui.LocalWallTime
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.OsApps
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import `fun`.openbob.box.ui.ticking
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Clock (row 39.7): a big clock face and the time in big digits, today's date, and up to three world clocks for family
 * abroad, each with how far ahead or behind it is. Adding or removing one is a setting: it goes to the gated catalog
 * target ([WorldClocks.TARGET] through [onGo]), so the grown-up sum asks first and the list is kept on the box.
 * Bedtime and wake-up are the night schedule's hours ([night]): big steppers a grown-up sets (gated [Catalog.BEDTIME] and
 * [Catalog.WAKE]); at bedtime Bob says goodnight as the night theme comes on, at wake-up good morning as the day comes back.
 */
@Composable
internal fun ClockApp(worldClocks: List<String>, night: NightSettings, onGo: (String, String?) -> Unit) {
    // The renders pin the wall time (as the strip's clock); the box ticks once a second.
    val ticked by ticking(1_000)
    val now = LocalWallTime.current ?: ticked
    var picking by remember { mutableStateOf(false) }
    val home = ZoneId.systemDefault()
    val at = Instant.ofEpochMilli(now)
    var bedtime by remember { mutableStateOf(false) }
    if (bedtime) {
        Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
            TimeStepper("Bedtime", night.fromMin) { onGo(Catalog.BEDTIME, it.toString()) }
            TimeStepper("Wake-up", night.untilMin) { onGo(Catalog.WAKE, it.toString()) }
            OsButton("Done", { bedtime = false }, style = OsButtonStyle.INK)
        }
        return
    }
    if (picking) {
        Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
            CityPicker(worldClocks, onPick = { zone ->
                picking = false
                onGo(WorldClocks.TARGET, WorldClocks.encode(WorldClocks.add(worldClocks, zone)))
            }, onCancel = { picking = false })
        }
        return
    }
    Row(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp),
        horizontalArrangement = Arrangement.spacedBy(OsSpace.s48), verticalAlignment = Alignment.CenterVertically) {
        Face(at, home, OsApps.clockFace)
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
            run {
                Column {
                    OneLine(time(at, home), OsApps.clockDigits, Modifier.clearAndSetSemantics { contentDescription = time(at, home) })
                    OneLine(DATE.withZone(home).format(at), OsType.tileLine)
                }
                for (zone in worldClocks) key(zone) {
                    WorldRow(zone, at, home, onRemove = { onGo(WorldClocks.TARGET, WorldClocks.encode(WorldClocks.remove(worldClocks, zone))) })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
                    if (worldClocks.size < WorldClocks.MAX) OsButton("Add a city", { picking = true }, style = OsButtonStyle.QUIET)
                    OsButton("Bedtime", { bedtime = true }, style = OsButtonStyle.QUIET)
                }
            }
        }
    }
}

/** One world clock: the city and how it stands to here, its time, and a remove button. */
@Composable
private fun WorldRow(zone: String, at: Instant, home: ZoneId, onRemove: () -> Unit) {
    val z = ZoneId.of(zone)
    val name = WorldClocks.name(zone)
    val line = offsetLine(z, home, at)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        Column(Modifier.weight(1f).clearAndSetSemantics { contentDescription = "$name: ${time(at, z)}, $line" }) {
            OneLine(name, OsType.tileTitle)
            OneLine(line, OsType.tileLine)
        }
        OneLine(time(at, z), OsApps.worldTime)
        RoundIconButton(`fun`.openbob.box.ui.os.OsIcons.x, "Remove $name", onRemove)
    }
}

/** One time a grown-up sets: its name and the time in big digits between big minus and plus buttons ([BedtimeSteps]). */
@Composable
private fun TimeStepper(label: String, minute: Int, onSet: (Int) -> Unit) {
    val shown = BedtimeSteps.label(minute)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        OneLine(label, OsType.tileTitle, Modifier.width(OsApps.clockFace / 2))
        RoundIconButton(AppIcons.minus, "$label earlier", { onSet(BedtimeSteps.step(minute, -1)) })
        OneLine(shown, OsApps.worldTime, Modifier.clearAndSetSemantics { contentDescription = "$label $shown" })
        RoundIconButton(AppIcons.plus, "$label later", { onSet(BedtimeSteps.step(minute, +1)) })
    }
}

/** The cities not chosen yet, as big quiet buttons; one tap adds it (after the grown-up sum). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CityPicker(chosen: List<String>, onPick: (String) -> Unit, onCancel: () -> Unit) {
    OneLine("Pick a city", OsType.tileTitle)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12), verticalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
        for (c in WorldClocks.CITIES) if (c.zone !in chosen) key(c.zone) { OsButton(c.name, { onPick(c.zone) }, style = OsButtonStyle.QUIET) }
    }
    OsButton("Cancel", onCancel, style = OsButtonStyle.INK)
}

/** The face: a soft dial, twelve ticks, the hour and minute hands and an amber second hand, drawn in one pass. */
@Composable
private fun Face(at: Instant, home: ZoneId, size: Dp) {
    val h = hands(at.atZone(home).toLocalTime())
    Spacer(Modifier.size(size).clearAndSetSemantics { contentDescription = "Clock face" }.drawBehind {
        val r = this.size.minDimension / 2
        val c = center
        drawCircle(OsApps.clockDial, r, c)
        for (i in 0 until 12) rotate(i * 30f, c) {
            val long = i % 3 == 0
            drawLine(OsApps.clockTick, Offset(c.x, c.y - r * 0.92f), Offset(c.x, c.y - r * (if (long) 0.78f else 0.84f)),
                (if (long) OsApps.minuteHand else OsApps.secondHand).toPx(), StrokeCap.Round)
        }
        hand(h.hourDeg, r * 0.5f, OsApps.hourHand, OsApps.handColor)
        hand(h.minuteDeg, r * 0.72f, OsApps.minuteHand, OsApps.handColor)
        hand(h.secondDeg, r * 0.8f, OsApps.secondHand, OsApps.secondColor)
        drawCircle(OsApps.secondColor, OsApps.hourHand.toPx() / 2, c)
    })
}

private fun DrawScope.hand(deg: Float, length: Float, width: Dp, color: androidx.compose.ui.graphics.Color) {
    rotate(deg, center) { drawLine(color, center, Offset(center.x, center.y - length), width.toPx(), StrokeCap.Round) }
}

/** The time in [zone] as the strip shows it (the box's one clock format). */
private fun time(at: Instant, zone: ZoneId): String = DateTimeFormatter.ofPattern(CLOCK_FORMAT, Locale.getDefault()).withZone(zone).format(at)

private val DATE: DateTimeFormatter = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.getDefault())
