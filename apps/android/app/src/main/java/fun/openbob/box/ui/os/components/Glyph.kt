package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Dp
import java.util.IdentityHashMap

/**
 * A line glyph [size] square in [tint], drawn by one painter per glyph and size kept for the box's life (row 32.2). An
 * Icon's own painter lives as long as its screen, so every surface composed anew (each switch) built its paths again and
 * painted them in software into a fresh bitmap on its first frame, about 1 ms a glyph on the Portal; a kept painter
 * paints once and is only tinted after. [description] is what a screen reader hears, null for a glyph beside its words.
 */
@Composable
internal fun Glyph(icon: ImageVector, tint: Color, size: Dp, modifier: Modifier = Modifier, description: String? = null) {
    Icon(keptPainter(icon, size), description, modifier.size(size), tint)
}

/**
 * The painters kept, by size and then by the glyph itself (each is one object for the app's life): touched only from
 * composition, on the main thread. A painter caches its bitmap at one size, hence one per size.
 */
private val kept = HashMap<Dp, IdentityHashMap<ImageVector, Painter>>()

/** [icon]'s kept painter at [size], made by the first composition that needs it; renders always make their own. */
@Composable
private fun keptPainter(icon: ImageVector, size: Dp): Painter {
    if (LocalInspectionMode.current) return rememberVectorPainter(icon)
    val bySize = kept.getOrPut(size) { IdentityHashMap() }
    return bySize[icon] ?: rememberVectorPainter(icon).also { bySize[icon] = it }
}
