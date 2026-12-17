package `fun`.openbob.box

import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.OsStore
import `fun`.openbob.box.os.VoiceCommands
import `fun`.openbob.box.wire.AnnounceAction
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.OsReport
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Every client message the Portal sends, checked for shape and size. With UPDATE_WIRE_FIXTURES=1 the
 * messages are written to src/test/resources/wire/, where apps/api/tests/contract/android-wire.test.ts
 * parses each with the server's ClientControlDtoSchema.
 */
class MessagesTest {
    private val turn = "turn_0123456789abcdef0123"
    private val samples = linkedMapOf(
        "hello" to Messages.hello(),
        "pair_request" to Messages.pairRequest("PortalGo", "0.1.0", "0123456789abcdef0123456789abcdef", null),
        "pair_request_resume" to Messages.pairRequest("PortalGo", "0.1.0", "0123456789abcdef0123456789abcdef", "3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f"),
        "turn_start" to Messages.turnStart(turn, null),
        "turn_start_bob" to Messages.turnStart(turn, "bob"),
        // A typed turn (welcome's typed_turn): a Games tile speaks for the person.
        "turn_start_typed" to Messages.turnStart(turn, "bob", "Let's play Animal Riddles"),
        // A Games tile names its game, so the server forces start_game with it.
        "turn_start_game" to Messages.turnStart(turn, "bob", "Let's play Animal Riddles!", "animal_riddles"),
        "turn_end" to Messages.turnEnd(turn, 41),
        "cancel" to Messages.cancel(turn),
        "cancel_no_turn" to Messages.cancel(null),
        // Row 42.1 B1: a local picture ask, on the turn that heard it (a listed subject, never the raw sentence).
        "picture_ask" to Messages.pictureAsk(turn, "red panda"),
        "announce_ack" to Messages.announceAck("tmr_0123456789", AnnounceAction.DISMISSED),
        "announce_ack_missed" to Messages.announceAck("tmr_0123456789", AnnounceAction.MISSED),
        "device_state" to Messages.deviceState(7, false, DeviceMode.WAKE, true, 84, true, "0.1.0"),
        "device_state_no_battery" to Messages.deviceState(5, true, DeviceMode.PTT, false, null, null, "0.1.0"),
        // For a server that answered os_settings: Mic off over hands-free (the wire's mode stays wake), a guest at the box,
        // the camera held off.
        "device_state_os" to Messages.deviceState(7, false, DeviceMode.WAKE, false, 84, true, "0.1.0",
            OsReport(micOff = true, silent = false, dndUntilMs = null, guest = true, cameraOff = true)),
        // Silent with a timed do not disturb, the household at the box.
        "device_state_os_timed" to Messages.deviceState(4, false, DeviceMode.PTT, true, null, null, "0.1.0",
            OsReport(micOff = false, silent = true, dndUntilMs = 4_102_444_800_000, guest = false, personality = Personality.GENTLE)),
        // The box's answer to one server ui (D-24.1-c): taken, and refused with Bob's fixed line.
        "ui_result" to Messages.uiResult("app:time:timers", ok = true, line = null),
        "ui_result_refused" to Messages.uiResult("privacy", ok = false, line = "For privacy, turn me back on with a tap"),
    )

    @Test
    fun everyMessageIsAnEnvelopeUnderTheControlLimit() {
        for ((name, text) in samples) {
            val obj = Json.parseToJsonElement(text).jsonObject
            assertEquals(name, JsonPrimitive(1), obj["v"])
            assertTrue(name, obj["id"].toString().trim('"').matches(Regex("^[A-Za-z0-9_-]{8,64}$")))
            assertTrue(name, obj["payload"] is JsonObject)
            assertTrue(name, text.toByteArray().size <= Messages.CONTROL_LIMIT_BYTES)
        }
    }

    @Test
    fun helloAsksForMp3AndAdvertisesTheCaps() {
        val payload = Json.parseToJsonElement(Messages.hello()).jsonObject["payload"]!!.jsonObject
        assertEquals("2", payload["format_id"].toString())
        // Never a firmware version: BOB_MIN_FW_VERSION must not gate the APK.
        assertEquals(null, payload["fw_version"])
        assertTrue(payload["caps"].toString().contains("end_of_turn"))
    }

    /** apps/api/tests/contract/android-wire.test.ts holds this exact list. */
    @Test
    fun helloAdvertisesTheFullCapsList() {
        assertEquals(listOf("reply_text", "assistant_name", "end_of_turn", "express", "scene", "timers_state", "selfie", "announce", "os_settings", "typed_turn", "ui", "transcript", "ui_result", "voice_commands", "pair_resume", "picture", "game", "picture_ask"),
            Messages.CAPS)
        assertEquals("row 42.1 B1: the 18th cap", 18, Messages.CAPS.size)
        assertTrue("D-25.2-b: the box takes voice_commands", samples.getValue("hello").contains("\"voice_commands\""))
        assertTrue(samples.getValue("hello").contains("\"ui\""))
        assertTrue("D-24.1-g: the box answers every ui", samples.getValue("hello").contains("\"ui_result\""))
        assertTrue(samples.getValue("hello").contains("\"os_settings\""))
        assertTrue(samples.getValue("hello").contains("\"selfie\""))
        assertTrue(samples.getValue("hello").contains("\"announce\""))
        assertTrue("I-42.5-e: the box takes picture", samples.getValue("hello").contains("\"picture\""))
        assertTrue("E-9.1-e3: the box takes game", samples.getValue("hello").contains("\"game\""))
        assertTrue("row 42.1 B1: the box offers a local picture ask", samples.getValue("hello").contains("\"picture_ask\""))
    }

    /**
     * Row 42.1 B1: picture_ask is strict, in the contract's key order, carries the turn's ref, and caps the subject at
     * 60 characters. The wire's version is protocol-base.ts V2_VERSION (1), as every other control.
     */
    @Test
    fun pictureAskIsStrictAndCarriesTheTurn() {
        val text = Messages.pictureAsk(turn, "red panda")
        val obj = Json.parseToJsonElement(text).jsonObject
        assertEquals(listOf("v", "type", "id", "turn_ref", "payload"), obj.keys.toList())
        assertEquals(JsonPrimitive(1), obj["v"])
        assertEquals("\"picture_ask\"", obj["type"].toString())
        assertEquals("\"$turn\"", obj["turn_ref"].toString())
        val payload = obj["payload"]!!.jsonObject
        assertEquals(listOf("query"), payload.keys.toList())
        assertEquals("\"red panda\"", payload["query"].toString())
        assertTrue(text, text.toByteArray().size <= Messages.CONTROL_LIMIT_BYTES)
        // The subject never goes past its 60 characters, even if a caller hands it more.
        val long = Json.parseToJsonElement(Messages.pictureAsk(turn, "x".repeat(80))).jsonObject["payload"]!!.jsonObject
        assertEquals(60, long["query"].toString().trim('"').length)
    }

    /** wire/server/picture.json is the server's own fixture (android-wire.test.ts parses it with ServerControlDtoSchema). */
    private val pictureFixture = File("src/test/resources/wire/server/picture.json").readText().trim()

    private fun pictureWith(key: String, value: Any): Server? {
        val obj = Json.parseToJsonElement(pictureFixture).jsonObject
        val payload = JsonObject(obj["payload"]!!.jsonObject + (key to if (value is Number) JsonPrimitive(value) else JsonPrimitive(value.toString())))
        return Messages.parse(JsonObject(obj + ("payload" to payload)).toString())
    }

    @Test
    fun parsesTheSharedPictureFixture() {
        assertEquals(Server.Picture("3b7e2c9a-1f4d-4e8b-9a6c-5d2e8f1a7b40", "A red panda", "Pixabay", 15, Server.Picture.Layout.FULL),
            Messages.parse(pictureFixture))
        assertEquals(Server.Picture.Layout.CLUE, (pictureWith("layout", "clue") as Server.Picture).layout)
        assertEquals(60, (pictureWith("caption", "x".repeat(60)) as Server.Picture).caption.length)
        // Characters, not UTF-16 units: 60 pandas (U+1F43C, two units each) fit.
        val panda = String(Character.toChars(0x1F43C))
        assertEquals(panda.repeat(60), (pictureWith("caption", panda.repeat(60)) as Server.Picture).caption)
        assertEquals(panda.repeat(40), (pictureWith("source", panda.repeat(40)) as Server.Picture).source)
        assertEquals(1, (pictureWith("seconds", 1) as Server.Picture).seconds)
        assertEquals(30, (pictureWith("seconds", 30) as Server.Picture).seconds)
    }

    @Test
    fun dropsAPictureOutsideItsBounds() {
        val dropped = Server.Other("picture")
        assertEquals(dropped, pictureWith("caption", "x".repeat(61)))
        assertEquals(dropped, pictureWith("caption", ""))
        assertEquals(dropped, pictureWith("source", "x".repeat(41)))
        val panda = String(Character.toChars(0x1F43C))
        assertEquals(dropped, pictureWith("caption", panda.repeat(61)))
        assertEquals(dropped, pictureWith("source", panda.repeat(41)))
        assertEquals(dropped, pictureWith("seconds", 0))
        assertEquals(dropped, pictureWith("seconds", 31))
        assertEquals(dropped, pictureWith("seconds", 2.5))
        assertEquals(dropped, pictureWith("layout", "wide"))
        assertEquals(dropped, pictureWith("picture_id", "pict_1234567890"))
        assertEquals(dropped, pictureWith("picture_id", "../selfie_0123456789abcdef0123"))
        // I-42.5-e2: a string "15" is not a number; the server never sends one.
        assertEquals(dropped, pictureWith("seconds", "15"))
    }

    /** I-42.5-e2: picture_id is zod's uuid: version nibble 1-8, variant 8/9/a/b, or the nil and max uuids. */
    @Test
    fun pictureIdMatchesZodUuid() {
        val dropped = Server.Other("picture")
        for (id in listOf("3b7e2c9a-1f4d-1e8b-8a6c-5d2e8f1a7b40", "3B7E2C9A-1F4D-8E8B-BA6C-5D2E8F1A7B40",
            "00000000-0000-0000-0000-000000000000", "ffffffff-ffff-ffff-ffff-ffffffffffff")) {
            assertEquals(id, (pictureWith("picture_id", id) as Server.Picture).pictureId)
        }
        for (id in listOf("3b7e2c9a-1f4d-0e8b-9a6c-5d2e8f1a7b40", "3b7e2c9a-1f4d-9e8b-9a6c-5d2e8f1a7b40",
            "3b7e2c9a-1f4d-4e8b-7a6c-5d2e8f1a7b40", "3b7e2c9a-1f4d-4e8b-ca6c-5d2e8f1a7b40")) {
            assertEquals(id, dropped, pictureWith("picture_id", id))
        }
    }

    /** wire/server/game_{playing,paused,ended}.json are the server's own fixtures (android-wire.test.ts parses them too). */
    private fun gameFixture(name: String) = File("src/test/resources/wire/server/$name.json").readText().trim()

    private fun gameWith(key: String, value: Any?): Server? {
        val obj = Json.parseToJsonElement(gameFixture("game_playing")).jsonObject
        val payload = JsonObject(obj["payload"]!!.jsonObject + (key to if (value is Number) JsonPrimitive(value) else JsonPrimitive(value.toString())))
        return Messages.parse(JsonObject(obj + ("payload" to payload)).toString())
    }

    /** E-9.1-e3: the box reads the server's game state, one fixture per status, into Server.Game. */
    @Test
    fun parsesTheSharedGameFixtures() {
        assertEquals(Server.Game(Server.Game.Status.PLAYING, listOf(2, 1, 0), 2, "animal_riddles"),
            Messages.parse(gameFixture("game_playing")))
        assertEquals(Server.Game(Server.Game.Status.PAUSED, listOf(4, 6), 0, "simon_says"),
            Messages.parse(gameFixture("game_paused")))
        // No turn once the game is over: turn_index is null, not a stale index.
        assertEquals(Server.Game(Server.Game.Status.ENDED, listOf(7, 5), null, "pictionary"),
            Messages.parse(gameFixture("game_ended")))
    }

    /** The bounds GamePayloadSchema holds (game-message-contract.test.ts asserts the same ones on the server). */
    @Test
    fun dropsAGameOutsideItsBounds() {
        val dropped = Server.Other("game")
        assertEquals(dropped, gameWith("status", "active"))
        assertEquals(dropped, gameWith("status", "over"))
        assertEquals(dropped, gameWith("status", 7))
        // Six scores is the whole scoreboard (GAME_MAX_PLAYERS); a string is not a score.
        assertEquals(dropped, gameWith("scores", "2,1,0"))
        assertEquals(dropped, Messages.parse(
            """{"v":1,"type":"game","id":"gmst_4f2a9c1e7b3d5a8e6c0f","payload":{"status":"playing","scores":[0,1,2,3,4,5,6],"turn_index":2,"game":"animal_riddles"}}"""))
        assertEquals(dropped, gameWith("turn_index", -1))
        assertEquals(dropped, gameWith("turn_index", "2"))
        assertEquals(dropped, gameWith("game", "a".repeat(41)))
        assertEquals(dropped, gameWith("game", "Animal_Riddles"))
        assertEquals(dropped, gameWith("game", "animal-riddles"))
        assertEquals(dropped, gameWith("game", ""))
    }

    /** A fired timer or alarm (workflow-timer-ring.ts), a reminder (spoken), and what the box answers: announce_ack. */
    @Test
    fun parsesAnnounceAndRefusesAnIdItCouldNotAck() {
        fun announce(payload: String) = Messages.parse("""{"v":1,"type":"announce","id":"annc_0123456789abcdef0123","payload":$payload}""")
        assertEquals(Server.Announce("tm_0123456789abcdef", "timer", "Pasta", ring = true, expiresAtMs = 4_102_444_800_000),
            announce("""{"announce_id":"tm_0123456789abcdef","kind":"timer","title":"Pasta","body":"","ring":true,"expires_at":4102444800000}"""))
        assertEquals(Server.Announce("rm_0123456789abcdef_1790000000000", "reminder", "Take the bins out", ring = false, expiresAtMs = 4_102_444_800_000),
            announce("""{"announce_id":"rm_0123456789abcdef_1790000000000","kind":"reminder","title":"Take the bins out","body":"Early","ring":false,"expires_at":4102444800000}"""))
        // Urgent and baby are the server's too (E-11.1-a); a kind outside its six is dropped.
        for (kind in listOf("notice", "urgent", "baby")) {
            assertEquals(Server.Announce("an_0123456789abcdef", kind, "Door", ring = false, expiresAtMs = 1),
                announce("""{"announce_id":"an_0123456789abcdef","kind":"$kind","title":"Door","body":"","ring":false,"expires_at":1}"""))
        }
        assertEquals(Server.Other("announce"),
            announce("""{"announce_id":"an_0123456789abcdef","kind":"doorbell","title":"Door","body":"","ring":false,"expires_at":1}"""))
        // An expiry that is missing or not a whole number reads as none.
        assertEquals(Server.Announce("tm_0123456789abcdef", "timer", "Pasta", ring = true),
            announce("""{"announce_id":"tm_0123456789abcdef","kind":"timer","title":"Pasta","body":"","ring":true}"""))
        assertEquals(Server.Announce("tm_0123456789abcdef", "timer", "Pasta", ring = true),
            announce("""{"announce_id":"tm_0123456789abcdef","kind":"timer","title":"Pasta","body":"","ring":true,"expires_at":"soon"}"""))
        // The ack echoes the id: one the server's AnnounceIdSchema would refuse, or none, is never taken.
        for (bad in listOf("tm_1", "tm_0123456789/abcdef", "a".repeat(61), "tm 0123456789")) {
            assertEquals(bad, Server.Other("announce"), announce("""{"announce_id":"$bad","kind":"timer","title":"Pasta","body":"","ring":true,"expires_at":1}"""))
        }
        assertEquals(Server.Other("announce"), announce("""{"kind":"timer","title":"Pasta","body":"","ring":true,"expires_at":1}"""))
        assertEquals(Server.Other("announce"), announce("""{"announce_id":"tm_0123456789abcdef","title":"Pasta","body":"","ring":true,"expires_at":1}"""))
        // Without its ring flag it does not ring.
        assertEquals(Server.Announce("tm_0123456789abcdef", "timer", "Pasta", ring = false, expiresAtMs = 1),
            announce("""{"announce_id":"tm_0123456789abcdef","kind":"timer","title":"Pasta","body":"","expires_at":1}"""))
    }

    /** pair_resumed carries the server's expiry as an ISO time; missing or unreadable reads as 0 (none). */
    @Test
    fun parsesPairResumedWithItsExpiry() {
        val pid = "3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f"
        fun resumed(payload: String) = Messages.parse("""{"v":1,"type":"pair_resumed","id":"presm_0123456789abcdef","payload":$payload}""")
        assertEquals(Server.PairResumed(pid, 4_102_444_800_000), resumed("""{"pairing_id":"$pid","expires_at":"2100-01-01T00:00:00.000Z"}"""))
        assertEquals(Server.PairResumed(pid, 0), resumed("""{"pairing_id":"$pid"}"""))
        assertEquals(Server.PairResumed(pid, 0), resumed("""{"pairing_id":"$pid","expires_at":"soon"}"""))
    }

    @Test
    fun announceAckCarriesTheIdAndHowTheRingEnded() {
        for ((name, action) in listOf("announce_ack" to "dismissed", "announce_ack_missed" to "missed")) {
            val payload = Json.parseToJsonElement(samples.getValue(name)).jsonObject["payload"]!!.jsonObject
            assertEquals(name, listOf("announce_id", "action"), payload.keys.toList())
            assertEquals(name, JsonPrimitive("tmr_0123456789"), payload["announce_id"])
            assertEquals(name, JsonPrimitive(action), payload["action"])
        }
    }

    @Test
    fun parsesTheSelfieMessageAndRefusesABadId() {
        fun selfie(payload: String) = Messages.parse("""{"v":1,"type":"selfie","id":"slfi_0123456789abcdef0123","payload":$payload}""")
        val id = "selfie_0123456789abcdef0123"
        assertEquals(Server.Selfie(id, countdownS = 3, previewS = 4), selfie("""{"selfie_id":"$id","countdown_s":3,"preview_s":4}"""))
        assertEquals(Server.Selfie(id, countdownS = 5, previewS = 2), selfie("""{"selfie_id":"$id","countdown_s":5,"preview_s":2}"""))
        // The control channel's take_selfie carries no timings: it takes these, as a selfie without them does.
        assertEquals(Server.Selfie(id, Server.Selfie.COUNTDOWN_S, Server.Selfie.PREVIEW_S), selfie("""{"selfie_id":"$id"}"""))
        assertEquals(3 to 4, Server.Selfie.COUNTDOWN_S to Server.Selfie.PREVIEW_S)
        // Not the server's id (20 lowercase hex), or none: the box never posts to a made-up id.
        for (bad in listOf("selfie_0123456789ABCDEF0123", "selfie_0123", "turn_0123456789abcdef0123", "selfie_0123456789abcdef0123/x")) {
            assertEquals(bad, Server.Other("selfie"), selfie("""{"selfie_id":"$bad","countdown_s":3,"preview_s":4}"""))
        }
        assertEquals(Server.Other("selfie"), selfie("""{"countdown_s":3,"preview_s":4}"""))
        // Only the envelope's payload counts.
        assertEquals(Server.Other("selfie"), Messages.parse("""{"v":1,"type":"selfie","id":"slfi_0123456789abcdef0123","selfie_id":"$id","payload":{}}"""))
    }

    @Test
    fun parsesTheServerMessagesThePortalUses() {
        val welcome = Messages.parse("""{"v":1,"type":"welcome","id":"welcome_abcdef0123","payload":{"protocol":"bob.v2","format_id":2,"max_audio_bytes":4096,"credit_bytes":16384,"session_id":"session_abcdef","assistant_name":true,"device":{"id":"3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f","name":"Kitchen Bob"}}}""")
        assertEquals(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"), welcome)
        assertEquals(
            Server.PairCode("3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f", "KRTV-MBQZ", "https://app.heybob.xyz/pair", 600),
            Messages.parse("""{"v":1,"type":"pair_code","id":"pcode_abcdef0123","payload":{"pairing_id":"3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f","user_code":"KRTV-MBQZ","verification_uri":"https://app.heybob.xyz/pair","expires_in":600}}"""),
        )
        assertEquals(
            Server.PairResumed("3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f", 1_796_205_600_000),
            Messages.parse("""{"v":1,"type":"pair_resumed","id":"presm_abcdef0123","payload":{"pairing_id":"3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f","expires_at":"2026-12-02T10:00:00.000Z"}}"""),
        )
        assertEquals(
            Server.ReplyText(turn, "will it rain", "Likely after 3 pm."),
            Messages.parse("""{"v":1,"type":"reply_text","id":"rtxt_abcdef0123","turn_ref":"$turn","payload":{"heard":"will it rain","reply":"Likely after 3 pm."}}"""),
        )
        assertEquals(Server.EndOfTurn(turn), Messages.parse("""{"v":1,"type":"end_of_turn","id":"eotn_abcdef0123","turn_ref":"$turn","payload":{}}"""))
        // A caption carries its words for the screen (D-7.2-a) but never prints them: they are the person's.
        assertEquals(Server.Transcript(turn, final = true, text = "will it rain"),
            Messages.parse("""{"v":1,"type":"transcript","id":"trns_abcdef0123","turn_ref":"$turn","payload":{"text":"will it rain","final":true}}"""))
        assertEquals(Server.Transcript(turn, final = false, text = "will it"),
            Messages.parse("""{"v":1,"type":"transcript","id":"trns_abcdef0124","turn_ref":"$turn","payload":{"text":"will it","final":false}}"""))
        assertFalse(Server.Transcript(turn, final = true, text = "will it rain").toString().contains("rain"))
        // Heard nothing: the empty final is not a sentence, so Bob gives no "got it" look.
        assertEquals(Server.Transcript(turn, final = false, text = " "),
            Messages.parse("""{"v":1,"type":"transcript","id":"trns_abcdef0126","turn_ref":"$turn","payload":{"text":" ","final":true}}"""))
        assertEquals(Server.Other("transcript"), Messages.parse("""{"v":1,"type":"transcript","id":"trns_abcdef0125","turn_ref":"$turn","payload":{"text":"hi"}}"""))
        val timers = Messages.parse("""{"v":1,"type":"timers_state","id":"tmrs_abcdef0123","payload":{"timers":[{"id":"tmr_0123456789","kind":"timer","label":"Pasta","fires_in_ms":462000}]}}""") as Server.Timers
        assertEquals(462_000L, timers.timers.single().firesInMs)
        assertEquals(Server.Other("ack"), Messages.parse("""{"v":1,"type":"ack","id":"ack_abcdef0123","turn_ref":"$turn","payload":{"credit_bytes":16384}}"""))
        assertEquals(null, Messages.parse("not json"))
    }

    /** The server's device_state schema is strict, and the Cardputer's is the key order every reader expects. */
    @Test
    fun deviceStateCarriesTheContractKeysInOrder() {
        for (name in listOf("device_state", "device_state_no_battery")) {
            val payload = Json.parseToJsonElement(samples.getValue(name)).jsonObject["payload"]!!.jsonObject
            assertEquals(name, listOf("volume", "muted", "mode", "dnd", "battery_pct", "charging", "fw_version"), payload.keys.toList())
        }
        val noBattery = Json.parseToJsonElement(samples.getValue("device_state_no_battery")).jsonObject["payload"]!!.jsonObject
        assertEquals(JsonNull, noBattery["battery_pct"])
        assertEquals(JsonNull, noBattery["charging"])
        assertEquals(JsonPrimitive("ptt"), noBattery["mode"])
    }

    /**
     * With os_settings: Bob OS's keys after dnd, guest always there, dnd_until null without a timed end, personality after
     * dnd_until only when the box knows one (the server keeps the stored one otherwise).
     */
    @Test
    fun bobOsDeviceStateCarriesItsKeysInTheContractOrder() {
        val keys = listOf("volume", "muted", "mode", "dnd", "mic_off", "silent", "dnd_until", "guest", "camera_off", "battery_pct", "charging", "fw_version")
        assertEquals(keys, Json.parseToJsonElement(samples.getValue("device_state_os")).jsonObject["payload"]!!.jsonObject.keys.toList())
        val withPersonality = keys.toMutableList().apply { add(indexOf("guest"), "personality") }
        assertEquals(withPersonality, Json.parseToJsonElement(samples.getValue("device_state_os_timed")).jsonObject["payload"]!!.jsonObject.keys.toList())
        for (p in Personality.entries) {
            val payload = Json.parseToJsonElement(Messages.deviceState(5, false, DeviceMode.PTT, false, null, null, "0.1.0",
                OsReport(micOff = false, silent = false, dndUntilMs = null, guest = false, personality = p))).jsonObject["payload"]!!.jsonObject
            assertEquals(JsonPrimitive(p.wire), payload["personality"])
        }
        val micOff = Json.parseToJsonElement(samples.getValue("device_state_os")).jsonObject["payload"]!!.jsonObject
        assertEquals(JsonPrimitive("wake"), micOff["mode"])
        assertEquals(JsonPrimitive(true), micOff["mic_off"])
        assertEquals(JsonNull, micOff["dnd_until"])
        assertEquals(JsonPrimitive(true), micOff["guest"])
        assertEquals(JsonPrimitive(true), micOff["camera_off"])
        val timed = Json.parseToJsonElement(samples.getValue("device_state_os_timed")).jsonObject["payload"]!!.jsonObject
        assertEquals(JsonPrimitive(4_102_444_800_000), timed["dnd_until"])
        assertEquals(JsonPrimitive(false), timed["guest"])
        assertEquals(JsonPrimitive(false), timed["camera_off"])
        assertEquals(JsonPrimitive("gentle"), timed["personality"])
    }

    /**
     * Row 26.1: the household's names and the last pick live on the box only. They are in the saved settings line (the
     * box's own store) and in neither message the box sends: device_state carries no name, and the voice catalog contains
     * only catalog targets and phrases, never a person.
     */
    @Test
    fun householdNamesNeverGoOnTheWire() {
        val os = OsModel(people = listOf("Grandma", "Sam"), person = "Grandma")
        val state = Messages.deviceState(5, false, DeviceMode.WAKE, false, null, null, "0.1.0",
            OsReport(micOff = false, silent = false, dndUntilMs = null, guest = false))
        val catalog = checkNotNull(Messages.uiCatalog(Catalog.wire(Catalog.targets(os.enabledApps), valueRisk = true)))
        assertTrue("the box's own line keeps them", OsStore.encode(os.settings).contains("Grandma"))
        for (name in listOf("Grandma", "Sam")) {
            assertFalse("device_state carries $name", state.contains(name))
            assertFalse("ui_catalog carries $name", catalog.contains(name))
        }
        assertFalse(state.contains("person"))
    }

    @Test
    fun parsesWhetherTheWelcomeTakesBobOsKeys() {
        fun welcome(extra: String) = Messages.parse("""{"v":1,"type":"welcome","id":"welcome_abcdef0123","payload":{"protocol":"bob.v2"$extra}}""")
        assertEquals(Server.Welcome(false, null, osSettings = true), welcome(""","os_settings":true"""))
        assertEquals(Server.Welcome(false, null, osSettings = false), welcome(""))
        assertEquals(Server.Welcome(false, null, osSettings = false), welcome(""","os_settings":"yes""""))
    }

    /** welcome's ui: true says the server takes ui_catalog (protocol.ts WelcomeDtoSchema). */
    @Test
    fun parsesWhetherTheWelcomeTakesTheVoiceCatalog() {
        fun welcome(extra: String) = Messages.parse("""{"v":1,"type":"welcome","id":"welcome_abcdef0123","payload":{"protocol":"bob.v2"$extra}}""")
        assertEquals(Server.Welcome(false, null, ui = true), welcome(""","ui":true"""))
        assertEquals(Server.Welcome(false, null, ui = false), welcome(""))
    }

    /** Row 42.1 B1: welcome's picture_ask: true is the only thing that lets a turn's local ask go up. */
    @Test
    fun parsesWhetherTheWelcomeTakesAPictureAsk() {
        fun welcome(extra: String) = Messages.parse("""{"v":1,"type":"welcome","id":"welcome_abcdef0123","payload":{"protocol":"bob.v2"$extra}}""")
        assertEquals(Server.Welcome(false, null, pictureAsk = true), welcome(""","picture_ask":true"""))
        assertEquals(Server.Welcome(false, null, pictureAsk = false), welcome(""))
        // Only a boolean true: anything else is the older server, and no ask is sent.
        assertEquals(Server.Welcome(false, null, pictureAsk = false), welcome(""","picture_ask":"yes""""))
        assertEquals(Server.Welcome(false, null, pictureAsk = false), welcome(""","picture_ask":1"""))
    }

    /** The server's ui command (device_ui, protocol.ts UiDtoSchema): a target, its value and whether to ask first. */
    @Test
    fun parsesTheServersUiCommand() {
        fun ui(payload: String) = Messages.parse("""{"v":1,"type":"ui","id":"uicm_abcdef0123","payload":$payload}""")
        assertEquals(Server.Ui("setting:family:note", "Dad: Dinner is ready!", confirm = false),
            ui("""{"target":"setting:family:note","value":"Dad: Dinner is ready!"}"""))
        assertEquals(Server.Ui("guest", null, confirm = true), ui("""{"target":"guest","confirm":true}"""))
        assertEquals(Server.Other("ui"), ui("""{"value":"4"}"""))
    }

    /**
     * ui_catalog wraps Catalog.wire's targets (the bytes src/test/resources/os/ui_catalog.json pins) in the envelope; one
     * past the server's UI_CATALOG_LIMIT_BYTES (6 KB) is never sent.
     */
    @Test
    fun theUiCatalogIsAnEnvelopeOfTheCatalogUnderItsLimit() {
        val targets = File("src/test/resources/os/ui_catalog.json").readText().trim()
        val text = Messages.uiCatalog(targets)!!
        val obj = Json.parseToJsonElement(text).jsonObject
        assertEquals("\"ui_catalog\"", obj["type"].toString())
        assertEquals(Json.parseToJsonElement(targets), obj["payload"]!!.jsonObject["targets"])
        assertTrue(text.toByteArray().size <= Messages.UI_CATALOG_LIMIT_BYTES)
        val huge = "[" + List(64) { """{"id":"t$it","label":"${"x".repeat(40)}","phrases":["${"y".repeat(60)}"]}""" }.joinToString(",") + "]"
        assertEquals(null, Messages.uiCatalog(huge))
    }

    @Test
    fun parsesTheBobOsKeysOfADeviceControl() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        val c = control("""{"mic_off":true,"silent":false,"dnd_until":4102444800000,"personality":"calm","night":{"schedule_on":true,"from":"22:00","until":"07:00"}}""")
        assertEquals(Server.DeviceControl(micOff = true, silent = false, dndUntilMs = 4_102_444_800_000, personality = Personality.CALM), c)
        assertTrue((c as Server.DeviceControl).forOs)
        // A null end is "no end" (0 here, so Bob OS clears a timed one), absent is nothing; what the box has no setting for
        // reads as nothing for Bob OS.
        assertEquals(Server.DeviceControl(dnd = false, dndUntilMs = 0), control("""{"dnd":false,"dnd_until":null}"""))
        assertEquals(Server.DeviceControl(dnd = true), control("""{"dnd":true}"""))
        assertFalse((control("""{"night":{"schedule_on":true,"from":"22:00","until":"07:00"}}""") as Server.DeviceControl).forOs)
    }

    /** settings.ts AmbientSettingsSchema, strict: the whole slideshow setting reaches Bob OS, or (malformed) none of it. */
    @Test
    fun parsesTheAmbientSlideshowOfADeviceControlForBobOs() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        val c = control("""{"ambient":{"enabled":true,"start_after_s":120,"slide_s":10,"kinds":["photos","calendar"]}}""")
        assertEquals(Server.DeviceControl(ambient = Server.Ambient(true, 120, 10, listOf(Server.AmbientKind.PHOTOS, Server.AmbientKind.CALENDAR))), c)
        assertTrue((c as Server.DeviceControl).forOs)
        assertEquals(Server.DeviceControl(ambient = Server.Ambient(false, 30, 120, emptyList())),
            control("""{"ambient":{"enabled":false,"start_after_s":30,"slide_s":120,"kinds":[]}}"""))
        assertEquals(Server.AmbientKind.entries.toList(), (control("""{"ambient":{"enabled":true,"start_after_s":3600,"slide_s":5,"kinds":["photos","tasks","routines","timers","calendar"]}}""") as Server.DeviceControl).ambient?.kinds)
        // Malformed: out of range, a missing or wrong-typed field, an unknown or repeated kind, not an object. The rest applies.
        for (bad in listOf(
            """{"enabled":true,"start_after_s":29,"slide_s":10,"kinds":[]}""",
            """{"enabled":true,"start_after_s":3601,"slide_s":10,"kinds":[]}""",
            """{"enabled":true,"start_after_s":120,"slide_s":4,"kinds":[]}""",
            """{"enabled":true,"start_after_s":120,"slide_s":121,"kinds":[]}""",
            """{"enabled":true,"start_after_s":120.5,"slide_s":10,"kinds":[]}""",
            """{"enabled":"yes","start_after_s":120,"slide_s":10,"kinds":[]}""",
            """{"start_after_s":120,"slide_s":10,"kinds":[]}""",
            """{"enabled":true,"start_after_s":120,"slide_s":10}""",
            """{"enabled":true,"start_after_s":120,"slide_s":10,"kinds":"photos"}""",
            """{"enabled":true,"start_after_s":120,"slide_s":10,"kinds":["weather"]}""",
            """{"enabled":true,"start_after_s":120,"slide_s":10,"kinds":["photos","photos"]}""",
            """{"enabled":true,"start_after_s":120,"slide_s":10,"kinds":[1]}""",
            "true", "null",
        )) {
            assertEquals(bad, Server.DeviceControl(dnd = true), control("""{"ambient":$bad,"dnd":true}"""))
            assertFalse(bad, (control("""{"ambient":$bad}""") as Server.DeviceControl).forOs)
        }
    }

    /** settings.ts AmbientPhotosSchema's two: each reaches Bob OS; any other value reads as absent, the rest still applies. */
    @Test
    fun parsesTheAmbientPhotosOfADeviceControlForBobOs() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        for ((wire, photos) in listOf("selfies" to Server.AmbientPhotos.SELFIES, "selfies_and_chat" to Server.AmbientPhotos.SELFIES_AND_CHAT)) {
            val c = control("""{"ambient_photos":"$wire"}""")
            assertEquals(Server.DeviceControl(ambientPhotos = photos), c)
            assertTrue((c as Server.DeviceControl).forOs)
        }
        assertEquals(Server.DeviceControl(dnd = true), control("""{"ambient_photos":"everything","dnd":true}"""))
        assertEquals(Server.DeviceControl(dnd = true), control("""{"ambient_photos":1,"dnd":true}"""))
        assertFalse((control("""{"ambient_photos":"SELFIES"}""") as Server.DeviceControl).forOs)
    }

    /** settings.ts PersonalitySchema's four: each reaches Bob OS; any other value reads as absent, the rest still applies. */
    @Test
    fun parsesThePersonalityOfADeviceControlForBobOs() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        for ((wire, p) in listOf("cheerful" to Personality.CHEERFUL, "calm" to Personality.CALM, "playful" to Personality.PLAYFUL, "gentle" to Personality.GENTLE)) {
            val c = control("""{"personality":"$wire"}""")
            assertEquals(Server.DeviceControl(personality = p), c)
            assertTrue((c as Server.DeviceControl).forOs)
        }
        assertEquals(Server.DeviceControl(dnd = true), control("""{"personality":"grumpy","dnd":true}"""))
        assertEquals(Server.DeviceControl(dnd = true), control("""{"personality":2,"dnd":true}"""))
        assertFalse((control("""{"personality":"grumpy"}""") as Server.DeviceControl).forOs)
    }

    @Test
    fun parsesNotificationPrivacyOfADeviceControlForBobOs() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        for ((wire, privacy) in listOf("full" to NotificationPrivacy.FULL, "private" to NotificationPrivacy.PRIVATE, "auto" to NotificationPrivacy.AUTO)) {
            val c = control("""{"notification_privacy":"$wire"}""")
            assertEquals(Server.DeviceControl(notificationPrivacy = privacy), c)
            assertTrue((c as Server.DeviceControl).forOs)
        }
        // A value outside the contract reads as absent, and the rest of the control still applies.
        assertEquals(Server.DeviceControl(dnd = true), control("""{"notification_privacy":"loud","dnd":true}"""))
        assertEquals(Server.DeviceControl(dnd = true), control("""{"notification_privacy":3,"dnd":true}"""))
        assertFalse((control("""{"notification_privacy":"FULL"}""") as Server.DeviceControl).forOs)
    }

    @Test
    fun parsesDeviceControlAndIgnoresWhatThePortalDoesNotHave() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        assertEquals(Server.DeviceControl(7, true, DeviceMode.ANNOUNCE_ONLY, true), control("""{"volume":7,"muted":true,"mode":"announce_only","dnd":true}"""))
        assertEquals(Server.DeviceControl(mode = DeviceMode.PTT), control("""{"mode":"ptt"}"""))
        assertEquals(Server.DeviceControl(mode = DeviceMode.WAKE), control("""{"mode":"wake"}"""))
        assertEquals(Server.DeviceControl(volume = 3), control("""{"volume":3}"""))
        assertEquals(Server.DeviceControl(volume = 0), control("""{"volume":0}"""))
        // No ring settings and no wake word on the Portal yet: a control of only those changes nothing.
        assertEquals(Server.DeviceControl(), control("""{"ring_seconds":30,"ring_sound":"chime"}"""))
        assertEquals(Server.DeviceControl(), control("""{"wake_word":"hey_bob"}"""))
        // The wire volume is 0..10 (DeviceVolumeSchema), never a percentage.
        assertEquals(Server.DeviceControl(muted = false), control("""{"volume":11,"muted":false}"""))
        assertEquals(Server.DeviceControl(dnd = true), control("""{"mode":"party","dnd":true}"""))
    }

    @Test
    fun aUiResultCarriesALineOnlyWhenRefused() {
        fun payload(text: String) = Json.parseToJsonElement(text).jsonObject["payload"]!!.jsonObject
        assertEquals(null, payload(Messages.uiResult("home", ok = true, line = "ignored"))["line"])
        assertEquals(null, payload(Messages.uiResult("home", ok = false, line = null))["line"])
        assertEquals(120, payload(Messages.uiResult("home", ok = false, line = "x".repeat(200)))["line"].toString().trim('"').length)
    }

    @Test
    fun writesFixturesForTheServerContractTest() {
        if (System.getenv("UPDATE_WIRE_FIXTURES") != "1") return
        val dir = File("src/test/resources/wire").apply { mkdirs() }
        for ((name, text) in samples) File(dir, "$name.json").writeText(text + "\n")
    }

    @Test
    fun committedFixturesMatchWhatThePortalSends() {
        val dir = File("src/test/resources/wire")
        for ((name, text) in samples) {
            val file = File(dir, "$name.json")
            assertTrue("missing fixture $name; run with UPDATE_WIRE_FIXTURES=1", file.exists())
            assertEquals(name, withoutId(file.readText()), withoutId(text))
        }
    }

    private fun withoutId(text: String): JsonObject {
        val obj = Json.parseToJsonElement(text).jsonObject
        return JsonObject(obj - "id")
    }

    /** D-25.2-b: settings.ts VoiceCommandsSchema reaches Bob OS as one value; anything outside it is dropped whole. */
    @Test
    fun parsesVoiceCommandsOfADeviceControlForBobOs() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        val c = control("""{"voice_commands":{"aliases":{"app:clock":["what time","clock please"],"qs:mic":["ears off"]},"disabled":["app:camera"]}}""")
        assertEquals(Server.DeviceControl(voiceCommands = VoiceCommands(
            mapOf("app:clock" to listOf("what time", "clock please"), "qs:mic" to listOf("ears off")), setOf("app:camera"))), c)
        assertTrue((c as Server.DeviceControl).forOs)
        assertEquals(Server.DeviceControl(voiceCommands = VoiceCommands()), control("""{"voice_commands":{"aliases":{},"disabled":[]}}"""))
    }

    @Test
    fun dropsMalformedOrOversizedVoiceCommandsAndKeepsTheRest() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        val long = "x".repeat(41)
        val tooMany = (0..64).joinToString(",") { "\"t$it\":[\"a\"]" }
        val tooManyOff = (0..64).joinToString(",") { "\"t$it\"" }
        for (bad in listOf(
            "1", "\"x\"", "[]", "{}", "{\"aliases\":{}}", "{\"disabled\":[]}",
            "{\"aliases\":[],\"disabled\":[]}", "{\"aliases\":{},\"disabled\":{}}",
            "{\"aliases\":{\"app:clock\":[]},\"disabled\":[]}",
            "{\"aliases\":{\"app:clock\":[\"a\",\"b\",\"c\",\"d\",\"e\",\"f\"]},\"disabled\":[]}",
            "{\"aliases\":{\"app:clock\":[\"$long\"]},\"disabled\":[]}",
            "{\"aliases\":{\"app:clock\":[\"\"]},\"disabled\":[]}",
            "{\"aliases\":{\"app:clock\":[\"a\nb\"]},\"disabled\":[]}",
            "{\"aliases\":{\"app:clock\":[3]},\"disabled\":[]}",
            "{\"aliases\":{\"App Clock\":[\"a\"]},\"disabled\":[]}",
            "{\"aliases\":{$tooMany},\"disabled\":[]}",
            "{\"aliases\":{},\"disabled\":[$tooManyOff]}",
            "{\"aliases\":{},\"disabled\":[\"BAD ID\"]}",
            "{\"aliases\":{},\"disabled\":[7]}",
        )) {
            assertEquals(bad, Server.DeviceControl(dnd = true), control("""{"voice_commands":$bad,"dnd":true}"""))
        }
        assertFalse((control("""{"voice_commands":[]}""") as Server.DeviceControl).forOs)
    }

    /** D-25.2-b review: the parse takes the schema's exact maxima and refuses one past them, or a control character. */
    @Test
    fun voiceCommandsBoundariesMatchTheSchema() {
        fun control(payload: String) = Messages.parse("""{"v":1,"type":"device_control","id":"dctl_abcdef0123","payload":$payload}""")
        fun vc(payload: String) = (control(payload) as Server.DeviceControl).voiceCommands
        val ids = (0 until 64).map { "t$it" }
        val sixtyFour = ids.joinToString(",") { "\"$it\":[\"a\"]" }
        val offs = ids.joinToString(",") { "\"$it\"" }
        val five = (1..5).joinToString(",") { "\"p$it\"" }
        val forty = "x".repeat(40)
        val max = vc("""{"voice_commands":{"aliases":{$sixtyFour},"disabled":[$offs]}}""")!!
        assertEquals(64, max.aliases.size)
        assertEquals(64, max.disabled.size)
        val phrases = vc("""{"voice_commands":{"aliases":{"app:clock":[$five],"qs:mic":["$forty"]},"disabled":[]}}""")!!
        assertEquals(5, phrases.aliases.getValue("app:clock").size)
        assertEquals(forty, phrases.aliases.getValue("qs:mic").single())
        assertEquals(setOf("a".repeat(48)), vc("""{"voice_commands":{"aliases":{},"disabled":["${"a".repeat(48)}"]}}""")!!.disabled)
        val id49 = "a".repeat(49)
        for (bad in listOf(
            "{\"aliases\":{\"$id49\":[\"a\"]},\"disabled\":[]}",
            "{\"aliases\":{},\"disabled\":[\"$id49\"]}",
            "{\"aliases\":{\"app:clock\":[\"a\\u0001b\"]},\"disabled\":[]}",
        )) {
            assertEquals(bad, Server.DeviceControl(dnd = true), control("""{"voice_commands":$bad,"dnd":true}"""))
        }
    }
}
