package `fun`.openbob.box.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.audio.RingTone

/**
 * TimerRing (data/bob-ds-v2/project/components/TimerRing): a timer's time left inside its AnswerCard, the digits in the
 * card's 128 px value inside a ring the card's full inner width: a yellow arc, twice as wide as its track and drawn from
 * twelve o'clock clockwise, that is the share of the time [left] of [total] seconds. The digits carry the meaning; the
 * ring repeats it at a glance. Both step once a second (the caller's tick), so the ring redraws once a second and never
 * on Bob's frames; under reduced motion nothing changes, since they are the information. Ringing, it is full at 0:00 and
 * its caller swells it ([ringSwell]) in a layer, which scales what is drawn and redraws nothing.
 */
@Composable
internal fun TimerRing(left: Long, total: Long, modifier: Modifier = Modifier) {
    val share = ringLeft(left, total)
    Box(modifier.padding(vertical = 8.dp).size(RING_DP.dp).drawWithCache {
        val g = ringGeometry(size.minDimension)
        val c = size.center
        val corner = Offset(c.x - g.radius, c.y - g.radius)
        val box = Size(2 * g.radius, 2 * g.radius)
        val track = Stroke(g.track)
        val arc = Stroke(g.arc, cap = StrokeCap.Round)
        onDrawBehind {
            drawCircle(Bob.ringTrack, g.radius, c, style = track)
            if (share > 0f) drawArc(Bob.yellow, -90f, 360f * share, false, corner, box, style = arc)
        }
    }, contentAlignment = Alignment.Center) {
        Text(ringTime(left), style = Type.cardValue, maxLines = 1, softWrap = false)
    }
}

/** The ring's size (dp): 3 em of the card's 128 px value, the card's whole inner width, so "12:45" fits inside it. */
internal const val RING_DP = 384

/** The ring in [size] px: in 120 units, a radius of 56, a track of 3 and the arc twice the track. */
internal data class RingGeometry(val radius: Float, val track: Float, val arc: Float)

internal fun ringGeometry(size: Float): RingGeometry {
    val unit = size / 120f
    return RingGeometry(radius = 56f * unit, track = 3f * unit, arc = 6f * unit)
}

/** Whole seconds left until [firesAtMs], rounded up: a timer reads 0:01 until it is due. */
internal fun secondsLeft(firesAtMs: Long, now: Long): Long = ((firesAtMs - now).coerceAtLeast(0) + 999) / 1000

/** The arc: [left] of [total] seconds, 0..1; a total of 0 or less reads as a full ring. */
internal fun ringLeft(left: Long, total: Long): Float = if (total <= 0) 1f else (left.toFloat() / total).coerceIn(0f, 1f)

/** A [TimerRing]'s numbers: [left] of [total] seconds. */
internal data class RingTime(val left: Long, val total: Long)

/** The ringing TimerRing at its fullest (data/bob-ds-v2 TimerRing: 1 to 1.03). */
internal const val RING_SWELL = 1.03f

/**
 * The ringing ring's scale [ms] into its ring (data/bob-ds-v2 TimerRing, Ringing): at its fullest on every note of the
 * sound ([RingTone.NOTE_MS]), easing back to 1 and up again on the house curve, half a note each way (duration-breath / 6),
 * so it swells in time with what is heard. Under [reduced] motion it does not swell.
 */
internal fun ringSwell(ms: Long, reduced: Boolean): Float {
    if (reduced) return 1f
    val u = Math.floorMod(ms, RingTone.NOTE_MS.toLong()) / (RingTone.NOTE_MS / 2f)
    val k = if (u < 1f) 1f - House.transform(u) else House.transform(u - 1f)
    return 1f + (RING_SWELL - 1f) * k
}

/** The time left in words, for a screen reader: as [ringTime] shows it ("7 minutes 42 seconds", "1 hour 5 minutes"). */
internal fun spokenTime(seconds: Long): String {
    fun count(n: Long, unit: String) = if (n == 1L) "1 $unit" else "$n ${unit}s"
    fun two(big: Long, bigUnit: String, small: Long, smallUnit: String) =
        if (small == 0L) count(big, bigUnit) else "${count(big, bigUnit)} ${count(small, smallUnit)}"
    if (seconds < 60) return count(seconds, "second")
    if (seconds < 3_600) return two(seconds / 60, "minute", seconds % 60, "second")
    val minutes = (seconds + 59) / 60
    return two(minutes / 60, "hour", minutes % 60, "minute")
}

/** The time inside the ring: m:ss, or h:mm over an hour with the minutes rounded up (never more than five glyphs). */
internal fun ringTime(seconds: Long): String {
    if (seconds < 3_600) return "%d:%02d".format(seconds / 60, seconds % 60)
    val minutes = (seconds + 59) / 60
    return "%d:%02d".format(minutes / 60, minutes % 60)
}
