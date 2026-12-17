package `fun`.openbob.box.ui.os

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import `fun`.openbob.box.os.InstalledApp
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.People
import `fun`.openbob.box.os.withoutUnsafe
import `fun`.openbob.box.ui.os.components.Tile
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Live
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.NightSettings
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.audio.Nudge
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import `fun`.openbob.box.ui.Icons
import `fun`.openbob.box.ui.os.components.ChipOption
import `fun`.openbob.box.ui.os.components.ChipRow
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.WHO_HINT
import `fun`.openbob.box.ui.os.components.WHO_JUST_BOB
import `fun`.openbob.box.ui.os.components.OsSlider
import `fun`.openbob.box.ui.os.components.OsToggle
import `fun`.openbob.box.ui.os.components.pressAmount
import `fun`.openbob.box.ui.os.components.pressScale
import `fun`.openbob.box.ui.os.components.pressSurface

/*
 * Bob's own apps, the ones that work on this box today (Catalog.working; decision D10). Each is the content of the one
 * app frame (AppScaffold in AppSurface): no app has a Back, a title or a way around of its own.
 */

/**
 * Settings: the controls that work on this box today, on paper as quick settings will be. The volume, do not disturb and
 * night (Auto follows the schedule or a dark room; On and Off hold until the morning or the evening) are catalog targets
 * ([onGo]), so voice and the phone reach the same ones; Night calm is the box's own switch; Portal
 * settings is the way out to the Portal's own Settings (Wi-Fi, ADB), which a Bob that is HOME must always keep: a catalog
 * target too, so the grown-up gate guards it by the same rule as Settings itself.
 */
@Composable
internal fun SettingsApp(os: OsModel, live: Live, onGo: (String, String?) -> Unit, onNightCalm: (Boolean) -> Unit) {
    if (settingsPage(os) == SOUNDS) return SoundsPage(os.touchSounds, onGo)
    if (settingsPage(os) == PEOPLE) return PeoplePage(os, onGo)
    val volume = remember { checkNotNull(Catalog.find(VOLUME)?.value?.range) }
    // On the ground itself: no panel round it, the controls' own glass is the depth.
    Column(Modifier
        .padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8)
        .width(CONTENT_W.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.space4)) {
        OsSlider(os.volume, volume, OsIcons.volume, "Volume", onChange = { onGo(VOLUME, "$it") })
        Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
            OsToggle(os.dnd, "Do not disturb", OsIcons.moon, onChange = { onGo(DND, if (it) "on" else "off") }, modifier = Modifier.weight(1f))
            OsToggle(live.nightCalm, "Night calm", Icons.bed, onChange = onNightCalm, modifier = Modifier.weight(1f))
            SettingsLink("Portal settings", Icons.settings, { onGo(Catalog.PORTAL, null) }, Modifier.weight(1f))
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
            OneLine("Night", OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
            ChipRow(NIGHT_CHOICES, nightChoice(os), { onGo(NIGHT, it) })
        }
        OneLine(nightLine(os.night), OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
            SettingsLink("Sounds", OsIcons.volume, { onGo(SETTINGS, SOUNDS) }, Modifier.weight(1f))
            // Meet Bob's replay (plan section 34): the tour changes nothing, so no grown-up sum asks for it.
            SettingsLink("Meet Bob", OsIcons.sparkles, { onGo(Catalog.MEET, null) }, Modifier.weight(1f))
            // Row 26.1: the household's names, on the box only; Settings itself is behind the grown-up sum.
            SettingsLink("People", OsIcons.userRound, { onGo(SETTINGS, PEOPLE) }, Modifier.weight(1f))
        }
    }
}

/** Settings' page on top (its Surface.App's last page), or null for Settings itself. */
internal fun settingsPage(os: OsModel): String? =
    os.stack.lastOrNull { it is Surface.App && it.app == SETTINGS }?.let { (it as Surface.App).pages.lastOrNull() }

/** Settings, Sounds' page (E-35-e). */
internal const val SOUNDS = "sounds"

/** Settings, People's page (row 26.1): the household's names, the picker's answer and Forget names. */
internal const val PEOPLE = "people"

/** People's chip ids: a saved name is trimmed, so one never starts with a space. */
internal const val PERSON_JUST_BOB_ID = " just-bob"
internal const val PERSON_ADD_ID = " add-person"
internal const val PERSON_FORGET_ID = " forget-people"
internal const val PERSON_ADD = "Add a name"
internal const val PERSON_FORGET = "Forget names"
internal const val PERSON_NAME_HINT = "Their name"
internal const val PERSON_ADD_ACTION = "Add"
internal const val PERSON_CANCEL = "Cancel"

/** Each nudge a person can hear on Sounds, with its warm name and when Bob plays it. */
internal val HEAR_ROWS = listOf(
    Triple(Nudge.DONE, "Done", "When something you asked for lands"),
    Triple(Nudge.OOPS, "Oops", "When something goes wrong"),
    Triple(Nudge.INFO, "Info", "A little news"),
    Triple(Nudge.URGENT, "Urgent", "Something needs you now"),
    Triple(Nudge.BABY, "Baby", "The baby needs you"),
)

/**
 * Settings, Sounds (E-35-e): touch sounds on or off (a gated catalog target, so the grown-up sum guards it as Settings
 * does), and each of Bob's nudges once on "Hear it", on the nudges' own path at the person's volume.
 */
@Composable
internal fun SoundsPage(touchSounds: Boolean, onGo: (String, String?) -> Unit) {
    Row(Modifier
        .padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8)
        .width(CONTENT_W.dp), horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        OsToggle(touchSounds, "Touch sounds", OsIcons.volume, onChange = { onGo(Catalog.TOUCH_SOUNDS, if (it) "on" else "off") },
            modifier = Modifier.weight(1f))
        Column(Modifier.weight(2f), verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
            for ((nudge, name, line) in HEAR_ROWS) Row(verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
                Column(Modifier.weight(1f)) {
                    OneLine(name, OsType.qsLabel)
                    OneLine(line, OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
                }
                OsButton("Hear it", { onGo(Catalog.HEAR, nudge.name.lowercase()) }, style = OsButtonStyle.QUIET)
            }
        }
    }
}

/**
 * Settings, People (row 26.1, owner O1 a): the household's names as chips (the current one chosen), Just Bob, Add a name
 * and Forget names. A pick is the picker's own answer ([OsMachine.WHO_PICK]); Add is a typed name ([OsMachine.WHO_ADD]);
 * Forget names asks the confirm card first ([OsMachine.FORGET_PEOPLE]). Everything here stays on the box, and the page is
 * inside Settings, which the grown-up sum already guards.
 */
@Composable
internal fun PeoplePage(os: OsModel, onGo: (String, String?) -> Unit) {
    var naming by remember { mutableStateOf(false) }
    Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp),
        verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
            OneLine("Who's this?", OsType.qsLabel)
            OneLine(WHO_HINT, OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        }
        if (naming) {
            PersonNameEntry(
                onAdd = { name -> naming = false; onGo(OsMachine.WHO_ADD, name) },
                onCancel = { naming = false },
            )
        } else {
            val choices = os.people.map { ChipOption(it, it.take(People.NAME_MAX)) } +
                ChipOption(PERSON_JUST_BOB_ID, WHO_JUST_BOB) + ChipOption(PERSON_ADD_ID, PERSON_ADD) +
                if (os.people.isEmpty()) emptyList() else listOf(ChipOption(PERSON_FORGET_ID, PERSON_FORGET))
            ChipRow(choices, if (os.person.isNullOrEmpty()) PERSON_JUST_BOB_ID else os.person, { id ->
                when (id) {
                    PERSON_ADD_ID -> naming = true
                    PERSON_FORGET_ID -> onGo(OsMachine.FORGET_PEOPLE, null)
                    PERSON_JUST_BOB_ID -> onGo(OsMachine.WHO_PICK, null)
                    else -> onGo(OsMachine.WHO_PICK, id)
                }
            })
            OneLine(os.person?.takeIf { it.isNotEmpty() }?.let { "Now: $it" } ?: "Now: Just Bob",
                OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        }
    }
}

/**
 * The name a person typed for the household, or null when it would be refused: the guest entry's rule (control,
 * zero-width and bidi characters dropped, trimmed, capped, and Guest mode's own "on"/"off" never a name).
 */
internal fun personNameStart(name: String): String? =
    withoutUnsafe(name).trim().take(People.NAME_MAX).takeUnless { it.isEmpty() || it.equals("on", true) || it.equals("off", true) }

/** Add a name's one field, on the system keyboard, then Add (disabled while the name would be refused) or Cancel. */
@Composable
private fun PersonNameEntry(onAdd: (String) -> Unit, onCancel: () -> Unit) {
    var name by remember { mutableStateOf("") }
    val start = personNameStart(name)
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) { focus.requestFocus(); keyboard?.show() }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        BasicTextField(name, { name = it.take(People.NAME_MAX) }, Modifier.weight(1f).heightIn(min = OsLayout.CHIP_H.dp).clip(OsShape.radiusS)
            .background(OsColor.glass1).focusRequester(focus).semantics { contentDescription = PERSON_NAME_HINT }
            .padding(horizontal = OsSpace.space3),
            textStyle = OsType.chip.copy(color = OsColor.text), singleLine = true, cursorBrush = SolidColor(OsColor.text),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { start?.let(onAdd) }),
            decorationBox = { field ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (name.isEmpty()) OneLine(PERSON_NAME_HINT, OsType.chip.copy(color = OsColor.onSheetQuiet))
                    field()
                }
            })
        OsButton(PERSON_CANCEL, onCancel, style = OsButtonStyle.INK)
        OsButton(PERSON_ADD_ACTION, { start?.let(onAdd) }, Modifier.alpha(if (start != null) 1f else PERSON_DISABLED_ALPHA), enabled = start != null)
    }
}

/** Add is faded while the typed name would be refused. */
private const val PERSON_DISABLED_ALPHA = 0.4f

/** Night's three ways (the night target's values): as the schedule or a dark room says, or held on or off for now. */
internal val NIGHT_CHOICES = listOf(ChipOption("auto", "Auto"), ChipOption("on", "On"), ChipOption("off", "Off"))

/** The chip chosen: Auto while nothing holds night on or off ([OsModel.nightForced]). */
internal fun nightChoice(os: OsModel): String = when (os.nightForced) {
    null -> "auto"
    true -> "on"
    false -> "off"
}

/** What Auto means on this box, in words: the schedule's hours (24-hour clock), or a dark room. */
internal fun nightLine(night: NightSettings): String {
    fun at(minute: Int) = "%d:%02d".format(minute / 60, minute % 60)
    return if (night.scheduleOn) "Auto: from ${at(night.fromMin)} to ${at(night.untilMin)}, or in a dark room" else "Auto: in a dark room"
}

private const val NIGHT = "night"

private const val VOLUME = "qs:volume"
private const val DND = "dnd"

/** A way out to another screen, shaped as the toggles beside it: its glyph, a chevron, its label. */
@Composable
private fun SettingsLink(label: String, icon: ImageVector, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Column(modifier
        .pressScale(press)
        .heightIn(min = LINK_H.dp)
        .pressSurface(interaction, press, OsShape.radiusM, OsColor.glass1)
        .clickable(interaction, indication = null, role = Role.Button, onClick = onClick)
        .padding(OsSpace.space3), verticalArrangement = Arrangement.SpaceBetween) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = OsColor.text, modifier = Modifier.size(28.dp))
            Spacer(Modifier.weight(1f))
            Icon(Icons.chevron, null, tint = OsColor.textMuted, modifier = Modifier.size(24.dp))
        }
        OneLine(label, OsType.qsLabel)
    }
}

/** A toggle tile's height (OsToggle), so the link sits level with the switches beside it. */
private const val LINK_H = 112

/**
 * All apps: every app a person may open here ([OsModel.apps]), as the home's own tiles in rows of [APPS_COLS]; nothing
 * nests (plan section 4). More apps than fit between the title and the dock scroll up, the last row clearing the dock by
 * [APPS_END]. A plain scrolling column, not a lazy grid: the catalog is a dozen or so apps, all on screen at once, and the
 * lazy grid composed each tile in a subcomposition of its own inside measure (row 32.2: 77 of the 99 ms that All apps'
 * first frame spent in layout and draw on the Portal).
 */
@Composable
internal fun AppsApp(os: OsModel, box: BoxModel, onGo: (String, String?) -> Unit, scroll: ScrollState = rememberScrollState()) {
    val canPin = os.allowed("pin")
    // Kept (row 32.2), All apps would reopen where it was left: shown again after hiding, it opens at the top.
    val shown = LocalKeptShown.current
    val wasHidden = remember { BooleanArray(1) }
    LaunchedEffect(shown) { if (!shown) wasHidden[0] = true else if (wasHidden[0]) scroll.scrollTo(0) }
    Column(Modifier.padding(start = OsLayout.MARGIN.dp).width(APPS_W.dp).fillMaxHeight().verticalScroll(scroll)
        .padding(top = OsSpace.s8, bottom = APPS_END), verticalArrangement = Arrangement.spacedBy(OsLayout.GRID_GAP.dp)) {
        for (row in os.apps.chunked(APPS_COLS)) Row(horizontalArrangement = Arrangement.spacedBy(OsLayout.GRID_GAP.dp)) {
            for (app in row) key(app) { AppTile(app, app in os.pins, canPin, box, onGo, Modifier.size(OsLayout.TILE_W.dp, OsLayout.TILE_H.dp), os.tasks) }
        }
        // The box's other apps (D-1.3-c): read once per showing, never on a frame and never for a guest. Off the main
        // thread (binder calls; row 32.2's first-frame budget); a render (inspection mode) reads its fake list at once.
        val read = LocalInstalledApps.current
        val household = os.guest == null
        val preview = LocalInspectionMode.current
        val loaded by produceState(emptyList<InstalledApp>(), shown, household, preview) {
            value = if (shown && household && !preview) withContext(Dispatchers.IO) { read() } else emptyList()
        }
        // Guest mode empties the section the frame it starts, not a frame later when the producer catches up (D-1.3-c2).
        val installed = if (!household) emptyList() else if (preview) remember { read() } else loaded
        if (installed.isNotEmpty()) {
            OneLine(INSTALLED_TITLE, OsType.qsLabel.copy(color = OsColor.textMuted), Modifier.padding(top = OsSpace.s8))
            for (row in installed.chunked(APPS_COLS)) Row(horizontalArrangement = Arrangement.spacedBy(OsLayout.GRID_GAP.dp)) {
                for (app in row) key(app.pkg) {
                    Tile(app.label, null, OsIcons.layoutGrid, onClick = { onGo(OsMachine.LAUNCH, app.pkg) },
                        modifier = Modifier.size(OsLayout.TILE_W.dp, OsLayout.TILE_H.dp))
                }
            }
        }
    }
}

/**
 * Where All apps reads the box's installed apps (InstalledApps.list): MainActivity provides the PackageManager's, a test
 * or a render its own; nothing by default, so a render never reads a real PackageManager.
 */
internal val LocalInstalledApps = staticCompositionLocalOf<() -> List<InstalledApp>> { { emptyList() } }

/** The Installed apps section's title. */
internal const val INSTALLED_TITLE = "Installed apps"

/** The room under All apps' last row once scrolled to the end: the grid's own gap, so it never meets the dock. */
internal val APPS_END = OsLayout.GRID_GAP.dp

/** Five tiles across, clear of Bob peeking from the corner. */
internal const val APPS_COLS = 5
private const val APPS_W = APPS_COLS * OsLayout.TILE_W + (APPS_COLS - 1) * OsLayout.GRID_GAP
