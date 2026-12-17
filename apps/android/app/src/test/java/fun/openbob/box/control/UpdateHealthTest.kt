package `fun`.openbob.box.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * Row 27.1 (D18): the bounded health window after an install. A fake wall clock steps the 2 min welcome deadline and
 * the 10 min crash-free window; the record is a real temp file, so a restart is a second monitor over the same file.
 */
class UpdateHealthTest {
    @get:Rule val tmp = TemporaryFolder()

    private val file by lazy { File(tmp.root, "files/update-health.json") }
    private val installedAt = 1_700_000_000_000L
    private var now = installedAt
    private val oldCrash = CrashItem("2026-12-01T10:00:00.000Z", CrashLog.UI, "IllegalStateException", "fun.openbob.box.BoxController.dispatch:240")
    private val newCrash = CrashItem("2026-12-05T02:01:00.000Z", CrashLog.UI, "NullPointerException", "fun.openbob.box.OsController.run:88")

    private fun monitor(version: Int = 4) = UpdateHealthMonitor(file, version, now = { now })

    private fun started(version: Int = 4, crashes: List<CrashItem> = listOf(oldCrash)): UpdateHealthMonitor =
        monitor(version).also { it.begin(crashes) }

    @Test
    fun theWelcomeMustArriveWithinTwoMinutes() {
        val health = started()
        assertEquals(UpdateHealth(HealthState.CHECKING), health.health)
        now = installedAt + UpdateHealthMonitor.WELCOME_WITHIN_MS - 1
        assertEquals(UpdateHealth(HealthState.CHECKING), health.observe(listOf(oldCrash)))
        now = installedAt + UpdateHealthMonitor.WELCOME_WITHIN_MS
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.WELCOME_TIMEOUT), health.observe(listOf(oldCrash)))
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.WELCOME_TIMEOUT), health.health)
        assertFalse(health.pending())
    }

    @Test
    fun aWelcomeWinsTheFirstMinuteAndTenCrashFreeMinutesMakeItOk() {
        val health = started()
        now = installedAt + 20_000
        health.welcome()
        assertEquals(UpdateHealth(HealthState.CHECKING), health.health)
        now = installedAt + UpdateHealthMonitor.CRASH_FREE_MS - 1
        assertEquals(UpdateHealth(HealthState.CHECKING), health.observe(listOf(oldCrash)))
        now = installedAt + UpdateHealthMonitor.CRASH_FREE_MS
        assertEquals(UpdateHealth(HealthState.OK), health.observe(listOf(oldCrash)))
        assertEquals(UpdateHealth(HealthState.OK), health.health)
        assertFalse(health.pending())
    }

    @Test
    fun aCrashRecordWrittenAfterTheInstallFailsItAtOnce() {
        val health = started(crashes = listOf(oldCrash))
        now = installedAt + 5_000
        // The record from before the install is the baseline, not a new crash.
        assertEquals(UpdateHealth(HealthState.CHECKING), health.observe(listOf(oldCrash)))
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.CRASH), health.observe(listOf(newCrash, oldCrash)))
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.CRASH), health.health)
        assertFalse(health.pending())
    }

    @Test
    fun aCrashAndAMissingWelcomeOnTheSameTickReportTheCrash() {
        val health = started(crashes = listOf(oldCrash))
        now = installedAt + UpdateHealthMonitor.WELCOME_WITHIN_MS
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.CRASH), health.observe(listOf(newCrash)))
    }

    @Test
    fun aCrashAfterTheWindowDoesNotChangeAnOkVerdict() {
        val health = started(crashes = emptyList())
        now = installedAt + 30_000
        health.welcome()
        now = installedAt + UpdateHealthMonitor.CRASH_FREE_MS
        assertEquals(UpdateHealth(HealthState.OK), health.observe(emptyList()))
        now = installedAt + UpdateHealthMonitor.CRASH_FREE_MS + 60_000
        assertEquals(UpdateHealth(HealthState.OK), health.observe(listOf(newCrash)))
        assertEquals(UpdateHealth(HealthState.OK), health.health)
    }

    @Test
    fun aRestartResumesTheSameWindowInsteadOfStartingANewOne() {
        val first = started()
        now = installedAt + 60_000
        first.welcome()
        // The control process died and started again: the file carries install time, welcome and baseline.
        val restarted = monitor()
        assertEquals(UpdateHealth(HealthState.CHECKING), restarted.resume(listOf(oldCrash)))
        assertTrue(restarted.pending())
        now = installedAt + UpdateHealthMonitor.CRASH_FREE_MS
        assertEquals(UpdateHealth(HealthState.OK), restarted.observe(listOf(oldCrash)))
    }

    @Test
    fun aRestartAfterTheWelcomeDeadlineFailsWithoutAwelcome() {
        started()
        now = installedAt + 3 * 60_000
        val restarted = monitor()
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.WELCOME_TIMEOUT), restarted.resume(emptyList()))
        assertFalse(restarted.pending())
    }

    @Test
    fun aRestartReportsAVerdictReachedWhileItWasOffOnlyWhileTheInstallIsRecent() {
        val first = started()
        now = installedAt + 30_000
        first.welcome()
        now = installedAt + UpdateHealthMonitor.CRASH_FREE_MS
        assertEquals(UpdateHealth(HealthState.OK), first.observe(emptyList()))
        // The verdict survives a restart right after it...
        assertEquals(UpdateHealth(HealthState.OK), monitor().resume(emptyList()))
        // ...and is history long after the window: no install report for a box that has run for half an hour.
        now = installedAt + UpdateHealthMonitor.RESUME_REPORT_MS + 1
        assertNull(monitor().resume(emptyList()))
        assertFalse(file.exists())
    }

    @Test
    fun aRecordForAnotherVersionIsDropped() {
        started(version = 4)
        assertNull(monitor(version = 5).resume(emptyList()))
        assertFalse(file.exists())
    }

    @Test
    fun aReinstallStartsANewWindowWithAFreshBaseline() {
        val first = started()
        now = installedAt + 5_000
        first.observe(listOf(newCrash))
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.CRASH), first.health)
        // A later install of version 5: the early crash is behind it, so it is the new baseline.
        now = installedAt + 65_000
        val next = monitor(version = 5).also { it.begin(listOf(newCrash)) }
        assertEquals(UpdateHealth(HealthState.CHECKING), next.health)
        assertEquals(UpdateHealth(HealthState.CHECKING), next.observe(listOf(newCrash)))
    }

    @Test
    fun aRecordThatCannotBeReadIsNoWindow() {
        file.parentFile!!.mkdirs()
        for (text in listOf("", "not json", "{}", """{"version_code":4,"installed_at":"yesterday"}""")) {
            file.writeText(text)
            assertNull(text, monitor().resume(emptyList()))
            assertFalse(file.exists())
        }
    }

    @Test
    fun theRecordHoldsTimestampsAndACrashBaselineNeverAMessage() {
        started()
        val text = file.readText()
        assertEquals(
            setOf("version_code", "installed_at", "welcome_at", "state", "reason", "baseline"),
            Regex("\"([a-z_]+)\":").findAll(text).map { it.groupValues[1] }.toSet(),
        )
        assertFalse(text.contains("message"))
        assertTrue(text.contains(oldCrash.at))
    }
}
