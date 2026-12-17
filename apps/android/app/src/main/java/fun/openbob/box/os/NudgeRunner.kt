package `fun`.openbob.box.os

import `fun`.openbob.box.audio.Nudge

/**
 * E-35-b: runs [OsEffect.PlayNudge] (plan section 35). OsMachine already decides whether a kind may sound (Silent, DND
 * and night let only urgent and baby through); this only decides when. A nudge never plays over Bob's own speech: it
 * waits for him to finish. Two due at once: only the stronger sounds, by [AlertKind.rank] (urgent and baby over info;
 * done and oops, not alerts, are below every alert). Only urgent and baby repeat, every [REPEAT_MS], until no alert of
 * their kind is showing. Driven by its caller's clock ([step]), so it never sleeps.
 */
class NudgeRunner(private val play: (Nudge) -> Unit) {
    private var due: AlertKind? = null
    private var ack: Nudge? = null
    private var repeating: AlertKind? = null
    private var nextAt = 0L

    /** A nudge of [kind] is due; a weaker one already waiting gives way to it, a stronger one keeps its place. */
    fun due(kind: AlertKind) {
        if (clip(kind) == null) return
        if (due.let { it == null || kind.rank > it.rank }) due = kind
    }

    /** E-35-d: [Nudge.DONE] or [Nudge.OOPS] is due: below every alert, so it sounds only when no alert does. */
    fun ack(nudge: Nudge) {
        ack = nudge
    }

    /** Plays what is due at [now] unless Bob is [speaking]; [showing] says whether an alert of a kind is still up. */
    fun step(now: Long, speaking: Boolean, showing: (AlertKind) -> Boolean) {
        repeating?.let { if (!showing(it)) repeating = null }
        if (speaking) return
        val kind = due ?: repeating?.takeIf { now >= nextAt }
        val acked = ack
        ack = null
        if (kind == null) return acked?.let(play) ?: Unit
        due = null
        play(clip(kind) ?: return)
        if (kind.urgent) {
            repeating = kind
            nextAt = now + REPEAT_MS
        }
    }

    companion object {
        /** No decision states one: often enough that a room notices a baby or an emergency, rare enough never to nag. */
        const val REPEAT_MS = 30_000L

        /** A timer has no nudge: its ring is already the sound (C-19-n). */
        private fun clip(kind: AlertKind): Nudge? = when (kind) {
            AlertKind.INFO -> Nudge.INFO
            AlertKind.URGENT -> Nudge.URGENT
            AlertKind.BABY -> Nudge.BABY
            AlertKind.TIMER -> null
        }
    }
}
