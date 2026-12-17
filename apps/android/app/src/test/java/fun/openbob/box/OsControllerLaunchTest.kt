package `fun`.openbob.box

import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.ResolveInfo
import `fun`.openbob.box.os.OsEffect
import `fun`.openbob.box.os.OsMachine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * D-1.3-b: OsController's Launch runner (OsControllerTest's Robolectric half, since it needs a real PackageManager). Only
 * an app InstalledApps lists starts, with its launch intent and NEW_TASK; anything else is refused or logged by its
 * package name alone, and Bob stays in front.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class OsControllerLaunchTest {
    private val app = RuntimeEnvironment.getApplication()
    private val pm = shadowOf(app.packageManager)
    private val logs = ArrayList<String>()
    private val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

    private fun controller() = OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, log = { logs += it }, context = app)

    private fun resolve(pkg: String): ResolveInfo = ResolveInfo().apply {
        nonLocalizedLabel = "Label of $pkg"
        activityInfo = ActivityInfo().apply {
            packageName = pkg
            name = "$pkg.Main"
            applicationInfo = ApplicationInfo().apply { packageName = pkg }
        }
    }

    /** Listed by InstalledApps, and its launch intent resolves (getLaunchIntentForPackage asks with the package set). */
    private fun install(pkg: String) {
        pm.addResolveInfoForIntent(launcher, resolve(pkg))
        pm.addResolveInfoForIntent(Intent(launcher).setPackage(pkg), resolve(pkg))
    }

    @Test fun anInstalledAppStartsItsLaunchIntentInANewTask() {
        install("com.example.zoo")

        controller().run(OsEffect.Launch("com.example.zoo"))

        val started = shadowOf(app).nextStartedActivity
        assertEquals("com.example.zoo", started.component?.packageName ?: started.`package`)
        assertEquals(Intent.FLAG_ACTIVITY_NEW_TASK, started.flags and Intent.FLAG_ACTIVITY_NEW_TASK)
        assertEquals(emptyList<String>(), logs)
    }

    @Test fun aListedAppWithNoLaunchIntentIsLoggedByPackageAndNothingStarts() {
        // Listed, but its launch intent no longer resolves (gone since the list was read).
        pm.addResolveInfoForIntent(launcher, resolve("com.example.gone"))

        controller().run(OsEffect.Launch("com.example.gone"))

        assertNull(shadowOf(app).nextStartedActivity)
        assertEquals(listOf("os launch missing pkg=com.example.gone"), logs)
    }

    /**
     * D-1.3-c: All apps' tap (os:launch) passes the gate, then starts the app; the server's voice move and the control
     * channel's go never reach it, even on the unlocked box.
     */
    @Test fun osLaunchStartsOnlyFromATouchPastTheGate() {
        install("com.example.zoo")
        val os = controller()

        os.go(OsMachine.LAUNCH, "com.example.zoo")
        assertNull("locked: the gate asks first", shadowOf(app).nextStartedActivity)
        val answer = "%02d".format(os.model.value.gate!!.sum.answer)
        answer.forEach { os.gateDigit(it.digitToInt()) }
        assertEquals("com.example.zoo", shadowOf(app).nextStartedActivity.let { it.component?.packageName ?: it.`package` })

        os.fromServer(OsMachine.LAUNCH, "com.example.zoo", confirm = false)
        os.fromControl(OsMachine.LAUNCH, "com.example.zoo")
        assertNull("voice and control start nothing", shadowOf(app).nextStartedActivity)
        assertEquals(emptyList<String>(), logs)
    }

    @Test fun aPackageNotInTheListIsRefused() {
        install("com.example.zoo")
        // Present with a launch intent, but not a launcher app: the server or the model can't reach it.
        pm.addResolveInfoForIntent(Intent(launcher).setPackage("com.example.hidden"), resolve("com.example.hidden"))

        val os = controller()
        os.run(OsEffect.Launch("com.example.hidden"))
        os.run(OsEffect.Launch("fun.openbob.box"))
        os.run(OsEffect.Launch("not a package; rm -rf"))

        assertNull(shadowOf(app).nextStartedActivity)
        assertEquals(listOf("os launch refused pkg=com.example.hidden", "os launch refused pkg=fun.openbob.box",
            "os launch refused pkg=invalid"), logs)
    }
}
