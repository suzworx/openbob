package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.motion.Feel
import `fun`.openbob.box.ui.motion.SpringTuning

/**
 * The channels of a [RigPose] that the director's inertia keeps, by index (a jump table: nothing allocates), and each
 * one's spring ([SPRINGS]): the body's on the body spring, the head's a little looser so it arrives after the body, the
 * visor's and the eyes' quicker (the eyes lead), the button's and the arms' on the follow spring (they trail).
 */
internal object PoseChannels {
    const val COUNT = 19
    const val HEAD_DEG = 9
    const val ARM_L_DEG = 17
    private val HEAD_SPRING = SpringTuning(300f, 0.7f)
    private val VISOR_SPRING = SpringTuning(700f, 0.85f)
    private val EYE_SPRING = SpringTuning(1_200f, 0.9f)
    val SPRINGS = Array(COUNT) { i ->
        when (i) {
            in 0..8 -> Feel.BODY
            HEAD_DEG, 10 -> HEAD_SPRING
            11, 12 -> VISOR_SPRING
            13, 14 -> EYE_SPRING
            else -> Feel.FOLLOW
        }
    }

    /** Channel [i] of [p]. */
    fun get(p: RigPose, i: Int): Float = when (i) {
        0 -> p.liftY
        1 -> p.flipDeg
        2 -> p.rootY
        3 -> p.rootSx
        4 -> p.rootSy
        5 -> p.rootDeg
        6 -> p.footLY
        7 -> p.footRY
        8 -> p.bellyS
        HEAD_DEG -> p.headDeg
        10 -> p.headY
        11 -> p.visorX
        12 -> p.visorY
        13 -> p.eyeX
        14 -> p.eyeY
        15 -> p.buttonDeg
        16 -> p.buttonY
        ARM_L_DEG -> p.armLDeg
        else -> p.armRDeg
    }

    /** [v] more on channel [i] of [p]. */
    fun add(p: RigPose, i: Int, v: Float) {
        if (v == 0f) return
        when (i) {
            0 -> p.liftY += v
            1 -> p.flipDeg += v
            2 -> p.rootY += v
            3 -> p.rootSx += v
            4 -> p.rootSy += v
            5 -> p.rootDeg += v
            6 -> p.footLY += v
            7 -> p.footRY += v
            8 -> p.bellyS += v
            HEAD_DEG -> p.headDeg += v
            10 -> p.headY += v
            11 -> p.visorX += v
            12 -> p.visorY += v
            13 -> p.eyeX += v
            14 -> p.eyeY += v
            15 -> p.buttonDeg += v
            16 -> p.buttonY += v
            ARM_L_DEG -> p.armLDeg += v
            else -> p.armRDeg += v
        }
    }
}
