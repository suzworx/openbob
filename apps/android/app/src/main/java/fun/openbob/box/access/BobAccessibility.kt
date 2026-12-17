package `fun`.openbob.box.access

import android.accessibilityservice.AccessibilityService
import androidx.annotation.VisibleForTesting
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * D24's one accessibility service, as the rest of Bob sees it (decision O8/O26): the live service may perform Home, Back
 * and Recents, and the controller reads a coarse foreground/call signal. It does nothing else: no content, no text, no
 * keys, no gesture injection, no click on another app. (The service's one separate exception is row 27.1's installer
 * clicker, which never goes through this object: `InstallerClick` and its 20 s gate.)
 *
 * One instance per process: the service and Bob's screen live in the same process, so this object is the bridge. The
 * package it last saw is kept in memory only ([overAnotherApp]); the journal only ever gets the signal's name.
 */
object BobAccessibility {
    /** The service's class, in every build: only the package can differ (`fun.openbob.box.local`). */
    const val SERVICE_CLASS = "fun.openbob.box.access.BobAccessibilityService"

    /** The flattened component Android keeps in the enabled list, for [packageName]. */
    fun component(packageName: String): String = "$packageName/$SERVICE_CLASS"

    /** The global action a catalog or control target asks for, or null for everything else. */
    fun globalFor(target: String): Int? = when (target) {
        "home" -> AccessibilityService.GLOBAL_ACTION_HOME
        "back" -> AccessibilityService.GLOBAL_ACTION_BACK
        "recents" -> AccessibilityService.GLOBAL_ACTION_RECENTS
        else -> null
    }

    /** What the bound service may do: [performGlobalAction] and nothing more. */
    fun interface Actions {
        fun perform(action: Int): Boolean
    }

    private var actions: Actions? = null
    private var front: String? = null
    private val _signal = MutableStateFlow<CoarseSignal?>(null)

    /**
     * The coarse signal the service last published, or null until it has connected at least once (or after it unbinds).
     * One value per process, never a package name; a null is never forwarded by the controller.
     */
    val signal: StateFlow<CoarseSignal?> = _signal

    fun home(): Boolean = perform(AccessibilityService.GLOBAL_ACTION_HOME)

    fun perform(action: Int): Boolean = actions?.perform(action) == true

    fun connected(): Boolean = actions != null

    /** Another app than [own] is in front, as the service last saw; false while unknown. Memory only. */
    fun overAnotherApp(own: String): Boolean = front != null && front != own

    /** The service bound: it may perform the global actions and report the foreground. */
    internal fun attach(actions: Actions) {
        this.actions = actions
    }

    /** The service unbound: no action may run and nothing is in front any more. */
    internal fun detach(actions: Actions) {
        if (this.actions !== actions) return
        this.actions = null
        front = null
        _signal.value = null
    }

    /** A window state changed: [pkg] is in front (null when unknown). Kept in memory only, never logged. */
    internal fun front(pkg: String?) {
        front = pkg
    }

    /** The coarse signal, read by the controller; published only when it changes. */
    internal fun update(signal: CoarseSignal) {
        _signal.value = signal
    }

    @VisibleForTesting
    internal fun reset() {
        actions = null
        front = null
        _signal.value = null
    }
}
