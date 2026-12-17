package `fun`.openbob.box.control

import android.content.pm.PackageInstaller
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import java.io.File
import java.security.MessageDigest

/** The update states `update` reports, by their wire names. */
enum class UpdatePhase(val wire: String) {
    IDLE("idle"), CHECKING("checking"), DOWNLOADING("downloading"), READY("ready"), INSTALLING("installing"),
    INSTALLED("installed"), FAILED("failed"),
    /**
     * The check could not run: the release source is not set up yet (503 `releases_unavailable`) or the server gave
     * no usable answer (5xx, or no answer at all). Never "up to date": a server from before this phase refuses it in
     * an `update` message (its schema is strict), so [ControlCodec.update] sends it as `failed` there instead.
     */
    UNAVAILABLE("unavailable"),
}

data class UpdateError(val code: String, val message: String)

/** What `update` says: the phase, this build, the build on offer, download progress, why it failed and its health. */
data class UpdateState(
    val phase: UpdatePhase,
    val current: Int,
    val targetCode: Int? = null,
    val targetName: String? = null,
    val progress: Int? = null,
    val error: UpdateError? = null,
    /** Row 27.1: the new build's health since it started; null when no install window runs. */
    val health: UpdateHealth? = null,
)

/** A newer build on the box's channel: `GET /v2/app/android`'s 200 body (its notes are not shown on the box). */
data class Offer(val versionCode: Int, val versionName: String, val size: Long, val sha256: String, val url: String)

/** How a PackageInstaller session ended. */
enum class InstallResult {
    SUCCESS, CANCELLED, FAILED;

    companion object {
        /** A PackageInstaller status; null for STATUS_PENDING_USER_ACTION, which is not an end (the Portal asks first). */
        fun of(status: Int): InstallResult? = when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> null
            PackageInstaller.STATUS_SUCCESS -> SUCCESS
            // The person said no to Android's confirm dialog (or closed it).
            PackageInstaller.STATUS_FAILURE_ABORTED -> CANCELLED
            else -> FAILED
        }
    }
}

/** The server's answer to a check: the HTTP status, a 200's body, and the control caps it advertised. */
data class CheckAnswer(val status: Int, val body: String = "", val caps: Set<String> = emptySet())

/** The server side of an update: the check and the APK download. */
interface UpdateServer {
    /**
     * `GET /v2/app/android?version_code=`: the answer ([CheckAnswer], 204: nothing newer; its caps say whether the
     * control channel takes the `unavailable` phase). Throws when no answer came.
     */
    fun check(versionCode: Int): CheckAnswer

    /** Streams the APK at [url] into [to], at most a little past [limit] bytes, [progress] with the bytes so far; throws on failure. */
    fun download(url: String, to: File, limit: Long, progress: (Long) -> Unit): Long
}

/** The box side: storage, signing certificates and Android's installer. */
interface UpdateDevice {
    fun freeBytes(): Long
    /** The installed app's signing certificates (their encoded bytes). */
    fun installedCerts(): List<ByteArray>
    /** [apk]'s signing certificates; empty when it cannot be read. */
    fun apkCerts(apk: File): List<ByteArray>
    /** Android lets Bob install packages ("Install unknown apps" allowed for him). */
    fun canInstall(): Boolean
    /**
     * Commits [apk] to a new PackageInstaller session, telling [session] its id before the commit (every status names it);
     * its end comes back through [Updater.installResult]. Throws when it cannot.
     */
    fun install(apk: File, session: (Int) -> Unit)
}

object Sha256 {
    fun hex(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()

    fun hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().toHex()
    }

    private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
}

object SigningCerts {
    /** The APK is signed exactly as the installed app: the same non-empty set of certificates, by their SHA-256. */
    fun same(installed: List<ByteArray>, apk: List<ByteArray>): Boolean =
        installed.isNotEmpty() && apk.isNotEmpty() && installed.map(Sha256::hex).toSet() == apk.map(Sha256::hex).toSet()
}

/**
 * Bob's over-the-air update, in the control process: check (on the first connect, every [CHECK_EVERY_MS] and on
 * check_update), download into [apk], verify its SHA-256 and that it is signed like the installed app, then `ready`:
 * Bob's screen asks "Bob update ready" and a tap installs, or the control service installs by itself overnight while
 * the box is idle and powered (row 27.1, `InstallWindow`; Bob is not device owner, so Android still asks the person and
 * the accessibility clicker presses that one confirmation, `access/InstallerClick.kt`). Before the install commits,
 * [marker] holds the target version; the new version finds it on [start] and reports `installed` (checks that find
 * nothing newer keep it until the scheduled one [CHECK_EVERY_MS] later). A failed or
 * cancelled install keeps the installed app (Android installs are atomic). [worker] runs the network and file work
 * off the caller's thread; [onState] hears every change. Thread-safe.
 */
class Updater(
    private val current: Int,
    private val currentName: String,
    private val apk: File,
    private val marker: File,
    private val server: UpdateServer,
    private val device: UpdateDevice,
    /** Monotonic milliseconds (SystemClock.elapsedRealtime on the box). */
    private val clock: () -> Long,
    private val worker: (Runnable) -> Unit,
    private val onState: (UpdateState) -> Unit,
    /** A log line (states and counts only). */
    private val log: (String) -> Unit = {},
    /** Row 27.1: the bounded post-install health window, when the box has one (tests pass none). */
    private val health: UpdateHealthMonitor? = null,
) {
    @Volatile var state: UpdateState = UpdateState(UpdatePhase.IDLE, current)
        private set
    /**
     * The last server that answered the check advertised that its control channel accepts the `unavailable` phase
     * ([ControlCodec.CAP_UPDATE_UNAVAILABLE]). One that did not (an older server) would refuse the whole `update`
     * message, so [ControlCodec.update] sends that phase as `failed` for it. Kept through an answer that never came.
     */
    @Volatile var acceptsUnavailable = false
        private set
    /** The last server also advertised that it accepts the post-install `health` on `update` ([ControlCodec.CAP_UPDATE_HEALTH]). */
    @Volatile var acceptsHealth = false
        private set
    /** The build in [apk] once it passed both checks; the next check offering it again needs no second download. */
    private var verified: Offer? = null
    /** When the last install began ([clock]), for [expire]. */
    private var installingSince = 0L
    /** The PackageInstaller session of the install under way; a status from any other (one given up) is stale. */
    private var session: Int? = null
    /** When this version reported a pending install as done ([start]); null when it did not, or once a newer build is on offer. */
    private var installedAt: Long? = null

    /**
     * On every start: the new version reports a pending install as done, starts its health window, or resumes the one
     * a control-process restart interrupted; a leftover APK goes. [crashes] is what CrashLog held before this start,
     * the baseline the window watches for a new record.
     */
    @Synchronized
    fun start(crashes: List<CrashItem> = emptyList()) {
        val pending = try { marker.takeIf { it.exists() }?.readText()?.trim()?.toIntOrNull() } catch (_: Exception) { null }
        marker.delete()
        apk.delete()
        verified = null
        if (pending == current) {
            installedAt = clock()
            health?.begin(crashes)
            set(installed())
            return
        }
        val resumed = health?.resume(crashes)
        if (resumed != null) {
            installedAt = clock()
            set(installed())
        } else {
            installedAt = null
        }
    }

    /** The box connected and Bob is in front: the health window's welcome, once. A change goes up as a new state. */
    @Synchronized
    fun welcome() {
        val monitor = health ?: return
        val before = monitor.health
        monitor.welcome()
        publishHealth(before)
    }

    /** Checks the running health window against Bob's crash records (the 5 s tick): a new record fails it at once. */
    @Synchronized
    fun healthTick(crashes: List<CrashItem>) {
        val monitor = health ?: return
        if (!monitor.pending()) return
        val before = monitor.health
        monitor.observe(crashes)
        publishHealth(before)
    }

    /** Whether the health window still runs, so the service only reads crash records while it matters. */
    fun healthPending(): Boolean = health?.pending() == true

    /** A health change is the same `installed` report, re-sent only when the phase is the installed one. */
    private fun publishHealth(before: UpdateHealth?) {
        if (health?.health == before) return
        if (state.phase == UpdatePhase.INSTALLED && installedAt != null) set(installed())
    }

    /** Starts a check unless one, a download or an install is under way; the phase after it started. */
    @Synchronized
    fun check(): UpdatePhase {
        expire()
        if (state.phase in BUSY) return state.phase
        set(UpdateState(UpdatePhase.CHECKING, current))
        worker(Runnable {
            // Nothing may escape onto the worker thread: it would end the control process.
            try {
                run()
            } catch (_: Exception) {
                synchronized(this) {
                    drop()
                    checkFailed()
                }
            }
        })
        return UpdatePhase.CHECKING
    }

    /** The tap on "Install", or the overnight window's start: only a verified build, and only when Android lets Bob install. */
    @Synchronized
    fun install() {
        val offer = verified
        if (state.phase != UpdatePhase.READY || offer == null || !apk.exists()) return
        if (!(try { device.canInstall() } catch (_: Exception) { false })) {
            fail(offer, INSTALL_FAILED, BLOCKED)
            return
        }
        installingSince = clock()
        session = null
        set(target(UpdatePhase.INSTALLING, offer))
        worker(Runnable {
            try {
                marker.parentFile?.mkdirs()
                marker.writeText("${offer.versionCode}")
                device.install(apk) { id -> synchronized(this) { session = id } }
            } catch (_: Exception) {
                marker.delete()
                synchronized(this) {
                    session = null
                    fail(offer, INSTALL_FAILED, NOT_INSTALLED)
                }
            }
        })
    }

    /** [id] is the install under way: Android's confirm dialog for any other session is not shown. */
    @Synchronized
    fun current(id: Int): Boolean = id == session

    /**
     * An install whose session never ended (Android's confirm dialog left with HOME sends no status) is given up after
     * [INSTALL_TIMEOUT_MS]: reported cancelled, then the verified build is `ready` again, so Bob's screen offers it
     * again. [marker] stays: a late confirm still reports `installed`.
     */
    @Synchronized
    fun expire() {
        val offer = verified ?: return
        if (state.phase != UpdatePhase.INSTALLING || clock() - installingSince < INSTALL_TIMEOUT_MS) return
        session = null // its late word must not end the next attempt
        fail(offer, CANCELLED, CANCELLED_MESSAGE)
        if (apk.exists()) set(target(UpdatePhase.READY, offer, 100)) else drop()
    }

    /**
     * How install session [id] ended; only the install under way counts (an attempt given up can answer after the next
     * one began). Success seldom arrives here: Android ends this process when it replaces the app.
     */
    @Synchronized
    fun installResult(id: Int, result: InstallResult) {
        val offer = verified ?: return
        if (state.phase != UpdatePhase.INSTALLING || id != session) return
        session = null
        when (result) {
            InstallResult.SUCCESS -> apk.delete()
            InstallResult.CANCELLED -> {
                marker.delete()
                fail(offer, CANCELLED, CANCELLED_MESSAGE)
            }
            InstallResult.FAILED -> {
                marker.delete()
                drop()
                fail(offer, INSTALL_FAILED, NOT_INSTALLED)
            }
        }
    }

    /** The worker: the check, then the download and both verifications. */
    private fun run() {
        val answer = try { server.check(current) } catch (_: Exception) { null }
        // What the server says it accepts; no answer keeps the last word (a transient failure changes no schema).
        if (answer != null) {
            acceptsUnavailable = ControlCodec.CAP_UPDATE_UNAVAILABLE in answer.caps
            acceptsHealth = ControlCodec.CAP_UPDATE_HEALTH in answer.caps
        }
        val offer = when (answer?.status) {
            204 -> return idle()
            // The server has no release storage set up yet (releases_unavailable): nothing to offer, and never "up to
            // date". A 5xx or no answer at all is the same: the check could not run.
            503 -> return unavailable()
            200 -> offer(answer.body) ?: return checkFailed()
            else -> return if (answer == null || answer.status >= 500) unavailable() else checkFailed()
        }
        if (offer.versionCode <= current) return idle()
        synchronized(this) {
            installedAt = null
            if (offer == verified && apk.exists()) return set(target(UpdatePhase.READY, offer, 100))
        }
        download(offer)
    }

    private fun download(offer: Offer) {
        synchronized(this) {
            drop()
            val free = try { device.freeBytes() } catch (_: Exception) { Long.MAX_VALUE }
            // free >= 2 x size + margin, written so a huge size cannot overflow.
            if ((free - FREE_MARGIN) / 2 < offer.size) return fail(offer, "no_space", "Bob needs more free space for the update")
            set(target(UpdatePhase.DOWNLOADING, offer, 0))
        }
        var shown = 0
        val bytes = try {
            apk.parentFile?.mkdirs()
            server.download(offer.url, apk, offer.size) { n ->
                val percent = (n * 100 / offer.size).toInt().coerceIn(0, 100)
                if (percent >= shown + PROGRESS_STEP) {
                    shown = percent - percent % PROGRESS_STEP
                    synchronized(this) { set(target(UpdatePhase.DOWNLOADING, offer, shown)) }
                }
            }
        } catch (_: Exception) {
            -1L
        }
        // Outside the lock: hashing and reading the certificates of ~86 MB takes seconds, and a tap or a check must not
        // wait on it. Nothing else touches [apk] meanwhile: the phase is still downloading.
        val problem = when {
            bytes != offer.size -> UpdateError("download_failed", "Bob could not download the update")
            !matches(offer) -> UpdateError("hash_mismatch", "The update did not match its checksum, so Bob deleted it")
            !signedLikeMe() -> UpdateError("signature_mismatch", "The update is not signed like this Bob, so Bob deleted it")
            else -> null
        }
        synchronized(this) {
            if (problem != null) return rejected(offer, problem.code, problem.message)
            verified = offer
            set(target(UpdatePhase.READY, offer, 100))
        }
    }

    private fun matches(offer: Offer): Boolean = try { Sha256.hex(apk) == offer.sha256 } catch (_: Exception) { false }

    private fun signedLikeMe(): Boolean = try { SigningCerts.same(device.installedCerts(), device.apkCerts(apk)) } catch (_: Exception) { false }

    private fun rejected(offer: Offer, code: String, message: String) {
        drop()
        fail(offer, code, message)
    }

    /** The downloaded file goes, with what it was. */
    private fun drop() {
        apk.delete()
        verified = null
    }

    /**
     * Nothing newer: idle, or still `installed` until the scheduled check [CHECK_EVERY_MS] after the new version started,
     * so the server (which keeps only the latest update) shows the install rather than the check right after it.
     */
    @Synchronized
    private fun idle() {
        val at = installedAt
        set(if (at != null && clock() - at < CHECK_EVERY_MS) installed() else UpdateState(UpdatePhase.IDLE, current))
    }

    private fun installed() = UpdateState(UpdatePhase.INSTALLED, current, current, currentName, health = health?.health)

    /**
     * The check could not run (the release source is not set up, or no usable answer came): `unavailable`, never
     * `idle`. A build installed just before still says so for its [CHECK_EVERY_MS] window, as [idle] does; the box is
     * told once per check, and the next one runs on the usual [CHECK_EVERY_MS] schedule.
     */
    @Synchronized
    private fun unavailable() {
        log("update check unavailable")
        val at = installedAt
        set(
            if (at != null && clock() - at < CHECK_EVERY_MS) installed()
            else UpdateState(UpdatePhase.UNAVAILABLE, current),
        )
    }

    /** The check ran but its answer made no sense, or the server refused it (4xx): this box's problem, not an outage. */
    @Synchronized
    private fun checkFailed() = set(
        UpdateState(UpdatePhase.FAILED, current, error = UpdateError(ControlCodec.CHECK_FAILED, ControlCodec.CHECK_FAILED_MESSAGE)),
    )

    private fun fail(offer: Offer, code: String, message: String) =
        set(target(UpdatePhase.FAILED, offer).copy(error = UpdateError(code, message)))

    private fun target(phase: UpdatePhase, offer: Offer, progress: Int? = null) =
        UpdateState(phase, current, offer.versionCode, offer.versionName, progress)

    private fun set(s: UpdateState) {
        state = s
        onState(s)
    }

    companion object {
        const val CHECK_EVERY_MS = 6 * 60 * 60 * 1000L
        /** An install with no status this long after it began is given up ([expire]). */
        const val INSTALL_TIMEOUT_MS = 10 * 60 * 1000L
        const val BLOCKED = "Allow Bob to install apps in the Portal's settings"
        private const val NOT_INSTALLED = "Android could not install the update"
        private const val INSTALL_FAILED = "install_failed"
        private const val CANCELLED = "install_cancelled"
        private const val CANCELLED_MESSAGE = "The update was cancelled on the Portal"
        private val BUSY = setOf(UpdatePhase.CHECKING, UpdatePhase.DOWNLOADING, UpdatePhase.INSTALLING)
        /**
         * Room needed past two copies of the APK (the download and PackageInstaller's staged copy): Android unpacks it
         * beside the original while installing.
         */
        private const val FREE_MARGIN = 16L * 1024 * 1024
        private const val PROGRESS_STEP = 10
        private val SHA256 = Regex("^[0-9a-f]{64}$")
        private val json = Json { ignoreUnknownKeys = true }

        /** The check's 200 body, read strictly: every field there and in range, else null. */
        fun offer(body: String): Offer? {
            val o = try { json.parseToJsonElement(body) as? JsonObject } catch (_: Exception) { null } ?: return null
            fun prim(key: String) = (o[key] as? JsonPrimitive)?.takeIf { it !== JsonNull }
            val code = prim("version_code")?.takeIf { !it.isString }?.intOrNull?.takeIf { it > 0 } ?: return null
            val name = prim("version_name")?.takeIf { it.isString }?.content?.takeIf { it.length in 1..32 } ?: return null
            val size = prim("size")?.takeIf { !it.isString }?.longOrNull?.takeIf { it > 0 } ?: return null
            val sha = prim("sha256")?.takeIf { it.isString }?.content?.lowercase()?.takeIf(SHA256::matches) ?: return null
            val url = prim("url")?.takeIf { it.isString }?.content
                ?.takeIf { it.startsWith("https://", ignoreCase = true) || it.startsWith("http://", ignoreCase = true) } ?: return null
            return Offer(code, name, size, sha, url)
        }
    }
}
