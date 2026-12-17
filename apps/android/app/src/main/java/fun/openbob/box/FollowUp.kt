package `fun`.openbob.box

import `fun`.openbob.box.wire.DeviceMode

/**
 * The follow-up window (pure): after a voice turn's reply has played out, Bob listens on without the wake word for
 * [WINDOW_MS]; speech in it opens the next turn, silence settles him at Ready. The Cardputer's policy
 * (apps/cardputer/include/follow_up.h) value for value, except the window: 8 s on the Portal (data/bob-ds-v2/SPEC.md,
 * `duration-followup`), 6 s on the Cardputer. The wire is the same: a follow-up's turn_start is every turn's, behind a
 * cancel for the reply's turn (the server may still be saving it: BoxMachine.startTurn).
 */
object FollowUp {
    const val WINDOW_MS = 8_000L
    /** The mic hears nothing for this long after the reply drained, so the window never hears Bob's last word. */
    const val GUARD_MS = 250L
    /** Audio from before the speech run that opened the turn goes with it, so its first syllable is sent too. */
    const val PREROLL_MS = 300
    /** A voiced run still short of its onset at the deadline gets this long more to become speech. */
    const val ONSET_GRACE_MS = 300L
    /** The window is closed by now at the latest, should the mic stop delivering audio (the listener decides first). */
    const val LATEST_MS = ONSET_GRACE_MS + 1_000L
    /**
     * Follow-up turns one wake word may lead to, so a TV or a radio cannot keep answering Bob forever: the wake turn and
     * two replies without it. A wake word said in the window or in a follow-up turn is a new wake and starts it over.
     */
    const val MAX_PER_WAKE = 2

    enum class Decision { NONE, SPEECH, SILENCE }

    /** Only "Always awake" listens on, and never in Do not disturb. */
    fun allowed(settings: DeviceSettings): Boolean = settings.mode == DeviceMode.WAKE && !settings.dnd

    /**
     * What the audio up to [nowMs] means for a window open until [untilMs]. Speech wins over a deadline reached on the
     * same frame: the person was already talking. A voiced run still short of its onset ([voicedRun]) keeps the window
     * up to [ONSET_GRACE_MS] past it, so the window never cuts a first word in half.
     */
    fun decide(untilMs: Long, nowMs: Long, speech: Boolean, voicedRun: Boolean): Decision = when {
        speech -> Decision.SPEECH
        nowMs < untilMs -> Decision.NONE
        voicedRun && nowMs < untilMs + ONSET_GRACE_MS -> Decision.NONE
        else -> Decision.SILENCE
    }
}
