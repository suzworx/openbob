package `fun`.openbob.box.os

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import `fun`.openbob.box.SplitActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * D-40.2-e4: the split's two launches, Bob's own non-HOME half in primary (3, the left half), then the other app in
 * secondary (4), so finishing Bob's half empties the primary stack and Android 10 takes the other app fullscreen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class OsSplitTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val clock = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        .setComponent(ComponentName("com.google.android.deskclock", "com.android.deskclock.DeskClock"))

    @Test fun bobGoesFirstInPrimaryThenTheOtherAppInSecondary() {
        val (bob, other) = OsSplit.launches(context, clock)
        assertEquals(ComponentName(context, SplitActivity::class.java), bob.intent.component)
        assertEquals(3, bob.options.getInt("android.activity.windowingMode"))
        assertEquals(clock.component, other.intent.component)
        assertEquals(4, other.options.getInt("android.activity.windowingMode"))
        for (launch in listOf(other, bob)) assertTrue(launch.intent.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    }

    @Test fun theOtherAppsIntentIsCopiedNotChanged() {
        OsSplit.launches(context, clock)
        assertEquals(0, clock.flags and Intent.FLAG_ACTIVITY_NEW_TASK)
    }

        /** Bob's half is never HOME or a launcher entry, lives in its own task, and is resizeable (the mock's real 635|635). */
    @Test fun theSplitActivityIsANonHomeResizeableTaskOfItsOwn() {
        val manifest = java.io.File("src/main/AndroidManifest.xml").readText()
        val element = Regex("""<activity\s+android:name="\.SplitActivity"[^>]*/>""").find(manifest)!!.value
        assertTrue(element.contains("""android:resizeableActivity="true""""))
        assertTrue(element.contains("""android:taskAffinity="${'$'}{applicationId}.split""""))
        assertTrue(element.contains("""android:exported="false""""))
        assertTrue(!element.contains("intent-filter") && !element.contains("screenOrientation"))
    }

    /**
     * D-40.2-e1: not exported, no intent-filter (a self-closed element has no children, so it is never HOME or a
     * launcher entry), and an affinity other than MainActivity's, whose task is the HOME task (no affinity: the package's).
     */
    @Test fun theSplitActivityIsPrivateHasNoIntentFilterAndAnotherTaskAffinity() {
        val manifest = java.io.File("src/main/AndroidManifest.xml").readText()
        val split = Regex("""<activity\s+android:name="\.SplitActivity"[^>]*>""").find(manifest)!!.value
        assertTrue("self-closed, so no intent-filter", split.endsWith("/>"))
        assertTrue(split.contains("""android:exported="false""""))
        val affinity = Regex("""android:taskAffinity="([^"]+)"""").find(split)!!.groupValues[1]
        val main = Regex("""<activity\s+android:name="\.MainActivity"[^>]*>""").find(manifest)!!.value
        val mainAffinity = Regex("""android:taskAffinity="([^"]+)"""").find(main)?.groupValues?.get(1) ?: "\${applicationId}"
        assertTrue("SplitActivity's affinity $affinity differs from MainActivity's $mainAffinity", affinity != mainAffinity)
    }
}
