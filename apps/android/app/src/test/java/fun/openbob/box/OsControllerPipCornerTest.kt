package `fun`.openbob.box

import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.ResolveInfo
import android.provider.Settings
import `fun`.openbob.box.os.OsEffect
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * D-40.3-h2 (row 40.3): the dock's PiP corner survives a restart of Bob (the os-pip scenario's last step), is dropped by a
 * fresh boot, and is cleared when Bob next opens an app himself. D-40.3-h3: it is set only when the app Bob left can go
 * into picture-in-picture, and nothing is persisted when the boot count is unknown.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class OsControllerPipCornerTest {
    private val app = RuntimeEnvironment.getApplication()
    private val pkg = "com.example.zoo"

    private fun controller() = OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, context = app)

    private fun prefs() = app.getSharedPreferences(BoxController.PREFS, Context.MODE_PRIVATE)

    /** Installs [pkg] with one launcher activity, which declares picture-in-picture when [pip]. */
    private fun install(pip: Boolean = true) {
        val activity = ActivityInfo().apply {
            packageName = pkg
            name = "$pkg.Main"
            applicationInfo = ApplicationInfo().apply { packageName = pkg }
            if (pip) flags = flags or OsController.FLAG_SUPPORTS_PIP
        }
        val shadow = shadowOf(app.packageManager)
        shadow.installPackage(PackageInfo().apply {
            packageName = pkg
            applicationInfo = activity.applicationInfo
            activities = arrayOf(activity)
        })
        val ri = ResolveInfo().apply { nonLocalizedLabel = "Zoo"; activityInfo = activity }
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        shadow.addResolveInfoForIntent(launcher, ri)
        shadow.addResolveInfoForIntent(Intent(launcher).setPackage(pkg), ri)
    }

    private fun boot(count: Int) = Settings.Global.putInt(app.contentResolver, Settings.Global.BOOT_COUNT, count)

    /** Bob launches the app, then comes back in front. */
    private fun leftAnApp(): OsController = controller().also { it.run(OsEffect.Launch(pkg)); it.resumed() }

    @Test fun noLaunchNoCorner() {
        assertFalse(controller().pipCorner.value)
    }

    @Test fun anAppWithoutPipSetsNoCorner() {
        install(pip = false)
        boot(3)
        assertFalse(leftAnApp().pipCorner.value)
        assertFalse(prefs().contains(OsController.KEY_PIP_BOOT))
    }

    @Test fun theCornerSurvivesARestartOfBob() {
        install()
        boot(3)
        assertTrue(leftAnApp().pipCorner.value)
        assertTrue("a new controller (Bob restarted) keeps it", controller().pipCorner.value)
    }

    @Test fun anUnknownBootCountPersistsNothing() {
        install()
        assertTrue("BOOT_COUNT missing: the corner holds for this run", leftAnApp().pipCorner.value)
        assertFalse(prefs().contains(OsController.KEY_PIP_BOOT))
        assertFalse("and a restart shows none", controller().pipCorner.value)
        boot(0)
        assertTrue(leftAnApp().pipCorner.value)
        assertFalse("BOOT_COUNT 0 is unknown too", prefs().contains(OsController.KEY_PIP_BOOT))
    }

    @Test fun aFreshBootDropsTheCorner() {
        install()
        boot(4)
        assertTrue(leftAnApp().pipCorner.value)
        boot(5)
        assertFalse(controller().pipCorner.value)
    }

    @Test fun bobOpeningAnAppClearsTheCorner() {
        install()
        boot(4)
        val os = leftAnApp()
        os.run(OsEffect.Launch(pkg))
        assertFalse(os.pipCorner.value)
        assertFalse("and a restart then shows none", controller().pipCorner.value)
        assertFalse(prefs().contains(OsController.KEY_PIP_BOOT))
    }
}
