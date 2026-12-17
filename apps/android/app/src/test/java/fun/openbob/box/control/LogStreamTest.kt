package `fun`.openbob.box.control

import `fun`.openbob.box.control.ControlCodecTest.Companion.matchFixture
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LogStreamTest {
    private val token = "olxd_" + "A1b2_C3-".repeat(5) + "xyz"
    private val logId = "lg_0123456789abcdef0123"

    private fun payload(frame: String): JsonObject = Json.parseToJsonElement(frame).jsonObject["payload"]!!.jsonObject
    private fun lines(frame: String): List<String> = payload(frame)["lines"]!!.jsonArray.map { (it as JsonPrimitive).content }
    private fun seq(frame: String): Int = (payload(frame)["seq"] as JsonPrimitive).content.toInt()
    private fun done(frame: String): Boolean = (payload(frame)["done"] as JsonPrimitive).content.toBoolean()
    private fun reason(frame: String): String? = (payload(frame)["reason"] as JsonPrimitive?)?.content

    private fun stream(seconds: Int = 300, bytes: Int = 262_144) = LogStream(seconds, bytes, startedAtMs = 0, newId = { logId })

    @Test
    fun tokensBearersUrlsAndEmailsAreRedacted() {
        val cases = mapOf(
            "pair ok token=$token" to "pair ok token=[redacted]",
            "auth Bearer abc.DEF-123_x ok" to "auth [redacted] ok",
            "auth bearer   abc" to "auth [redacted]",
            "get https://api.heybob.xyz/v2/device/selfie/x?t=1 done" to "get [redacted] done",
            "open wss://api.heybob.xyz/v2/cardputer" to "open [redacted]",
            "dev ws://192.0.2.20:7444/v2/device/control up" to "dev [redacted] up",
            "plain HTTP://Example.test/a" to "plain [redacted]",
            "mail to someone.Name+tag@example.co.uk now" to "mail to [redacted] now",
            "url with a token https://x.test/?k=$token" to "url with a token [redacted]",
            "two olxd_abc and olxd_ alone" to "two [redacted] and [redacted] alone",
        )
        for ((raw, safe) in cases) assertEquals(raw, safe, Redact.line(raw))
        val plain = "11-26 22:31:43.316 I/BobBox  ( 4242): control command name=ping ok=true ms=3"
        assertEquals(plain, Redact.line(plain))
    }

    @Test
    fun aLongLineIsCutTo512CharactersAfterRedaction() {
        assertEquals(512, Redact.line("x".repeat(600)).length)
        assertEquals(512, Redact.line("x".repeat(512)).length)
        // A token across the cut is redacted first, so no part of it is left.
        val straddling = "a".repeat(500) + token
        assertEquals("a".repeat(500) + "[redacted]", Redact.line(straddling))
        // Never half a surrogate pair at the end.
        val emoji = "a".repeat(511) + "😀" + "b"
        assertEquals("a".repeat(511), Redact.line(emoji))
    }

    @Test
    fun linesGoUpInFramesUnderTheLimitWithSeqCountingUp() {
        val s = stream()
        val frames = ArrayList<String>()
        val sent = ArrayList<String>()
        for (i in 0 until 400) {
            val raw = "11-26 22:31:43.316 I/BobBox  ( 4242): line $i " + "z".repeat(i % 300) + " $token"
            sent += Redact.line(raw)
            frames += s.add(raw, nowMs = i.toLong())
        }
        frames += s.tick(nowMs = 1_000)
        assertTrue("400 lines of up to ~370 bytes need several frames", frames.size > 10)
        frames.forEachIndexed { i, f ->
            assertTrue(f, f.toByteArray().size <= ControlCodec.LIMIT_BYTES)
            assertEquals(i, seq(f))
            assertFalse(done(f))
            assertEquals(f, null, reason(f))
            assertFalse(f, f.contains("olxd_"))
        }
        assertEquals(sent, frames.flatMap(::lines))
        // A batch went up only because the next line no longer fitted beside it.
        for (i in 0 until frames.size - 1) {
            val next = lines(frames[i + 1]).first()
            assertTrue(ControlCodec.log(seq(frames[i]), lines(frames[i]) + next, false, id = logId).toByteArray().size > ControlCodec.LIMIT_BYTES)
        }
        assertEquals(400, s.lines)
    }

    @Test
    fun aTickSendsWhatIsWaitingAndNothingWhenNothingIs() {
        val s = stream()
        assertEquals(emptyList<String>(), s.add("one", 0))
        assertEquals(emptyList<String>(), s.add("two", 10))
        val frames = s.tick(1_000)
        assertEquals(1, frames.size)
        assertEquals(listOf("one", "two"), lines(frames.single()))
        assertEquals(emptyList<String>(), s.tick(2_000))
        assertEquals(1, seq(s.add("three", 2_100).ifEmpty { s.tick(3_000) }.single()))
    }

    @Test
    fun theTimeCapEndsTheStreamWithReasonTime() {
        val s = stream(seconds = 2)
        s.add("early", 100)
        val frames = s.tick(2_000)
        assertEquals(2, frames.size)
        assertEquals(listOf("early"), lines(frames[0]))
        assertTrue(done(frames[1]))
        assertEquals("time", reason(frames[1]))
        assertEquals(emptyList<String>(), lines(frames[1]))
        assertEquals(1, seq(frames[1]))
        assertTrue(s.done)
        assertEquals(emptyList<String>(), s.add("late", 2_100))
        assertEquals(emptyList<String>(), s.tick(3_000))
        // A line that arrives after the cap ends it too.
        val t = stream(seconds = 1)
        val late = t.add("late", 1_000)
        assertEquals("time", reason(late.single()))
    }

    @Test
    fun theByteCapEndsTheStreamBeforeALineWouldPassIt() {
        val s = stream(bytes = 1024)
        val frames = ArrayList<String>()
        for (i in 0 until 20) frames += s.add("y".repeat(100), i.toLong())
        assertTrue(s.done)
        val last = frames.last()
        assertTrue(done(last))
        assertEquals("bytes", reason(last))
        val text = frames.flatMap(::lines)
        assertEquals(10, text.size)
        assertTrue(text.sumOf { it.toByteArray().size } <= 1024)
        assertEquals(1000L, s.bytes)
    }

    @Test
    fun stopSendsWhatIsWaitingThenTheDoneFrameOnce() {
        val s = stream()
        s.add("a", 0)
        val frames = s.finish(LogStream.STOPPED)
        assertEquals(2, frames.size)
        assertEquals(listOf(0, 1), frames.map(::seq))
        assertEquals(listOf("v", "type", "id", "payload"), Json.parseToJsonElement(frames[1]).jsonObject.keys.toList())
        assertEquals(listOf("seq", "lines", "done", "reason"), payload(frames[1]).keys.toList())
        assertEquals(listOf("seq", "lines", "done"), payload(frames[0]).keys.toList())
        assertEquals("stopped", reason(frames[1]))
        assertEquals(emptyList<String>(), s.finish(LogStream.STOPPED))
        // Nothing waiting: only the done frame.
        val e = stream().finish(LogStream.ERROR)
        assertEquals(1, e.size)
        assertEquals(0, seq(e.single()))
        assertEquals("error", reason(e.single()))
    }

    @Test
    fun logcatsBufferSeparatorsAreNotBobsLines() {
        val s = stream()
        s.add("--------- beginning of main", 0)
        s.add("--------- beginning of crash", 0)
        s.add("real", 0)
        assertEquals(listOf("real"), lines(s.tick(1_000).single()))
        assertEquals(1, s.lines)
    }

    @Test
    fun logcatFollowsFromNowAndDumpsTheLastLines() {
        assertEquals(listOf("logcat", "-v", "time", "-T", "1795732303.316"), Logcat.followArgs(1_795_732_303_316))
        assertEquals(listOf("logcat", "-v", "time", "-T", "1795732303.005"), Logcat.followArgs(1_795_732_303_005))
        assertEquals(listOf("logcat", "-d", "-v", "time", "-t", "4000"), Logcat.dumpArgs(4000))
    }

    /** The box's log frames: src/test/resources/control/log*.json (UPDATE_WIRE_FIXTURES=1 writes them). */
    @Test
    fun committedLogFixturesMatchWhatTheBoxSends() {
        val s = stream()
        s.add("11-26 22:31:43.316 I/BobBox  ( 4242): control connected", 0)
        s.add("11-26 22:31:44.020 W/BobBox  ( 4242): socket failed status=0 url=wss://api.heybob.xyz/v2/cardputer", 10)
        matchFixture("log", s.tick(1_000).single())
        matchFixture("log-done", s.finish(LogStream.TIME).single())
    }
}
