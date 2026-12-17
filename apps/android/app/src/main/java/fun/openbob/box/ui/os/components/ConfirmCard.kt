package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.Portal
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType

/** The card's width (dp): wide enough for a three-line question at 44 and two big buttons. */
internal const val CONFIRM_W = 760

/**
 * The confirm for a risky action (plan 24: privacy off, unlock the door, delete, call someone), as Bob asks "Should
 * I...?": v2's raised card with the [question] in 44 px words (up to three lines) and two of v2's 84 dp pills read from
 * across the room, [noLabel] quiet on the left and [yesLabel] yellow on the right. A screen reader hears the question as it
 * arrives. Holding it, timing it out and the scrim behind it are the shell's.
 */
@Composable
internal fun ConfirmCard(question: String, onYes: () -> Unit, onNo: () -> Unit, modifier: Modifier = Modifier, yesLabel: String = "Yes",
    noLabel: String = "No") {
    Column(modifier
        .widthIn(max = CONFIRM_W.dp)
        .background(OsColor.confirm, OsShape.radiusL)
        .semantics { paneTitle = question }
        .padding(Portal.CARD_PAD.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.s32), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(question, style = OsType.confirm, textAlign = TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive })
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
            OsButton(noLabel, onNo, Modifier.weight(1f), style = OsButtonStyle.QUIET, big = true)
            OsButton(yesLabel, onYes, Modifier.weight(1f), style = OsButtonStyle.PRIMARY, big = true)
        }
    }
}
