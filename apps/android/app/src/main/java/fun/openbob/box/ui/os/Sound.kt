package `fun`.openbob.box.ui.os

import android.content.Context
import android.media.AudioAttributes
import android.media.SoundPool
import androidx.compose.runtime.staticCompositionLocalOf
import `fun`.openbob.box.R

/*
 * The interface's sound family (sound.md): seven soft synthesized sounds, generated into res/raw by
 * apps/android/scripts/bob-sounds.mjs (never edited by hand). The rules are a pure function ([SoundPolicy]); the player
 * is a thin SoundPool round it. Timer rings, alarms and alerts are separate sounds with their own rules.
 */

/** One sound of the family and its file in res/raw. */
internal enum class UiSound(val file: String) {
    TAP("bob_tap"), OPEN("bob_open"), CLOSE("bob_close"), CONFIRM("bob_confirm"), DENY("bob_deny"), WAKE("bob_wake"), DONE("bob_done"),
}

/** What the box is doing that the rules read: Silent, do not disturb, night, and the tap sound's setting (on by default). */
internal data class SoundRules(val silent: Boolean = false, val dnd: Boolean = false, val night: Boolean = false, val tapOn: Boolean = true)

/** A sound to play now: its [gain] (1, or half at night) and whether it cuts the one still sounding ([replaces]). */
internal data class Play(val sound: UiSound, val gain: Float, val replaces: Boolean)

/** The last sound played and when (ms on any one clock). */
internal data class Played(val sound: UiSound, val atMs: Long)

internal object SoundPolicy {
    /** At most one interface sound in this window: a newer one replaces the older; the same one again is dropped. */
    const val WINDOW_MS = 80L
    const val NIGHT_GAIN = 0.5f
    private val NIGHT_SOUNDS = setOf(UiSound.WAKE, UiSound.CONFIRM, UiSound.DENY)

    /** Whether [sound] plays at [nowMs] under [rules] after [last], and how; null when it does not. */
    fun decide(sound: UiSound, rules: SoundRules, nowMs: Long, last: Played?): Play? {
        if (rules.silent) return null
        if (rules.dnd && sound != UiSound.WAKE) return null
        if (rules.night && sound !in NIGHT_SOUNDS) return null
        if (sound == UiSound.TAP && !rules.tapOn) return null
        val recent = last != null && nowMs - last.atMs in 0 until WINDOW_MS
        if (recent && last?.sound == sound) return null
        return Play(sound, if (rules.night) NIGHT_GAIN else 1f, replaces = recent)
    }
}

/** Where a component asks for a sound; the shell provides the player, renders and tests get nothing. */
internal fun interface SoundPort {
    fun play(sound: UiSound)
}

internal val NoSound = SoundPort { }
internal val LocalUiSound = staticCompositionLocalOf { NoSound }

/** The player: the seven sounds in a one-stream SoundPool, played as [SoundPolicy] says under the current [rules]. */
internal class UiSoundPlayer(context: Context, private val clock: () -> Long = System::currentTimeMillis) : SoundPort {
    @Volatile var rules = SoundRules()
    private val pool = SoundPool.Builder().setMaxStreams(1).setAudioAttributes(AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()).build()
    private val ids = UiSound.entries.associateWith { pool.load(context, rawId(it), 1) }
    private var last: Played? = null
    private var stream = 0

    override fun play(sound: UiSound) {
        val now = clock()
        val p = SoundPolicy.decide(sound, rules, now, last) ?: return
        if (p.replaces && stream != 0) pool.stop(stream)
        stream = pool.play(ids.getValue(sound), p.gain, p.gain, 1, 0, 1f)
        last = Played(sound, now)
    }

    fun release() = pool.release()

    private fun rawId(s: UiSound): Int = when (s) {
        UiSound.TAP -> R.raw.bob_tap
        UiSound.OPEN -> R.raw.bob_open
        UiSound.CLOSE -> R.raw.bob_close
        UiSound.CONFIRM -> R.raw.bob_confirm
        UiSound.DENY -> R.raw.bob_deny
        UiSound.WAKE -> R.raw.bob_wake
        UiSound.DONE -> R.raw.bob_done
    }
}
