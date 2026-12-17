package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.os.Catalog
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Stories app (row 39.10): four picture tiles, and a tap asks Bob for a short kid-safe story about that picture. */
class StoriesAppTest {
    @Test fun eachTileAsksForAShortKidSafeStoryAboutItsPicture() {
        assertEquals(
            listOf(
                "Tell me a short kid-safe story about animals",
                "Tell me a short kid-safe story about space",
                "Tell me a short kid-safe story about princesses",
                "Tell me a short kid-safe story about trucks",
            ),
            STORIES.map(::storyAsk),
        )
        // Six words on a tile at most (bob-design-system), and a line that fits the tile.
        assertTrue(STORIES.all { (it.title + " " + it.line).split(" ").size <= 6 && it.line.length <= 18 })
    }

    /** D39: open to everyone, no grown-up sum; not in the guest set (D31). */
    @Test fun storiesIsAWorkingAppForEveryoneButNotForAGuest() {
        val stories = Catalog.find("app:play:stories")!!
        assertTrue("app:play:stories" in Catalog.working)
        assertFalse(stories.gated)
        assertFalse(stories.guest)
        assertEquals("Stories", stories.label)
    }
}
