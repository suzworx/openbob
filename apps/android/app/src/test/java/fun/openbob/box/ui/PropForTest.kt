package `fun`.openbob.box.ui

import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.OsModel
import org.junit.Assert.assertEquals
import org.junit.Test

/** E-32.3-f: Bob OS's state puts one prop on him, the stronger state winning; Push to talk only lights his button. */
class PropForTest {
    private val micOff = OsModel(mode = Mode.MIC_OFF)
    private val silent = OsModel(mode = Mode.SILENT)
    private val dnd = OsModel(dndUntilMs = Long.MAX_VALUE)

    @Test fun eachStateAloneWearsItsProp() {
        assertEquals(Prop.NONE, propFor(OsModel(), cameraLive = false))
        assertEquals(Prop.EARMUFFS, propFor(micOff, cameraLive = false))
        assertEquals(Prop.EARMUFFS, propFor(OsModel(privacy = true), cameraLive = true))
        assertEquals(Prop.SHH, propFor(silent, cameraLive = false))
        assertEquals(Prop.MOON, propFor(dnd, cameraLive = false))
        assertEquals(Prop.CAMERA, propFor(OsModel(), cameraLive = true))
        // The toggle alone only allows the camera: no live session, no camera on him.
        assertEquals(Prop.NONE, propFor(OsModel(camera = true), cameraLive = false))
        assertEquals(Prop.NONE, propFor(OsModel(camera = false), cameraLive = true))
    }

    @Test fun theStrongerStateWinsEveryPair() {
        // Mic off and Silent are one mode each, so their pair is the mode; the rest stack with dnd and the camera.
        assertEquals(Prop.EARMUFFS, propFor(micOff.copy(dndUntilMs = Long.MAX_VALUE), cameraLive = true))
        assertEquals(Prop.EARMUFFS, propFor(micOff, cameraLive = true))
        assertEquals(Prop.EARMUFFS, propFor(silent.copy(privacy = true), cameraLive = false))
        assertEquals(Prop.SHH, propFor(silent.copy(dndUntilMs = Long.MAX_VALUE), cameraLive = true))
        assertEquals(Prop.SHH, propFor(silent, cameraLive = true))
        assertEquals(Prop.MOON, propFor(dnd, cameraLive = true))
    }

    @Test fun pushToTalkLightsTheButtonWhateverHeWears() {
        val ptt = OsModel(mode = Mode.PUSH_TO_TALK)
        assertEquals(true, pushToTalkFor(ptt))
        assertEquals(Prop.NONE, propFor(ptt, cameraLive = false))
        assertEquals(Prop.MOON, propFor(ptt.copy(dndUntilMs = Long.MAX_VALUE), cameraLive = true))
        for (m in Mode.entries - Mode.PUSH_TO_TALK) assertEquals(m.name, false, pushToTalkFor(OsModel(mode = m)))
    }

    /** With animations off a prop change swaps at once (no 240 ms fade): one frame later the new prop is fully on. */
    @Test fun reducedMotionSwapsThePropAbruptly() {
        val d = BobDirector(1)
        d.reduced = true
        d.place(Act.READY, 10_000, 60_000)
        d.frame(10_000, 10_000, 12, 0f, 0f, 0, 0)
        d.prop = Prop.EARMUFFS
        d.frame(10_016, 10_016, 12, 0f, 0f, 0, 0)
        assertEquals(Prop.EARMUFFS to 1f, d.pose.prop to d.pose.propA)
        d.prop = Prop.MOON
        d.frame(10_032, 10_032, 12, 0f, 0f, 0, 0)
        assertEquals(Prop.MOON to 1f, d.pose.prop to d.pose.propA)
        d.prop = Prop.NONE
        d.frame(10_048, 10_048, 12, 0f, 0f, 0, 0)
        assertEquals(Prop.NONE to 0f, d.pose.prop to d.pose.propA)
        // Animations on, the same change fades: one frame in, the old prop is still on its way out.
        d.reduced = false
        d.prop = Prop.CAMERA
        d.frame(10_064, 10_064, 12, 0f, 0f, 0, 0)
        assertEquals(Prop.CAMERA, d.pose.prop)
        assertEquals(true, d.pose.propA < 1f)
    }
}
