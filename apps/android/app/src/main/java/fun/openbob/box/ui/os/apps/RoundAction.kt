package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import `fun`.openbob.box.ui.os.components.pressAmount
import `fun`.openbob.box.ui.os.components.pressScale
import `fun`.openbob.box.ui.os.components.pressTint

/**
 * A round glyph button for the apps (the shutter, the Gallery's actions), in a button style's colours: it gives under the
 * finger as every control does and acts on release. [size] at least the shell's touch target.
 */
@Composable
internal fun RoundAction(icon: ImageVector, label: String, onClick: () -> Unit, modifier: Modifier = Modifier,
    style: OsButtonStyle = OsButtonStyle.QUIET, size: Int = OsLayout.DOCK_BUTTON) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(modifier
        .pressScale(press)
        .size(size.coerceAtLeast(OsLayout.TARGET).dp)
        .clip(OsShape.pill)
        .background(style.fill)
        .pressTint(press, OsColor.pressDark)
        .clickable(interaction, indication = null, role = Role.Button, onClickLabel = label, onClick = onClick),
        contentAlignment = Alignment.Center) {
        Icon(icon, label, tint = style.words, modifier = Modifier.size(OsLayout.ICON_BIG.dp))
    }
}
