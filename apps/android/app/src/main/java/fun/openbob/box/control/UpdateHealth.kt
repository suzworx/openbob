package `fun`.openbob.box.control

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import java.io.File

/** The post-install health states `update` reports, by their wire names (D18, row 27.1). */
enum class HealthState(val wire: String) {
    CHECKING("checking"), OK("ok"), FAILED("failed"),
}

/** Why a health check failed, by its wire name: no welcome within 2 min, or a crash within 10 min. */
enum class HealthReason(val wire: String) {
    WELCOME_TIMEOUT("welcome_timeout"), CRASH("crash"),
}

/** The new build's health since it started: still checking, well, or failed with one bounded reason. */
data class UpdateHealth(val state: HealthState, val reason: HealthReason? = null)

/**
 * The bounded health check after an install (D18, row 27.1): the new build must connect the control socket and report
 * Bob in front within [WELCOME_WITHIN_MS] (2 min), and must record no new crash for [CRASH_FREE_MS] (10 min). The
 * first verdict wins: a welcome after the deadline, or a crash at any point in the window, fails it at once; an ok
 * needs the welcome inside the deadline and the whole quiet window.
 *
 * The window outlives the control process: a small file next to the update marker records the install time (wall
 * clock, so a reboot is measured too), the welcome and the crash records that existed before it. A restart resumes the
 * same window ([resume]); a different version's record is dropped. Files and clocks are injected, so the window is
 * tested on the JVM with a fake clock. It writes states and counts only, never a crash message or any personal data.
 */
class UpdateHealthMonitor(
    private val file: File,
    private val current: Int,
    /** Wall-clock milliseconds: the window must survive a reboot, where a monotonic clock restarts. */
    private val now: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
) {
    /** The health of the window, or null when there is none (no install, or a finished one long past). */
    @Volatile var health: UpdateHealth? = null
        private set

    private var record: HealthRecord? = null

    /** The record a baseline compares: its timestamp and process, never the exception or frame (counts and classes only). */
    private fun key(crash: CrashItem): String = "${crash.at}/${crash.process}"

    /** The new version started: a new window from now, with the crashes already recorded as before it. */
    @Synchronized
    fun begin(crashes: List<CrashItem>) {
        record = HealthRecord(current, now(), null, HealthState.CHECKING, null, crashes.map { key(it) }.toSet())
        health = UpdateHealth(HealthState.CHECKING)
        save()
        log("update health start version=$current")
    }

    /**
     * The control service restarted: the same version's open window continues (a restart is not a reinstall), and a
     * verdict reached while it was off is reported once. Another version's record, an unreadable one, and a finished
     * one from long ago are dropped. Returns the state to report, or null.
     */
    @Synchronized
    fun resume(crashes: List<CrashItem>): UpdateHealth? {
        val saved = load() ?: return forget()
        if (saved.versionCode != current) return forget()
        record = saved
        val age = now() - saved.installedAt
        // A verdict was already reported on a previous run: repeat it only while the install is still recent.
        if (saved.state != HealthState.CHECKING) {
            if (age > RESUME_REPORT_MS) return forget()
            health = saved.verdict()
            return health
        }
        val verdict = verdict(saved, crashes)
        if (verdict != null) return finish(verdict)
        health = UpdateHealth(HealthState.CHECKING)
        return health
    }

    /** The box connected and Bob is in front: the welcome, the first one only, while the window runs. */
    @Synchronized
    fun welcome(at: Long = now()) {
        val saved = record ?: return
        if (saved.state != HealthState.CHECKING || saved.welcomeAt != null) return
        record = saved.copy(welcomeAt = at)
        save()
        log("update health welcome version=$current")
    }

    /** Checks the window against Bob's crash records; returns the health once a verdict is reached. */
    @Synchronized
    fun observe(crashes: List<CrashItem>): UpdateHealth? {
        val saved = record ?: return health
        if (saved.state != HealthState.CHECKING) return health
        return verdict(saved, crashes)?.let(::finish) ?: health
    }

    /** The window still runs: a crash or a welcome can still change the verdict. */
    fun pending(): Boolean = record?.state == HealthState.CHECKING

    private fun verdict(saved: HealthRecord, crashes: List<CrashItem>): UpdateHealth? {
        val age = now() - saved.installedAt
        // A record not in the baseline was written after the install: the new build crashed. Checked first, so a crash
        // and a missing welcome on the same tick reports the crash, the more specific evidence.
        if (crashes.any { crash -> saved.baseline.none { it == key(crash) } }) {
            return UpdateHealth(HealthState.FAILED, HealthReason.CRASH)
        }
        if (saved.welcomeAt == null && age >= WELCOME_WITHIN_MS) {
            return UpdateHealth(HealthState.FAILED, HealthReason.WELCOME_TIMEOUT)
        }
        if (saved.welcomeAt != null && age >= CRASH_FREE_MS) return UpdateHealth(HealthState.OK)
        return null
    }

    @Synchronized
    private fun finish(verdict: UpdateHealth): UpdateHealth {
        val saved = record
        if (saved != null) {
            record = saved.copy(state = verdict.state, reason = verdict.reason)
            save()
        }
        health = verdict
        log("update health ${verdict.state.wire} version=$current reason=${verdict.reason?.wire ?: "none"}")
        return verdict
    }

    @Synchronized
    private fun forget(): UpdateHealth? {
        record = null
        health = null
        file.delete()
        return null
    }

    /** Loads the saved window; a damaged or half-written one is no window at all. */
    private fun load(): HealthRecord? = try {
        if (!file.exists()) null else {
            val o = json.parseToJsonElement(file.readText()) as? JsonObject
            if (o == null) null else {
                val version = o.int("version_code")
                val installedAt = o.long("installed_at")
                val state = HealthState.entries.firstOrNull { it.wire == o.text("state") }
                val baseline = (o["baseline"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }?.toSet()
                if (version == null || installedAt == null || state == null || baseline == null) null
                else HealthRecord(version, installedAt, o.long("welcome_at"), state,
                    HealthReason.entries.firstOrNull { it.wire == o.text("reason") }, baseline)
            }
        }
    } catch (_: Exception) {
        null
    }

    /** Writes the window whole, then renames it into place, so a crash mid-write leaves no half record. */
    private fun save() {
        val saved = record ?: return
        try {
            file.parentFile?.mkdirs()
            val text = buildJsonObject {
                put("version_code", saved.versionCode)
                put("installed_at", saved.installedAt)
                if (saved.welcomeAt == null) put("welcome_at", JsonNull) else put("welcome_at", saved.welcomeAt)
                put("state", saved.state.wire)
                if (saved.reason == null) put("reason", JsonNull) else put("reason", saved.reason.wire)
                putJsonArray("baseline") { saved.baseline.sorted().forEach { add(it) } }
            }.toString()
            val tmp = File(file.path + ".tmp")
            tmp.writeText(text)
            if (!tmp.renameTo(file)) {
                file.delete()
                tmp.renameTo(file)
            }
        } catch (_: Exception) {
            // The window still reports this run; only a restart loses its clock, and the app start then begins one.
        }
    }

    private data class HealthRecord(
        val versionCode: Int,
        val installedAt: Long,
        val welcomeAt: Long?,
        val state: HealthState,
        val reason: HealthReason?,
        val baseline: Set<String>,
    ) {
        fun verdict(): UpdateHealth = UpdateHealth(state, reason)
    }

    private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
    private fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull

    companion object {
        /** D18: the new build must report Bob in front this soon after it starts. */
        const val WELCOME_WITHIN_MS = 2 * 60 * 1000L
        /** D18: and record no new crash for this long. */
        const val CRASH_FREE_MS = 10 * 60 * 1000L
        /** A verdict reached before a restart is reported again (and then dropped) only this soon after the install. */
        const val RESUME_REPORT_MS = 20 * 60 * 1000L
        private val json = Json { ignoreUnknownKeys = true }
    }
}
