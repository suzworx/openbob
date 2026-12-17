package `fun`.openbob.box

/**
 * What Bob's body follows from frame to frame, beside [BoxModel] (the turn) and [Live] (the room and the box): one small
 * immutable snapshot that [BoxController.visuals] replaces whenever a field changes. Read it in the draw phase
 * (graphicsLayer, drawBehind) so a level change redraws Bob without recomposing the screen. Times are
 * System.currentTimeMillis(), as in [BoxModel]; 0 is "none".
 */
data class BoxVisuals(
    /**
     * The mic as Bob hears it, 0..1: each 10 ms of audio as [fun.openbob.box.audio.Loudness] (−45 dBFS and below 0,
     * −10 dBFS and above 1, soft at both ends), smoothed (attack 50 ms, release 200 ms). Live while Bob listens
     * (Listening, and the follow-up window once its guard is over, where it shows him hearing the next words); 0
     * otherwise.
     */
    val micLevel: Float = 0f,
    /**
     * Bob's voice as it is heard now, 0..1 (the same loudness over 20 ms windows, attack 30 ms, release 120 ms), about 60
     * times a second while he speaks, then 0. Taken at the speaker's audible frame (AudioTrack timestamps), not as the MP3
     * is decoded: that ran up to the track's ~0.5 s buffer ahead of his voice.
     */
    val speakLevel: Float = 0f,
    /**
     * How much of Bob's voice has been heard in the reply playing now, ms (the speaker's audible frame, so a stall adds
     * nothing): his captions follow it, since a streamed reply's words land after he began, sometimes after a gap. 0 until
     * he is heard, and from the next reply's start.
     */
    val heardMs: Long = 0,
    /**
     * While the follow-up window is open ([Screen.Reply]): when it closes if nobody speaks, [FollowUp.WINDOW_MS] after
     * its 250 ms guard; Bob listens without the wake word until then. It opens only after a voice turn's reply has played
     * out, and closes at once when speech starts a turn (Listening follows), on a tap or the wake word, or silently at
     * this time (Ready follows; up to 300 ms later when a first word is just starting). 0 when no window is open.
     */
    val followUpUntil: Long = 0,
    /**
     * When the last wake word was verified and Bob took it (a turn started): the perk, within a frame of this changing.
     * A new value is a new wake, the follow-up window's included.
     */
    val wakeAckAt: Long = 0,
    /**
     * When stage one last heard a wake word Bob could take, before its check (~130 ms on a Portal Go): the ear prick.
     * A candidate the check passes is followed by a newer [wakeAckAt]; one it rejects ("Hey Rob") gets none, so relax
     * when no ack has come ~1 s after it. Without the check (a build with no verifier) both come together.
     */
    val wakeCandidateAt: Long = 0,
    /** When the turn's final transcript arrived: Bob looks up once, within a frame of this changing. */
    val heardAt: Long = 0,
)
