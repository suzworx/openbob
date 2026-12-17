package `fun`.openbob.box.os

import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.ResolveInfo
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** D-1.3-a: the launchable apps on the box, Bob's own left out, sorted by label; reading only. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class InstalledAppsTest {
    private val pm = RuntimeEnvironment.getApplication().packageManager

    private val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

    private fun resolve(pkg: String, label: String, activity: String = "Main"): ResolveInfo = ResolveInfo().apply {
        nonLocalizedLabel = label
        activityInfo = ActivityInfo().apply {
            packageName = pkg
            name = "$pkg.$activity"
            applicationInfo = ApplicationInfo().apply { packageName = pkg }
        }
    }

    @Test fun listsTheLauncherAppsByLabelWithoutBobOrNonLaunchers() {
        val shadow = shadowOf(pm)
        shadow.addResolveInfoForIntent(launcher, resolve("com.example.zoo", "Zoo"))
        shadow.addResolveInfoForIntent(launcher, resolve("com.example.apple", "apple"))
        shadow.addResolveInfoForIntent(launcher, resolve("fun.openbob.box", "Bob"))
        shadow.addResolveInfoForIntent(launcher, resolve("fun.openbob.box.local", "Bob local"))
        // A package with a MAIN activity but no launcher entry never shows.
        shadow.addResolveInfoForIntent(Intent(Intent.ACTION_MAIN), resolve("com.example.service", "Service"))
        shadow.installPackage(PackageInfo().apply {
            packageName = "com.example.service"
            applicationInfo = ApplicationInfo().apply { packageName = "com.example.service" }
        })

        assertEquals(
            listOf(InstalledApp("apple", "com.example.apple"), InstalledApp("Zoo", "com.example.zoo")),
            InstalledApps.list(pm),
        )
    }

    @Test fun aPackageWithTwoLauncherActivitiesIsListedOnce() {
        val shadow = shadowOf(pm)
        shadow.addResolveInfoForIntent(launcher, resolve("com.example.two", "Two", "Main"))
        shadow.addResolveInfoForIntent(launcher, resolve("com.example.two", "Two", "Second"))

        assertEquals(listOf(InstalledApp("Two", "com.example.two")), InstalledApps.list(pm))
    }

    @Test fun aBlankLabelShowsThePackageName() {
        shadowOf(pm).addResolveInfoForIntent(launcher, resolve("com.example.blank", "  "))

        assertEquals(listOf(InstalledApp("com.example.blank", "com.example.blank")), InstalledApps.list(pm))
    }
}
