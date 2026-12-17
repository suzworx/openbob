package `fun`.openbob.box.ui.os

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.ui.Holder
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle

internal const val SCENE_YES = "Yes"
internal const val SCENE_NOT_NOW = "Not now"
internal const val SCENE_BACK = "Back to normal"

/**
 * Plan 9.2's two scene chips, the first row of the shell's top (above the banners): "Kitchen mode?" with Yes / Not now
 * while the kitchen signal suggests it, and "Back to normal" for a short window after an automatic switch. An alert then
 * stacks under it and neither covers the other. Both are small glass from the shell's tokens and its existing buttons.
 * The suggestion's Yes is the person's own pick (it pins); Not now quiets that scene for the evening; Back to normal holds
 * the automatic scene for an hour (the machine's rules). The last words stay through a fade, as the banners' do.
 */
@Composable
internal fun SceneChips(suggest: String?, auto: String?, onAnswer: (Boolean) -> Unit, onGo: (String, String?) -> Unit,
    modifier: Modifier = Modifier) {
    // The suggestion's words and its space stay while it fades out; the held value clears once the exit has really
    // finished, so the Back chip below does not jump up at the start of the fade (and takes the top slot after it).
    val shown = remember { MutableTransitionState(suggest != null) }
    shown.targetState = suggest != null
    val lastSuggest = remember { Holder<String>() }.keep(suggest, gone = !shown.currentState && !shown.targetState)
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(OsSpace.s8)) {
        AnimatedVisibility(visibleState = shown, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit())) {
            val scene = lastSuggest ?: return@AnimatedVisibility
            Row(Modifier.padding(top = OsLayout.BANNER_TOP.dp).clip(OsShape.pill).background(OsColor.glass1)
                .padding(start = OsSpace.s24, end = OsSpace.s4, top = OsSpace.s4, bottom = OsSpace.s4),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s8)) {
                OneLine(sceneSuggestLine(scene), OsType.qsLabel)
                OsButton(SCENE_NOT_NOW, { onAnswer(false) }, style = OsButtonStyle.QUIET)
                OsButton(SCENE_YES, { onAnswer(true) }, style = OsButtonStyle.PRIMARY)
            }
        }
        AnimatedVisibility(auto != null, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit())) {
            OsButton(SCENE_BACK, { onGo("scene", Catalog.NORMAL) },
                Modifier.padding(top = if (lastSuggest == null) OsLayout.BANNER_TOP.dp else 0.dp), style = OsButtonStyle.INK)
        }
    }
}
