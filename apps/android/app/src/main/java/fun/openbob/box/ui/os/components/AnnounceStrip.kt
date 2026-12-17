package `fun`.openbob.box.ui.os.components

import `fun`.openbob.box.ui.wallClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.Pending
import `fun`.openbob.box.os.TargetKind
import `fun`.openbob.box.ui.os.modeLabel
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.Tone
import `fun`.openbob.box.ui.os.color

internal const val CANCEL = "Cancel"

/**
 * The strip's words for a held voice move (D-37-f), per kind of target: "Opening Photos", "Turning idle slideshow off",
 * "Switching to push to talk", "Pinning Photos to the dock", "Quiet for 30 minutes", "Brightness to 50%". Privacy: a
 * free-text value (a family note, a guest's name) is never shown, only what is happening ("Leaving a note"); any other
 * value shows only when it is one of the catalog's own words or numbers, in display words, else the label alone.
 */
internal fun announceLine(p: Pending): String {
    val v = p.value?.trim()?.takeIf { it.isNotEmpty() }
    val t = v?.lowercase()?.replace(Regex("[\\s-]+"), "_")
    val spec = Catalog.find(p.target)?.value
    // A whole number in the target's range, Catalog.accepts' rule: anything else ("NaN", "1.5", "5000") is never shown.
    val n = v?.toIntOrNull()?.takeIf { num -> spec?.range?.let { num in it } == true }
    return when {
        spec?.note == true -> "Leaving a note"
        p.target == Catalog.GUEST -> if (t == "off") "Ending guest mode" else "Starting guest mode"
        p.target.startsWith("app:") || (v == null && spec == null) -> "Opening ${p.label}"
        p.target == "mode" -> Mode.of(t)?.let { "Switching to ${modeLabel(it).lowercase()}" } ?: "Changing the mode"
        p.target == "scene" -> if (t != null && t in Catalog.SCENES) "Switching to ${display(t)}" else "Changing the scene"
        p.target == "pin" || p.target == "unpin" -> {
            val app = v?.let { Catalog.find(if (it.startsWith("app:")) it else "app:$it") }?.takeIf { it.kind == TargetKind.APP }?.label
            val pin = p.target == "pin"
            listOfNotNull(if (pin) "Pinning" else "Unpinning", app, if (pin) "to the dock" else "from the dock").joinToString(" ")
        }
        p.target == "dnd" -> when {
            t == "morning" -> "Quiet until morning"
            n != null -> "Quiet for $n minute" + if (n == 1) "" else "s"
            t == "off" -> "Turning do not disturb off"
            v == null || t == "on" -> "Turning do not disturb on"
            else -> "Changing do not disturb"
        }
        // Only turning the mic on is held: off acts at once (OsMachine.announced), so it never reaches the strip.
        p.target == "qs:mic" -> "Turning the mic on"
        p.target == "qs:brightness" -> when {
            n != null -> "Brightness to $n%"
            t == "auto" -> "Brightness to auto"
            else -> "Changing the brightness"
        }
        t == "on" || t == "off" -> "Turning ${p.label.lowercase()} $t"
        n != null && spec?.range != null -> "${p.label} to $n"
        t != null && spec != null && t in spec.words -> "${p.label} to ${display(t)}"
        else -> "Changing ${p.label.lowercase()}"
    }
}

/** A catalog token in display words: video_call is "video call". */
private fun display(token: String): String = token.replace('_', ' ')

/** How far the armed bar has run at [nowMs] towards [untilMs], over [OsMachine.ANNOUNCE_MS]: 0 at the start, 1 at the end. */
internal fun announceFraction(untilMs: Long, nowMs: Long): Float =
    (1f - (untilMs - nowMs).toFloat() / OsMachine.ANNOUNCE_MS).coerceIn(0f, 1f)

/**
 * The announce strip (D-37-f): a voice move held for a moment before it runs, where the banners show. Its words
 * ([announceLine]) on the banner's dark glass, a Cancel (the one primary) ([onCancel], OsController.cancelPending) and, along its
 * foot, a thin bar that runs to [Pending.untilMs] only while [Pending.armed]; held (Bob busy) it stands full and still.
 * Silent: no sound and no line said. The bar is read in the draw pass only, so its run never recomposes anything.
 * A screen reader hears "Opening Photos" as it arrives, then finds Cancel.
 */
@Composable
internal fun AnnounceStrip(pending: Pending, onCancel: () -> Unit, modifier: Modifier = Modifier,
    now: () -> Long = wallClock()) {
    val run = rememberAnnounceRun(pending, now)
    val bar = Tone.INFO.color()
    val track = OsColor.glass1
    Row(modifier
        .heightIn(min = STRIP_H.dp)
        .clip(OsShape.medium)
        .background(OsColor.banner)
        .drawWithContent {
            drawContent()
            val h = BAR.dp.toPx()
            val y = size.height - h
            drawRect(track, Offset(0f, y), Size(size.width, h))
            drawRect(bar, Offset(0f, y), Size(size.width * run.value, h))
        }
        .padding(start = OsSpace.s24, end = OsSpace.s8, top = OsSpace.s8, bottom = OsSpace.s8),
        horizontalArrangement = Arrangement.spacedBy(OsSpace.s16), verticalAlignment = Alignment.CenterVertically) {
        OneLine(announceLine(pending), OsType.notice, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite })
        OsButton(CANCEL, onCancel, style = OsButtonStyle.PRIMARY)
    }
}

/**
 * The strip bar's run (0..1) for [pending]: armed, it runs linearly from where [now] is to [Pending.untilMs]; held, it
 * snaps full and stands still. Read it in a draw lambda, never in composition.
 */
@Composable
internal fun rememberAnnounceRun(pending: Pending, now: () -> Long): Animatable<Float, AnimationVector1D> {
    val run = remember { Animatable(if (pending.armed) announceFraction(pending.untilMs, now()) else 1f) }
    LaunchedEffect(pending.untilMs, pending.armed) {
        if (!pending.armed) {
            run.snapTo(1f)
            return@LaunchedEffect
        }
        run.snapTo(announceFraction(pending.untilMs, now()))
        val left = (pending.untilMs - now()).coerceAtLeast(0L).toInt()
        run.animateTo(1f, tween(left, easing = LinearEasing))
    }
    return run
}

private const val STRIP_H = 80
private const val BAR = 6
