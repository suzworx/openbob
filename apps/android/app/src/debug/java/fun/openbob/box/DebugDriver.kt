package `fun`.openbob.box

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import `fun`.openbob.box.os.OsSplit
import `fun`.openbob.box.ui.DebugClock
import `fun`.openbob.box.wire.Olx2
import java.io.File

/**
 * Drives Bob from adb with no server, in debug builds only (the receiver needs android.permission.DUMP, which only adb's
 * shell holds), for `npm run portal:shots` (apps/android/scripts/os-shots.mjs):
 * `adb shell am broadcast -a fun.openbob.box.DEBUG_DRIVE -n fun.openbob.box/.DebugDriver --es event wake`
 *
 * - `--es msg '<json>'`: a server message, as if the socket brought it (`{"type":"welcome","payload":{...}}`).
 * - `--es event <name>`: one of [DebugBus.EVENTS] (tap, wake, speech_end, no_speech, playback_drained, brighten,
 *   socket_open, socket_closed).
 * - `--es os <command>`: a Bob OS shell command (`go:home`), for the sink the shell registers ([DebugBus.os]).
 * - `--ez pair_code true`: answers the pairing code Bob shows as the result's data, or [REFUSED] when he shows none
 *   (`npm run portal:local -- pair`); never logged.
 * - `--ez link_off true|false`: from Bob's next connect (restart him), keep his voice socket off for up to
 *   [DebugBus.LINK_OFF_MAX_MS], so only driven messages reach him; false lets him connect again (and ends real_audio).
 * - `--es hear <path>`: plays a 16 kHz mono PCM16 WAV into Bob's mic stream in the room's place ([TestAudio]), for
 *   `converse.mjs --inject`; mic off drops it, as it drops the room.
 * - `--ez real_audio true|false`: from Bob's next connect, a driven run moves the real speaker ([DebugBus.realAudio]);
 *   portal:shots gives the household's volume back afterwards.
 * - `--es clock <command>`: pins the live UI's clock for the mock-vs-real drift check ([DebugClock]): `pin <epochMillis>`
 *   (the clock, the strip and a timer's digits read that time), `unpin`, `freeze` (Bob's idle animation held at phase 0,
 *   like the flash gate's REST mode; send it after driving the state) and `unfreeze`.
 * - `--es split <package>|end`: Bob's own half in split-screen primary (left) and that app in secondary ([OsSplit]), or `end`
 *   to finish Bob's half (plan 40.2; the mock check drives it until D-40.2-g picks a trigger).
 *
 * onReceive runs on the main thread, where Bob's dispatch runs. `am broadcast` waits for the result and prints it:
 * [TAKEN], or [REFUSED] with the reason as its data; 0 means no driver answered (not a debug build).
 */
class DebugDriver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.hasExtra(EXTRA_PAIR_CODE)) {
            val code = DebugBus.pairCode()
            if (isOrderedBroadcast) setResult(if (code != null) TAKEN else REFUSED, code ?: "Bob shows no pairing code", null)
            return
        }
        val refused = if (intent.hasExtra(EXTRA_SPLIT)) {
            split(context, intent.getStringExtra(EXTRA_SPLIT).orEmpty())
        } else if (intent.hasExtra(EXTRA_CLOCK)) {
            DebugClock.command(intent.getStringExtra(EXTRA_CLOCK).orEmpty()).also {
                if (it == null) Log.i(TAG, "debug clock ${intent.getStringExtra(EXTRA_CLOCK)}")
            }
        } else if (intent.hasExtra(EXTRA_HEAR)) {
            hear(context, intent.getStringExtra(EXTRA_HEAR).orEmpty())
        } else if (intent.hasExtra(EXTRA_REAL_AUDIO)) {
            val on = intent.getBooleanExtra(EXTRA_REAL_AUDIO, false)
            val prefs = context.getSharedPreferences(BoxController.PREFS, Context.MODE_PRIVATE).edit()
            if (on) prefs.putLong(DebugBus.KEY_REAL_AUDIO_UNTIL, System.currentTimeMillis() + DebugBus.LINK_OFF_MAX_MS)
            else prefs.remove(DebugBus.KEY_REAL_AUDIO_UNTIL)
            prefs.commit()
            Log.i(TAG, "debug real_audio=$on (from the next connect)")
            null
        } else if (intent.hasExtra(EXTRA_LINK_OFF)) {
            val off = intent.getBooleanExtra(EXTRA_LINK_OFF, false)
            val prefs = context.getSharedPreferences(BoxController.PREFS, Context.MODE_PRIVATE).edit()
            // The link back on ends a run, and with it the real speaker a hardware run asked for.
            if (off) prefs.putLong(DebugBus.KEY_LINK_OFF_UNTIL, System.currentTimeMillis() + DebugBus.LINK_OFF_MAX_MS)
            else prefs.remove(DebugBus.KEY_LINK_OFF_UNTIL).remove(DebugBus.KEY_REAL_AUDIO_UNTIL)
            // Written before the broadcast returns: the restart that follows reads it.
            prefs.commit()
            Log.i(TAG, "debug link_off=$off (from the next connect)")
            null
        } else {
            DebugBus.drive(intent.getStringExtra("msg"), intent.getStringExtra("event"), intent.getStringExtra("os"))
        }
        if (refused != null) Log.w(TAG, "debug drive refused: $refused")
        if (isOrderedBroadcast) setResult(if (refused == null) TAKEN else REFUSED, refused ?: "ok", null)
    }

    /**
     * Plan 40.2 (until D-40.2-g picks the trigger): `split <package>` puts Bob's [SplitActivity] in primary (left) and
     * that app in secondary ([OsSplit]); `split end` finishes Bob's half (back to full screen).
     */
    private fun split(context: Context, arg: String): String? {
        if (arg == "end") return if (SplitActivity.end()) null.also { Log.i(TAG, "debug split end") } else "no split is up"
        val other = context.packageManager.getLaunchIntentForPackage(arg) ?: return "no launch intent for that package"
        return runCatching { OsSplit.start(context, other) }.fold({ Log.i(TAG, "debug split start"); null }, { "split failed (${it.javaClass.simpleName})" })
    }

    /**
     * Plays a 16 kHz mono PCM16 WAV into Bob's mic stream in the room's place ([TestAudio]); a path not starting with `/` is
     * in Bob's files dir. Null when it was queued; it is heard only while the mic is open, like the room.
     */
    private fun hear(context: Context, path: String): String? {
        val file = if (path.startsWith("/")) File(path) else File(context.filesDir, path)
        val bytes = try { file.readBytes() } catch (e: Exception) { return "cannot read the clip (${e.javaClass.simpleName})" }
        val pcm = TestAudio.pcm(bytes) ?: return "the clip is not a 16 kHz mono PCM16 WAV"
        DebugBus.mic = TestAudio.box
        TestAudio.box.play(pcm)
        Log.i(TAG, "debug hear queued ms=${pcm.size * 1000L / Olx2.SAMPLE_RATE_HZ}")
        return null
    }

    companion object {
        private const val TAG = "BobBox"
        const val EXTRA_HEAR = "hear"
        const val EXTRA_CLOCK = "clock"
        const val EXTRA_SPLIT = "split"
        const val EXTRA_LINK_OFF = "link_off"
        const val EXTRA_REAL_AUDIO = "real_audio"
        const val EXTRA_PAIR_CODE = "pair_code"
        const val TAKEN = 1
        const val REFUSED = 2
    }
}
