package `fun`.openbob.box.os

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The voice catalog a Bob box sends the server (Catalog.wire, every app on the box), kept as a committed fixture in
 * src/test/resources/os/ui_catalog.json. This fails when the catalog drifts from it; UPDATE_WIRE_FIXTURES=1 rewrites it.
 * apps/api/tests/contract/android-ui-catalog.test.ts parses the same file with the server's ui_catalog schema.
 */
class CatalogWireFixtureTest {
    @Test
    fun theVoiceCatalogStaysTheCommittedFixture() {
        val wire = Catalog.wire(Catalog.targets(Catalog.appIds))
        val file = File("src/test/resources/os/ui_catalog.json")
        if (System.getenv("UPDATE_WIRE_FIXTURES") == "1") {
            file.parentFile?.mkdirs()
            file.writeText(wire + "\n")
        }
        assertTrue("missing fixture ${file.path}; run with UPDATE_WIRE_FIXTURES=1", file.exists())
        assertEquals(file.path, Json.parseToJsonElement(file.readText()), Json.parseToJsonElement(wire))
    }

    /**
     * D-24.2-a: each risky value's own risk (`value_risk`), behind [Catalog.WIRE_VALUE_RISK] until the server's strict
     * target schema takes it (D-24.2-b), committed as src/test/resources/os/ui_catalog_value_risk.json for that unit.
     * Guest mode asks first to start and is a tap to end; privacy on acts at once, privacy off is a tap. The default wire
     * leaves the field out, and the catalog stays inside the server's 6 KB ui_catalog limit.
     */
    @Test
    fun eachRiskyValueCarriesItsOwnRisk() {
        val targets = Catalog.targets(Catalog.appIds)
        val wire = Catalog.wire(targets, valueRisk = true)
        val file = File("src/test/resources/os/ui_catalog_value_risk.json")
        if (System.getenv("UPDATE_WIRE_FIXTURES") == "1") file.writeText(wire + "\n")
        assertTrue("missing fixture ${file.path}; run with UPDATE_WIRE_FIXTURES=1", file.exists())
        assertEquals(file.path, Json.parseToJsonElement(file.readText()), Json.parseToJsonElement(wire))

        val byId = Json.parseToJsonElement(wire).jsonArray.associateBy { it.jsonObject["id"]!!.jsonPrimitive.content }
        fun risks(id: String): Map<String, String>? =
            byId.getValue(id).jsonObject["value_risk"]?.jsonObject?.mapValues { it.value.jsonPrimitive.content }
        assertEquals(mapOf("on" to "confirm", "<name>" to "confirm", "off" to "touch_only"), risks("guest"))
        assertEquals(mapOf("on" to "none", "off" to "touch_only"), risks("privacy"))
        // Every other target keeps its target-level risk and has no per-value map.
        assertEquals(listOf("privacy", "guest"), byId.filterValues { "value_risk" in it.jsonObject }.keys.toList())
        assertEquals(listOf("privacy", "guest"), byId.filterValues { "risk" in it.jsonObject }.keys.toList())
        assertEquals("confirm", byId.getValue("guest").jsonObject["risk"]!!.jsonPrimitive.content)

        assertFalse("off by default until D-24.2-b", Catalog.WIRE_VALUE_RISK)
        assertFalse("value_risk" in Catalog.wire(targets))
        val message = """{"v":1,"type":"ui_catalog","id":"uicat_0123456789abcdef0123","payload":{"targets":$wire}}"""
        assertTrue("ui_catalog is ${message.toByteArray().size} B", message.toByteArray().size <= 6 * 1024)
    }

    /**
     * The guest set (Catalog.guestTargets), kept as a committed fixture in src/test/resources/os/guest_targets.json:
     * apps/api/tests/contract/android-ui-catalog.test.ts checks the server's guest targets (turn/guest.ts) are exactly
     * these, so neither side's list drifts from the other's. UPDATE_WIRE_FIXTURES=1 rewrites it.
     */
    @Test
    fun theGuestSetStaysTheCommittedFixture() {
        val ids = Catalog.guestTargets.sorted()
        val file = File("src/test/resources/os/guest_targets.json")
        val text = ids.joinToString(",", "[", "]") { "\"$it\"" }
        if (System.getenv("UPDATE_WIRE_FIXTURES") == "1") file.writeText(text + "\n")
        assertTrue("missing fixture ${file.path}; run with UPDATE_WIRE_FIXTURES=1", file.exists())
        assertEquals(file.path, Json.parseToJsonElement(file.readText()), Json.parseToJsonElement(text))
        assertEquals(listOf("app:media:gallery", "app:music", "app:time:timers", "back", "cancel", "close", "home", "qs", "qs:close", "qs:volume", "recents"), ids)
    }
}
