package `fun`.openbob.box.ui.os.components

import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.platform.LocalInspectionMode
import `fun`.openbob.box.PrivacyOverlay
import `fun`.openbob.box.ui.LocalNarrow
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Attention
import `fun`.openbob.box.ui.LOW_BATTERY
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType

/** What the box's microphone and camera are doing; [killed] is the privacy switch (both off, from quick settings or the Portal). */
internal data class PrivacyState(val micOn: Boolean, val cameraOn: Boolean, val killed: Boolean = false)

/** The Wi-Fi as the strip shows it: there, or not (signal and the network's name live in quick settings). */
internal enum class WifiState { CONNECTED, OFF }

/** The battery: shown in the strip only when it is low (the v2 attention rule's line) or charging ([shown]). */
internal data class BatteryState(val pct: Int, val charging: Boolean) {
    val shown: Boolean get() = charging || pct < LOW_BATTERY
}

/** The strip's one action, and what a screen reader calls it. */
internal const val STRIP_ACTION = "Open quick settings"
internal const val PRIVACY_ON = "Privacy on"
internal const val MIC_OFF = "Mic off"
/** The open padlock: what it says, and what a tap on it does. */
internal const val UNLOCKED = "Unlocked for grown-ups"
internal const val LOCK_ACTION = "Lock now"

/** What the privacy dot says to a screen reader: both sensors, always, or that privacy is on. */
internal fun privacyLabel(p: PrivacyState): String =
    if (p.killed) "$PRIVACY_ON: microphone and camera off"
    else "Microphone ${if (p.micOn) "on" else "off"}, camera ${if (p.cameraOn) "on" else "off"}"

/** Everything the strip shows, in its order, as a screen reader hears it after "Open quick settings". */
internal fun stripSummary(time: String, scene: String?, mode: String, privacy: PrivacyState, wifi: WifiState, dndUntil: String?,
    battery: BatteryState?, guest: String?, noisy: Boolean, notes: List<Attention> = emptyList(), unlocked: Boolean = false,
    who: String? = null): String = listOfNotNull(
    time,
    scene,
    mode,
    who?.let { "You: $it" },
    guest,
    "Noisy room".takeIf { noisy },
    battery?.takeIf { it.shown }?.let { "Battery ${it.pct} %" + if (it.charging) ", charging" else "" },
    dndUntil?.let { if (it.isBlank()) "Do not disturb" else "Do not disturb until $it" },
    notes.joinToString(", ") { it.label }.ifEmpty { null },
    UNLOCKED.takeIf { unlocked },
    if (wifi == WifiState.CONNECTED) "Wi-Fi connected" else "No Wi-Fi",
    privacyLabel(privacy),
).joinToString(", ")

/**
 * The status strip, 40 tall over every surface, on the bare ground (no shade, no line): the time in tabular figures on
 * the left, then the scene and the mode as quiet chips; on
 * the right the guest, a noisy room's ear, the battery (low or charging), do not disturb with its end, Wi-Fi and, in the
 * corner, always, the [PrivacyDot]. With [onTap] the whole strip is one target that opens quick settings; without one
 * (until quick settings exist) it is the box's status, read as one. Things that come and go stand left of the ones that
 * stay, so Wi-Fi and the privacy dot never move; when space is short the chips give way (ellipsis), never the time or
 * the dot. [dndUntil] "" is do not disturb with no end. [notes] are the exceptions with no glyph of their own here (Bob's
 * server out of reach, the sound off, an update waiting): each a glyph, and its words in the summary. With [onLock] the box is
 * unlocked for grown-ups (decision D28): a small open padlock stands among the status, a 64 dp target of its own that
 * locks at once, always at the Wi-Fi glyph's left; it is the one thing in the strip a screen reader reaches by itself. [dotOnly] (the night's calm, the selfie's camera: the screen is
 * the clock's, or the camera's) fades everything but the privacy dot, which stays where it is and is never a target.
 */
@Composable
internal fun StatusStrip(time: String, scene: String?, mode: String, privacy: PrivacyState, wifi: WifiState, dndUntil: String?,
    battery: BatteryState?, guest: String?, noisy: Boolean, onTap: (() -> Unit)?, modifier: Modifier = Modifier, dotOnly: Boolean = false,
    notes: List<Attention> = emptyList(), onLock: (() -> Unit)? = null, modeIcon: ImageVector? = null, who: String? = null) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    val summary = stripSummary(time, scene, mode, privacy, wifi, dndUntil, battery, guest, noisy, notes, unlocked = onLock != null, who = who)
    // Everything but the dot, 1 shown and 0 away: read only in the layers and the shade's draw.
    // A render (inspection mode) shows the settled strip: one frame never plays the fade.
    val rest = if (LocalInspectionMode.current) remember(dotOnly) { mutableFloatStateOf(if (dotOnly) 0f else 1f) }
        else animateFloatAsState(if (dotOnly) 0f else 1f, OsMotion.fade(), label = "strip")
    val target = onTap?.takeIf { !dotOnly }
    Box(modifier
        .fillMaxWidth()
        .height(OsLayout.STRIP_H.dp)
        .then(if (target == null) Modifier else Modifier
            .pressTint(press, OsColor.glass1)
            .clickable(interaction, indication = null, onClickLabel = STRIP_ACTION, role = Role.Button, onClick = target))) {
        // Narrow (Bob's split half, at the screen's right): the strip ends clear of the privacy pill over other apps.
        val end = if (LocalNarrow.current) PrivacyOverlay.CLEAR_END else OsLayout.MARGIN
        Row(Modifier.fillMaxSize().padding(start = OsLayout.MARGIN.dp, end = end.dp), verticalAlignment = Alignment.CenterVertically) {
            // The time, the scene and the mode: the mode is measured before the scene, so the scene's chip gives way first.
            // This row says the whole strip to a screen reader, once (as a target, the strip's button takes its words); the
            // glyphs and the dot say nothing more, and the padlock is a button of its own.
            Row(Modifier.weight(1f).graphicsLayer { alpha = rest.value }
                .clearAndSetSemantics {
                    if (target == null) contentDescription = if (dotOnly) privacyLabel(privacy) else summary
                    else {
                        contentDescription = STRIP_ACTION
                        stateDescription = summary
                    }
                }, horizontalArrangement = Arrangement.spacedBy(OsSpace.s12),
                verticalAlignment = Alignment.CenterVertically) {
                OneLine(time, OsType.stripTime, Modifier.padding(end = OsSpace.space2))
                if (scene != null) QuietChip(scene, null, Modifier.weight(1f, fill = false))
                // Narrow (a split half): the mode is its glyph alone; the summary still says it in words.
                if (LocalNarrow.current) Glyph(modeIcon ?: OsIcons.mic)
                else QuietChip(mode, null, Modifier.widthIn(max = MODE_MAX.dp))
            }
            // The status, at most RIGHT_MAX wide: the guest's chip gives way first; the glyphs, Wi-Fi and the dot never do.
            Row(Modifier.padding(start = OsSpace.s24).widthIn(max = RIGHT_MAX.dp), horizontalArrangement = Arrangement.spacedBy(OsSpace.s16),
                verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f, fill = false).graphicsLayer { alpha = rest.value }.clearAndSetSemantics {},
                    horizontalArrangement = Arrangement.spacedBy(OsSpace.s16), verticalAlignment = Alignment.CenterVertically) {
                    // Row 26.1: the household person picked on the box (never a guest: that chip is [guest]'s).
                    if (who != null) QuietChip(who, OsIcons.userRound, Modifier.weight(1f, fill = false))
                    if (guest != null) QuietChip(guest, OsIcons.userRound, Modifier.weight(1f, fill = false))
                    if (noisy) Glyph(OsIcons.ear)
                    if (battery != null && battery.shown) {
                        Status(if (battery.charging) OsIcons.batteryCharging else OsIcons.batteryLow, "${battery.pct}%")
                    }
                    if (dndUntil != null) Status(OsIcons.moon, dndUntil.ifBlank { null })
                    for (note in notes) Glyph(note.glyph, note.ink)
                }
                // The padlock stands at the Wi-Fi glyph's left, so it is always in the same place whatever else comes and goes.
                if (onLock != null && !dotOnly) Padlock(onLock)
                Box(Modifier.graphicsLayer { alpha = rest.value }.clearAndSetSemantics {}) {
                    if (wifi == WifiState.CONNECTED) Glyph(OsIcons.wifi) else Glyph(OsIcons.wifiOff, OsColor.coral)
                }
                PrivacyDot(privacy, Modifier.clearAndSetSemantics {})
            }
        }
    }
}

private const val GLYPH = 24
/** The mode's chip at most ("Announce only" fits), and the right-hand status at most (so the left keeps about 480). */
private const val MODE_MAX = 240
private const val RIGHT_MAX = 680
/** DND's end in words, at most (a time, "7:00"; longer ends in an ellipsis). */
private const val STATUS_WORDS_MAX = 160

/** A quiet chip in the strip: glass-1, quiet words; it ellipsizes before anything else gives way. */
@Composable
private fun QuietChip(text: String, icon: ImageVector?, modifier: Modifier = Modifier) {
    Row(modifier.height(CHIP_H.dp).background(OsColor.glass1, OsShape.pill).padding(horizontal = OsSpace.s12),
        horizontalArrangement = Arrangement.spacedBy(OsSpace.space1), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) Icon(icon, null, tint = OsColor.textMuted, modifier = Modifier.size(18.dp))
        OneLine(text, OsType.stripText)
    }
}

private const val CHIP_H = 28

/** A bare status glyph, 32 dp: the quiet ink, or [tint] (coral) when something is off or wrong. */
@Composable
private fun Glyph(icon: ImageVector, tint: Color = OsColor.textMuted) {
    Icon(icon, null, tint = tint, modifier = Modifier.size(GLYPH.dp))
}

/**
 * The open padlock: yellow (the one thing here that wants a tap) on a quiet disc, a 72 dp target (wider than the strip,
 * as a target may be) with the shared press. "Unlocked for grown-ups", and its action is "Lock now".
 */
@Composable
private fun Padlock(onLock: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(Modifier
        .pressScale(press)
        .requiredSize(OsLayout.TARGET.dp)
        .clickable(interaction, indication = null, onClickLabel = LOCK_ACTION, role = Role.Button, onClick = onLock)
        .semantics { contentDescription = UNLOCKED }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(PADLOCK_DISC.dp).background(OsColor.glass1, OsShape.pill).pressTint(press, OsColor.pressLight), contentAlignment = Alignment.Center) {
            Icon(OsIcons.lockOpen, null, tint = OsColor.yellow, modifier = Modifier.size(20.dp))
        }
    }
}

private const val PADLOCK_DISC = 32

/** A glyph and its few words (DND's end, the battery's percent). */
@Composable
private fun Status(icon: ImageVector, words: String?) {
    Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.space1), verticalAlignment = Alignment.CenterVertically) {
        Glyph(icon)
        if (words != null) OneLine(words, OsType.stripStatus, Modifier.widthIn(max = STATUS_WORDS_MAX.dp))
    }
}


/**
 * The privacy dot (plan 13), in the strip's corner and never hidden, night included: on a small glass pill, a grass dot
 * and mic while Bob can hear, a sky dot and camera while the camera is on, a quiet slashed glyph for each that is off
 * ("Mic off" in words, since Bob then cannot hear a thing), and a coral shield with "Privacy on" when the switch has both
 * off. State shows in colour and in shape (a dot, a slash, a shield), never colour alone.
 */
@Composable
internal fun PrivacyDot(state: PrivacyState, modifier: Modifier = Modifier) {
    Row(modifier
        .height(PILL_H.dp)
        .background(OsColor.glass1, OsShape.pill)
        .padding(horizontal = OsSpace.s12)
        .semantics(mergeDescendants = true) { contentDescription = privacyLabel(state) },
        horizontalArrangement = Arrangement.spacedBy(OsSpace.space2), verticalAlignment = Alignment.CenterVertically) {
        if (state.killed) {
            Icon(OsIcons.shieldCheck, null, tint = OsColor.coral, modifier = Modifier.size(SENSOR.dp))
            OneLine(PRIVACY_ON, OsType.caption.copy(color = OsColor.text))
            return@Row
        }
        Sensor(state.micOn, OsIcons.mic, OsIcons.micOff, OsColor.micLive)
        if (!state.micOn) OneLine(MIC_OFF, OsType.stripStatus)
        Sensor(state.cameraOn, OsIcons.camera, OsIcons.cameraOff, OsColor.cameraLive)
    }
}

private const val PILL_H = 28
private const val SENSOR = 18

/** One sensor: live, a [color] dot and its glyph; off, the grey slashed glyph. */
@Composable
private fun Sensor(on: Boolean, live: ImageVector, off: ImageVector, color: Color) {
    if (!on) {
        Icon(off, null, tint = OsColor.sensorOff, modifier = Modifier.size(SENSOR.dp))
        return
    }
    Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s4), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(DOT.dp).background(color, OsShape.pill))
        Icon(live, null, tint = color, modifier = Modifier.size(SENSOR.dp))
    }
}

private const val DOT = 8
