package `fun`.openbob.box

import `fun`.openbob.box.control.ControlBridge
import `fun`.openbob.box.os.Catalog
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

/** I-42.1-c: the companion's Back (control channel) closes a picture up before Bob OS's stack moves under it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class PictureControlBackTest {
    private val box = BoxController(RuntimeEnvironment.getApplication())

    /** Agent contract: a Robolectric test that builds BoxController stops it, so nothing it queued outlives the test. */
    @After fun stopBox() = box.stop()
    private val gone = mutableListOf<String>()

    init {
        box.osGo = { target, _ -> gone += target; GoOutcome.TAKEN }
    }

    @Suppress("UNCHECKED_CAST")
    private fun withModel(m: BoxModel) {
        val field = BoxController::class.java.getDeclaredField("_model").apply { isAccessible = true }
        (field.get(box) as MutableStateFlow<BoxModel>).value = m
    }

    private fun picture(selfie: Selfie? = null) = BoxModel(
        picture = PictureShow("p1", "", "Wikimedia Commons", Server.Picture.Layout.FULL, 0, Long.MAX_VALUE, shown = true, seconds = 12),
        selfie = selfie,
    )

    @Test
    fun `a control back closes the picture and never reaches Bob OS`() {
        withModel(picture())
        assertEquals(ControlBridge.TAKEN, box.control(null, null, null, go = Catalog.BACK to null))
        assertNull(box.model.value.picture)
        assertEquals(emptyList<String>(), gone)
    }

    @Test
    fun `with no picture up a control back is Bob OS's`() {
        withModel(BoxModel())
        assertEquals(ControlBridge.TAKEN, box.control(null, null, null, go = Catalog.BACK to null))
        assertEquals(listOf(Catalog.BACK), gone)
    }

    @Test
    fun `under a selfie on screen the control back goes on as before`() {
        withModel(picture(Selfie("s1", 3, 4, receivedAtMs = 0, stage = SelfieStage.PREVIEW)))
        box.control(null, null, null, go = Catalog.BACK to null)
        assertNotNull(box.model.value.picture)
        assertEquals(listOf(Catalog.BACK), gone)
    }
}
