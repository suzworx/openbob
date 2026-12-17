package `fun`.openbob.box.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class CrashLogTest {
    @get:Rule val tmp = TemporaryFolder()

    /** 2026-11-26T22:31:43.000Z, the contract's example. */
    private val at = 1_795_732_303_000L

    private fun frame(cls: String, method: String, line: Int) = StackTraceElement(cls, method, "$cls.kt", line)

    private fun crash(message: String = "token olxd_secret for someone@example.com", vararg frames: StackTraceElement): Throwable =
        IllegalStateException(message).apply { stackTrace = arrayOf(*frames) }

    @Test
    fun aRecordNamesTheClassAndBobsFirstFrameButNeverTheMessage() {
        val error = crash(frames = arrayOf(frame("kotlinx.coroutines.Dispatch", "run", 10), frame("fun.openbob.box.BoxController", "dispatch", 240),
            frame("fun.openbob.box.MainActivity", "onCreate", 7)))
        val item = CrashLog.item(error, CrashLog.UI, at)
        assertEquals(CrashItem("2026-11-26T22:31:43.000Z", "ui", "IllegalStateException", "fun.openbob.box.BoxController.dispatch:240"), item)
        assertFalse(item.toString().contains("olxd_") || item.toString().contains("@"))
    }

    @Test
    fun theFrameComesFromACauseWhenTheTopHasNoneOfBobsAndIsEmptyWhenNothingIs() {
        val cause = crash(frames = arrayOf(frame("fun.openbob.box.control.ControlService", "connect", 12)))
        val top = RuntimeException("wrapped", cause).apply { stackTrace = arrayOf(frame("java.lang.Thread", "run", 1)) }
        assertEquals("fun.openbob.box.control.ControlService.connect:12", CrashLog.item(top, CrashLog.CONTROL, at).frame)
        assertEquals("", CrashLog.item(crash(frames = arrayOf(frame("android.os.Looper", "loop", 3))), CrashLog.UI, at).frame)
        // A look-alike package is not Bob's.
        assertEquals("", CrashLog.item(crash(frames = arrayOf(frame("fun.openbob.boxer.X", "y", 1))), CrashLog.UI, at).frame)
    }

    @Test
    fun namesAndFramesAreCappedAndAnAnonymousClassStillHasAName() {
        val long = crash(frames = arrayOf(frame("fun.openbob.box." + "Deep".repeat(60), "m".repeat(40), 1)))
        assertEquals(160, CrashLog.item(long, CrashLog.UI, at).frame.length)
        val anonymous = object : Exception("x") {}.apply { stackTrace = emptyArray() }
        val name = CrashLog.item(anonymous, CrashLog.UI, at).exception
        assertTrue(name, name.isNotEmpty() && name.length <= 80 && !name.contains('.'))
        assertEquals("2026-11-26T22:31:43.316Z", CrashLog.iso(at + 316))
        assertEquals("1970-01-01T00:00:00.000Z", CrashLog.iso(0))
    }

    @Test
    fun recordsAreReadNewestFirstAndOnlyTheNewestTenAreKept() {
        val dir = CrashLog.dir(tmp.root)
        for (i in 0 until 12) {
            val process = if (i % 2 == 0) CrashLog.UI else CrashLog.CONTROL
            assertTrue(CrashLog.record(dir, crash(frames = arrayOf(frame("fun.openbob.box.A", "b", i))), process, at + i * 1_000L))
        }
        val items = CrashLog.read(dir)
        assertEquals(10, items.size)
        assertEquals((11 downTo 2).map { "fun.openbob.box.A.b:$it" }, items.map { it.frame })
        assertEquals(CrashLog.CONTROL, items.first().process)
        assertEquals(10, dir.listFiles()!!.size)
    }

    @Test
    fun aDamagedOrHalfWrittenFileIsSkipped() {
        val dir = CrashLog.dir(tmp.root)
        CrashLog.record(dir, crash(frames = arrayOf(frame("fun.openbob.box.A", "b", 1))), CrashLog.UI, at)
        File(dir, "0000000000001-ui.json").writeText("{not json")
        File(dir, "9999999999999-ui.json.tmp").writeText("{}")
        File(dir, "9999999999998-ui.json").writeText("""{"at":"x","process":"ui"}""")
        assertEquals(listOf("fun.openbob.box.A.b:1"), CrashLog.read(dir).map { it.frame })
        assertEquals(emptyList<CrashItem>(), CrashLog.read(File(tmp.root, "none")))
    }

    @Test
    fun recordingNeverThrows() {
        val notADir = tmp.newFile("crashes")
        assertFalse(CrashLog.record(notADir, crash(), CrashLog.UI, at))
    }

    @Test
    fun theHandlerRecordsThenHandsTheCrashOn() {
        val dir = CrashLog.dir(tmp.root)
        val handed = ArrayList<Throwable>()
        val handler = CrashLog.handler({ dir }, CrashLog.CONTROL, now = { at }) { _, e -> handed += e }
        val error = crash(frames = arrayOf(frame("fun.openbob.box.control.Updater", "check", 9)))
        handler.uncaughtException(Thread.currentThread(), error)
        assertSame(error, handed.single())
        assertEquals(listOf(CrashItem("2026-11-26T22:31:43.000Z", "control", "IllegalStateException", "fun.openbob.box.control.Updater.check:9")),
            CrashLog.read(dir))
        // Recording that fails still hands it on.
        val broken = CrashLog.handler({ error("no files dir") }, CrashLog.UI) { _, e -> handed += e }
        broken.uncaughtException(Thread.currentThread(), error)
        assertEquals(2, handed.size)
    }
}
