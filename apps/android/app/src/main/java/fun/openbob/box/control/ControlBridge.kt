package `fun`.openbob.box.control

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import `fun`.openbob.box.wire.Messages

/**
 * The control service (process :control) hands Bob's screen (the UI process) a selfie, a screen change or a verified
 * update to offer: an ordered broadcast pinned to Bob's package, whose result says whether the screen took it. The
 * screen's receiver is registered not exported: below Android 13 androidx guards it with Bob's own signature
 * permission (`fun.openbob.box.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`), so no other app can send it a command.
 */
object ControlBridge {
    const val ACTION = "fun.openbob.box.action.CONTROL"
    private const val EXTRA_SELFIE_ID = "selfie_id"
    private const val EXTRA_SCREEN_ON = "screen_on"
    /** The version name of a verified build: Bob's screen shows "Bob update ready". */
    private const val EXTRA_UPDATE = "update"
    private const val UPDATE_MAX = 32
    /** A control go: a Catalog target and its optional value, checked again on Bob's side. */
    private const val EXTRA_GO_TARGET = "go_target"
    private const val EXTRA_GO_VALUE = "go_value"
    private const val GO_MAX = 200
    /** A remote session (row 15.4): whether it is on, and who runs it (checked again on Bob's side). */
    private const val EXTRA_REMOTE_ACTIVE = "remote_active"
    private const val EXTRA_REMOTE_BY = "remote_by"
    /** The live mirror (row 15.2): its fps on a start, or the stop flag. */
    private const val EXTRA_MIRROR_FPS = "mirror_fps"
    private const val EXTRA_MIRROR_STOP = "mirror_stop"

    /** The broadcast's result: nobody took it (Bob's screen is not up), it took it, or a selfie is already on screen. */
    const val NOBODY = 0
    const val TAKEN = 1
    const val BUSY = 2
    /** Bob's screen took a go and its rules said no (a guest's lock, an app not on this box): an error ack. */
    const val REFUSED = 3

    fun intent(
        context: Context, selfieId: String? = null, screenOn: Boolean? = null, update: String? = null, go: Pair<String, String?>? = null,
        remote: Pair<Boolean, String?>? = null, mirrorStart: Int? = null, mirrorStop: Boolean = false,
    ): Intent =
        Intent(ACTION).setPackage(context.packageName).addFlags(Intent.FLAG_RECEIVER_FOREGROUND).apply {
            if (selfieId != null) putExtra(EXTRA_SELFIE_ID, selfieId)
            if (screenOn != null) putExtra(EXTRA_SCREEN_ON, screenOn)
            if (update != null) putExtra(EXTRA_UPDATE, update.take(UPDATE_MAX))
            if (go != null) {
                putExtra(EXTRA_GO_TARGET, go.first)
                go.second?.let { putExtra(EXTRA_GO_VALUE, it) }
            }
            if (remote != null) {
                putExtra(EXTRA_REMOTE_ACTIVE, remote.first)
                remote.second?.let { putExtra(EXTRA_REMOTE_BY, it) }
            }
            if (mirrorStart != null) putExtra(EXTRA_MIRROR_FPS, mirrorStart)
            if (mirrorStop) putExtra(EXTRA_MIRROR_STOP, true)
        }

    /** Bob's screen takes commands while [context] lives; [take] answers [TAKEN] or [BUSY] on the main thread. */
    fun register(
        context: Context,
        take: (selfieId: String?, screenOn: Boolean?, update: String?, go: Pair<String, String?>?, remote: Pair<Boolean, String?>?,
            mirrorStart: Int?, mirrorStop: Boolean) -> Int,
    ): BroadcastReceiver {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action != ACTION) return
                val selfieId = intent.getStringExtra(EXTRA_SELFIE_ID)?.takeIf(Messages.SELFIE_ID::matches)
                val screenOn = if (intent.hasExtra(EXTRA_SCREEN_ON)) intent.getBooleanExtra(EXTRA_SCREEN_ON, true) else null
                val update = intent.getStringExtra(EXTRA_UPDATE)?.take(UPDATE_MAX)?.takeIf { it.isNotBlank() }
                val go = intent.getStringExtra(EXTRA_GO_TARGET)?.takeIf { it.length <= GO_MAX }
                    ?.let { it to intent.getStringExtra(EXTRA_GO_VALUE)?.takeIf { v -> v.length <= GO_MAX } }
                val remote = if (intent.hasExtra(EXTRA_REMOTE_ACTIVE)) {
                    intent.getBooleanExtra(EXTRA_REMOTE_ACTIVE, false) to intent.getStringExtra(EXTRA_REMOTE_BY)
                } else null
                val mirrorStart = if (intent.hasExtra(EXTRA_MIRROR_FPS)) intent.getIntExtra(EXTRA_MIRROR_FPS, 0) else null
                val mirrorStop = intent.getBooleanExtra(EXTRA_MIRROR_STOP, false)
                if (isOrderedBroadcast) resultCode = take(selfieId, screenOn, update, go, remote, mirrorStart, mirrorStop)
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(ACTION), ContextCompat.RECEIVER_NOT_EXPORTED)
        return receiver
    }
}
