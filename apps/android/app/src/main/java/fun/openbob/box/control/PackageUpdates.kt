package `fun`.openbob.box.control

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import `fun`.openbob.box.access.InstallerGate
import java.io.File

/**
 * The [Updater]'s Android side, in the control process: free space, signing certificates (the installed app's and
 * the downloaded APK's) and the PackageInstaller session. The session's end comes back to [ControlService] as
 * [ControlService.ACTION_INSTALL_STATUS]; Android itself asks the person to confirm. Bob never opens or changes the
 * "Install unknown apps" setting.
 *
 * Row 27.1: the commit is also what opens the accessibility service's one window to press that confirmation for Bob
 * ([InstallerGate], 20 s, one click, `access/InstallerClick.kt`); a commit that throws closes it again.
 */
class PackageUpdates(private val context: Context) : UpdateDevice {
    private val packages: PackageManager get() = context.packageManager

    override fun freeBytes(): Long = context.cacheDir.usableSpace

    override fun installedCerts(): List<ByteArray> = certs(packages.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES))

    // GET_SIGNATURES too: Android 9 leaves an archive's signingInfo empty and fills only the old field.
    @Suppress("DEPRECATION")
    override fun apkCerts(apk: File): List<ByteArray> =
        certs(packages.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES))

    override fun canInstall(): Boolean = packages.canRequestPackageInstalls()

    override fun install(apk: File, session: (Int) -> Unit) {
        val installer = packages.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
        }
        val id = installer.createSession(params)
        session(id) // before the commit: its statuses carry this id (EXTRA_SESSION_ID)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("bob.apk", 0, apk.length()).use { out ->
                    apk.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                // Row 27.1: the confirmation Android is about to show may be pressed for Bob, for 20 s and once.
                InstallerGate.allow(context.filesDir, SystemClock.elapsedRealtime())
                session.commit(statusSender())
            }
        } catch (e: Exception) {
            InstallerGate.revoke(context.filesDir)
            runCatching { installer.abandonSession(id) }
            throw e
        }
    }

    /** The session reports to the control service; PackageInstaller fills in the status, so the intent stays mutable. */
    private fun statusSender(): IntentSender {
        val intent = Intent(context, ControlService::class.java).setAction(ControlService.ACTION_INSTALL_STATUS)
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent.getForegroundService(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutable).intentSender
    }

    @Suppress("DEPRECATION")
    private fun certs(info: PackageInfo?): List<ByteArray> =
        (info?.signingInfo?.apkContentsSigners?.takeIf { it.isNotEmpty() } ?: info?.signatures)?.map { it.toByteArray() }.orEmpty()
}
