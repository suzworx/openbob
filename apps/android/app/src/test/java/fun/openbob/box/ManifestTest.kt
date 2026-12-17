package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** What Bob may ask Android for, read from the manifest itself. */
class ManifestTest {
    private val manifest = File("src/main/AndroidManifest.xml").readText()
    private val gradle = File("build.gradle.kts").readText()

    private fun asksFor(permission: String) = manifest.contains("""<uses-permission android:name="android.permission.$permission"""")

    /**
     * The log stream and the diagnostics bundle read logcat from Bob's own process: without READ_LOGS Android gives an
     * app only its own entries, so nothing of another app can leave the box. Never ask for it.
     */
    @Test
    fun bobNeverAsksToReadOtherAppsLogs() {
        assertFalse(manifest.contains("READ_LOGS"))
    }

    /** The update prompt's Install runs a PackageInstaller session, which needs "Install unknown apps" for Bob. */
    @Test
    fun bobAsksToInstallHisOwnUpdates() {
        assertTrue(asksFor("REQUEST_INSTALL_PACKAGES"))
    }

    /**
     * A release build is profileable by the shell (Android 10+), so `simpleperf` can sample the build a household runs on
     * the Portal; only the shell (adb) may, never another app, and it is not debuggable.
     */
    /**
     * Cleartext: a release build merges only the main manifest (and its libraries'), which sets no network config and no
     * usesCleartextTraffic, so Android's own default holds there (targetSdk 28+: cleartext forbidden). A debug build may
     * reach a ws:// dev server; the local test build (-PbobLocal=true) only 127.0.0.1 and localhost, through adb reverse.
     */
    @Test
    fun cleartextIsForbiddenInReleaseAndOnlyToThePcInTheLocalBuild() {
        assertFalse(manifest.contains("usesCleartextTraffic"))
        assertFalse(manifest.contains("networkSecurityConfig"))
        assertTrue(Regex("""targetSdk = (\d+)""").find(gradle)!!.groupValues[1].toInt() >= 28)
        val debug = File("src/debug/AndroidManifest.xml").readText()
        assertFalse(debug.contains("usesCleartextTraffic"))
        assertTrue(debug.contains("""android:networkSecurityConfig="${'$'}{bobNetworkConfig}""""))
        assertTrue(gradle.contains("""manifestPlaceholders["bobNetworkConfig"] = if (local) "@xml/network_local" else "@xml/network_debug""""))
        val local = File("src/debug/res/xml/network_local.xml").readText()
        assertTrue(local.contains("""<base-config cleartextTrafficPermitted="false" />"""))
        val domains = Regex("""<domain[^>]*>([^<]+)</domain>""").findAll(local).map { it.groupValues[1] }.toList()
        assertEquals(listOf("127.0.0.1", "localhost"), domains)
        assertFalse(local.contains("""includeSubdomains="true""""))
    }

    /**
     * The local test build installs beside the household's Bob and must never take what is his: its own package and
     * label, and none of his device roles (boot and crash relaunch, the control service, the accessibility service, the
     * HOME switch, and through it the screensaver guard, which acts only for a HOME Bob).
     */
    @Test
    fun theLocalBuildIsItsOwnAppWithNoneOfBobsDeviceRoles() {
        assertTrue(gradle.contains("""applicationId = if (local) "fun.openbob.box.local" else "fun.openbob.box""""))
        assertTrue(gradle.contains("""manifestPlaceholders["bobDeviceRoles"] = (!local).toString()"""))
        assertTrue(gradle.contains("""if (local) "ws://127.0.0.1:7444/v2/cardputer" else "wss://api.heybob.xyz/v2/cardputer""""))
        assertTrue(manifest.contains("""android:label="${'$'}{bobLabel}""""))
        for (component in listOf(".BootReceiver", ".RelaunchReceiver", ".control.ControlService", ".HomeAliasReceiver",
            ".access.BobAccessibilityService")) {
            val element = Regex("""android:name="${Regex.escape(component)}"[^>]*>""").find(manifest)!!.value
            assertTrue("$component follows bobDeviceRoles", element.contains("""android:enabled="${'$'}{bobDeviceRoles}""""))
        }
        // HOME itself stays off in every build until portal:provision turns it on through the receiver above.
        val alias = Regex("""android:name="\.HomeAlias"[^>]*>""").find(manifest)!!.value
        assertTrue(alias.contains("""android:enabled="false""""))
    }

    /**
     * D24 (O8/O26) + row 27.1: one accessibility service. It reads the foreground package and the audio mode; window
     * content is reached ONLY through the installer clicker's exact allowlist: the system installer's own package, the
     * exact `android:id/button1`, and only while the control service's 20 s window is open. No text, no children, no
     * keys, no gesture, and no other package or window. `InstallerClickTest` proves each refusal at the rule's level.
     */
    @Test
    fun theAccessibilityServiceReachesTheInstallerOnlyThroughItsExactAllowlist() {
        val service = Regex("""<service\s+android:name="\.access\.BobAccessibilityService"[\s\S]*?</service>""")
            .find(manifest)?.value
        assertTrue("the accessibility service is declared", service != null)
        assertTrue(service!!.contains("""android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE""""))
        assertTrue(service.contains("""android:exported="true""""))
        assertTrue(service.contains("""android:name="android.accessibilityservice""""))
        assertTrue(service.contains("""android:resource="@xml/accessibility_service""""))
        val xml = File("src/main/res/xml/accessibility_service.xml").readText()
        assertTrue(xml.contains("""android:accessibilityEventTypes="typeWindowStateChanged""""))
        // Row 27.1: content is readable at all only so the installer's dialog can be pressed; the view ids come with it.
        assertTrue(xml.contains("""android:canRetrieveWindowContent="true""""))
        assertTrue(xml.contains("""android:accessibilityFlags="flagReportViewIds""""))
        assertTrue(xml.contains("""android:canRequestFilterKeyEvents="false""""))
        assertFalse(xml.contains("typeViewTextChanged"))
        assertFalse(xml.contains("typeWindowContentChanged"))
        assertFalse(xml.contains("flagRequestFilterKeyEvents"))
        val source = File("src/main/java/fun/openbob/box/access/BobAccessibilityService.kt").readText()
        // The code alone, comments aside: exactly one retrieval, one lookup and one action, and the action is the click.
        val code = source.lines().filterNot { it.trimStart().startsWith("*") }.joinToString("\n")
        assertEquals(1, Regex("""[Rr]ootInActiveWindow""").findAll(code).count())
        assertEquals(1, Regex("""findAccessibilityNodeInfosByViewId""").findAll(code).count())
        assertEquals(1, Regex("""performAction\(""").findAll(code).count())
        assertTrue(source.contains("performAction(AccessibilityNodeInfo.ACTION_CLICK)"))
        // Only a window whose event package is a system installer can reach the clicker at all.
        assertTrue(source.contains("if (InstallerClick.installer(event.packageName)) tapInstaller("))
        assertFalse(source.contains("onKeyEvent"))
        for (banned in listOf("event.text", "getText(", "contentDescription", "getChild(", "getChildCount(", "dispatchGesture")) {
            assertFalse(banned, source.contains(banned))
        }
        val clicker = File("src/main/java/fun/openbob/box/access/InstallerClick.kt").readText()
        // The allowlist itself: the two system installers by exact name, and the one button id.
        assertTrue(clicker.contains("""val PACKAGES = setOf("com.android.packageinstaller", "com.google.android.packageinstaller")"""))
        assertTrue(clicker.contains("""const val BUTTON = "android:id/button1""""))
        for (banned in listOf(".text", "getText", "contentDescription", "getChild(", "getChildCount(", "dispatchGesture")) {
            assertFalse(banned, clicker.contains(banned))
        }
        // The gate the control service opens around the commit is the clicker's only permission.
        assertTrue(source.contains("InstallerGate.allowed(filesDir, SystemClock.elapsedRealtime())"))
        assertTrue(File("src/main/java/fun/openbob/box/control/PackageUpdates.kt").readText()
            .contains("InstallerGate.allow(context.filesDir, SystemClock.elapsedRealtime())"))
        // The description the person reads in Settings says what is read, and why.
        assertTrue(File("src/main/res/values/strings.xml").readText().contains("installer to press Install"))
    }

    @Test
    fun releaseIsProfileableByTheShellOnly() {
        assertTrue(manifest.contains("""<profileable android:shell="true" />"""))
        assertFalse(manifest.contains("android:debuggable"))
    }

    /**
     * Row 15.2 (owner O12): the live mirror is PixelCopy of Bob's own window, never MediaProjection: no
     * MEDIA_PROJECTION permission, no mediaProjection service type, and no PROJECT_MEDIA appop to provision. So the box
     * can never capture another app's screen, and its camera preview stays black in the mirror.
     */
    @Test
    fun theLiveMirrorCopiesBobsOwnWindowAndNeverAsksForMediaProjection() {
        assertFalse(manifest.contains("MEDIA_PROJECTION"))
        assertFalse(manifest.contains("mediaProjection"))
        val source = File("src/main/java/fun/openbob/box/MirrorCapture.kt").readText()
        assertTrue(source.contains("PixelCopy.request"))
        assertFalse(source.contains("MediaProjectionManager"))
        assertFalse(source.contains("createScreenCaptureIntent"))
        assertFalse(File("../scripts/portal.mjs").readText().contains("PROJECT_MEDIA"))
    }

    /**
     * Test audio into Bob's mic (converse.mjs --inject) is a debug build's alone: the main source set (all a release build
     * has) only declares the seam ([MicFeed]) and never fills it; the one feed is TestAudio in src/debug, reached through
     * the DUMP-guarded DebugDriver, which only the debug manifest declares.
     */
    @Test
    fun releaseHasNoTestAudioInjector() {
        val main = File("src/main").walk().filter { it.extension == "kt" }.toList()
        val implementsFeed = Regex("""(:|,)\s*MicFeed\b(?!\?)""")
        assertTrue("main declares the seam", main.any { it.readText().contains("interface MicFeed") })
        assertEquals("nothing in main implements it", emptyList<String>(), main.filter { implementsFeed.containsMatchIn(it.readText()) }.map { it.name })
        assertEquals("nothing in main sets it", emptyList<String>(), main.filter { it.readText().contains("DebugBus.mic =") }.map { it.name })
        assertFalse(main.any { it.readText().contains("TestAudio") })
        assertTrue(File("src/debug/java/fun/openbob/box/TestAudio.kt").readText().contains("class TestAudio : MicFeed"))
        assertFalse(manifest.contains("DebugDriver"))
        val driver = Regex("""android:name="\.DebugDriver"[^>]*>""").find(File("src/debug/AndroidManifest.xml").readText())!!.value
        assertTrue(driver.contains("""android:permission="android.permission.DUMP""""))
    }
}
