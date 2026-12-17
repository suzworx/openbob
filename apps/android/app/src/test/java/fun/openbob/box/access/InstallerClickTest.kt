package `fun`.openbob.box.access

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Row 27.1 (owner OTA a): the installer clicker is one button, in one package, for a bounded window. These tests pin the
 * exact allowlist, the gate, and every refusal: a non-installer window is never even looked at, and a closed window
 * retrieves nothing.
 */
class InstallerClickTest {
    @get:Rule val tmp = TemporaryFolder()

    /** A stand-in kernel boot id: the gate's file stores it, so another value means another boot. */
    private val boot = "0f6e2b7a-64f2-4f02-9f65-2b7a64f24f02"

    private class FakeNode(
        override val packageName: CharSequence? = "com.android.packageinstaller",
        override val viewId: String? = InstallerClick.BUTTON,
        override val enabled: Boolean = true,
        override val clickable: Boolean = true,
    ) : InstallerNode {
        var clicks = 0
        override fun click(): Boolean {
            clicks++
            return true
        }
    }

    private class FakeWindow(
        override val packageName: CharSequence?,
        private val nodes: List<FakeNode>,
        private val looked: MutableList<String>? = null,
    ) : InstallerWindow {
        override fun button(viewId: String): InstallerNode? {
            looked?.add(viewId)
            return nodes.filter { it.viewId == viewId }.singleOrNull()
        }
    }

    @Test
    fun onlyTheSystemInstallersAreEverTouched() {
        for (pkg in InstallerClick.PACKAGES) assertTrue(pkg, InstallerClick.installer(pkg))
        for (pkg in listOf(null, "", "com.android.packageinstaller.evil", "com.google.android.packageinstaller.evil",
            " org.com.android.packageinstaller", "fun.openbob.box", "com.android.packageinstaller ")) {
            assertFalse("$pkg", InstallerClick.installer(pkg))
        }
        assertEquals(setOf("com.android.packageinstaller", "com.google.android.packageinstaller"), InstallerClick.PACKAGES)
        assertEquals("android:id/button1", InstallerClick.BUTTON)
    }

    @Test
    fun theInstallerButtonIsPressedInBothInstallerPackages() {
        for (pkg in InstallerClick.PACKAGES) {
            val button = FakeNode(packageName = pkg)
            val clicked = InstallerClick.tap(true) { FakeWindow(pkg, listOf(button)) }
            assertTrue(pkg, clicked)
            assertEquals(1, button.clicks)
        }
    }

    @Test
    fun aNonInstallerWindowIsNeverTouched() {
        val looked = ArrayList<String>()
        val button = FakeNode()
        assertFalse(InstallerClick.tap(true) { FakeWindow("com.example.other", listOf(button), looked) })
        assertEquals("not even asked for its buttons", emptyList<String>(), looked)
        assertEquals(0, button.clicks)
        // No window at all is the same: nothing is clicked.
        assertFalse(InstallerClick.tap(true) { null })
    }

    @Test
    fun outOfWindowNothingIsRetrievedAndNothingIsClicked() {
        assertFalse(InstallerClick.tap(false) { error("a closed window must retrieve no content") })
        assertFalse(InstallerClick.tap(false) { FakeWindow("com.android.packageinstaller", listOf(FakeNode())) })
    }

    @Test
    fun onlyTheExactButtonIdIsPressed() {
        for (id in listOf("android:id/button2", "com.android.packageinstaller:id/button1", "android:id/ok", null,
            "android:id/button1 ")) {
            val button = FakeNode(viewId = id)
            assertNull("$id", InstallerClick.target(FakeWindow("com.android.packageinstaller", listOf(button))))
            assertEquals(0, button.clicks)
        }
    }

    @Test
    fun aButtonInAnotherPackagesWindowOrADisabledOneIsRefused() {
        assertNull(InstallerClick.target(FakeWindow("com.android.packageinstaller",
            listOf(FakeNode(packageName = "com.example.other")))))
        assertNull(InstallerClick.target(FakeWindow("com.android.packageinstaller", listOf(FakeNode(enabled = false)))))
        assertNull(InstallerClick.target(FakeWindow("com.android.packageinstaller", listOf(FakeNode(clickable = false)))))
        // Two matches: the clicker never picks among them.
        assertNull(InstallerClick.target(FakeWindow("com.android.packageinstaller", listOf(FakeNode(), FakeNode()))))
    }

    @Test
    fun theGateIsClosedUntilTheControlServiceOpensItAndClosesOnItsOwn() {
        val dir = tmp.newFolder("files")
        assertFalse("nothing written yet", InstallerGate.allowed(dir, 1_000, boot))
        InstallerGate.allow(dir, 1_000, boot)
        assertTrue(InstallerGate.allowed(dir, 1_000, boot))
        assertTrue(InstallerGate.allowed(dir, 1_000 + InstallerClick.WINDOW_MS - 1, boot))
        assertFalse("the 20 s are over", InstallerGate.allowed(dir, 1_000 + InstallerClick.WINDOW_MS, boot))
        InstallerGate.allow(dir, 5_000, boot)
        InstallerGate.revoke(dir)
        assertFalse("a click closed it", InstallerGate.allowed(dir, 5_000, boot))
    }

    /**
     * The blocking reason for the boot id: elapsedRealtime starts at zero every boot, so a deadline written on a box up
     * for days would otherwise still be in the future for days after the reboot.
     */
    @Test
    fun aGateFromAPreviousBootIsClosedEvenBeforeItsDeadline() {
        val dir = tmp.newFolder("files")
        InstallerGate.allow(dir, 1_000, "boot-a")
        assertTrue("the same boot, inside its 20 s", InstallerGate.allowed(dir, 1_000, "boot-a"))
        assertFalse("the rebooted clock means nothing to the old deadline", InstallerGate.allowed(dir, 10, "boot-b"))
        assertFalse(InstallerGate.allowed(dir, 1_000, "boot-b"))
        assertFalse("no readable boot id is closed too", InstallerGate.allowed(dir, 1_000, null))
        // The new boot's own commit opens its own window, and the old boot's id no longer matches.
        InstallerGate.allow(dir, 2_000, "boot-b")
        assertTrue(InstallerGate.allowed(dir, 2_000, "boot-b"))
        assertFalse(InstallerGate.allowed(dir, 2_000, "boot-a"))
    }

    @Test
    fun aWindowCannotOpenWithoutABootId() {
        val dir = tmp.newFolder("files")
        InstallerGate.allow(dir, 10, null)
        assertFalse(InstallerGate.allowed(dir, 10, boot))
        assertFalse(InstallerGate.allowed(dir, 10, null))
    }

    @Test
    fun theBootIdReaderTrimsTheValueAndFailsClosed() {
        val file = tmp.newFile("boot_id")
        file.writeText(" $boot\n")
        assertEquals(boot, InstallerGate.bootId(file))
        file.writeText(" \n\t")
        assertNull("blank is unknown", InstallerGate.bootId(file))
        assertNull("missing is unknown", InstallerGate.bootId(tmp.root.resolve("missing")))
        assertNull("a directory cannot be read", InstallerGate.bootId(tmp.root))
    }

    @Test
    fun aMissingOrUnreadableGateIsClosedAndWritingItNeverThrows() {
        val missing = tmp.newFolder("missing").resolve("not-there")
        assertFalse(InstallerGate.allowed(missing, 10, boot))
        assertFalse(InstallerGate.allowed(tmp.root, 10, boot))
        val dir = tmp.newFolder("files")
        dir.resolve(InstallerGate.FILE).writeText("not a number")
        assertFalse("garbage is closed", InstallerGate.allowed(dir, 10, boot))
        dir.resolve(InstallerGate.FILE).writeText("999999999999999")
        assertFalse("a gate from before the boot id is closed", InstallerGate.allowed(dir, 10, boot))
        InstallerGate.allow(dir, 10, boot)
        assertTrue(InstallerGate.allowed(dir, 10, boot))
        assertEquals("one file, no temp left", listOf(InstallerGate.FILE), dir.list()!!.sortedArray().toList())
    }
}
