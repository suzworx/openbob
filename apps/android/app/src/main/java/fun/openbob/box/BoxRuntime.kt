package `fun`.openbob.box

/**
 * Plan 40.2 (D-40.2-r2, r5): one Bob per process. The mic and socket stay open while the set of started hosts (HOME's
 * MainActivity, the split half's SplitActivity) is non-empty. A handover never empties the set (the next host's onStart
 * precedes the previous one's onStop), so it never stops, reopens or overlaps. Bob closes only when no host exists at all:
 * the last created host destroyed while finishing (a host stopped but alive, such as HOME behind a split, keeps him).
 * Pure: the effects are injected. On the main thread.
 */
class BoxRuntime<H : Any>(
    private val start: () -> Unit,
    private val stop: () -> Unit,
    private val showPill: (H) -> Unit,
    private val close: () -> Unit,
) {
    /** Created hosts (onCreate to onDestroy), by identity. */
    private val created = mutableListOf<H>()
    /** Started hosts, by identity, in start order. */
    private val hosts = mutableListOf<H>()

    /** The last started host (for activity-only effects); null once no host exists. */
    var current: H? = null
        private set

    /** Whether any host is started (Bob is in front, or a handover is under way). */
    val started: Boolean get() = hosts.isNotEmpty()

    /** A host's onCreate. */
    fun register(host: H) {
        if (created.none { it === host }) created += host
    }

    /** A host's onStart: the first one starts Bob; another one (or the same again) changes nothing but [current]. */
    fun attach(host: H) {
        register(host)
        if (hosts.any { it === host }) return
        hosts += host
        current = host
        if (hosts.size == 1) start()
    }

    /** A host's onStop: the last one stops Bob, and shows the pill unless [changingConfigurations] (it comes straight back). */
    fun detach(host: H, changingConfigurations: Boolean = false) {
        if (!hosts.removeAll { it === host }) return
        if (current === host) current = hosts.lastOrNull() ?: host
        if (hosts.isNotEmpty()) return
        stop()
        if (!changingConfigurations) showPill(host)
    }

    /**
     * A host's onDestroy. When it was the last host and it is [finishing] (not a configuration change, which creates the
     * next one at once), Bob closes, once, and [current] clears.
     */
    fun unregister(host: H, finishing: Boolean) {
        detach(host)
        if (!created.removeAll { it === host }) return
        if (current === host) current = hosts.lastOrNull() ?: created.lastOrNull()
        if (created.isNotEmpty() || !finishing) return
        current = null
        close()
    }
}
