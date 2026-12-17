package `fun`.openbob.box.ui

import android.accessibilityservice.AccessibilityServiceInfo
import androidx.activity.ComponentActivity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.widget.FrameLayout
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import `fun`.openbob.box.BoxVisuals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration

/**
 * Bob at rest costs the accessibility delegate nothing. The Portal always runs two accessibility services (Meta's key and
 * touch event services), so Compose's accessibility delegate is live there: every layer that moves on screen tells it
 * (onLayoutChange), and it walks the semantics tree and sends a content-changed event several times a second. Profiled at
 * rest on the Portal (2026-11-29), that was 18-20 % of Bob's main thread. Here the real AndroidComposeView, with an
 * accessibility service on, holds Bob's stage under its one stable semantics node (as BoxView does) and runs seconds of
 * idle frames: no accessibility event may be sent, and every published frame redraws his canvas.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class AccessibilityCostTest {
    @Test fun anIdleBobSendsNoAccessibilityEvents() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        // An accessibility service is on (as on every Portal), before the view attaches: the delegate is live.
        val manager = activity.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
        shadowOf(manager).setEnabled(true)
        shadowOf(manager).setEnabledAccessibilityServiceList(listOf(AccessibilityServiceInfo()))
        val bob = BobState(SEED, pinned = null)
        val art = RigArt(Array(Part.entries.size) { Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888).asImageBitmap() })
        val counting = Counting(activity)
        counting.addView(ComposeView(activity).apply {
            setContent {
                Box(Modifier.fillMaxSize().semantics {
                    contentDescription = "Bob"
                    onClick("talk") { true }
                }) {
                    BobStage(bob, art, Act.READY, Spot.CENTRE, NoSheet, { BoxVisuals() }, running = false, quiet = false, card = false,
                        reduced = false)
                }
            }
        })
        activity.setContentView(counting)
        val looper = shadowOf(Looper.getMainLooper())
        // Bob's frame loop, one vsync at a time on the looper's clock (Robolectric's Choreographer would run his own loop
        // without letting time pass): exactly what his loop does each frame.
        var t = bob.now()
        // Robolectric runs no draw pass of its own: the window is drawn here, and only when something invalidated it, as
        // the frame's draw would be (a publish whose redraw went nowhere leaves it clean, and his canvas undrawn).
        val root = activity.window.decorView
        val screen = Canvas(Bitmap.createBitmap(root.width.coerceAtLeast(1), root.height.coerceAtLeast(1), Bitmap.Config.ARGB_8888))
        fun vsync() {
            bob.tick(t, { BoxVisuals() })
            t += 16
            looper.idleFor(Duration.ofMillis(16))
            if (root.isDirty) root.draw(screen)
        }
        // The first layout and its announcements settle.
        repeat(60) { vsync() }
        assertTrue("the accessibility delegate is live (events at the first layout: ${counting.events})", counting.events > 0)
        counting.events = 0
        val published = bob.published
        val drawn = bob.drawn
        repeat(FRAMES) { vsync() }
        val frames = bob.published - published
        assertTrue("poses published $frames over $FRAMES frames", frames >= FRAMES / 3)
        // Each publish reaches his canvas: it is drawn again (a redraw that went nowhere would leave him standing frozen).
        val draws = bob.drawn - drawn
        assertTrue("his canvas drew $draws times for $frames published frames", draws >= frames)
        assertEquals("accessibility events over $FRAMES idle frames (${counting.kinds})", 0, counting.events)
    }

    /** The window's root: counts every accessibility event the ComposeView sends up. */
    private class Counting(context: Context) : FrameLayout(context) {
        var events = 0
        val kinds = mutableSetOf<String>()

        override fun requestSendAccessibilityEvent(child: View, event: AccessibilityEvent): Boolean {
            events++
            kinds += AccessibilityEvent.eventTypeToString(event.eventType)
            return true
        }
    }

    private companion object {
        /** Three seconds at 60 Hz. */
        const val FRAMES = 180
        val SEED = "bob".hashCode()
    }
}
