package `fun`.openbob.box.control

/** What the control channel's `status` says about the box (the contract's payload, flat). [volume] is Bob's 0..10. */
data class BoxStatus(
    val appVersion: String,
    val versionCode: Int,
    val bobInFront: Boolean,
    /** The display is interactive and Bob is not blanked. */
    val screenOn: Boolean,
    val volume: Int,
    val batteryPercent: Int?,
    val charging: Boolean?,
    val mic: Boolean,
    val camera: Boolean,
    /** Null when the box is not on Wi-Fi. */
    val rssiDbm: Int?,
    val wifiLevel: Int?,
)

/**
 * When a status goes up: first on every socket, then whenever a field changed (read every [CHECK_MS]), and at least
 * every [HEARTBEAT_MS]. Pure; [sent] records only a status that actually went out.
 */
class StatusGate {
    private var last: BoxStatus? = null
    private var sentAtMs = 0L

    fun due(s: BoxStatus, nowMs: Long): Boolean = s != last || nowMs - sentAtMs >= HEARTBEAT_MS

    fun sent(s: BoxStatus, nowMs: Long) {
        last = s
        sentAtMs = nowMs
    }

    /** A new socket: its first status goes up at once. */
    fun reset() {
        last = null
    }

    companion object {
        const val CHECK_MS = 5_000L
        const val HEARTBEAT_MS = 30_000L
    }
}
