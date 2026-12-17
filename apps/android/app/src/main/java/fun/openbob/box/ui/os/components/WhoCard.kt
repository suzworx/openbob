package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.People
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType

/** The picker card's width (dp): a few names beside Bob, clear of the home's tiles. */
internal const val WHO_W = 640

/** The picker's own words (row 26.1): title, hint and the two ways past it. */
internal const val WHO_TITLE = "Who's this?"
internal const val WHO_HINT = "Names stay on this box"
internal const val WHO_JUST_BOB = "Just Bob"
internal const val WHO_GUEST = "Guest"
internal const val WHO_CLOSE = "Close"

/**
 * The "Who's this?" card (row 26.1, owner O1 a): the household's saved names as chips, and Just Bob, Guest or Close. A
 * greeting, not a setting, so it never asks for the grown-up sum; a Guest pick goes on through Guest mode's own rules
 * (the gate and the confirm). A screen reader hears the card and its words; no name is ever sent anywhere by it.
 */
@Composable
internal fun WhoCard(names: List<String>, onPick: (String) -> Unit, onJustBob: () -> Unit, onGuest: () -> Unit, onClose: () -> Unit,
    modifier: Modifier = Modifier) {
    Column(modifier
        .widthIn(max = WHO_W.dp)
        .background(OsColor.confirm, OsShape.radiusL)
        .semantics { paneTitle = WHO_TITLE }
        .padding(OsSpace.s32), verticalArrangement = Arrangement.spacedBy(OsSpace.s24), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(WHO_TITLE, style = OsType.confirm, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        Text(WHO_HINT, style = OsType.qsLabel.copy(color = OsColor.onSheetQuiet))
        if (names.isNotEmpty()) {
            ChipRow(names.map { ChipOption(it, it.take(People.NAME_MAX)) }, null, onPick)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OsSpace.s24), verticalAlignment = Alignment.CenterVertically) {
            OsButton(WHO_JUST_BOB, onJustBob, style = OsButtonStyle.QUIET)
            Spacer(Modifier.weight(1f))
            OsButton(WHO_GUEST, onGuest, style = OsButtonStyle.INK)
            OsButton(WHO_CLOSE, onClose, style = OsButtonStyle.QUIET)
        }
    }
}
