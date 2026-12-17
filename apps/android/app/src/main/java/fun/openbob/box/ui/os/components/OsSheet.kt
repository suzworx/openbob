package `fun`.openbob.box.ui.os.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import `fun`.openbob.box.ui.PaperSheet
import `fun`.openbob.box.ui.SheetEdge
import `fun`.openbob.box.ui.SheetLook
import `fun`.openbob.box.ui.os.LocalUiSound
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsRadius
import `fun`.openbob.box.ui.os.UiSound
import `fun`.openbob.box.ui.os.solid

internal const val SHEET_CLOSE = "Close quick settings"
/** Quick settings' X: its only close button, so the shell's full target, with its own room at the sheet's foot. */
internal const val SHEET_CLOSE_TARGET = OsLayout.TARGET

/** The design system's sheet: raised glass (glass-2, opaque over the dim), radius-l, no shadow, in on the surface spring (OsMotion.surface), out on OsMotion.exit. */
internal val GlassSheet = SheetLook({ solid(OsColor.glass2) }, { OsColor.textMuted }, OsRadius.radiusL, shadow = false,
    OsMotion.surface(), OsMotion.exit())

/**
 * Quick settings: the glass sheet hanging from the top edge across the safe width, as tall as its [content], over the
 * dim (the screen at 60 %, Bob too: a system overlay, not one of Bob's own sheets). It drags, closes and hears Back and
 * Escape as v2's sheets do, mirrored: it drops in on the surface spring (about 350 ms) and leaves in 220, on a drag or fling up, a tap outside it,
 * Back, Escape or its X ("Close quick settings", a 72 dp target in its own row at the foot); under [reduced] motion it
 * fades. It plays the open and close sounds.
 */
@Composable
internal fun OsSheet(open: Boolean, onDismiss: () -> Unit, reduced: Boolean, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val sound = LocalUiSound.current
    // Only a change makes a sound: the sheet's first composition (closed, or restored open) is silent.
    val was = remember { mutableStateOf(open) }
    LaunchedEffect(open) {
        if (open != was.value) sound.play(if (open) UiSound.OPEN else UiSound.CLOSE)
        was.value = open
    }
    Box(modifier.fillMaxSize()) {
        AnimatedVisibility(open, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit())) {
            Box(Modifier.fillMaxSize().background(OsColor.scrim))
        }
        PaperSheet(open, height = null, reduced, onDismiss, close = SHEET_CLOSE, edge = SheetEdge.TOP, width = OsLayout.SHEET_W,
            closeTarget = SHEET_CLOSE_TARGET, look = GlassSheet, content = content)
    }
}
