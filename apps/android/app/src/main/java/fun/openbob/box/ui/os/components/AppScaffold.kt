package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType

internal const val BACK = "Back"

/** The title row's height (dp): the 72 dp Back button with 12 above and below. */
internal const val TITLE_ROW_H = 96

/**
 * An app's frame under the status strip (D5): a big Back chevron and the app's title in one row, [actions] at its end,
 * then [content] filling the rest. The dock is not part of it (the shell adds it); neither is the ground. Back always
 * goes one step up (detail, list, home); the chevron is its visible twin of the left-edge swipe.
 */
@Composable
internal fun AppScaffold(title: String, onBack: () -> Unit, modifier: Modifier = Modifier, actions: @Composable RowScope.() -> Unit = {},
    header: Boolean = true, content: @Composable () -> Unit) {
    Column(modifier.fillMaxSize()) {
        // An immersive page (D-40.4-e2) goes without the title row; the content keeps its place and its state.
        if (header) Row(Modifier.fillMaxWidth().height(TITLE_ROW_H.dp).padding(horizontal = OsLayout.MARGIN.dp),
            horizontalArrangement = Arrangement.spacedBy(OsSpace.space4), verticalAlignment = Alignment.CenterVertically) {
            BackButton(onBack)
            Text(title, style = OsType.appTitle, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).lineBox(OsType.appTitle.lineHeight).semantics { heading() })
            Row(horizontalArrangement = Arrangement.spacedBy(OsSpace.s16), verticalAlignment = Alignment.CenterVertically, content = actions)
        }
        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
    }
}

/** Back: a 72 dp round glass button round a 28 dp chevron, with the shared press. */
@Composable
private fun BackButton(onBack: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(Modifier
        .pressScale(press)
        .size(BACK_SIZE.dp)
        .pressSurface(interaction, press, OsShape.pill, OsColor.glass1)
        .clickable(interaction, indication = null, role = Role.Button, onClickLabel = BACK, onClick = onBack),
        contentAlignment = Alignment.Center) {
        Glyph(OsIcons.chevronLeft, OsColor.text, 28.dp, description = BACK)
    }
}

private const val BACK_SIZE = 72
