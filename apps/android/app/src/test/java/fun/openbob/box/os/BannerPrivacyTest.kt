package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Row 19, notification privacy (decisions O5/O6): FULL shows the body, PRIVATE shows the line the box makes itself, and
 * AUTO behaves as PRIVATE until the box can recognise the household.
 */
class BannerPrivacyTest {
    private val note = Alert("n1", AlertKind.INFO, "Family note", body = "Mum: pick up milk on the way home")
    private val timer = Alert("t1", AlertKind.TIMER, "Timer", body = "Pasta")

    @Test fun fullShowsTheBody() {
        assertEquals("Mum: pick up milk on the way home", bannerBody(note, NotificationPrivacy.FULL, householdPresent = false))
    }

    @Test fun privateShowsOnlyThatSomethingCame() {
        assertEquals(PRIVATE_LINE, bannerBody(note, NotificationPrivacy.PRIVATE, householdPresent = true))
        assertEquals("New message", PRIVATE_LINE)
    }

    @Test fun autoIsPrivateWithoutRecognition() {
        assertEquals(PRIVATE_LINE, bannerBody(note, NotificationPrivacy.AUTO, householdPresent = false))
        assertEquals(PRIVATE_LINE, bannerBody(note, NotificationPrivacy.AUTO, householdPresent = true))
    }

    @Test fun aTimerLabelIsVisibleInFullAndPrivateInPrivate() {
        assertEquals("Pasta", bannerBody(timer, NotificationPrivacy.FULL, householdPresent = false))
        assertEquals("Timer's done", bannerBody(timer, NotificationPrivacy.PRIVATE, householdPresent = false))
        assertEquals("Timer's done", bannerBody(timer, NotificationPrivacy.AUTO, householdPresent = true))
    }

    @Test fun aPrivateBabyAlertSaysItIsTheBabyAndNothingMore() {
        val baby = Alert("b1", AlertKind.BABY, "Nursery", body = "Crying in the nursery")
        assertEquals("Baby alert", bannerBody(baby, NotificationPrivacy.PRIVATE, householdPresent = false))
    }

    @Test fun anyOtherPrivateKindIsANewMessage() {
        val urgent = Alert("u1", AlertKind.URGENT, "Doorbell", body = "Courier at the door")
        assertEquals(PRIVATE_LINE, bannerBody(urgent, NotificationPrivacy.PRIVATE, householdPresent = false))
    }

    @Test fun fullWithNoBodyIsEmpty() {
        assertEquals("", bannerBody(Alert("e", AlertKind.INFO, "Hi"), NotificationPrivacy.FULL, householdPresent = false))
    }

    @Test fun fullKeepsTheTitle() {
        assertEquals("Family note", bannerTitle(note, NotificationPrivacy.FULL))
    }

    @Test fun privateAndAutoTitlesAreTheKindsWordOnly() {
        val kinds = listOf(
            Alert("i", AlertKind.INFO, "Mum") to "Message", Alert("t", AlertKind.TIMER, "Pasta") to "Timer",
            Alert("b", AlertKind.BABY, "Baby's awake") to "Baby", Alert("u", AlertKind.URGENT, "Courier") to "Alert")
        for ((alert, word) in kinds) for (p in listOf(NotificationPrivacy.PRIVATE, NotificationPrivacy.AUTO)) {
            assertEquals(word, bannerTitle(alert, p))
        }
    }
}
