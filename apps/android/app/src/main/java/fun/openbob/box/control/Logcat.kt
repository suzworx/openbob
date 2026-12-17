package `fun`.openbob.box.control

import android.util.Log
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Bob's own log, read by running `logcat` from the control process. Android gives an app that does not hold READ_LOGS
 * (Bob never asks for it: ManifestTest) only its own UID's entries: both of Bob's processes, nothing of any other app.
 * At most one follower runs; it is killed on logs_stop, at a cap, when the socket closes, when the service ends and
 * when this process crashes ([kill]). If the process is killed outright, the child dies on its next write (SIGPIPE).
 */
object Logcat {
    private const val TAG = "BobBox"
    private const val DUMP_TIMEOUT_S = 10L

    /** New lines from [sinceMs] on (`-T <epoch seconds>.<ms>`), in logcat's `time` format. */
    fun followArgs(sinceMs: Long): List<String> =
        listOf("logcat", "-v", "time", "-T", String.format(Locale.ROOT, "%d.%03d", sinceMs / 1000, sinceMs % 1000))

    /** The last [lines] lines, then logcat exits. */
    fun dumpArgs(lines: Int): List<String> = listOf("logcat", "-d", "-v", "time", "-t", "$lines")

    /** A running follower. After [stop], neither callback runs again. */
    class Follow internal constructor(private val process: Process) {
        @Volatile var stopped = false
            private set

        fun stop() {
            stopped = true
            process.destroyForcibly()
        }
    }

    @Volatile private var current: Follow? = null

    /**
     * Follows Bob's log from [sinceMs]: [onLine] for each line and [onEnd] once if logcat ends by itself, both on the
     * reader thread. Null when logcat could not start. A follower already running is stopped first.
     */
    fun follow(sinceMs: Long, onLine: (String) -> Unit, onEnd: () -> Unit): Follow? {
        kill()
        val process = try {
            ProcessBuilder(followArgs(sinceMs)).redirectErrorStream(true).start()
        } catch (e: Exception) {
            Log.w(TAG, "control logs failed error=${e.javaClass.simpleName}")
            return null
        }
        val follow = Follow(process)
        current = follow
        thread(name = "bob-logcat", isDaemon = true) {
            try {
                process.inputStream.bufferedReader().forEachLine { if (!follow.stopped) onLine(it) }
            } catch (_: Exception) {
            }
            if (!follow.stopped) onEnd()
        }
        return follow
    }

    /** Ends the follower, if any. Safe from any thread, the crash handler's too. */
    fun kill() {
        current?.stop()
        current = null
    }

    /** Blocking: the last [lines] lines of Bob's log; empty when logcat cannot run. Never throws. */
    fun dump(lines: Int): List<String> {
        val process = try {
            ProcessBuilder(dumpArgs(lines)).redirectErrorStream(true).start()
        } catch (e: Exception) {
            Log.w(TAG, "control diagnostics logcat failed error=${e.javaClass.simpleName}")
            return emptyList()
        }
        // logcat -d ends by itself; a stuck one is ended, which ends the read below.
        thread(name = "bob-logcat-dump", isDaemon = true) {
            try {
                if (!process.waitFor(DUMP_TIMEOUT_S, TimeUnit.SECONDS)) process.destroyForcibly()
            } catch (_: Exception) {
            }
        }
        return try {
            process.inputStream.bufferedReader().readLines()
        } catch (_: Exception) {
            emptyList()
        } finally {
            process.destroyForcibly()
        }
    }
}
