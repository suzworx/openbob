package `fun`.openbob.box.access

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.annotation.VisibleForTesting

/**
 * D24's one accessibility service (decision O8/O26): Home, Back and Recents over any app, a coarse foreground/call
 * signal, and row 27.1's installer clicker.
 *
 * What it may read: the foreground app's package from a window-state event, and the audio mode (a call). Window content
 * is read ONLY for the system installer's own window, ONLY inside the 20 s the control service opens after Bob commits
 * a signed update, and ONLY to press `android:id/button1` ([InstallerClick]); it never reads an event's or a node's
 * text, never walks children, never filters keys, never injects a gesture, never acts in another app and never logs or
 * sends a package name. `res/xml/accessibility_service.xml` and `ManifestTest` pin the same allowlist.
 *
 * What it acts on: only Bob's own explicit requests. A remote Home/Back/Recents arrives through the control channel
 * (`control/ControlService.kt` -> `ControlBridge` -> `BoxController`), and the Back to Bob button calls [BobAccessibility.home].
 * Nothing else can make it perform a global action, and the installer clicker can only press the one button while the
 * control service's window is open.
 */
class BobAccessibilityService : AccessibilityService(), BobAccessibility.Actions {
    private val main = Handler(Looper.getMainLooper())
    private var frontPackage: String? = null

    /** Ties the installer clicker's bounded retries together, so stopping the service cancels them. */
    private val tapToken = Any()

    /** Calls start and end without a window event, so the audio mode is read while the service is bound. */
    private val poll = object : Runnable {
        override fun run() {
            main.postDelayed(this, POLL_MS)
            update()
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        serviceInfo = serviceInfo.apply {
            eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
            feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
        }
        frontPackage = null
        // Row 27.1, defense in depth: a gate left by an earlier binding can never outlive this connect.
        InstallerGate.revoke(filesDir)
        BobAccessibility.attach(this)
        update()
        main.removeCallbacks(poll)
        main.postDelayed(poll, POLL_MS)
        log("accessibility connected")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Only the window that came in front: no text, no content, no children.
        if (event?.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        frontPackage = event.packageName?.toString()
        // Row 27.1: the one exception to "no window content". The installer package is checked first, so another app's
        // window is never retrieved; the gate is checked next, so a commit's 20 s are the only time it can act.
        if (InstallerClick.installer(event.packageName)) tapInstaller(TAP_TRIES)
        update()
    }

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        stop()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        stop()
        super.onDestroy()
    }

    /** The one thing Bob may ask of it: a global action, never a gesture or a click on another app. */
    override fun perform(action: Int): Boolean = performGlobalAction(action)

    /**
     * Row 27.1: presses the system installer's one button, at most once per opened window. A dialog still drawing is
     * retried a few times within the 20 s; a click (or the control service's close) ends it. Nothing is retrieved while
     * the gate is closed.
     */
    private fun tapInstaller(tries: Int) {
        val open = InstallerGate.allowed(filesDir, SystemClock.elapsedRealtime())
        if (!open) return
        if (InstallerClick.tap(open) { installerWindow() }) {
            InstallerGate.revoke(filesDir)
            log("installer clicked")
            return
        }
        if (tries > 1) main.postDelayed({ tapInstaller(tries - 1) }, tapToken, TAP_RETRY_MS)
    }

    /** The active window as the clicker may see it: its package and the one button id. No text, no children, never logged. */
    private fun installerWindow(): InstallerWindow? {
        val root = rootInActiveWindow ?: return null
        return object : InstallerWindow {
            override val packageName: CharSequence? get() = root.packageName

            override fun button(viewId: String): InstallerNode? {
                // The one lookup matches the id only; nothing here reads text. The nodes are not recycled (their recycle
                // is deprecated, and they live for one press).
                val node = root.findAccessibilityNodeInfosByViewId(viewId).orEmpty().singleOrNull() ?: return null
                return object : InstallerNode {
                    override val packageName: CharSequence? get() = node.packageName
                    override val viewId: String? get() = node.viewIdResourceName
                    override val enabled: Boolean get() = node.isEnabled
                    override val clickable: Boolean get() = node.isClickable
                    override fun click(): Boolean = node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                }
            }
        }
    }

    private fun stop() {
        main.removeCallbacks(poll)
        main.removeCallbacksAndMessages(tapToken)
        val was = BobAccessibility.connected()
        BobAccessibility.detach(this)
        frontPackage = null
        if (was) log("accessibility disconnected")
    }

    private fun update() {
        BobAccessibility.front(frontPackage)
        val audio = getSystemService(AudioManager::class.java)
        val mode = runCatching { audio?.mode ?: AudioManager.MODE_NORMAL }.getOrDefault(AudioManager.MODE_NORMAL)
        val next = CoarseSignals.of(frontPackage, packageName, mode)
        if (next == BobAccessibility.signal.value) return
        BobAccessibility.update(next)
        log("accessibility signal=${next.name.lowercase()}")
    }

    private fun log(line: String) = Log.i(TAG, line)

    companion object {
        private const val TAG = "BobBox"

        /** How often the audio mode is read while the service is bound: a call needs no window event to start or end. */
        private const val POLL_MS = 1_000L

        /** Row 27.1: tries at the installer's button while its dialog draws (about a second and a half in all). */
        private const val TAP_TRIES = 4
        private const val TAP_RETRY_MS = 500L

        /**
         * D24's reversible self-enable: Bob appends his component to secure `enabled_accessibility_services` and sets
         * `accessibility_enabled` to 1, preserving every existing entry (Meta's TouchEventAccessibilityService among
         * them). It needs WRITE_SECURE_SETTINGS, which portal:provision grants; without it one line says so and nothing
         * changes. `portal:restore` removes only Bob's component.
         */
        fun enable(context: Context): Boolean {
            val resolver = context.contentResolver
            return enable(
                component = BobAccessibility.component(context.packageName),
                readServices = { Settings.Secure.getString(resolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) },
                writeServices = { Settings.Secure.putString(resolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, it) },
                readEnabled = { Settings.Secure.getInt(resolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0) },
                writeEnabled = { Settings.Secure.putInt(resolver, Settings.Secure.ACCESSIBILITY_ENABLED, it) },
            )
        }

        /**
         * The fail-closed core of [enable]: no permission (a SecurityException from any read or write) changes nothing
         * and answers false. Separated with its reads and writes injected so the JVM can prove that too.
         */
        @VisibleForTesting
        internal fun enable(
            component: String,
            readServices: () -> String?,
            writeServices: (String) -> Unit,
            readEnabled: () -> Int,
            writeEnabled: (Int) -> Unit,
        ): Boolean = try {
            val current = readServices()
            val next = AccessibilitySettings.withService(current, component)
            if (next != current) writeServices(next)
            if (readEnabled() != 1) writeEnabled(1)
            true
        } catch (error: RuntimeException) {
            // The grant is missing (an ordinary install, the local test build) or the setting refused the write:
            // never a crash on start, and the reason's class only, never a package or a value.
            Log.i(TAG, "accessibility self-enable failed reason=${error.javaClass.simpleName}")
            false
        }
    }
}
