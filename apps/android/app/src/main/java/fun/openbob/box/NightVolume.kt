package `fun`.openbob.box

import android.content.SharedPreferences

/**
 * The night's volume cap kept across a restart (plan section 18): nightfall lowers the speaker and writes what it was and
 * the cap Bob set; the morning reads them back and gives the household's volume back while the speaker is still at that
 * cap ([NightCalm.givenBack]), then forgets them, so a restart overnight (an update, a crash) still gives it back. Muted
 * at nightfall, nothing is lowered and nothing is kept, so the morning gives nothing back either: the mute was theirs.
 * A driven run (portal:shots) keeps it in memory only ([memory]).
 */
class NightVolume(private val store: Store) {
    /** Where the two numbers live: the box's prefs, or memory. */
    interface Store {
        fun read(): Pair<Int, Int>?
        fun write(before: Int, capped: Int)
        fun clear()
    }

    /** Whether the cap is on now (this run): a cap told again while on is left alone. */
    private var capOn = false

    /**
     * The cap told ([cap]; null: lifted), the speaker at [volume]: the volume to set, or null. Only a cap newly turned on
     * lowers the speaker and keeps the household's volume ([nightfall]): one told again (night proper ending at a dark
     * dawn) neither lowers again nor overwrites what was kept. A lifted cap is the [morning].
     */
    fun told(cap: Int?, volume: Int, muted: Boolean): Int? {
        val was = capOn
        capOn = cap != null
        return when {
            cap == null -> morning(volume)
            was -> null
            else -> nightfall(volume, muted, cap)
        }
    }

    /** Night came with [cap]: the volume to lower the speaker to (kept with [volume] before it), or null for none. */
    fun nightfall(volume: Int, muted: Boolean, cap: Int): Int? = NightCalm.capped(volume, muted, cap)?.also { store.write(volume, it) }

    /** Morning, the speaker at [volume]: the household's volume to give back, or null; what was kept is forgotten. */
    fun morning(volume: Int): Int? {
        val kept = store.read()
        store.clear()
        return NightCalm.givenBack(volume, kept?.second, kept?.first)
    }

    companion object {
        private const val KEY_BEFORE = "night_volume_before"
        private const val KEY_CAPPED = "night_volume_capped"

        fun prefs(prefs: SharedPreferences): Store = object : Store {
            override fun read(): Pair<Int, Int>? {
                val before = prefs.getInt(KEY_BEFORE, -1)
                val capped = prefs.getInt(KEY_CAPPED, -1)
                return if (before >= 0 && capped >= 0) before to capped else null
            }
            override fun write(before: Int, capped: Int) = prefs.edit().putInt(KEY_BEFORE, before).putInt(KEY_CAPPED, capped).apply()
            override fun clear() = prefs.edit().remove(KEY_BEFORE).remove(KEY_CAPPED).apply()
        }

        fun memory(): Store = object : Store {
            private var kept: Pair<Int, Int>? = null
            override fun read() = kept
            override fun write(before: Int, capped: Int) { kept = before to capped }
            override fun clear() { kept = null }
        }
    }
}
