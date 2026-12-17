package `fun`.openbob.box

import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.PRIVATE_LINE
import `fun`.openbob.box.os.bannerBody
import `fun`.openbob.box.os.bannerTitle
import `fun`.openbob.box.ui.Cue
import `fun`.openbob.box.ui.Moments
import `fun`.openbob.box.ui.cues
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * E-11.1-c: an announce's [Effect.Alert] becomes a Bob OS banner. Reminder and notice are INFO, urgent URGENT, baby BABY;
 * the banner follows row 19's privacy; Bob points at it; the log names the kind only.
 */
class OsControllerAnnounceTest {
    private val logs = mutableListOf<String>()
    private val now = 1_000_000L

    private fun controller() = OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, log = { logs += it }, now = { now })

    @Test
    fun eachKindMapsToItsAlertKind() {
        val kinds = mapOf("reminder" to AlertKind.INFO, "notice" to AlertKind.INFO, "urgent" to AlertKind.URGENT, "baby" to AlertKind.BABY)
        kinds.forEach { (wire, kind) ->
            val os = controller()
            os.announced(Effect.Alert("ann_$wire", wire, "Take the bins out"))
            val alert = os.model.value.alerts.single()
            assertEquals(wire, kind, alert.kind)
            assertEquals("announce:ann_$wire", alert.id)
            assertEquals("Take the bins out", alert.title)
            assertNull(alert.body)
        }
    }

    @Test
    fun aTimerOrUnknownKindRaisesNoBanner() {
        listOf("timer", "alarm", "mystery").forEach {
            assertNull(it, announceAlert(Effect.Alert("a", it, "x")))
            val os = controller()
            os.announced(Effect.Alert("a", it, "x"))
            assertTrue(os.model.value.alerts.isEmpty())
        }
    }

    @Test
    fun theBannerFollowsTheRow19PrivacyRule() {
        val reminder = announceAlert(Effect.Alert("a1", "reminder", "Dentist with Sam"))!!
        assertEquals("Dentist with Sam", bannerTitle(reminder, NotificationPrivacy.FULL))
        assertEquals("", bannerBody(reminder, NotificationPrivacy.FULL, householdPresent = false))
        listOf(NotificationPrivacy.PRIVATE, NotificationPrivacy.AUTO).forEach { p ->
            assertEquals("Message", bannerTitle(reminder, p))
            assertEquals(PRIVATE_LINE, bannerBody(reminder, p, householdPresent = false))
        }
        val baby = announceAlert(Effect.Alert("a2", "baby", "Baby is crying in the nursery"))!!
        assertEquals("Baby", bannerTitle(baby, NotificationPrivacy.PRIVATE))
        assertEquals("Baby alert", bannerBody(baby, NotificationPrivacy.PRIVATE, householdPresent = false))
        val urgent = announceAlert(Effect.Alert("a3", "urgent", "Water leak in the kitchen"))!!
        assertEquals("Alert", bannerTitle(urgent, NotificationPrivacy.AUTO))
        assertEquals(PRIVATE_LINE, bannerBody(urgent, NotificationPrivacy.AUTO, householdPresent = false))
    }

    @Test
    fun bobPointsAtTheNewBanner() {
        val os = controller()
        os.announced(Effect.Alert("ann_1", "notice", "Parcel arrived"))
        val id = os.model.value.alerts.single().id
        assertTrue(cues(Moments(), Moments(banner = id, bannerSide = -1f)).contains(Cue.Point(-1f)))
    }

    @Test
    fun nothingIsLoggedBeyondTheKind() {
        val os = controller()
        os.announced(Effect.Alert("ann_secret_id", "urgent", "Secret title words"))
        assertTrue(logs.contains("alert_in kind=URGENT"))
        assertFalse(logs.any { "Secret" in it || "ann_secret_id" in it || "title" in it })
    }
}
