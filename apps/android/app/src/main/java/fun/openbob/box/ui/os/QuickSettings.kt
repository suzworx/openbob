package `fun`.openbob.box.ui.os

import `fun`.openbob.box.ui.LocalWallTime
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import `fun`.openbob.box.os.PastGuests
import `fun`.openbob.box.os.WalkUp
import `fun`.openbob.box.os.withoutUnsafe
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.Live
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.Confirm
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.TargetKind
import `fun`.openbob.box.ui.Holder
import `fun`.openbob.box.ui.Icons
import `fun`.openbob.box.ui.hm
import `fun`.openbob.box.ui.os.components.ChipOption
import `fun`.openbob.box.ui.os.components.ChipRow
import `fun`.openbob.box.ui.os.components.ConfirmCard
import `fun`.openbob.box.ui.os.components.EdgeGlow
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import `fun`.openbob.box.ui.os.components.OsSheet
import `fun`.openbob.box.ui.os.components.OsSlider
import `fun`.openbob.box.ui.os.components.OsToggle
import `fun`.openbob.box.ui.os.components.pressAmount
import `fun`.openbob.box.ui.os.components.pressTint
import `fun`.openbob.box.ui.systemBrightness
import `fun`.openbob.box.wire.Personality
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/*
 * Quick settings (plan section 5, checklist 5.1-5.7): the paper sheet from the top edge, opened by a tap on the status
 * strip or a swipe down from the top edge (D29: never from the bottom, which is Meta's on the Portal). Every row is a
 * catalog target through the one navigation model (D5), so the grown-up gate (D28) guards the same rows here as by voice.
 */

/**
 * The rows behind the grown-up gate: the mic, the camera, privacy, the mode, the Wi-Fi panel and guest mode (ShellTest pins
 * them to the catalog).
 */
internal val QS_GATED = listOf("qs:mic", "qs:camera", "privacy", "mode", "qs:wifi", Catalog.GUEST)

/** The rows open to everyone: the sheet itself, the volume, the brightness, do not disturb (and its lengths), personality, the scene, Home. */
internal val QS_OPEN = listOf("qs", "qs:close", "qs:volume", "qs:brightness", "dnd", Catalog.PERSONALITY, "scene", "home")

/**
 * The modes the sheet offers (D6), as its chips. Announce only is left out on this box: the Portal plays no spoken
 * announcements yet, so the box takes it as push to talk (BoxMachine.honouredMode) and the chip would never stay chosen.
 */
internal val QS_MODES = listOf(Mode.HANDS_FREE, Mode.PUSH_TO_TALK, Mode.MIC_OFF, Mode.SILENT)

/** How Bob talks and moves (row 16), as the personality target's chips: the wire's four, in its order. */
internal val QS_PERSONALITIES = Personality.entries.map { p -> ChipOption(p.wire, p.wire.replaceFirstChar { it.uppercase() }) }

/** The personality chip shown chosen: the one set on this box, or none until one is (the server keeps its stored one). */
internal fun qsPersonality(os: OsModel): String? = os.personality?.wire

/** Do not disturb's lengths, as the dnd target's values: 15 minutes, an hour, until the night schedule's morning. */
internal val DND_LENGTHS = listOf(ChipOption("15", "15 min"), ChipOption("60", "1 hour"), ChipOption("morning", "Until morning"))

/**
 * The chip the mode row shows chosen: Mic off whenever the mic is held off (the mode, or privacy: the strip says "Mic off"
 * then too, so the two never disagree), push to talk for Announce only (what the box really does), else the mode.
 */
internal fun qsMode(os: OsModel): Mode = when {
    !os.micOn -> Mode.MIC_OFF
    os.mode == Mode.ANNOUNCE_ONLY -> Mode.PUSH_TO_TALK
    else -> os.mode
}

/** When a running do not disturb ends, in words ("Ends 9:15"), or null when it is off or has no end of its own. */
internal fun dndEnds(os: OsModel, hm: (Long) -> String): String? =
    os.dndUntilMs.takeIf { os.dnd && it != Long.MAX_VALUE }?.let { "Ends ${hm(it)}" }

/** The Wi-Fi row's state as an unprivileged app reads it (no name: that needs the location permission). */
internal fun wifiLine(online: Boolean): String = if (online) "Connected" else "Not connected"

/**
 * The confirm card's question for a risky [target] (plan 24) with its [value] ("off" turns a protection off; guest mode's
 * other values start it), in Bob's words.
 */
internal fun confirmQuestion(target: String, value: String? = "off", guestApps: List<String> = emptyList()): String = when {
    target == "privacy" && isOff(value) -> "Turn privacy off? My mic and camera come back on."
    target == "privacy" -> "Turn privacy on? My mic and camera go off."
    target == OsMachine.FORGET_GUEST && value == null -> "Forget all guests?"
    target == OsMachine.FORGET_GUEST -> "Forget $value?"
    target == OsMachine.FORGET_PEOPLE -> "Forget every name?"
    target == Catalog.GUEST && isOff(value) -> "End guest mode?"
    target == Catalog.GUEST && guestApps.isEmpty() -> "Start guest mode? Guests get only a few apps."
    target == Catalog.GUEST -> "Start guest mode? Guests get only ${spokenList(guestApps)}."
    else -> "Are you sure?"
}

/** The apps a guest may open on this box ([OsModel.enabledApps]), by label in the catalog's order: what the start names. */
internal fun guestApps(os: OsModel): List<String> =
    Catalog.guestTargets.mapNotNull { Catalog.find(it) }.filter { it.kind == TargetKind.APP && it.id in os.enabledApps }.map { it.label }

/** "Timers", "Timers and Photos", "Timers, Photos and Music". */
private fun spokenList(words: List<String>): String =
    if (words.size <= 1) words.joinToString() else words.dropLast(1).joinToString(", ") + " and " + words.last()

/** The confirm card's yes, said as what it does. */
internal fun confirmYes(target: String, value: String? = "off"): String = when {
    target == "privacy" && isOff(value) -> "Turn off"
    target == "privacy" -> "Turn on"
    target == OsMachine.FORGET_GUEST -> "Forget"
    target == OsMachine.FORGET_PEOPLE -> "Forget"
    target == Catalog.GUEST && isOff(value) -> "End it"
    target == Catalog.GUEST -> "Start it"
    else -> "Yes"
}

/** The confirm card's no: keeping privacy on, or not turning it on now. */
internal fun confirmNo(target: String, value: String? = "off"): String = when {
    target == "privacy" && isOff(value) -> "Keep it on"
    target == "privacy" -> "Not now"
    target == OsMachine.FORGET_GUEST -> "Keep"
    target == OsMachine.FORGET_PEOPLE -> "Keep"
    else -> "No"
}

/** The card's value turns a protection off ("off"); anything else turns it on or starts it. */
private fun isOff(value: String?): Boolean = value?.trim()?.lowercase() == "off"

private fun onOff(on: Boolean): String = if (on) "on" else "off"

/**
 * Quick settings over the shell while [OsModel.quickSettings]: v2's paper sheet ([OsSheet]); its X, a tap outside it,
 * a drag up, Back and its Home close it. Everything in it is [onGo] with a catalog target.
 */
@Composable
internal fun QuickSettingsLayer(os: OsModel, live: Live, reduced: Boolean, onGo: (String, String?) -> Unit, picking: Boolean = false,
    entering: Boolean = false) {
    OsSheet(open = os.quickSettings, onDismiss = { onGo("qs:close", null) }, reduced = reduced) {
        QuickSettingsContent(os, live, onGo, picking, entering)
    }
}

/**
 * The sheet's rows: the volume and the brightness; the mic, the camera, do not disturb and privacy; the mode; do not
 * disturb's lengths with when it ends; Bob's personality; Wi-Fi and Home. Under privacy the mic's and the camera's switches show off, as the
 * strip does; a tap on one says why ("Privacy is on. Turn it off first", after the gate), never nothing.
 */
@Composable
internal fun QuickSettingsContent(os: OsModel, live: Live, onGo: (String, String?) -> Unit, picking: Boolean = false,
    entering: Boolean = false) {
    val volume = remember { checkNotNull(Catalog.find("qs:volume")?.value?.range) }
    val brightness = remember { checkNotNull(Catalog.find("qs:brightness")?.value?.range) }
    if (os.guest != null) return GuestQuickSettings(os, onGo)
    val context = LocalContext.current
    val inspecting = LocalInspectionMode.current
    // The system's own brightness while none is set here, read once (Settings.System needs no permission to read).
    val system = remember { if (inspecting) SYSTEM_SHOWN else runCatching { (systemBrightness(context) * 100).roundToInt() }.getOrDefault(SYSTEM_SHOWN) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OsSpace.s48)) {
        OsSlider(os.volume, volume, OsIcons.volume, "Volume", { onGo("qs:volume", "$it") }, Modifier.weight(1f))
        OsSlider(os.brightness ?: system, brightness, OsIcons.sun, "Brightness", { onGo("qs:brightness", "$it") }, Modifier.weight(1f))
    }
    Spacer(Modifier.height(OsSpace.s24))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        OsToggle(os.micOn, "Mic", if (os.micOn) OsIcons.mic else OsIcons.micOff, { onGo("qs:mic", onOff(it)) }, Modifier.weight(1f))
        OsToggle(os.cameraOn, "Camera", if (os.cameraOn) OsIcons.camera else OsIcons.cameraOff, { onGo("qs:camera", onOff(it)) },
            Modifier.weight(1f))
        OsToggle(os.dnd, "Do not disturb", OsIcons.moon, { onGo("dnd", onOff(it)) }, Modifier.weight(1f))
        OsToggle(os.privacy, "Privacy", OsIcons.shieldCheck, { onGo("privacy", onOff(it)) }, Modifier.weight(1f))
    }
    Spacer(Modifier.height(OsSpace.s24))
    LabelledRow("Mode") {
        ChipRow(QS_MODES.map { ChipOption(it.value, modeLabel(it)) }, qsMode(os).value, { onGo("mode", it) })
    }
    Spacer(Modifier.height(OsSpace.s16))
    LabelledRow("Quiet") {
        // A length is not a state to keep chosen: the end it sets shows beside them instead.
        ChipRow(DND_LENGTHS, null, { onGo("dnd", it) })
        dndEnds(os, ::hm)?.let { OneLine(it, OsType.qsLabel.copy(color = OsColor.onSheetQuiet)) }
    }
    Spacer(Modifier.height(OsSpace.s16))
    // Bob's personality, labelled "Bob" ("Personality" would not fit the 104 label column): Bob, Cheerful.
    LabelledRow("Bob") {
        ChipRow(QS_PERSONALITIES, qsPersonality(os), { onGo(Catalog.PERSONALITY, it) })
    }
    Spacer(Modifier.height(OsSpace.s16))
    // The scene (plan section 9.1): the catalog's five, the one on this box chosen. A plain setting, open to everyone.
    LabelledRow("Scene") {
        ChipRow(QS_SCENES, os.scene, { onGo("scene", it) })
    }
    Spacer(Modifier.height(OsSpace.s24))
    // Guest mode's picker (row 26.3) takes the bottom row's place: who is visiting, by the names the box has met, or a
    // new guest. A pick goes on as Guest mode always has: the grown-up gate, then the confirm card.
    val guarded = os.guestServer == true
    val picks = guestPicks(os)
    var choosing by remember { mutableStateOf(picking) }
    // Asked for while locked: the picker waits for the gate's sum to be answered (C-26.3-h).
    var wanting by remember { mutableStateOf(false) }
    // New guest's name entry (C-26.3-c): one field on the system keyboard, then Start, which goes on as a pick does.
    var naming by remember { mutableStateOf(entering) }
    if (naming && guarded) return LabelledRow(GUEST_PLAIN) {
        GuestNameEntry({ t, v -> naming = false; choosing = false; wanting = false; onGo(t, v) }, onBack = { naming = false; choosing = true })
    }
    if ((choosing || (wanting && os.unlocked)) && guarded) return LabelledRow("Guest") {
        // A pick starts guest mode; Forget all and a long-press on a name ask the confirm card to forget (C-26.3-g).
        ChipRow(picks, null, { id ->
            if (id == GUEST_NEW_ID) { naming = true; return@ChipRow }
            val (t, v) = guestPick(id)
            if (t == Catalog.GUEST) { choosing = false; wanting = false }
            onGo(t, v)
        }, onLongSelect = { id -> guestLongPress(id)?.let { (t, v) -> onGo(t, v) } })
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        WifiRow(live.online, { onGo("qs:wifi", null) }, Modifier.weight(1f))
        // Shown, but faded with why, where the server would not keep a guest private (a tap says it too).
        if (!guarded) OneLine(GUEST_NEEDS_SERVER, OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        OsButton(GUEST_ON, {
            when (val tap = guestTap(os)) {
                null -> choosing = true
                OsMachine.GUEST_PICK -> { wanting = true; onGo(Catalog.GUEST, tap) }
                else -> onGo(Catalog.GUEST, tap)
            }
        },
            Modifier.alpha(if (guarded) 1f else DISABLED_ALPHA), style = OsButtonStyle.INK)
        OsButton("Home", { onGo("home", null) }, style = OsButtonStyle.INK)
    }
}

/** The household's way into guest mode, and the way out of it, as quick settings' buttons say them. */
internal const val GUEST_ON = "Guest mode"
internal const val GUEST_OFF = "End guest mode"
internal const val GUEST_NEW = "New guest"
internal const val GUEST_FORGET_ALL = "Forget all guests"
internal const val GUEST_PLAIN = "Guest"
/** The New guest chip's id: like Forget all's, a saved name never starts with a space. */
internal const val GUEST_NEW_ID = " new"
/** A new guest's name at most, as the strip can show it ([PastGuests.NAME_MAX]). */
internal const val GUEST_MAX = PastGuests.NAME_MAX
internal const val GUEST_NAME_HINT = "Their name"
internal const val GUEST_START = "Start"
internal const val GUEST_CANCEL = "Cancel"
/** The Forget all chip's id: a saved name is trimmed, so it never starts with a space. */
internal const val GUEST_FORGET_ALL_ID = " forget-all"

/**
 * What Guest mode's button sends (C-26.3-h): "on" where the server does not keep a guest private (nothing to pick), null to open the picker at once when unlocked, and [OsMachine.GUEST_PICK] while locked so the
 * grown-up gate comes before the names.
 */
internal fun guestTap(os: OsModel): String? = when {
    os.guestServer != true -> "on"
    os.unlocked -> null
    else -> OsMachine.GUEST_PICK
}

/**
 * Guest mode's picker (row 26.3): the guests the box has met, most recent first, then New guest (its name entry, C-26.3-c)
 * and a plain Guest with no name, then Forget all where there is anyone to forget.
 */
internal fun guestPicks(os: OsModel): List<ChipOption> =
    os.pastGuests.map { ChipOption(it, it) } + ChipOption(GUEST_NEW_ID, GUEST_NEW) + ChipOption("on", GUEST_PLAIN) +
        if (os.pastGuests.isEmpty()) emptyList() else listOf(ChipOption(GUEST_FORGET_ALL_ID, GUEST_FORGET_ALL))

/**
 * What New guest's Start sends for the typed [name] (C-26.3-c): guest mode with the name, trimmed and capped at [GUEST_MAX];
 * null (Start stays faded) for a blank name or Guest mode's own "on" and "off" (C-26.3-h). Control, zero-width and bidi
 * characters are dropped first, by the remote notice's rule ([fun.openbob.box.os.unsafeCodePoint], C-26.3-i).
 */
internal fun guestNameStart(name: String): Pair<String, String>? =
    withoutUnsafe(name).trim().take(GUEST_MAX).takeUnless { it.isEmpty() || it.equals("on", true) || it.equals("off", true) }?.let { Catalog.GUEST to it }

/**
 * New guest's name entry (C-26.3-c): one glass field, as a chip is drawn, on the system keyboard (no keyboard of our own),
 * then Start. Start (or the keyboard's Done) sends [guestNameStart]; it stays faded and disabled while the name would be
 * refused. The field takes focus (the keyboard opens) as the entry opens, a screen reader hears it by its hint, and
 * Cancel goes back to the picker (C-26.3-i).
 */
@Composable
private fun GuestNameEntry(onStart: (String, String) -> Unit, onBack: () -> Unit) {
    var name by remember { mutableStateOf("") }
    val start = guestNameStart(name)
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) { focus.requestFocus(); keyboard?.show() }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        BasicTextField(name, { name = it.take(GUEST_MAX) }, Modifier.weight(1f).heightIn(min = OsLayout.CHIP_H.dp).clip(OsShape.radiusS)
            .background(OsColor.glass1).focusRequester(focus).semantics { contentDescription = GUEST_NAME_HINT }
            .padding(horizontal = OsSpace.space3),
            textStyle = OsType.chip.copy(color = OsColor.text), singleLine = true, cursorBrush = SolidColor(OsColor.text),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { start?.let { (t, v) -> onStart(t, v) } }),
            decorationBox = { field ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (name.isEmpty()) OneLine(GUEST_NAME_HINT, OsType.chip.copy(color = OsColor.onSheetQuiet))
                    field()
                }
            })
        OsButton(GUEST_CANCEL, onBack, style = OsButtonStyle.INK)
        OsButton(GUEST_START, { start?.let { (t, v) -> onStart(t, v) } }, Modifier.alpha(if (start != null) 1f else DISABLED_ALPHA),
            enabled = start != null)
    }
}

/** What a tap on a picker chip [id] goes to: guest mode for a name or a new guest, the forget card for Forget all. */
internal fun guestPick(id: String): Pair<String, String?> =
    if (id == GUEST_FORGET_ALL_ID) OsMachine.FORGET_GUEST to null else Catalog.GUEST to id

/** What a long-press on a picker chip [id] goes to: forgetting that name; nothing for New guest or Forget all. */
internal fun guestLongPress(id: String): Pair<String, String?>? =
    if (id == "on" || id == GUEST_NEW_ID || id == GUEST_FORGET_ALL_ID) null else OsMachine.FORGET_GUEST to id

/** Beside a faded Guest mode, or in a guest's sheet, where the server does not keep a guest's turns private. */
internal const val GUEST_NEEDS_SERVER = "Needs a newer Bob server"
internal const val GUEST_UNGUARDED = "Not private on this server"
private const val DISABLED_ALPHA = 0.4f

/**
 * Quick settings in guest mode (owner requirement 26: no settings): only the volume, the way out of guest mode (for a
 * grown-up of the household: the sum, then the confirm) and Home. The volume keeps its place, so a finger finds it where
 * it always is.
 */
@Composable
private fun GuestQuickSettings(os: OsModel, onGo: (String, String?) -> Unit) {
    val volume = remember { checkNotNull(Catalog.find("qs:volume")?.value?.range) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OsSpace.s48)) {
        OsSlider(os.volume, volume, OsIcons.volume, "Volume", { onGo("qs:volume", "$it") }, Modifier.weight(1f))
        Spacer(Modifier.weight(1f))
    }
    Spacer(Modifier.height(OsSpace.s24))
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        // Guest mode came back from a restart on a server that does not keep a guest private: the household should know.
        Box(Modifier.weight(1f)) {
            if (os.guestServer == false) OneLine(GUEST_UNGUARDED, OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        }
        OsButton(GUEST_OFF, { onGo(Catalog.GUEST, "off") }, style = OsButtonStyle.INK)
        OsButton("Home", { onGo("home", null) }, style = OsButtonStyle.INK)
    }
}

/** What the brightness slider shows when the system's own cannot be read (and in the gallery). */
private const val SYSTEM_SHOWN = 70

/** A row's quiet label in a 104 column (one short word), then its controls. */
@Composable
private fun LabelledRow(label: String, content: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        OneLine(label, OsType.qsLabel.copy(color = OsColor.onSheetQuiet), Modifier.width(LABEL_W.dp))
        content()
    }
}

private const val LABEL_W = 104

/** Wi-Fi: its glyph, its state and a chevron; one button ("Wi-Fi settings") that opens the system's Wi-Fi panel. */
@Composable
private fun WifiRow(online: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Row(modifier
        .heightIn(min = OsLayout.TARGET.dp)
        .clip(OsShape.pill)
        .pressTint(press, OsColor.pressDark)
        .clickable(interaction, indication = null, role = Role.Button, onClickLabel = "Wi-Fi settings", onClick = onClick),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        Icon(if (online) OsIcons.wifi else OsIcons.wifiOff, null, tint = OsColor.onSheet, modifier = Modifier.size(32.dp))
        OneLine("Wi-Fi", OsType.qsLabel)
        OneLine(wifiLine(online), OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        Icon(Icons.chevron, null, tint = OsColor.onSheetQuiet, modifier = Modifier.size(32.dp))
    }
}

/**
 * The confirm card over everything (plan 24): a risky move waits here for a yes ([OsModel.confirm], 10 s). A tap beside
 * the card is a no, as its No is. It fades in with the card growing from 0.94; reduced, it only fades.
 */
@Composable
internal fun ConfirmLayer(confirm: Confirm?, reduced: Boolean, onAnswer: (Boolean) -> Unit, guestApps: List<String> = emptyList()) {
    val shown = remember { Holder<Confirm>() }.keep(confirm)
    AnimatedVisibility(confirm != null, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit()), label = "confirm") {
        Box(Modifier.fillMaxSize().background(OsColor.scrim).pointerInput(Unit) { detectTapGestures { onAnswer(false) } },
            contentAlignment = Alignment.Center) {
            if (shown != null) ConfirmCard(confirmQuestion(shown.target, shown.value, guestApps), onYes = { onAnswer(true) }, onNo = { onAnswer(false) },
                modifier = Modifier
                    .animateEnterExit(enter = if (reduced) fadeIn(OsMotion.fade()) else scaleIn(OsMotion.surface(), initialScale = 0.94f),
                        exit = fadeOut(OsMotion.exit()))
                    .pointerInput(Unit) { detectTapGestures { } },
                yesLabel = confirmYes(shown.target, shown.value), noLabel = confirmNo(shown.target, shown.value))
        }
    }
}

/**
 * One slow breath of the edge's light in [tone], [at] being when (0: never): privacy coming on (red, plan 13) and the
 * wake word heard (the neutral sky, row 3.1 and plan 35: by day beside the chime, and the only answer where it is
 * silent). It glows in, holds a moment and fades (a fade alone under reduced motion); a breath older than it lasts (the
 * screen coming back) never replays.
 */
@Composable
internal fun EdgeBreath(at: Long, tone: Tone, reduced: Boolean) {
    EdgeLit(at, BREATH_MS, tone, reduced, breathing = false)
}

/**
 * The walk-up's answer (row 3.3, E-3.3-c): the edge's light in the info tone for [WalkUp.GLOW_MS], one slow breath
 * (steady under reduced motion), after [at] (0: never). It is the light only, never a sound, and Bob glances up for the
 * same walk-up (`Cue.Glow` → `BobDirector.glance`). Older than [WalkUp.GLOW_MS] it never replays.
 */
@Composable
internal fun WalkGlow(at: Long, reduced: Boolean, night: Boolean = false) {
    EdgeLit(at, WalkUp.GLOW_MS, Tone.INFO, reduced, breathing = true, night = night)
}

/**
 * The edge's light for a while: [tone] from the frame that sees a new [at] until [ms] after it (dark once it lasted, and
 * never on an old [at] the first frame it is seen), [breathing] or steady, [night] dimmed for the gentle tones.
 */
@Composable
private fun EdgeLit(at: Long, ms: Long, tone: Tone, reduced: Boolean, breathing: Boolean, night: Boolean = false) {
    // Lit from the very frame that sees a new [at] (a wake's light must not wait a frame for the effect), dark once it lasted.
    val pinned = LocalWallTime.current
    var on by remember(at) { mutableStateOf(at > 0 && at + ms > (pinned ?: System.currentTimeMillis())) }
    LaunchedEffect(at) {
        if (pinned != null) return@LaunchedEffect
        val left = at + ms - System.currentTimeMillis()
        if (at <= 0 || left <= 0) return@LaunchedEffect
        delay(left)
        on = false
    }
    EdgeGlow(if (on) tone else null, breathing = breathing, reduced = reduced, night = night)
}

/** The breath's length: in over 350 ms, held, out over 300 (EdgeGlow's own fades). */
internal const val BREATH_MS = 1_600L
