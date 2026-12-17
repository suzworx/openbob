package `fun`.openbob.box

/**
 * One device_state per change, with the values the change ended with. A Bob OS move can reach the box in several steps
 * (its mode or do not disturb, then its guest mode and do not disturb's end), and a web control of Bob OS's keys is
 * applied by Bob OS inside the step that answers it: the reports those steps would each [send] wait while [held] and go
 * up once at its end, read from the model as it is then ([BoxController.report]).
 */
class ReportGate(private val send: () -> Unit) {
    private var depth = 0
    private var owed = false

    /** A step asked for a report ([Effect.ReportState]): now, or once what holds it ends. */
    fun report() {
        if (depth > 0) owed = true else send()
    }

    /** Runs [block] with its reports held: one goes up at its end if any was asked for. */
    fun held(block: () -> Unit) {
        depth++
        try {
            block()
        } finally {
            depth--
            if (depth == 0 && owed) {
                owed = false
                send()
            }
        }
    }

    /**
     * Runs [block] (Bob OS applying a web control, [Effect.OsControl]) with its reports dropped: the report that answers the
     * control comes next in the same step and already carries what [block] did.
     */
    fun answered(block: () -> Unit) {
        depth++
        try {
            block()
        } finally {
            depth--
            if (depth == 0) owed = false
        }
    }
}
