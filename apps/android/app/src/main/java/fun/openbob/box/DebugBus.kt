package `fun`.openbob.box

import android.content.SharedPreferences
import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.Server

/**
 * How adb drives Bob with no server (`npm run portal:shots`, apps/android/scripts/os-shots.mjs). The debug build's
 * DebugDriver (app/src/debug: an `am broadcast` receiver guarded by android.permission.DUMP, which only adb's shell holds)
 * hands each input to the sinks registered here, on the main thread, where Bob's dispatch runs. A release build has no
 * driver, so its bus stays inert, and [linkOff] is always false there.
 */
object DebugBus {
    /** Bob's events: [BoxController] registers its dispatch while it is started. */
    @Volatile var box: ((BoxEvent) -> Unit)? = null

    /**
     * Bob OS shell commands (`go app:time:timers`, `go qs:volume 4`, `back`; also `go:home`): the shell registers
     * [OsController.command] while it follows the box, called on the main thread, and sets it back to null when it goes.
     * It answers null when it took the command, else why not. Until a shell is registered an os command is refused.
     */
    @Volatile var os: ((String) -> String?)? = null

    /**
     * Test audio played into Bob's mic stream ([Ears.heard]) in the room's place: a debug build's driver sets it on its first
     * `hear`; a release build never does.
     */
    @Volatile var mic: MicFeed? = null

    /** Bob's model as it is now: [BoxController] registers it with [box]. */
    @Volatile var model: (() -> BoxModel)? = null

    /**
     * The pairing code Bob shows, or null when he shows none: `npm run portal:local -- pair` reads it to pair the local test
     * build with the dev account through the PC's own server, with no camera on the screen. Only adb's shell can ask (the
     * driver's DUMP guard), and only of a debug build; it is never logged.
     */
    fun pairCode(m: BoxModel? = model?.invoke()): String? = (m?.screen as? Screen.Pairing)?.userCode

    /** The driver's `event` names, as os-shots scenarios write them (`{"event": "wake"}`). */
    val EVENTS: Map<String, BoxEvent> = mapOf(
        "tap" to BoxEvent.Tap,
        "wake" to BoxEvent.Wake(),
        "speech_end" to BoxEvent.SpeechEnded,
        "no_speech" to BoxEvent.NoSpeech,
        "playback_drained" to BoxEvent.PlaybackDrained,
        "brighten" to BoxEvent.Brighten,
        "socket_open" to BoxEvent.SocketOpened,
        "socket_closed" to BoxEvent.SocketClosed(),
    )

    /**
     * Hands on one input: [msg], a server message's JSON, as if the socket brought it; [event], one of [EVENTS]; or
     * [osCommand], for the shell. Null when it was taken, else why not (adb's broadcast result carries it).
     */
    fun drive(msg: String?, event: String?, osCommand: String?): String? {
        if (listOfNotNull(msg, event, osCommand).size != 1) return "give exactly one of msg, event or os"
        if (osCommand != null) {
            val shell = os ?: return "no Bob OS shell is registered"
            return shell(osCommand)
        }
        val input = if (msg != null) {
            when (val m = Messages.parse(msg)) {
                null -> return "msg is not a server message (JSON with a string type)"
                is Server.Other -> return "Bob does not act on msg type ${m.type} (or its payload is invalid)"
                else -> BoxEvent.Message(m)
            }
        } else EVENTS[event] ?: return "unknown event $event: one of ${EVENTS.keys.joinToString()}"
        val sink = box ?: return "Bob is not started"
        sink(input)
        return null
    }

    /** Bob's prefs key for the link-off knob: until when (epoch ms) the voice socket stays off. */
    const val KEY_LINK_OFF_UNTIL = "debug_link_off_until"

    /**
     * At most this long, so a run that never turned the link back on cannot keep a box offline: his next connect after it
     * (a restart, a crash, a reboot) goes online again.
     */
    const val LINK_OFF_MAX_MS = 30 * 60_000L

    /**
     * Debug builds only: the voice socket stays off at a connect before the knob's time, so only driven messages reach
     * Bob and no sample message reaches the server.
     */
    fun linkOff(prefs: SharedPreferences, now: Long = System.currentTimeMillis()): Boolean =
        BuildConfig.DEBUG && now < prefs.getLong(KEY_LINK_OFF_UNTIL, 0)

    /**
     * Bob's prefs key for the real-audio knob: until when (epoch ms) a driven run moves the real speaker ([heldWhileDriven]
     * releases [Effect.ApplyAudio]), so a scenario proves the hardware, not only Bob's model. portal:shots sets it for a
     * scenario marked `"hardware": true` and gives the household's volume and brightness back after the run, always.
     */
    const val KEY_REAL_AUDIO_UNTIL = "debug_real_audio_until"

    /** Debug builds only: the knob is set and has not run out ([LINK_OFF_MAX_MS], as the link's). */
    fun realAudio(prefs: SharedPreferences, now: Long = System.currentTimeMillis()): Boolean =
        BuildConfig.DEBUG && now < prefs.getLong(KEY_REAL_AUDIO_UNTIL, 0)

    /**
     * What [BoxController] never carries out while driven with the link off: a sample message changes Bob in memory only,
     * so it never stores or forgets his token or pairing, saves his settings or moves the system volume (a device_control),
     * unless the run asked for the real speaker ([realAudio]): then the volume moves, and the run gives it back.
     */
    fun heldWhileDriven(effect: Effect, realAudio: Boolean = false): Boolean = effect is Effect.StoreToken || effect == Effect.ForgetToken ||
        effect is Effect.StorePairing || effect is Effect.StoreSettings || (effect is Effect.ApplyAudio && !realAudio)
}
