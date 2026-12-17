package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.Tone

internal const val STOP = "Stop"
internal const val OFFLINE_LINE = "Offline — timers and photos still work"

/** The remote notice's words for whoever is controlling the box. */
internal fun remoteLine(by: String): String = "$by is controlling Bob remotely"

/**
 * The remote line that [fits]: the name is trimmed from its end with "…" until it does, never the words, so
 * "is controlling Bob remotely" always shows whole (row 15.4). A name that cannot fit at all keeps one letter.
 */
internal fun fitRemoteLine(by: String, fits: (String) -> Boolean): String {
    if (fits(remoteLine(by))) return remoteLine(by)
    var keep = by.trimEnd().length - 1
    while (keep > 1 && !fits(remoteLine(by.take(keep).trimEnd() + "…"))) keep--
    return remoteLine(by.take(keep.coerceAtLeast(1)).trimEnd() + "…")
}

/**
 * While someone controls the box from the web or the phone (plan 15): a strip of info-blue glass ([OsColor.remote], its own
 * colour, O11), "<by> is controlling Bob remotely" in paper, with a yellow Stop (the one primary) pinned at its right end
 * that ends it in one tap. It stays as long as the session does; a screen
 * reader hears it arrive.
 */
@Composable
internal fun RemoteNotice(by: String, onStop: () -> Unit, modifier: Modifier = Modifier) {
    Row(modifier
        .heightIn(min = NOTICE_H.dp)
        .background(OsColor.remote, OsShape.medium)
        .padding(start = OsSpace.s24, end = OsSpace.s8, top = OsSpace.s8, bottom = OsSpace.s8),
        horizontalArrangement = Arrangement.spacedBy(OsSpace.s16), verticalAlignment = Alignment.CenterVertically) {
        Icon(OsIcons.monitorSmartphone, null, tint = OsColor.remoteGlyph, modifier = Modifier.size(36.dp))
        val style = OsType.notice.copy(color = OsColor.onRemote)
        val measurer = rememberTextMeasurer()
        BoxWithConstraints(Modifier.weight(1f)) {
            val width = constraints.maxWidth
            val line = remember(by, width, style) {
                fitRemoteLine(by) { measurer.measure(it, style, softWrap = false, maxLines = 1).size.width <= width }
            }
            OneLine(line, style, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
        OsButton(STOP, onStop, style = OsButtonStyle.PRIMARY)
    }
}

private const val NOTICE_H = 80

/**
 * Row 15.4: while a remote session is [on], the edge holds a quiet, steady light in the notice's info blue, so the room can
 * see someone else is acting on Bob. It never breathes; at [night] it is dimmer still; under [reduced] motion it only fades.
 */
@Composable
internal fun RemoteGlow(on: Boolean, night: Boolean, reduced: Boolean) {
    EdgeGlow(if (on) Tone.INFO else null, breathing = false, reduced = reduced,
        modifier = Modifier.alpha(if (night) REMOTE_GLOW_NIGHT else REMOTE_GLOW))
}

/** The remote glow's strength by day and at night (of EdgeGlow's full light): under the info notice's, yet 0.08 over the ground (E-11.2-c). */
internal const val REMOTE_GLOW = 0.85f
internal const val REMOTE_GLOW_NIGHT = 0.8f

/**
 * Offline (plan 17): a slim deep strip under the status bar, a coral cloud and "Offline — timers and photos still work",
 * so nobody thinks Bob is broken while the slideshow and the timers carry on. Words only, no action.
 */
@Composable
internal fun OfflineBanner(modifier: Modifier = Modifier) {
    Row(modifier
        .height(OFFLINE_H.dp)
        .background(OsColor.offline, OsShape.pill)
        .padding(horizontal = OsSpace.s24)
        .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(OsSpace.s12), verticalAlignment = Alignment.CenterVertically) {
        Icon(OsIcons.cloudOff, null, tint = OsColor.coral, modifier = Modifier.size(28.dp))
        OneLine(OFFLINE_LINE, OsType.notice.copy(color = OsColor.text))
    }
}

private const val OFFLINE_H = 56
