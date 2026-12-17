package `fun`.openbob.box.ui.os

import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import `fun`.openbob.box.R
import `fun`.openbob.box.ui.Nunito

/*
 * The design system's two families, chosen here and nowhere else: Sora for words, Geist Mono for numbers that change
 * (the clock, timers, the gate's sum, a slider's value), both SIL OFL (apps/android/licenses), variable fonts set to each
 * weight the scale uses. THE SWITCH: null on the line below falls back to the bundled Nunito for words and the system
 * monospace for numbers (tabular either way).
 */
private val OWN_FONTS: Pair<Int, Int>? = R.font.sora to R.font.geist_mono

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun family(res: Int, vararg weights: Int): FontFamily = FontFamily(weights.map { w ->
    Font(res, FontWeight(w), variationSettings = FontVariation.Settings(FontVariation.weight(w)))
})

/** Words: Sora, light weights large and semibold small; Nunito with the switch off. */
internal val SansFamily: FontFamily = OWN_FONTS?.let { family(it.first, 200, 300, 400, 500, 600, 700, 800) } ?: Nunito

/** Numbers that change: Geist Mono; the system monospace with the switch off. */
internal val MonoFamily: FontFamily = OWN_FONTS?.let { family(it.second, 300, 400, 500) } ?: FontFamily.Monospace

/** Whether the design's own fonts are in (the gallery notes it on the type sheet). */
internal val ownFonts: Boolean get() = OWN_FONTS != null

/** The bundled fallback's resource. */
internal val FALLBACK_FONT = R.font.nunito
