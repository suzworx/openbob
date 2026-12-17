package `fun`.openbob.box.audio

import android.media.AudioAttributes
import android.media.AudioTrack
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowAudioTrack

/**
 * Counts what a cue does with its track: [released] ticks once per `AudioTrack.release()`, which is the only way a cue
 * that could not play lets its track go. Shadowing just that call keeps the count observable without touching Chime.
 */
@Implements(AudioTrack::class)
class ObservedChimeTrack : ShadowAudioTrack() {
    @Implementation
    fun release() {
        released++
    }

    companion object {
        var released = 0
    }
}

/**
 * E-35-h: a cue must never crash Bob's UI or a test. Under Robolectric a MODE_STATIC track never takes its data (the
 * native write is a stub returning 0, so the track stays STATE_NO_STATIC_DATA), and `play()` on it throws
 * IllegalStateException — the daytime OneBobLifecycleTest failure, where an info nudge fired the moment `hushed` went
 * false at 07:00. [Chime.play] must let such a track go instead: every cue here returns normally and every track it
 * built is released, never left live.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], shadows = [ObservedChimeTrack::class])
class ChimeTest {
    @Before fun countFromZero() {
        ObservedChimeTrack.released = 0
    }

    /** The path `BoxController.nudge` takes (`Chime.play(n.pcm, USAGE_MEDIA)`): every clip, no exception, no leak. */
    @Test fun everyNudgeLetsItsTrackGo() {
        for (n in Nudge.entries) Chime.play(n.pcm, AudioAttributes.USAGE_MEDIA)
        assertEquals("every nudge's track released", Nudge.entries.size, ObservedChimeTrack.released)
    }

    /** The two instance paths the shell uses: the wake chime and quick settings' volume tick. */
    @Test fun wakeChimeAndVolumeTickLetTheirTracksGo() {
        Chime().play()
        Chime(Chime.TICK, AudioAttributes.USAGE_MEDIA).play()
        assertEquals("both tracks released", 2, ObservedChimeTrack.released)
    }
}
