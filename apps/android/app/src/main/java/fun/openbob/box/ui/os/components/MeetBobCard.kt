package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType

/** The tour card's width (dp): as wide as the answer cards' room, and clear of Bob on Home's left. */
private const val MEET_W = 640

/**
 * Meet Bob's card while the tour runs (plan section 34): the card showing's words in the confirm card's own writing, its
 * progress as dots (one line for a screen reader), and Skip and Next as the shell's pills, built from the same glass as
 * the confirm card so it needs no look of its own. A screen reader hears the card's words as they change.
 */
@Composable
internal fun MeetBobCard(cards: List<String>, card: Int, onNext: () -> Unit, onSkip: () -> Unit, modifier: Modifier = Modifier) {
    val words = cards.getOrElse(card) { cards.firstOrNull().orEmpty() }
    Column(modifier
        .widthIn(max = MEET_W.dp)
        .background(OsColor.confirm, OsShape.radiusL)
        .semantics { paneTitle = words }
        .padding(OsSpace.s32), verticalArrangement = Arrangement.spacedBy(OsSpace.s24), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(words, style = OsType.confirm, textAlign = TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OsSpace.s24), verticalAlignment = Alignment.CenterVertically) {
            // Where the tour is: the dots show it, and one quiet line says it, so a screen reader never counts circles.
            Row(Modifier.clearAndSetSemantics { contentDescription = "Card ${card + 1} of ${cards.size}" },
                horizontalArrangement = Arrangement.spacedBy(OsSpace.space2), verticalAlignment = Alignment.CenterVertically) {
                for (i in cards.indices) {
                    Box(Modifier.size((if (i == card) MEET_DOT_ON else MEET_DOT).dp)
                        .background(if (i == card) OsColor.text else OsColor.glass3, OsShape.pill))
                }
            }
            Spacer(Modifier.weight(1f))
            OsButton(Catalog.find(Catalog.MEET_SKIP)?.label.orEmpty(), onSkip, style = OsButtonStyle.QUIET)
            OsButton(Catalog.find(Catalog.MEET_NEXT)?.label.orEmpty(), onNext, style = OsButtonStyle.PRIMARY)
        }
    }
}

/** The tour's dots: the card showing a little larger than the rest. */
private const val MEET_DOT = 8
private const val MEET_DOT_ON = 10
