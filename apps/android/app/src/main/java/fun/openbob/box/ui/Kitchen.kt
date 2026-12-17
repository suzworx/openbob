package `fun`.openbob.box.ui

import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.ui.os.OsType

/**
 * Kitchen's own layout (plan section 9.1, E-9.1-c): the running timers read huge and the captions step up one size; every
 * other scene keeps the stage's usual sizes. The rules are pure so a JVM test can pin them without a screen.
 */

/** Whether Bob OS is in the Kitchen scene ([OsMachine.KITCHEN]); anything else, including none, is not. */
internal fun inKitchen(scene: String?): Boolean = scene == OsMachine.KITCHEN

/**
 * The bottom line's style (E-9.1-c): a soft hint — the at-rest invitation — keeps [Type.hint] at its own size (at 44 it
 * reached past Bob's column over the home's tiles); a reply in the Kitchen scene takes the bigger caption; anywhere else
 * the style it always had. The escaped defect this pins: the invitation must not grow with the replies.
 */
internal fun bottomStyle(soft: Boolean, kitchen: Boolean): TextStyle =
    if (soft) Type.hint else kitchenCaption(Type.caption, kitchen)

/**
 * A caption in the Kitchen scene: one step up from the stage's 32/40 to 44/56 (the sheet body's size), keeping the
 * caption's own colour, so a hint stays sky and his words stay paper. Another scene keeps exactly the style it had.
 */
internal fun kitchenCaption(style: TextStyle, kitchen: Boolean): TextStyle =
    if (kitchen) style.copy(fontSize = 44.sp, lineHeight = 56.sp) else style

/**
 * The countdown's type in the Kitchen scene: the largest numeric token first ([OsType.numericXl], 96), then
 * [OsType.numeric] (40) so even "1:02:03" sets on one line with nothing cut off; [fun.openbob.box.ui.os.components.fitStyle]
 * picks the first that fits. Another scene keeps the stage's usual timer size ([OsType.timerValue]).
 */
internal fun kitchenTimerSteps(): List<TextStyle> = listOf(OsType.numericXl, OsType.numeric)
