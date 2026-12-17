package `fun`.openbob.box.control

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class UpdaterTest {
    @get:Rule val tmp = TemporaryFolder()

    private val apkBytes = "bob update".toByteArray()
    private val apkSha = "c71a0b392faa684465019fa31095c0836837659f505d3556887fedea32c324cb"
    private val cert = byteArrayOf(1, 2, 3, 4)

    private fun offerBody(code: Int = 4, sha: String = apkSha, size: Int = apkBytes.size) =
        """{"version_code":$code,"version_name":"0.2.0","size":$size,"sha256":"$sha","url":"https://storage.test/apk","notes":"New tricks"}"""

    private class FakeServer(var answer: () -> Pair<Int, String>) : UpdateServer {
        var body: ByteArray = ByteArray(0)
        var failAfter: Int? = null
        /** What the check's answer advertises (ControlCodec.CAPS_HEADER). */
        var caps: Set<String> = emptySet()
        val checked = ArrayList<Int>()
        var downloads = 0

        override fun check(versionCode: Int): CheckAnswer {
            checked += versionCode
            val (status, text) = answer()
            return CheckAnswer(status, text, caps)
        }

        override fun download(url: String, to: File, limit: Long, progress: (Long) -> Unit): Long {
            downloads++
            to.outputStream().use { out ->
                body.forEachIndexed { i, b ->
                    if (failAfter == i) throw IOException("connection reset")
                    out.write(b.toInt())
                    progress(i + 1L)
                }
            }
            return body.size.toLong()
        }
    }

    private inner class FakeDevice : UpdateDevice {
        var free = 1L shl 30
        var installed = listOf(cert)
        var apk: List<ByteArray>? = null
        var allowed = true
        var installThrows = false
        val installs = ArrayList<File>()

        override fun freeBytes(): Long = free
        override fun installedCerts(): List<ByteArray> = installed
        override fun apkCerts(apk: File): List<ByteArray> = this.apk ?: listOf(cert.copyOf())
        override fun canInstall(): Boolean = allowed
        /** Session ids 1, 2, ... in install order. */
        override fun install(apk: File, session: (Int) -> Unit) {
            if (installThrows) throw IOException("session")
            installs += apk
            session(installs.size)
        }

        /** The newest install's session id. */
        val session: Int get() = installs.size
    }

    private val server = FakeServer { 200 to offerBody() }.apply { body = apkBytes }
    private val device = FakeDevice()
    private val apk by lazy { File(tmp.root, "cache/bob-update.apk") }
    private val marker by lazy { File(tmp.root, "files/update-pending") }
    private val states = ArrayList<UpdateState>()
    private val logs = ArrayList<String>()
    private val queued = ArrayList<Runnable>()
    private var inline = true
    private var now = 1_000L

    private fun updater(current: Int = 3) = Updater(current, "0.1.$current", apk, marker, server, device, clock = { now },
        worker = { if (inline) it.run() else queued += it }, onState = { states += it }, log = { logs += it })

    private fun phases() = states.map { it.phase }

    private fun ready(u: Updater = updater()): Updater = u.also {
        it.start()
        it.check()
        assertEquals(UpdatePhase.READY, it.state.phase)
    }

    @Test
    fun anOfferIsReadStrictly() {
        assertEquals(Offer(4, "0.2.0", 10, apkSha, "https://storage.test/apk"), Updater.offer(offerBody()))
        assertEquals(apkSha, Updater.offer(offerBody(sha = apkSha.uppercase()))?.sha256)
        for (bad in listOf("", "{}", "[]", "not json", offerBody(sha = "abc"), offerBody(size = 0),
            """{"version_code":"4","version_name":"0.2.0","size":10,"sha256":"$apkSha","url":"https://s.test/a"}""",
            """{"version_code":4.5,"version_name":"0.2.0","size":10,"sha256":"$apkSha","url":"https://s.test/a"}""",
            """{"version_code":4,"version_name":"","size":10,"sha256":"$apkSha","url":"https://s.test/a"}""",
            """{"version_code":4,"version_name":"0.2.0","size":10,"sha256":"$apkSha","url":"ftp://s.test/a"}""",
            """{"version_code":4,"version_name":"0.2.0","size":10,"sha256":"$apkSha"}""")) {
            assertNull(bad, Updater.offer(bad))
        }
    }

    @Test
    fun aNewerBuildIsDownloadedVerifiedAndReady() {
        val u = updater()
        u.start()
        assertEquals(UpdatePhase.CHECKING, u.check())
        assertEquals(listOf(3), server.checked)
        assertEquals(UpdatePhase.READY, u.state.phase)
        assertEquals(UpdateState(UpdatePhase.READY, 3, 4, "0.2.0", 100), u.state)
        assertEquals(UpdatePhase.CHECKING, phases().first())
        assertEquals(UpdatePhase.READY, phases().last())
        val downloading = states.filter { it.phase == UpdatePhase.DOWNLOADING }
        assertEquals(0, downloading.first().progress)
        assertEquals(downloading.map { it.progress }, downloading.map { it.progress }.sortedBy { it })
        assertTrue("progress goes up in steps, not per byte", downloading.size <= 11)
        assertTrue(apk.exists())
        assertEquals(apkSha, Sha256.hex(apk))
    }

    @Test
    fun theSameOrAnOlderBuildIsNothingToDo() {
        for (code in listOf(3, 2, 1)) {
            states.clear()
            server.answer = { 200 to offerBody(code = code) }
            val u = updater(current = 3)
            u.check()
            assertEquals("offer $code", UpdateState(UpdatePhase.IDLE, 3), u.state)
            assertEquals(0, server.downloads)
        }
        server.answer = { 204 to "" }
        states.clear()
        val u = updater()
        u.check()
        assertEquals(UpdateState(UpdatePhase.IDLE, 3), u.state)
        assertEquals(listOf(UpdatePhase.CHECKING, UpdatePhase.IDLE), phases())
    }

    /**
     * Production answers 503 `releases_unavailable` until release storage is set up: the owner must read "update check
     * unavailable", never "up to date", and nothing installs. Said once in the log for each check; a retry stays on the
     * usual [Updater.CHECK_EVERY_MS] schedule, and a later 204 is the one "up to date".
     */
    @Test
    fun aReleaseServiceThatIsNotSetUpIsUnavailableNeverUpToDate() {
        server.answer = { 503 to "" }
        server.caps = setOf(ControlCodec.CAP_UPDATE_UNAVAILABLE)
        val u = updater()
        u.check()
        assertEquals(UpdateState(UpdatePhase.UNAVAILABLE, 3), u.state)
        assertTrue(u.acceptsUnavailable)
        assertEquals(listOf(UpdatePhase.CHECKING, UpdatePhase.UNAVAILABLE), phases())
        assertEquals(listOf("update check unavailable"), logs)
        assertEquals(0, server.downloads)
        assertEquals(emptyList<File>(), device.installs)
        // Not a busy phase: the next scheduled check (or Check now) runs, and says the same while the source is away.
        assertEquals(UpdatePhase.CHECKING, u.check())
        assertEquals(UpdateState(UpdatePhase.UNAVAILABLE, 3), u.state)
        assertEquals(listOf("update check unavailable", "update check unavailable"), logs)
        assertEquals(0, server.downloads)
        assertEquals(emptyList<File>(), device.installs)
        server.answer = { 204 to "" }
        u.check()
        assertEquals(UpdateState(UpdatePhase.IDLE, 3), u.state)
        assertEquals(listOf(3, 3, 3), server.checked)
    }

    /** A 5xx or no answer at all means the check could not run: unavailable, not a failed download or install. */
    @Test
    fun aCheckThatCouldNotRunIsUnavailable() {
        server.caps = setOf(ControlCodec.CAP_UPDATE_UNAVAILABLE)
        for (answer in listOf<() -> Pair<Int, String>>({ 500 to "" }, { 504 to "" }, { throw IOException("offline") })) {
            server.answer = answer
            states.clear()
            logs.clear()
            val u = updater()
            u.check()
            assertEquals(UpdateState(UpdatePhase.UNAVAILABLE, 3), u.state)
            assertEquals(listOf(UpdatePhase.CHECKING, UpdatePhase.UNAVAILABLE), phases())
            assertEquals(listOf("update check unavailable"), logs)
            assertEquals(0, server.downloads)
        }
    }

    /**
     * The server's caps are what let the codec send `unavailable`: a server that did not advertise it (an older one,
     * whose strict schema would refuse the phase) is told `failed` instead (ControlCodecTest). An answer that never
     * came keeps the last word (a transient failure changes no schema), and the next answer corrects it.
     */
    @Test
    fun onlyTheServersCapsAllowThePhasesMessage() {
        assertFalse(updater().acceptsUnavailable)
        server.answer = { 503 to "" }
        val u = updater()
        u.check()
        assertEquals(UpdateState(UpdatePhase.UNAVAILABLE, 3), u.state)
        assertFalse(u.acceptsUnavailable)
        server.caps = setOf(ControlCodec.CAP_UPDATE_UNAVAILABLE)
        u.check()
        assertTrue(u.acceptsUnavailable)
        // No answer keeps it; a later answer without the cap (a rollback) takes it back.
        server.answer = { throw IOException("offline") }
        u.check()
        assertEquals(UpdateState(UpdatePhase.UNAVAILABLE, 3), u.state)
        assertTrue(u.acceptsUnavailable)
        server.answer = { 503 to "" }
        server.caps = emptySet()
        u.check()
        assertFalse(u.acceptsUnavailable)
        assertEquals(UpdateState(UpdatePhase.UNAVAILABLE, 3), u.state)
    }

    /** A 4xx or a 200 that makes no sense is this box's problem, not an outage: still a failed check with its line. */
    @Test
    fun aRefusedOrUnreadableAnswerIsAFailedCheck() {
        for (answer in listOf<() -> Pair<Int, String>>({ 401 to "" }, { 400 to "" }, { 200 to "{}" })) {
            server.answer = answer
            val u = updater()
            u.check()
            assertEquals(UpdatePhase.FAILED, u.state.phase)
            assertEquals("check_failed", u.state.error?.code)
            assertTrue(u.state.error!!.message.length in 1..120)
        }
        assertEquals(0, server.downloads)
    }

    @Test
    fun aDownloadThatBreaksOrComesUpShortFailsAndLeavesNoFile() {
        server.failAfter = 4
        val broken = updater()
        broken.check()
        assertEquals("download_failed", broken.state.error?.code)
        assertEquals(4, broken.state.targetCode)
        assertFalse(apk.exists())

        server.failAfter = null
        server.body = apkBytes.copyOf(5)
        val short = updater()
        short.check()
        assertEquals("download_failed", short.state.error?.code)
        assertFalse(apk.exists())

        server.body = apkBytes + 1
        val long = updater()
        long.check()
        assertEquals("download_failed", long.state.error?.code)
        assertFalse(apk.exists())
    }

    @Test
    fun aFileThatDoesNotMatchItsChecksumIsDeleted() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", Sha256.hex("abc".toByteArray()))
        server.body = "bob updatE".toByteArray()
        val u = updater()
        u.check()
        assertEquals(UpdatePhase.FAILED, u.state.phase)
        assertEquals("hash_mismatch", u.state.error?.code)
        assertFalse(apk.exists())
    }

    @Test
    fun aBuildSignedByAnotherKeyIsDeleted() {
        device.apk = listOf(byteArrayOf(9, 9, 9))
        val u = updater()
        u.check()
        assertEquals("signature_mismatch", u.state.error?.code)
        assertFalse(apk.exists())
        device.apk = emptyList()
        val unsigned = updater()
        unsigned.check()
        assertEquals("signature_mismatch", unsigned.state.error?.code)
    }

    @Test
    fun nothingTheDeviceOrServerThrowsEscapesTheWorker() {
        server.answer = { throw IllegalStateException("bug") }
        val u = updater()
        u.check()
        assertEquals(UpdateState(UpdatePhase.UNAVAILABLE, 3), u.state)
        server.answer = { 200 to offerBody() }
        val throwing = object : UpdateDevice by device {
            override fun apkCerts(apk: File): List<ByteArray> = throw SecurityException("no")
        }
        val v = Updater(3, "0.1.3", apk, marker, server, throwing, clock = { now }, worker = { it.run() }, onState = { states += it })
        v.check()
        assertEquals("signature_mismatch", v.state.error?.code)
        assertFalse(apk.exists())
    }

    @Test
    fun verifyingTheBuildBlocksNeitherATapNorACheck() {
        val verifying = CountDownLatch(1)
        val release = CountDownLatch(1)
        val slow = object : UpdateDevice by device {
            override fun apkCerts(apk: File): List<ByteArray> {
                verifying.countDown()
                release.await(10, TimeUnit.SECONDS)
                return device.apkCerts(apk)
            }
        }
        val workers = ArrayList<Thread>()
        val u = Updater(3, "0.1.3", apk, marker, server, slow, clock = { now },
            worker = { r -> Thread(r).also { workers += it }.start() }, onState = {})
        u.check()
        assertTrue(verifying.await(5, TimeUnit.SECONDS))
        val answered = CountDownLatch(1)
        val caller = Thread {
            u.install() // the control service's main thread: a tap on "Install"
            u.check() // the control thread: check_update
            u.expire()
            answered.countDown()
        }
        try {
            caller.start()
            assertTrue("install() and check() answer while the 86 MB build is verified", answered.await(2, TimeUnit.SECONDS))
            assertEquals(UpdatePhase.DOWNLOADING, u.state.phase)
        } finally {
            release.countDown()
        }
        caller.join(5_000)
        workers.forEach { it.join(5_000) }
        assertEquals(UpdateState(UpdatePhase.READY, 3, 4, "0.2.0", 100), u.state)
        assertEquals(1, workers.size)
    }

    @Test
    fun certificatesMatchOnlyAsTheSameSet() {
        val a = byteArrayOf(1, 2, 3)
        val b = byteArrayOf(4, 5, 6)
        assertTrue(SigningCerts.same(listOf(a), listOf(a.copyOf())))
        assertTrue(SigningCerts.same(listOf(a, b), listOf(b.copyOf(), a.copyOf())))
        assertFalse(SigningCerts.same(listOf(a), listOf(b)))
        assertFalse(SigningCerts.same(listOf(a, b), listOf(a)))
        assertFalse(SigningCerts.same(emptyList(), emptyList()))
        assertFalse(SigningCerts.same(listOf(a), emptyList()))
    }

    @Test
    fun noRoomForTheDownloadSaysSoWithoutDownloading() {
        device.free = 5
        val u = updater()
        u.check()
        assertEquals("no_space", u.state.error?.code)
        assertEquals(0, server.downloads)
    }

    @Test
    fun theDownloadNeedsRoomForTheApkAndInstallersCopyOfIt() {
        // PackageInstaller stages a second full copy of the APK, and Android unpacks it beside the original.
        val needed = 2L * apkBytes.size + 16L * 1024 * 1024
        device.free = needed - 1
        val tight = updater()
        tight.check()
        assertEquals(UpdatePhase.FAILED, tight.state.phase)
        assertEquals(UpdateError("no_space", "Bob needs more free space for the update"), tight.state.error)
        assertEquals(0, server.downloads)
        device.free = needed
        val roomy = updater()
        roomy.check()
        assertEquals(UpdatePhase.READY, roomy.state.phase)
        assertEquals(1, server.downloads)
    }

    @Test
    fun aCheckWhileOneIsRunningStartsNoOther() {
        inline = false
        val u = updater()
        assertEquals(UpdatePhase.CHECKING, u.check())
        assertEquals(UpdatePhase.CHECKING, u.check())
        assertEquals(1, queued.size)
        queued.removeAt(0).run()
        assertEquals(UpdatePhase.READY, u.state.phase)
        assertEquals(listOf(3), server.checked)
    }

    @Test
    fun aReadyBuildIsNotDownloadedAgainOnTheNextCheck() {
        val u = ready()
        states.clear()
        u.check()
        assertEquals(1, server.downloads)
        assertEquals(listOf(UpdatePhase.CHECKING, UpdatePhase.READY), phases())
    }

    @Test
    fun installNeedsAReadyBuildAndRecordsTheTargetFirst() {
        val idle = updater()
        idle.install()
        assertEquals(emptyList<File>(), device.installs)
        val u = ready()
        u.install()
        assertEquals(UpdatePhase.INSTALLING, u.state.phase)
        assertEquals(listOf(apk), device.installs)
        assertEquals("4", marker.readText().trim())
    }

    @Test
    fun withoutInstallUnknownAppsBobSaysWhatToAllowAndChangesNothing() {
        device.allowed = false
        val u = ready()
        u.install()
        assertEquals(UpdatePhase.FAILED, u.state.phase)
        assertEquals(UpdateError("install_failed", "Allow Bob to install apps in the Portal's settings"), u.state.error)
        assertEquals(emptyList<File>(), device.installs)
        assertFalse(marker.exists())
        assertTrue("the verified build waits for the next try", apk.exists())
        // Allowed later: the next check offers the same build again without downloading it twice.
        device.allowed = true
        u.check()
        assertEquals(UpdatePhase.READY, u.state.phase)
        assertEquals(1, server.downloads)
    }

    @Test
    fun aCancelledInstallKeepsThisVersionAndIsNotReportedAsInstalled() {
        val u = ready()
        u.install()
        u.installResult(device.session, InstallResult.CANCELLED)
        assertEquals(UpdatePhase.FAILED, u.state.phase)
        assertEquals("install_cancelled", u.state.error?.code)
        assertEquals(3, u.state.current)
        assertFalse(marker.exists())
        val restarted = updater(current = 3)
        restarted.start()
        assertEquals(UpdatePhase.IDLE, restarted.state.phase)
    }

    @Test
    fun anInstallNobodyAnsweredIsGivenUpAndOfferedAgain() {
        val u = ready()
        u.install()
        states.clear()
        // HOME on Android's confirm dialog: no install status ever comes back.
        now += Updater.INSTALL_TIMEOUT_MS - 1
        u.expire()
        assertEquals(UpdatePhase.INSTALLING, u.check())
        assertEquals(emptyList<UpdateState>(), states)
        now += 1
        u.expire()
        assertEquals(listOf(UpdatePhase.FAILED, UpdatePhase.READY), phases())
        assertEquals("install_cancelled", states[0].error?.code)
        assertEquals(4, states[0].targetCode)
        assertEquals(UpdateState(UpdatePhase.READY, 3, 4, "0.2.0", 100), u.state)
        assertTrue("the verified build waits for another tap", apk.exists())
        assertTrue("a late confirm still reports installed", marker.exists())
        // A status for the attempt given up changes nothing.
        u.installResult(device.session, InstallResult.CANCELLED)
        assertEquals(UpdatePhase.READY, u.state.phase)
        u.install()
        assertEquals(UpdatePhase.INSTALLING, u.state.phase)
        assertEquals(2, device.installs.size)

        // The next check gives up a stuck install too, and offers the build again without a second download.
        now += Updater.INSTALL_TIMEOUT_MS
        states.clear()
        assertEquals(UpdatePhase.CHECKING, u.check())
        assertEquals("install_cancelled", states.first().error?.code)
        assertEquals(UpdateState(UpdatePhase.READY, 3, 4, "0.2.0", 100), u.state)
        assertEquals(1, server.downloads)
    }

    /** The review's case: a status from the attempt given up must never end the next one. */
    @Test
    fun aLateStatusFromAGivenUpInstallLeavesTheNextInstallAlone() {
        val u = ready()
        u.install() // attempt 1: its confirm dialog left with HOME
        val first = device.session
        now += Updater.INSTALL_TIMEOUT_MS
        u.expire() // given up, ready again
        u.install() // attempt 2: its dialog is up
        assertFalse("attempt 1's confirm dialog is not shown", u.current(first))
        assertTrue(u.current(device.session))
        u.installResult(first, InstallResult.CANCELLED) // attempt 1's session answers late
        u.installResult(first, InstallResult.FAILED)
        assertEquals(UpdatePhase.INSTALLING, u.state.phase)
        assertTrue("attempt 2 can still report installed", marker.exists())
        assertTrue(apk.exists())
        // Attempt 2's own word still counts.
        u.installResult(device.session, InstallResult.CANCELLED)
        assertEquals("install_cancelled", u.state.error?.code)
        assertFalse(u.current(device.session))
    }

    @Test
    fun aFailedInstallKeepsThisVersionAndDropsTheBuild() {
        val u = ready()
        u.install()
        u.installResult(device.session, InstallResult.FAILED)
        assertEquals("install_failed", u.state.error?.code)
        assertEquals(3, u.state.current)
        assertFalse(marker.exists())
        assertFalse(apk.exists())
        device.installThrows = true
        val v = ready(updater())
        v.install()
        assertEquals("install_failed", v.state.error?.code)
        assertFalse(marker.exists())
    }

    @Test
    fun theNewVersionReportsInstalledOnceAfterItStarts() {
        val u = ready()
        u.install()
        assertTrue(marker.exists())
        // Android replaced the app and started the new version.
        val after = updater(current = 4)
        after.start()
        assertEquals(UpdateState(UpdatePhase.INSTALLED, 4, 4, "0.1.4"), after.state)
        assertFalse(marker.exists())
        assertFalse(apk.exists())
        val again = updater(current = 4)
        again.start()
        assertEquals(UpdatePhase.IDLE, again.state.phase)
    }

    @Test
    fun installedStaysReportedUntilANewerBuildOrTheNextScheduledCheck() {
        marker.parentFile!!.mkdirs()
        marker.writeText("4")
        server.answer = { 204 to "" }
        val u = updater(current = 4)
        u.start()
        val installed = UpdateState(UpdatePhase.INSTALLED, 4, 4, "0.1.4")
        // The check on the first connect finds nothing newer: the server, which keeps only the latest update, still sees installed.
        u.check()
        assertEquals(listOf(UpdatePhase.INSTALLED, UpdatePhase.CHECKING, UpdatePhase.INSTALLED), phases())
        assertEquals(installed, u.state)
        server.answer = { 200 to offerBody(code = 4) }
        now += Updater.CHECK_EVERY_MS - 1
        u.check()
        assertEquals(installed, u.state)
        // The scheduled check CHECK_EVERY_MS after the new version started is back to idle.
        now += 1
        u.check()
        assertEquals(UpdateState(UpdatePhase.IDLE, 4), u.state)

        // A newer build ends the installed report at once.
        marker.writeText("4")
        val v = updater(current = 4)
        v.start()
        server.answer = { 200 to offerBody(code = 5) }
        v.check()
        assertEquals(UpdateState(UpdatePhase.READY, 4, 5, "0.2.0", 100), v.state)
        server.answer = { 204 to "" }
        v.check()
        assertEquals(UpdateState(UpdatePhase.IDLE, 4), v.state)
    }

    @Test
    fun aMarkerForAnotherVersionIsDropped() {
        marker.parentFile!!.mkdirs()
        marker.writeText("9")
        val u = updater(current = 4)
        u.start()
        assertEquals(UpdatePhase.IDLE, u.state.phase)
        assertFalse(marker.exists())
    }

    /** Row 27.1: a successful install starts the health window, and its verdict rides the installed state. */
    @Test
    fun aSuccessfulInstallStartsAHealthWindowAndReportsItsVerdict() {
        marker.parentFile!!.mkdirs()
        marker.writeText("4")
        val health = UpdateHealthMonitor(File(tmp.root, "files/update-health.json"), 4, now = { now })
        val u = Updater(4, "0.1.4", apk, marker, server, device, clock = { now }, worker = { it.run() },
            onState = { states += it }, health = health)
        u.start(emptyList())
        assertEquals(UpdateState(UpdatePhase.INSTALLED, 4, 4, "0.1.4", health = UpdateHealth(HealthState.CHECKING)), u.state)
        assertTrue(u.healthPending())
        now += 30_000
        u.welcome()
        assertEquals(UpdateHealth(HealthState.CHECKING), u.state.health)
        now += UpdateHealthMonitor.CRASH_FREE_MS - 30_000
        u.healthTick(emptyList())
        assertEquals(UpdateHealth(HealthState.OK), u.state.health)
        assertEquals(UpdatePhase.INSTALLED, u.state.phase)
        assertFalse(u.healthPending())
        assertEquals(UpdateHealth(HealthState.OK), states.last().health)
    }

    @Test
    fun aNewCrashDuringTheHealthWindowIsReportedOnTheInstalledState() {
        marker.parentFile!!.mkdirs()
        marker.writeText("4")
        val health = UpdateHealthMonitor(File(tmp.root, "files/update-health.json"), 4, now = { now })
        val u = Updater(4, "0.1.4", apk, marker, server, device, clock = { now }, worker = { it.run() },
            onState = { states += it }, health = health)
        val before = CrashItem("2026-12-01T00:00:00.000Z", CrashLog.UI, "OldFailure", "")
        val crash = CrashItem("2026-12-05T00:00:00.000Z", CrashLog.UI, "NewFailure", "")
        u.start(listOf(before))
        now += 1_000
        u.healthTick(listOf(before, crash))
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.CRASH), u.state.health)
        assertFalse(u.healthPending())
        assertEquals(UpdateHealth(HealthState.FAILED, HealthReason.CRASH), health.health)
    }

    @Test
    fun packageInstallerStatusesMapToTheContractsOutcomes() {
        assertEquals(InstallResult.SUCCESS, InstallResult.of(PackageInstaller.STATUS_SUCCESS))
        assertEquals(InstallResult.CANCELLED, InstallResult.of(PackageInstaller.STATUS_FAILURE_ABORTED))
        for (s in listOf(PackageInstaller.STATUS_FAILURE, PackageInstaller.STATUS_FAILURE_BLOCKED, PackageInstaller.STATUS_FAILURE_INVALID,
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_STORAGE, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE, 99)) {
            assertEquals("status $s", InstallResult.FAILED, InstallResult.of(s))
        }
        assertNull(InstallResult.of(PackageInstaller.STATUS_PENDING_USER_ACTION))
    }

    @Test
    fun everyErrorMessageIsShortAndHasNoUrl() {
        val codes = HashSet<String>()
        server.answer = { 401 to "" }
        updater().check(); codes += states.last().error!!.code
        server.answer = { 200 to offerBody() }
        device.free = 1; updater().check(); codes += states.last().error!!.code
        device.free = 1L shl 30
        server.failAfter = 1; updater().check(); codes += states.last().error!!.code
        server.failAfter = null
        for (s in states.mapNotNull { it.error }) assertTrue(s.message, s.message.length in 1..120 && !s.message.contains("http"))
        assertEquals(setOf("check_failed", "no_space", "download_failed"), codes)
    }
}
