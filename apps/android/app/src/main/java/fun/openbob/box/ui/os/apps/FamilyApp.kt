package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.FamilyBoard
import `fun`.openbob.box.os.Note
import `fun`.openbob.box.ui.hm
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle

/*
 * Family board (Bob OS row 39.8): short notes the household leaves each other on the box. The board shows the newest
 * notes (who for, the words, when); Read asks Bob to say one aloud ([LocalAsk], a typed turn); Remove asks the grown-up
 * sum (FamilyBoard.DELETE is gated). "Leave a note" turns the screen to one pick of who it is for and a few big preset
 * notes a child can leave with one tap ([FamilyBoard.ADD], open to everyone). The notes live on the box only.
 */

/** What a screen reader hears for a note's row: "For Dad: Dinner is ready!, left at 6:40 PM". */
internal fun noteSpoken(n: Note, hm: (Long) -> String): String = "For ${n.forWho}: ${n.text}, left at ${hm(n.id)}"

private const val NOTES_SHOWN = 3

@Composable
internal fun FamilyApp(notes: List<Note>, canRemove: Boolean, onGo: (String, String?) -> Unit) {
    var leaving by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        if (leaving) LeaveNote(onLeave = { who, text ->
            onGo(FamilyBoard.ADD, FamilyBoard.addValue(who, text))
            leaving = false
        }, onCancel = { leaving = false })
        else Board(notes, canRemove, onGo, onLeave = { leaving = true })
    }
}

/** The newest notes, each with Read (and Remove for the household), then "Leave a note"; with none, one kind line. */
@Composable
private fun Board(notes: List<Note>, canRemove: Boolean, onGo: (String, String?) -> Unit, onLeave: () -> Unit) {
    val ask = LocalAsk.current
    if (notes.isEmpty()) OneLine("No notes yet. Leave one for someone!", OsType.tileLine)
    Column(verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        for (n in notes.take(NOTES_SHOWN)) key(n.id) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
                Column(Modifier.weight(1f).clearAndSetSemantics { contentDescription = noteSpoken(n, ::hm) }) {
                    OneLine(n.text, OsType.tileTitle)
                    OneLine("For ${n.forWho} · ${hm(n.id)}", OsType.tileLine)
                }
                OsButton("Read", { ask(FamilyBoard.readAsk(n), false, null) }, style = OsButtonStyle.QUIET)
                if (canRemove) OsButton("Remove", { onGo(FamilyBoard.DELETE, n.id.toString()) }, style = OsButtonStyle.QUIET)
            }
        }
        if (notes.size > NOTES_SHOWN) OneLine("and ${notes.size - NOTES_SHOWN} more", OsType.tileLine)
    }
    OsButton("Leave a note", onLeave, big = true)
}

/** Who it is for (one pick), then the preset notes: a tap leaves that note and goes back to the board. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LeaveNote(onLeave: (String, String) -> Unit, onCancel: () -> Unit) {
    var who by rememberSaveable { mutableStateOf(FamilyBoard.WHO.first()) }
    OneLine("Who is it for?", OsType.tileLine)
    Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
        for (w in FamilyBoard.WHO) OsButton(w, { who = w }, style = if (w == who) OsButtonStyle.PRIMARY else OsButtonStyle.QUIET)
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(OsSpace.s12), verticalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
        for (p in FamilyBoard.PRESETS) OsButton(p, { onLeave(who, p) }, style = OsButtonStyle.QUIET, big = true)
    }
    OsButton("Cancel", onCancel, style = OsButtonStyle.QUIET)
}
