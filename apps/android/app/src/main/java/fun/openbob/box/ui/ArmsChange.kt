package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.BobDirector.Companion.ARMS_BACK_MS
import `fun`.openbob.box.ui.BobDirector.Companion.NEVER
import `fun`.openbob.box.ui.BobDirector.Companion.SETTLED
import `fun`.openbob.box.ui.BobDirector.Companion.SHOT_MS
import `fun`.openbob.box.ui.BobDirector.Companion.TUCK_DEG
import `fun`.openbob.box.ui.BobDirector.Companion.TUCK_MS
import kotlin.math.max

/**
 * The arms' change: Bob wears one pair of arm cuts at a time ([Arms]), and a new pair comes in through a quick tuck (the
 * cut on show folds in toward the body, the new one springs out; the right side 60 ms after the left), so a pose never
 * cuts. The director says which pair he wants and since when ([since]); this keeps where the change stands, and [keep]
 * and [restore] put it back after an interruption's two compositions (only shown frames move it on).
 */
internal class ArmsChange {
    /** The pair the change goes to, and when it began. */
    var to = Arms.REST
        private set
    var at = NEVER
        private set
    /** Each side's cut on show when the current change began, and how far it was folded in then. */
    private var fromL = Part.ARM_L_DOWN
    private var fromR = Part.ARM_R_DOWN
    private var foldL = 0f
    private var foldR = 0f
    /** When the change before it began (its dip runs its course). */
    private var was = NEVER
    /** Since when he has wanted the pair he wants: the director sets it with the pair. */
    var since = NEVER
    /**
     * The change as it stood before an interruption's two compositions: they look at the moment of the event, and only
     * shown frames move the change on (an event a frame ahead of the clock must not run it ahead).
     */
    private var keptTo = Arms.REST
    private var keptFromL = Part.ARM_L_DOWN
    private var keptFromR = Part.ARM_R_DOWN
    private var keptFoldL = 0f
    private var keptFoldR = 0f
    private var keptAt = NEVER
    private var keptWas = NEVER
    private var keptSince = NEVER

    /** Wearing [pair], as long settled (no change under way). */
    fun reset(pair: Arms) {
        to = pair
        fromL = pair.left
        fromR = pair.right
        foldL = 0f
        foldR = 0f
        at = NEVER
        was = NEVER
    }

    fun keep() {
        keptTo = to
        keptFromL = fromL
        keptFromR = fromR
        keptFoldL = foldL
        keptFoldR = foldR
        keptAt = at
        keptWas = was
        keptSince = since
    }

    fun restore() {
        to = keptTo
        fromL = keptFromL
        fromR = keptFromR
        foldL = keptFoldL
        foldR = keptFoldR
        at = keptAt
        was = keptWas
        since = keptSince
    }

    /** The arms at [t] into [p], wanting [w] (since [since]); [reduced]: a new pair is on at once, no tuck. */
    fun show(t: Long, w: Arms, reduced: Boolean, p: RigPose) {
        if (w != to) {
            // A change starts from what is on show, even in the middle of the last one: each side's cut and its fold now.
            val u = t - at
            val shownL = cutAt(u, fromL, to.left)
            val shownR = cutAt(u - 60, fromR, to.right)
            foldL = foldAt(u, fromL, foldL, to.left)
            foldR = foldAt(u - 60, fromR, foldR, to.right)
            fromL = shownL
            fromR = shownR
            to = w
            was = at
            at = if (reduced) NEVER else since
        }
        // The left arm leads, the right follows 60 ms later.
        val u = t - at
        p.armL = cutAt(u, fromL, to.left)
        p.armR = cutAt(u - 60, fromR, to.right)
        p.armLDeg += foldAt(u, fromL, foldL, to.left)
        p.armRDeg += foldAt(u - 60, fromR, foldR, to.right)
        // The body dips as the arms change, so the swap reads as one small bob (the last change's dip runs its course).
        p.rootSy *= 1f - 0.03f * max(bump((t - at).toFloat(), 0f, 220f), bump((t - was).toFloat(), 0f, 220f))
    }

    /** One side's cut on show [u] ms into its change from [from] to [into]: the old one until it is folded in. */
    private fun cutAt(u: Long, from: Part, into: Part): Part = if (at != NEVER && u < TUCK_MS && from != into) from else into

    /**
     * One side's tuck [u] ms into its change (degrees): the cut on show folds in toward the body from [fold], where it
     * was, and the new one springs out from folded; a side that keeps its cut springs back out from [fold].
     */
    private fun foldAt(u: Long, from: Part, fold: Float, into: Part): Float = when {
        at == NEVER || u > 700 -> 0f
        u < 0 -> fold
        from == into -> fold * (1f - spring(u / 1_000f, 0.4f, 300f))
        u < TUCK_MS -> lerp(fold, TUCK_DEG * from.tuck, easeIn(u / TUCK_MS.toFloat()))
        else -> TUCK_DEG * into.tuck * (1f - spring((u - TUCK_MS) / 1_000f, 0.4f, 300f))
    }
}

internal fun BobDirector.armsFor(act: Act, age: Long): Arms = when (act) {
    Act.LISTENING -> Arms.EAR
    Act.THINKING -> if (age >= 1_000 || prevAct == Act.THINKING) Arms.CHIN else armsFor(prevAct, SETTLED)
    Act.OFFLINE -> Arms.CHIN
    else -> Arms.REST
}

/**
 * The pair Bob wants at [t], and since when ([ArmsChange.since]): a gesture's arms first, then a feeling's, then the
 * state's.
 */
internal fun BobDirector.want(t: Long): Arms {
    val felt = expressing?.takeIf { expressEnd == NEVER || t < expressEnd }
    if (!reduced) {
        // The selfie's arms go up with the shot and stay up through the landing (only if the shot came).
        val shot = selfieAt + SHOT_MS
        val flew = selfieAt != NEVER && (selfieEnd == NEVER || selfieEnd >= shot)
        if (flew && t >= shot && (selfieEnd == NEVER || t < selfieEnd + ARMS_BACK_MS)) {
            arms.since = shot
            return Arms.UP
        }
        val c = t - cheerAt
        val up0 = if (flipping) 160L else 120L
        val up1 = if (flipping) 800L else 600L
        if (c >= up0 && c < up1) {
            arms.since = cheerAt + up0
            return Arms.UP
        }
        if (c >= up1 && c < up1 + 600) {
            arms.since = cheerAt + up1
            return felt ?: armsFor(act, t - actAt)
        }
        if (flew && selfieEnd != NEVER && within(t - selfieEnd - ARMS_BACK_MS, 599)) {
            arms.since = selfieEnd + ARMS_BACK_MS
            return felt ?: armsFor(act, t - actAt)
        }
        // RingDance's wave, at Ready: beats 2 to 5 of every ten wear the WAVE cut.
        if (act == Act.READY && ringAt != NEVER && t >= ringAt) {
            val ten = tenAt(t)
            val from = waveFrom(ten)
            val to = waveTo(ten)
            if (t >= from && t < to) {
                arms.since = max(from, actAt)
                return Arms.WAVE
            }
            if (from < to && t >= to && t < to + 600) {
                arms.since = max(to, actAt)
                return felt ?: armsFor(act, t - actAt)
            }
        }
    }
    // Silent's shh holds the thoughtful pair while the hand is up, and hands back to the rest when it is down.
    if (prop == Prop.SHH || shh > 0f) {
        arms.since = shhAt
        return Arms.CHIN
    }
    if (within(t - shhAt, 599)) {
        arms.since = shhAt
        return felt ?: armsFor(act, t - actAt)
    }
    if (felt != null) {
        arms.since = expressAt
        return felt
    }
    if (expressing != null && within(t - expressEnd, 599)) {
        arms.since = expressEnd
        return armsFor(act, t - actAt)
    }
    val age = t - actAt
    arms.since = if (act == Act.THINKING && age >= 1_000 && prevAct != Act.THINKING) actAt + 1_000 else actAt
    return armsFor(act, age)
}
