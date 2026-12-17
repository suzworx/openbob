package `fun`.openbob.box.ui.os.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.zIndex
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.CloseButton
import `fun`.openbob.box.ui.Holder
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsRadius
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.Tone
import `fun`.openbob.box.ui.os.color
import kotlinx.coroutines.launch

internal const val DISMISS = "Dismiss"

/** "+2 more" under a banner with others waiting behind it. */
internal fun moreLabel(waiting: Int): String? = if (waiting > 0) "+$waiting more" else null

/**
 * An alert banner (plan 11): a dark card under the strip with its tone's accent bar down the left edge and its glyph
 * in the tone, a title, one line (an ellipsis past it, never a word left alone on a second line), an action (yellow, the
 * one primary) and v2's X at the 64 dp target. The baby's is its own: a
 * lavender-tinted pill-shaped card with the baby in a soft lavender circle, room for a small [live] picture, lavender
 * words and a lavender action (yellow would glare at night), soft yet never mistaken for anything else. Swipe it up
 * (past 60 px, or a fling) or tap the X to [onDismiss]; it follows the finger and springs back short of that. A screen
 * reader hears it as it arrives (assertively for urgent and baby) and finds Dismiss among its actions.
 */
@Composable
internal fun Banner(tone: Tone, icon: ImageVector, title: String, body: String?, actionLabel: String?, onAction: () -> Unit,
    onDismiss: () -> Unit, modifier: Modifier = Modifier, live: (@Composable () -> Unit)? = null) {
    val baby = tone == Tone.BABY
    val shape = if (baby) OsShape.pill else OsShape.large
    val accent = tone.color()
    val dismiss by rememberUpdatedState(onDismiss)
    val drag = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    Row(modifier
        .graphicsLayer {
            translationY = drag.value
            alpha = (1f + drag.value / FADE_PX).coerceIn(0f, 1f)
        }
        .clip(shape)
        .background(if (baby) OsColor.babyCard else OsColor.banner)
        .drawBehind { if (!baby) drawRect(accent, size = Size(ACCENT.dp.toPx(), size.height)) }
        .draggable(rememberDraggableState { dy -> scope.launch { drag.snapTo((drag.value + dy).coerceAtMost(0f)) } },
            Orientation.Vertical, onDragStopped = { velocity ->
                if (drag.value < -DISMISS_PX || velocity < -FLING) dismiss() else drag.animateTo(0f, OsMotion.banner())
            })
        .semantics { customActions = listOf(CustomAccessibilityAction(DISMISS) { dismiss(); true }) }
        .padding(start = OsSpace.s24 + (if (baby) 0 else ACCENT).dp, top = OsSpace.s24, end = OsSpace.s24, bottom = OsSpace.s24),
        horizontalArrangement = Arrangement.spacedBy(OsSpace.s16), verticalAlignment = Alignment.CenterVertically) {
        if (baby) Box(Modifier.size(BABY_CIRCLE.dp).background(OsColor.babyCircle, OsShape.pill), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = accent, modifier = Modifier.size(44.dp))
        } else Icon(icon, null, tint = accent, modifier = Modifier.size(40.dp))
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {
            liveRegion = if (baby || tone == Tone.URGENT) LiveRegionMode.Assertive else LiveRegionMode.Polite
        }, verticalArrangement = Arrangement.spacedBy(OsSpace.s4)) {
            OneLine(title, OsType.bannerTitle)
            if (body != null) OneLine(body, if (baby) OsType.bannerBody.copy(color = accent) else OsType.bannerBody)
        }
        if (live != null) Box(Modifier.size(LIVE_W.dp, LIVE_H.dp).clip(OsShape.medium)) { live() }
        if (actionLabel != null) OsButton(actionLabel, onAction, style = if (baby) OsButtonStyle.BABY else OsButtonStyle.PRIMARY)
        CloseButton(DISMISS, Modifier, tint = OsColor.textMuted, target = OsLayout.TARGET.dp) { dismiss() }
    }
}

private const val ACCENT = 10
private const val BABY_CIRCLE = 80
private const val LIVE_W = 192
private const val LIVE_H = 120
private const val DISMISS_PX = 60f
private const val FADE_PX = 160f
private const val FLING = 800f

/** One alert for a [BannerStack]: what [Banner] shows, keyed by [id] (what onAction and onDismiss get). */
internal data class BannerSpec(val id: String, val tone: Tone, val icon: ImageVector, val title: String, val body: String? = null,
    val actionLabel: String? = null, val live: (@Composable () -> Unit)? = null)

/**
 * The alerts, the first of [banners] showing (the shell ranks them: urgent and baby first, then the newest), 960 wide
 * and centred, 8 under the strip; while others wait, the next card peeks out from under it with "+N more" on it. The
 * first one slides down on the banner spring and the last one slides back up, quicker; one taking another's place
 * cross-fades where it stands. Under [reduced] motion they only fade.
 */
@Composable
internal fun BannerStack(banners: List<BannerSpec>, onAction: (String) -> Unit, onDismiss: (String) -> Unit, reduced: Boolean,
    modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().padding(top = OsLayout.BANNER_TOP.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        AnimatedContent(banners.firstOrNull(), contentKey = { it?.id }, transitionSpec = {
            val arrive = slideInVertically(OsMotion.banner(IntOffset.VisibilityThreshold)) { -it } + fadeIn(OsMotion.fade())
            val leave = slideOutVertically(OsMotion.exit()) { -it } + fadeOut(OsMotion.exit())
            when {
                reduced -> fadeIn(OsMotion.fade()) togetherWith fadeOut(OsMotion.fade())
                initialState == null -> arrive togetherWith ExitTransition.None
                targetState == null -> EnterTransition.None togetherWith leave
                else -> (fadeIn(OsMotion.fade()) + scaleIn(OsMotion.surface(), initialScale = 0.96f)) togetherWith fadeOut(OsMotion.exit())
            } using SizeTransform(clip = false)
        }, label = "banner") { spec ->
            if (spec != null) Banner(spec.tone, spec.icon, spec.title, spec.body, spec.actionLabel, onAction = { onAction(spec.id) },
                onDismiss = { onDismiss(spec.id) }, modifier = Modifier.width(OsLayout.BANNER_W.dp), live = spec.live)
        }
        val more = moreLabel(banners.size - 1)
        // Tucked under the banner as deep as its corners are round, so only its foot shows.
        AnimatedVisibility(more != null, Modifier.zIndex(-1f).offset(y = -OsRadius.large), enter = fadeIn(OsMotion.fade()),
            exit = fadeOut(OsMotion.exit())) {
            val shown = remember { Holder<String>() }.keep(more)
            Box(Modifier
                .width(OsLayout.BANNER_W.dp - OsSpace.s48 * 2)
                .background(OsColor.bannerBehind, RoundedCornerShape(bottomStart = OsRadius.large, bottomEnd = OsRadius.large))
                .padding(top = OsRadius.large + OsSpace.s8, bottom = OsSpace.s12), contentAlignment = Alignment.Center) {
                OneLine(shown.orEmpty(), OsType.stripText)
            }
        }
    }
}
