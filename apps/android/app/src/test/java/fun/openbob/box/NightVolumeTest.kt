package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Plan section 18: the night's cap and the morning's give-back, kept across a restart (a new NightVolume on the same store). */
class NightVolumeTest {
    /** The prefs as a restart finds them: one store, a fresh NightVolume each start. */
    private val store = NightVolume.memory()

    @Test
    fun aRestartOvernightStillGivesTheHouseholdsVolumeBack() {
        assertEquals(3, NightVolume(store).nightfall(volume = 7, muted = false, cap = 3))
        // Bob restarts in the night (an update): the new one finds what was kept.
        val restarted = NightVolume(store)
        assertNull("night again after the restart: already capped, nothing new kept", restarted.nightfall(volume = 3, muted = false, cap = 3))
        assertEquals(7, restarted.morning(volume = 3))
        assertNull("given back once: forgotten", NightVolume(store).morning(volume = 3))
    }

    @Test
    fun aVolumeAPersonChangedInTheNightIsTheirs() {
        NightVolume(store).nightfall(volume = 8, muted = false, cap = 3)
        assertNull(NightVolume(store).morning(volume = 5))
        assertNull("and nothing is left for a later morning", store.read())
    }

    /** Muted at nightfall: nothing is lowered and nothing kept, so the morning gives nothing back and the mute stays theirs. */
    @Test
    fun mutedAtNightfallNothingIsLoweredOrGivenBack() {
        assertNull(NightVolume(store).nightfall(volume = 9, muted = true, cap = 3))
        assertNull(store.read())
        assertNull(NightVolume(store).morning(volume = 9))
    }

    /**
     * Review of row 39.7: night proper ending at a dark dawn tells the cap again with the calm off. A cap already on is left
     * alone: the speaker is not lowered again and the household's volume kept at nightfall is not overwritten.
     */
    @Test
    fun aCapAlreadyOnIsNeitherReappliedNorKeptAgain() {
        val night = NightVolume(store)
        assertEquals(3, night.told(cap = 3, volume = 7, muted = false))
        // A person turns Bob up in the night, then the dawn tells the same cap again.
        assertNull("already on: nothing lowered", night.told(cap = 3, volume = 5, muted = false))
        assertEquals("the household's volume kept at nightfall", 7 to 3, store.read())
        assertNull("turned up in the night: theirs", night.told(cap = null, volume = 5, muted = false))
        // The next night is a new nightfall.
        assertEquals(3, night.told(cap = 3, volume = 6, muted = false))
        assertEquals(6, night.told(cap = null, volume = 3, muted = false))
    }
}
