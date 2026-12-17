package `fun`.openbob.box.ui.os

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * Settings, People (row 26.1): the page offers the box's names, Just Bob, Add a name and Forget names; Add opens one field
 * whose Add stays disabled until a real name is typed, then sends it as the box's own [OsMachine.WHO_ADD].
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class PeoplePageTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private var scenario: ActivityScenario<ComponentActivity>? = null

    @After fun drained() {
        scenario?.close()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(5) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    @Test fun addOpensOneFieldAndStaysDisabledUntilANameIsTyped() {
        val calls = ArrayList<Pair<String, String?>>()
        val os = OsModel(people = listOf("Grandma", "Sam"), person = "Grandma")
        show { PeoplePage(os, onGo = { target, value -> calls += target to value }) }
        rule.onNodeWithText("Now: Grandma").assertExists()
        rule.onNodeWithText(PERSON_ADD).performClick()
        rule.waitForIdle()
        rule.onNodeWithContentDescription(PERSON_NAME_HINT).assertExists()
        rule.onNodeWithText(PERSON_ADD_ACTION).assertIsNotEnabled()
        rule.onNodeWithContentDescription(PERSON_NAME_HINT).performTextInput("Uncle")
        rule.waitForIdle()
        rule.onNodeWithText(PERSON_ADD_ACTION).assertIsEnabled().performClick()
        rule.waitForIdle()
        assertEquals(listOf(OsMachine.WHO_ADD to "Uncle"), calls)
    }

    /** Hosts [content] in a plain ComponentActivity, registered here (the unit tests have no merged test manifest). */
    private fun show(content: @Composable () -> Unit) {
        val app = RuntimeEnvironment.getApplication()
        val host = ComponentName(app, ComponentActivity::class.java)
        shadowOf(app.packageManager).addActivityIfNotPresent(host)
        shadowOf(app.packageManager).addIntentFilterForActivity(host,
            IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        scenario = ActivityScenario.launch(ComponentActivity::class.java).onActivity { it.setContent(content = content) }
    }
}
