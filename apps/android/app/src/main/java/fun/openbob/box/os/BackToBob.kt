package `fun`.openbob.box.os

/**
 * Row 40.1 (D-40.1-a, D41): when the floating "Back to Bob" button shows over another app. "On top" means Bob stopped
 * after a [OsEffect.Launch] (plan 40.1): Android 10 tells a HOME app nothing about the foreground app without the
 * accessibility service (O26), so the rule never asks which app is in front. It hides while a call is up (no tap target
 * over Answer, like [fun.openbob.box.Reclaim]) and in guest mode (D31: guests get no household apps). Privacy and the
 * grown-up gate are not inputs: the button still shows with privacy on and with the box locked (always a way back).
 *
 * Contract for the caller: [launched] is the package of Bob's last launch, kept in memory only (gone after a reboot, so
 * no button is left behind), and it MUST be cleared when Bob resumes. That clearing is what hides the button after the
 * other app crashes, after Home, and after Bob is stopped for any other reason (a Meta panel, the screensaver).
 */
object BackToBob {
    fun shows(launched: String?, bobStopped: Boolean, inCall: Boolean, guest: Boolean): Boolean =
        launched != null && bobStopped && !inCall && !guest

    /**
     * Plan 40.1: guest mode turning on ([guestStarted]) while an app Bob launched is in front brings Bob to the front, so
     * a guest never stays in a household app (D31). A guard for the future: today nothing turns guest mode on while Bob
     * is stopped (guest mode needs an on-screen confirm or the grown-up gate, and the mic is off in the background), so
     * this fires only once a remote confirm or a background mic can start it.
     */
    fun bringsFront(guestStarted: Boolean, bobStopped: Boolean, launched: String?): Boolean =
        guestStarted && bobStopped && launched != null
}
