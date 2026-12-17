package `fun`.openbob.box.access

import java.io.File

/**
 * What the clicker may know of a window: its package and the one node with the installer's button id. Never its text,
 * its children or anything else.
 */
interface InstallerWindow {
    val packageName: CharSequence?

    /** The node with [viewId], or null when none or more than one: the clicker never picks among matches. */
    fun button(viewId: String): InstallerNode?
}

/** What the clicker may know of a node: its package, its id, whether it can be pressed and the press itself. Never text. */
interface InstallerNode {
    val packageName: CharSequence?
    val viewId: String?
    val enabled: Boolean
    val clickable: Boolean

    fun click(): Boolean
}

/**
 * Row 27.1 (owner OTA a): the one narrow way Bob may touch the system installer. Android 10 asks a person to confirm an
 * install and Bob is not device owner, so after he commits a signed update the control service opens a [WINDOW_MS]
 * window ([InstallerGate]) and the accessibility service presses exactly one button in exactly one package, then closes
 * it. Everything else is refused: another package, another window, another id, a second match, a disabled button, and
 * every moment outside the window. No text is read anywhere here.
 */
object InstallerClick {
    /** The system installers Bob may meet; no other package is ever touched. */
    val PACKAGES = setOf("com.android.packageinstaller", "com.google.android.packageinstaller")

    /** The only node the clicker may press: the system installer dialog's positive button. */
    const val BUTTON = "android:id/button1"

    /** How long after the commit the installer's dialog may be pressed; the control service opens the window. */
    const val WINDOW_MS = 20_000L

    /** Whether [pkg] is one of the system installers, exactly. */
    fun installer(pkg: CharSequence?): Boolean = pkg?.toString() in PACKAGES

    /**
     * Presses [BUTTON] once when [open] is true and [window] is a system installer's own window with exactly that button.
     * The window is asked for ONLY when open, so a closed gate retrieves no content at all; the answer says whether a
     * click happened.
     */
    fun tap(open: Boolean, window: () -> InstallerWindow?): Boolean {
        if (!open) return false
        val target = target(window()) ?: return false
        return target.click()
    }

    /** [window]'s one button, only when the window and the node are both the system installer's and exactly [BUTTON]. */
    fun target(window: InstallerWindow?): InstallerNode? {
        val w = window ?: return null
        if (!installer(w.packageName)) return null
        val node = w.button(BUTTON) ?: return null
        if (!installer(node.packageName) || node.viewId != BUTTON) return null
        if (!node.enabled || !node.clickable) return null
        return node
    }
}

/**
 * The control service's bounded permission for the clicker: a file in Bob's private storage holding the kernel boot id
 * and the uptime the window closes at. The two processes share no memory, and the accessibility service cannot ask the
 * control process anything without retrieving window content first, so these two words are the whole hand-off.
 *
 * The boot id is what makes the deadline trustworthy across a reboot: `elapsedRealtime` starts at zero every boot, so a
 * deadline written on a box that had been up for days would otherwise still look like the future for days after the
 * reboot. The same boot id is the window; a different one closes the gate. A missing or unreadable [BOOT_ID_FILE], a
 * missing, unreadable, garbage or old-format gate, an unreadable boot id and an expired deadline all mean closed: the
 * clicker then does nothing at all. Writes are atomic (a rename), so a half-written read is never a window.
 */
object InstallerGate {
    /** The file's name in Bob's files directory; private to the app, invisible to every other app. */
    const val FILE = "installer-window"

    /** The kernel's boot id: the same value all boot, a different one after a reboot, and readable by every app. */
    const val BOOT_ID_FILE = "/proc/sys/kernel/random/boot_id"

    /** What [revoke] leaves behind: never a boot id, never a deadline in the future. */
    private const val CLOSED = "closed\n0"

    /** The boot id in [file], trimmed, or null when it cannot be read or is blank. */
    fun bootId(file: File = File(BOOT_ID_FILE)): String? =
        runCatching { file.readText().trim().ifEmpty { null } }.getOrNull()

    /**
     * Opens the window for [InstallerClick.WINDOW_MS] from [nowMs] (SystemClock.elapsedRealtime, shared by both
     * processes) on [boot]'s boot. Without a readable boot id there is nothing to pin the deadline to, so the gate stays
     * closed.
     */
    fun allow(dir: File, nowMs: Long, boot: String? = bootId()) {
        if (boot == null) revoke(dir) else write(dir, "$boot\n${nowMs + InstallerClick.WINDOW_MS}")
    }

    /** Closes it at once: one click happened, the install ended, or a service (re)started. */
    fun revoke(dir: File) = write(dir, CLOSED)

    /**
     * Whether a click may happen now: the file holds [boot]'s boot id and a closure still in the future. A gate written
     * on another boot, or read without a boot id, is closed.
     */
    fun allowed(dir: File, nowMs: Long, boot: String? = bootId()): Boolean {
        if (boot == null) return false
        val text = runCatching { File(dir, FILE).readText() }.getOrNull() ?: return false
        val id = text.substringBefore('\n', "").trim()
        val until = text.substringAfter('\n', "").trim().toLongOrNull() ?: return false
        return id == boot && until > nowMs
    }

    private fun write(dir: File, contents: String) {
        runCatching {
            dir.mkdirs()
            val file = File(dir, FILE)
            val temp = File(dir, "$FILE.tmp")
            temp.writeText(contents)
            if (!temp.renameTo(file)) {
                file.writeText(contents)
                temp.delete()
            }
        }
    }
}
