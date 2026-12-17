package `fun`.openbob.box.control

/**
 * The pure part of the control channel's Home, Back and Recents handling (D24): whether a go is handed to Bob's screen
 * before he is opened, and what his screen answers. No Android, so the rules are tested directly.
 */
object NavGo {
    /**
     * Whether a nav go is handed to Bob's screen first, without opening him: only a nav target on an awake, unlocked
     * screen can be meant for the app in front. A screen that was off or the keyguard showing opens Bob and hands the
     * same target again, so a global Back never hits the lock screen.
     */
    fun handFirst(nav: Boolean, screenOn: Boolean, keyguardLocked: Boolean): Boolean =
        nav && screenOn && !keyguardLocked

    /**
     * What Bob's screen answers a control nav go: [ControlBridge.TAKEN] when the accessibility service performed the
     * global action over another app, [ControlBridge.NOBODY] when the control service must open Bob and hand it again,
     * or null to let Bob OS's own stack take the target (Bob is in front, or the target is not a nav one). A locked
     * screen is never acted on: not the global action, and not Bob OS's own move behind the keyguard.
     */
    fun control(nav: Boolean, overAnotherApp: Boolean, bobStarted: Boolean, keyguardLocked: Boolean, act: () -> Boolean): Int? = when {
        !nav -> null
        keyguardLocked -> ControlBridge.NOBODY
        overAnotherApp -> if (act()) ControlBridge.TAKEN else ControlBridge.NOBODY
        !bobStarted -> ControlBridge.NOBODY
        else -> null
    }
}
