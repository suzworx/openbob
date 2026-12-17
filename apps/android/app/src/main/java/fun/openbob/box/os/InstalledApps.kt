package `fun`.openbob.box.os

import android.content.Intent
import android.content.pm.PackageManager

/** One launchable app on the box: what its icon says and the package that opens it. */
data class InstalledApp(val label: String, val pkg: String)

/**
 * The box's launchable apps (MAIN/LAUNCHER activities), Bob's own packages left out, one row per package (a blank
 * label shows the package name), sorted by label. It only reads PackageManager and starts nothing; Android 11+ visibility comes from the manifest's <queries>.
 */
object InstalledApps {
    private val bob = setOf("fun.openbob.box", "fun.openbob.box.local")

    fun list(pm: PackageManager): List<InstalledApp> =
        pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .mapNotNull { info ->
                val pkg = info.activityInfo?.packageName ?: return@mapNotNull null
                if (pkg in bob) null else InstalledApp(info.loadLabel(pm).toString().ifBlank { pkg }, pkg)
            }
            .distinctBy { it.pkg }
            .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.label })
}
