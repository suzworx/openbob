package `fun`.openbob.box.ui.os.apps

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Arms
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.OsApps
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.components.OsButton

/**
 * Calm (row 39.9): a one-minute breathing exercise. Bob's body grows on the in-breath and settles on the out-breath (4 s
 * each, [Calm]) inside a soft circle that breathes with him, "Breathe in" / "Breathe out" beside him, and a happy Bob at
 * the end with "Again". One frame clock feeds only the draw passes (Bob and the circle); the words recompose only when the
 * breath turns. Under reduced motion Bob stays still and only the circle's light rises and falls.
 */
@Composable
internal fun CalmApp(reduced: Boolean, fromMs: Long = 0) {
    var run by remember { mutableIntStateOf(0) }
    val ms = remember(run) { mutableLongStateOf(if (run == 0) fromMs else 0L) }
    val preview = LocalInspectionMode.current
    // A running breath holds the box in use: no night calm under it, nor until a while after it ends or is left.
    val inUse = LocalInUse.current
    DisposableEffect(Unit) { onDispose { inUse(false) } }
    LaunchedEffect(run) {
        if (preview) return@LaunchedEffect
        inUse(true)
        val start = withFrameMillis { it }
        while (ms.longValue < Calm.TOTAL_MS) withFrameMillis { ms.longValue = it - start }
        inUse(false)
    }
    val phase by remember(run) { derivedStateOf { Calm.at(ms.longValue).phase } }
    Row(Modifier.padding(start = OsLayout.MARGIN.dp).width(CONTENT_W.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OsSpace.s48)) {
        Box(Modifier.size(OsApps.calmBob + OsSpace.s48 * 2), contentAlignment = Alignment.Center) {
            Spacer(Modifier.fillMaxSize().drawBehind {
                val fill = Calm.at(ms.longValue).fill
                val r = size.minDimension / 2
                if (reduced) drawCircle(OsApps.calmCircle, r, alpha = CIRCLE_LOW + (1f - CIRCLE_LOW) * fill)
                else drawCircle(OsApps.calmCircle, r * (CIRCLE_SMALL + (1f - CIRCLE_SMALL) * fill))
            })
            AppBob(OsApps.calmBob, moving = false) {
                val b = Calm.at(ms.longValue)
                if (b.phase == BreathPhase.DONE) {
                    armR = Arms.WAVE.right
                    happy()
                    heart = 0.35f
                } else {
                    val s = Calm.scale(b.fill, reduced)
                    rootSx = s
                    rootSy = s
                }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(OsSpace.s32)) {
            AnimatedContent(phase, transitionSpec = { fadeIn(OsMotion.fade()) togetherWith fadeOut(OsMotion.fade()) }, label = "calm-words") { p ->
                Text(Calm.words(p), style = OsApps.calmWords, maxLines = 1,
                    modifier = Modifier.lineBox(OsApps.calmWords.lineHeight).semantics { liveRegion = LiveRegionMode.Polite })
            }
            if (phase == BreathPhase.DONE) OsButton("Again", { run++ }, big = true)
        }
    }
}

/** The circle at an empty breath, as a share of its full size; under reduced motion, its light at an empty breath. */
private const val CIRCLE_SMALL = 0.72f
private const val CIRCLE_LOW = 0.35f
