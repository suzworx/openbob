package `fun`.openbob.box.ui.os

import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.ui.os.components.ChipOption

/**
 * A scene as a person reads it (plan section 9): the catalog's own five, in its order, in words short enough for a chip and
 * for the strip. The ids stay the machine's ("conversation", "video_call"); this is only how they are said.
 */
internal fun sceneLabel(scene: String?): String = when (scene) {
    "conversation" -> "Talk"
    "game" -> "Game"
    "video_call" -> "Call"
    "selfie" -> "Selfie"
    "kitchen" -> "Kitchen"
    else -> Catalog.find("scene")?.label ?: "Scene"
}

/** Quick settings' scene chips (plan 9.1): every scene, the one on this box chosen. */
internal val QS_SCENES: List<ChipOption> = Catalog.SCENES.map { ChipOption(it, sceneLabel(it)) }

/** The suggestion chip's words for [scene]: "Kitchen mode?", "Call mode?" (plan 9.2). */
internal fun sceneSuggestLine(scene: String): String = "${sceneLabel(scene)} mode?"
