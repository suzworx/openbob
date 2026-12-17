package `fun`.openbob.box

import android.Manifest
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.util.Log
import android.view.View
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import `fun`.openbob.box.os.InstalledApps
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.ui.DebugClock
import `fun`.openbob.box.ui.FrameLog
import `fun`.openbob.box.ui.LocalNarrow
import `fun`.openbob.box.ui.narrowWindow
import `fun`.openbob.box.ui.os.BobOs
import `fun`.openbob.box.ui.os.LocalInstalledApps
import `fun`.openbob.box.ui.os.apps.LocalAsk
import `fun`.openbob.box.ui.os.apps.LocalBobApps
import `fun`.openbob.box.ui.os.apps.LocalInUse
import `fun`.openbob.box.ui.os.components.GateKey
import `fun`.openbob.box.ui.os.components.LocalPipCorner

/**
 * Plan 40.2 (D-40.2-r5): a screen that shows the one Bob of the process ([BobProcess]): HOME's [MainActivity] and the split
 * half's [SplitActivity]. Thin: Bob OS on the screen ([BobScreen]), the permission launchers, the system bars, the frame
 * log, Reclaim, and the host lifecycle (register, attach, detach, unregister). Fullscreen, landscape, always on.
 */
abstract class BobHostActivity : ComponentActivity(), BobProcess.Host {
    /**
     * The system UI flags Bob asks for: HOME Bob is immersive and lays out under the bars ([IMMERSIVE]). [SplitActivity]
     * overrides it, since Android 10 force-shows the bars while a split is visible and they would draw over Bob.
     */
    @Suppress("DEPRECATION")
    internal open val barFlags: Int = IMMERSIVE

    /** A split half never has the focus for long (the other app takes it): its bars are hidden on resume too. */
    protected open val split: Boolean = false

    /** The Bob this screen registered with: alive for as long as any host exists, so never a closed one. */
    private lateinit var bob: BobProcess
    /** A launch handed away in [opens]: it never shows or starts Bob. */
    private var handedOff = false
    /** The `ui frame` smoothness line, once a minute while Bob is in front. */
    private var frames: FrameLog? = null

    private val askMic = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) bob.controller.start() else Toast.makeText(this, "Bob needs the microphone to hear you", Toast.LENGTH_LONG).show()
    }

    /** On the first selfie, never at start. */
    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        bob.controller.cameraPermission(granted)
    }

    /** Before Bob shows: false hands this launch away (it finishes at once and never registers). */
    protected open fun opens(): Boolean = true

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!opens()) {
            handedOff = true
            finish()
            return
        }
        bob = (application as BobApp).box
        bob.register(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContent { BobScreen(bob) }
    }

    override fun askMic() = askMic.launch(Manifest.permission.RECORD_AUDIO)

    override fun askCamera() = askCamera.launch(Manifest.permission.CAMERA)

    /** The system's Wi-Fi panel (Android 10's own), else the Portal's Settings: Bob cannot switch networks himself. */
    override fun openWifiPanel() {
        val opened = runCatching { startActivity(Intent(Settings.Panel.ACTION_WIFI)) }.isSuccess
        Log.i("BobBox", "wifi panel opened=$opened")
        if (opened) reclaimLater() else openPortalSettings()
    }

    override fun openPortalSettings() {
        if (PortalSettings.open(this)) reclaimLater()
        else Toast.makeText(this, "Settings isn't available on this device", Toast.LENGTH_LONG).show()
    }

    /** Bob opened a grown-up's surface over himself: he takes the screen back when the unlocked minutes end ([Reclaim]). */
    private var opened = false
    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    private val reclaim = Runnable {
        val front = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
        // A call started over the panel holds the screen and the mic: never covered by Bob.
        val inCall = inCall()
        if (opened && !front && inCall) Log.i("BobBox", "reclaim skipped reason=in_call")
        if (Reclaim.takesBack(opened, front, inCall)) {
            Log.i("BobBox", "reclaim the screen reason=unlock_ended")
            // The SYSTEM_ALERT_WINDOW grant lets Bob start his own screen from behind another app's (Android 10).
            val home = HomeAliasReceiver.homeIntent(this)
            val intent = if (packageManager.resolveActivity(home, 0) != null) home
                else Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            runCatching { startActivity(intent) }.onFailure { Log.i("BobBox", "reclaim failed error=${it.javaClass.simpleName}") }
        }
        opened = false
    }

    /** A call is up (the audio mode is not normal): Reclaim and the Back to Bob button both stay off it. */
    private fun inCall(): Boolean = CallState.inCall(this)

    private fun reclaimLater() {
        val due = Reclaim.dueIn(bob.os.model.value.unlockedUntilMs, System.currentTimeMillis()) ?: return
        opened = true
        main.removeCallbacks(reclaim)
        main.postDelayed(reclaim, due)
        Log.i("BobBox", "reclaim due_ms=$due")
    }

    override fun onStart() {
        super.onStart()
        if (handedOff) return
        bob.overlay.hide()
        // Bob starts with the first started host (or asks for the mic); a handover between hosts never stops him.
        bob.attach(this)
    }

    override fun onResume() {
        super.onResume()
        if (handedOff) return
        // In front again (Back from Settings, or the panel closed): nothing to take back.
        opened = false
        main.removeCallbacks(reclaim)
        bob.controller.call(inCall())
        // Row 40.1: Bob is in front, so the launch is over: the button goes and the launch is forgotten.
        bob.os.resumed()
        bob.backToBob.hide()
        hideBars()
        // Row 15.2: the live mirror copies this window only while Bob is in front.
        bob.controller.mirrorResumed(window)
        (frames ?: FrameLog(window).also { frames = it }).start()
    }

    override fun onPause() {
        frames?.stop()
        // I-42.1-c2: a call's screen coming over Bob closes a picture up (the audio mode is the only call signal).
        if (!handedOff) {
            bob.controller.call(inCall())
            // Row 15.2: nothing of Bob is mirrored behind another app or the lock screen.
            bob.controller.mirrorPaused()
        }
        super.onPause()
    }

    override fun onStop() {
        if (!handedOff) { bob.controller.call(inCall()); bob.detach(this, isChangingConfigurations) }
        super.onStop()
        // Row 40.1: Bob stopped after launching an app: the floating button leads back to him. Only once no host is
        // started: a host stopping while another still shows Bob (a split half) leaves Bob in sight, so no button.
        if (!handedOff && !isFinishing && !isChangingConfigurations && !bob.started) bob.backToBob.stopped(bob.os.launched, inCall(), bob.os.model.value.guest != null)
    }

    /** The last host stopped: another app is in front (Meta's Settings, a call, a panel), so the privacy dot stays in sight over it. */
    override fun showPill() {
        bob.showPill(HomeAliasReceiver.isOn(this), isFinishing, isChangingConfigurations)
    }

    override fun onDestroy() {
        main.removeCallbacks(reclaim)
        if (!handedOff) {
            // The pill and the button are not this host's to hide: a host starting hides them, and Bob closing (close)
            // hides both. A split half destroyed after HOME stopped would otherwise take the pill off the app in front.
            // The last host finishing closes Bob; a configuration change or another live host keeps him.
            bob.unregister(this, isFinishing && !isChangingConfigurations)
        }
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus || split) hideBars()
    }

    /** Immersive: no system bar over Bob. */
    private fun hideBars() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = barFlags
    }

    internal companion object {
        @Suppress("DEPRECATION")
        const val IMMERSIVE = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or
            View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
            View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
    }
}

/** Bob OS on the screen, for any host: the one composition of the box ([BobProcess]'s controller and shell). */
@Composable
fun BobScreen(box: BobProcess) {
    val controller = box.controller
    val os = box.os
    val model by controller.model.collectAsState()
    val live by controller.live.collectAsState()
    val shell by os.model.collectAsState()
    val aside by os.aside.collectAsState()
    val breath by os.breath.collectAsState()
    val tour by os.tour.collectAsState()
    val glow by os.glow.collectAsState()
    val pipCorner by os.pipCorner.collectAsState()
    // Row 2.1: the slideshow's slides, rebuilt when the feed or its photo cache changed ([Live.ambientAt]), the timers
    // move, or the person's kinds or guest mode change (a guest sees no photos). [SlideShow.holdMs] is the saved hold.
    val slides = remember(model.timers, shell.guest, shell.ambient.kinds, live.ambientAt) {
        box.slides(model.timers, shell.guest != null, shell.ambient.kinds)
    }
    // Bob's per-frame inputs: read in his frame loop and draw only (the provider), so they never recompose.
    val visuals = controller.visuals.collectAsState()
    val packages = LocalContext.current.packageManager
    // Debug builds: the drift check's pinned clock and frozen Bob (DebugClock, set over adb only).
    DebugClock.Provide {
        // An app's tap that speaks for the person (Games, Timers): a typed turn.
        CompositionLocalProvider(LocalBobApps provides box.apps, LocalAsk provides controller::ask, LocalInUse provides controller::inUse,
            LocalInstalledApps provides { InstalledApps.list(packages) },
            // A split half (D-40.2-j): the chrome goes compact by the one narrowness rule, read from the window here.
            LocalNarrow provides LocalConfiguration.current.let { narrowWindow(it.screenWidthDp, it.screenHeightDp) },
            // D-40.3-h: an app Bob launched may be in picture-in-picture over the dock's corner.
            LocalPipCorner provides pipCorner) {
            BobOs(shell, aside, model, live, visuals = { visuals.value }, onGo = { target, value -> os.go(target, value) }, onBack = { if (!controller.closePicture()) os.back() },
                onCloseRecent = os::closeRecent,
                // A touch on Bob brings him forward (a pairing code stepped past comes back), then the tap is his.
                onTap = { os.forward(); controller.tap() }, onNightCalm = controller::setNightCalm,
                onGate = { key -> when (key) {
                    GateKey.ERASE -> os.gateErase()
                    GateKey.CLOSE -> os.gateClose()
                    else -> os.gateDigit(key.digit)
                } }, onLock = os::lock, onPreviewView = controller::attachPreview, onInstallUpdate = controller::installUpdate,
                onLaterUpdate = controller::laterUpdate, onConfirm = os::confirm, breath = breath, onUndo = os::undoUnpin,
                onDismissAlert = os::dismissAlert, onStopRemote = os::stopRemote, onAlertAction = os::alertAction, onCancelPending = os::cancelPending,
                onHeardTap = controller::heardTap, onTouched = os::touched, onSelfieKeep = controller::selfieKeep,
                onSelfieRetake = controller::selfieRetake,
                // An edge drag's own event (E-4.3-c): the same go and back a tap makes, with Source.GESTURE, so the log
                // tells the gesture apart from the tap. The shell sends only these two ([edgeCommit]).
                onGesture = { event -> when (event) {
                    is OsEvent.Go -> os.go(event.target, event.value, event.source)
                    is OsEvent.Back -> os.back(event.source)
                    else -> Unit
                } }, tour = tour, onSceneSuggest = os::sceneSuggestAnswer, glow = glow,
                slides = slides, photo = box::photo)
        }
    }
}
