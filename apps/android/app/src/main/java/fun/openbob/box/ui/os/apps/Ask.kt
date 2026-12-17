package `fun`.openbob.box.ui.os.apps

import androidx.compose.runtime.staticCompositionLocalOf

/**
 * An app's tap that speaks for the person ([fun.openbob.box.BoxController.ask]: a typed turn), as (words, converse, game).
 * A converse one (a game) keeps listening after Bob's answer, as a spoken one would; a Games tile also names its game id.
 * MainActivity provides it once around the shell, so an app reaches Bob without a parameter threaded through every
 * layer; a preview gets the no-op.
 */
internal val LocalAsk = staticCompositionLocalOf<(String, Boolean, String?) -> Unit> { { _, _, _ -> } }

/**
 * An app that holds the box in use while it runs ([fun.openbob.box.BoxController.inUse]: a running Calm), so the night's
 * calm never dims under it nor until a while after it ends. MainActivity provides it with [LocalAsk]; a preview gets the no-op.
 */
internal val LocalInUse = staticCompositionLocalOf<(Boolean) -> Unit> { {} }
