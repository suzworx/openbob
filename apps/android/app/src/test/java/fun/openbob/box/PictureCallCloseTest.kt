package `fun`.openbob.box

import `fun`.openbob.box.wire.Server
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** I-42.1-c2: a call coming up closes a picture up, once per call (the audio mode, polled by the host, is the signal). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class PictureCallCloseTest {
    private val box = BoxController(RuntimeEnvironment.getApplication())

    /** Agent contract: a Robolectric test that builds BoxController stops it, so nothing it queued outlives the test. */
    @After fun stopBox() = box.stop()

    @Suppress("UNCHECKED_CAST")
    private fun withModel(m: BoxModel) {
        val field = BoxController::class.java.getDeclaredField("_model").apply { isAccessible = true }
        (field.get(box) as MutableStateFlow<BoxModel>).value = m
    }

    private fun picture() = BoxModel(
        picture = PictureShow("p1", "", "Wikimedia Commons", Server.Picture.Layout.FULL, 0, Long.MAX_VALUE, shown = true, seconds = 12),
    )

    @Test
    fun `a call coming up closes the picture`() {
        withModel(picture())
        box.call(false)
        assertNotNull(box.model.value.picture)
        box.call(true)
        assertNull(box.model.value.picture)
    }

    @Test
    fun `a call staying up does not close a new picture again`() {
        withModel(picture())
        box.call(true)
        withModel(picture())
        box.call(true)
        assertNotNull("one close per call", box.model.value.picture)
        box.call(false)
        box.call(true)
        assertNull("the next call closes it", box.model.value.picture)
    }

    @Test
    fun `with no picture up a call changes nothing`() {
        withModel(BoxModel())
        box.call(true)
        assertEquals(BoxModel(), box.model.value)
    }
}
