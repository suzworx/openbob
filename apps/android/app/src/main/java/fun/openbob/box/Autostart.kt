package `fun`.openbob.box

import android.app.AlarmManager
import android.app.Application
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.camera.core.CameraXConfig
import androidx.core.content.ContextCompat
import `fun`.openbob.box.access.BobAccessibility
import `fun`.openbob.box.access.BobAccessibilityService
import `fun`.openbob.box.access.CallSignals
import `fun`.openbob.box.access.CoarseSignals
import `fun`.openbob.box.control.ControlBridge
import `fun`.openbob.box.control.ControlService
import `fun`.openbob.box.control.CrashLog
import `fun`.openbob.box.control.Logcat
import `fun`.openbob.box.os.BackToBob
import `fun`.openbob.box.os.Slide
import `fun`.openbob.box.os.Slides
import `fun`.openbob.box.os.Target
import `fun`.openbob.box.ui.os.apps.BobApps
import `fun`.openbob.box.ui.os.apps.GalleryRepo
import `fun`.openbob.box.ui.os.apps.GamesRepo
import `fun`.openbob.box.ui.os.apps.WeatherRepo
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import `fun`.openbob.box.ui.PICTURE_PX

/**
 * Bob is always there: he opens after every power-on or restart, after an app update, and again a
 * few seconds after a crash. Pairing survives all of these (the device token lives in app storage).
 *
 * Android 10 lets an app bring itself to the front from the background only while it holds
 * "display over other apps" (SYSTEM_ALERT_WINDOW); grant it once with
 * `adb shell appops set fun.openbob.box SYSTEM_ALERT_WINDOW allow` (it survives reboots).
 */
object Autostart {
    private const val TAG = "BobBox"

    fun open(context: Context, why: String) {
        // Once Bob is HOME (portal:provision), the system runs him in the home task through .HomeAlias. Starting
        // MainActivity by component would give a second, ordinary task (Android 10 keeps home and app tasks apart,
        // singleTask or not): two controllers, mics and sockets on one token. So open him the way HOME does.
        val home = HomeAliasReceiver.isOn(context)
        Log.i(TAG, "autostart why=$why home=$home")
        val intent = if (home) HomeAliasReceiver.homeIntent(context)
        else Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        try {
            context.startActivity(intent)
        } catch (e: Exception) {
            Log.w(TAG, "autostart failed: ${e.javaClass.simpleName}")
        }
    }

    /**
     * Asks the system to open Bob again after about [delayMs] (best effort: Android may defer an inexact alarm,
     * most under idle or battery restrictions), even if this process is gone by then. An inexact
     * alarm (no exact-alarm permission needed on Android 12+) wakes [RelaunchReceiver], a private broadcast
     * receiver, which opens Bob under his own overlay exemption; an activity PendingIntent fired by AlarmManager
     * would not be allowed to start an activity on Android 15+.
     */
    fun scheduleRelaunch(context: Context, delayMs: Long) {
        val pending = PendingIntent.getBroadcast(context, 0, Intent(context, RelaunchReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_CANCEL_CURRENT)
        val alarms = context.getSystemService(AlarmManager::class.java)
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + delayMs, pending)
    }
}

/**
 * Power-on, restart and app update: Bob opens, and so does his control service. Both actions are protected
 * broadcasts only the system can send, so no other app can use this receiver to bring Bob forward.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> {
                ControlService.start(context)
                Autostart.open(context, intent.action ?: "boot")
            }
        }
    }
}

/** The crash-relaunch alarm's target; not exported, so only Bob's own PendingIntent reaches it. */
class RelaunchReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Autostart.open(context, "crash")
}

/**
 * A crash is recorded for the control channel's `crashes` (class names and Bob's first frame, never the message), then
 * Bob's screen schedules itself to come back, and the process dies as usual. This covers Kotlin/Java crashes;
 * a fatal signal in native code (the wake frontend, TensorFlow Lite, Vosk) ends the process without
 * running it, and Android 10 offers no exit-reason API to recover from that on the next boot.
 */
class BobApp : Application(), CameraXConfig.Provider {
    private var process: BobProcess? = null

    /** Bob of the screen process (plan 40.2): built by the first host, never in `:control`, rebuilt after a [BobProcess] close. */
    val box: BobProcess get() = process ?: BobProcess(this).also { process = it }

    /** The current Bob without building one (after a close it is null, and stays so until a host asks for [box]). */
    val boxOrNull: BobProcess? get() = process

    /** The last host finished: the next one builds a fresh Bob (a closed controller never starts again). */
    internal fun closed(which: BobProcess) {
        if (process === which) process = null
    }

    override fun onCreate() {
        super.onCreate()
        // D24 (O8/O26): Bob keeps his accessibility entry on every start, appending it to Meta's own services rather than
        // replacing them. Needs WRITE_SECURE_SETTINGS (portal:provision); without it nothing changes and one line says
        // why. portal:restore removes only his component, so this stays a documented, reversible self-enable.
        BobAccessibilityService.enable(this)
        val ui = Application.getProcessName() == packageName
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler(CrashLog.handler({ CrashLog.dir(filesDir) }, if (ui) CrashLog.UI else CrashLog.CONTROL) { thread, error ->
            Log.e("BobBox", "crash ${error.javaClass.simpleName} process=${if (ui) CrashLog.UI else CrashLog.CONTROL}")
            // The control service's process (:control) is sticky and restarts itself: its crash never reopens Bob's
            // screen, and it takes its logcat child with it.
            if (ui) {
                try { Autostart.scheduleRelaunch(this, 3_000) } catch (_: Exception) {}
            } else {
                Logcat.kill()
            }
            if (previous != null) previous.uncaughtException(thread, error) else Process.killProcess(Process.myPid())
        })
    }

    /**
     * CameraX's setup, which CameraX asks for when the first selfie starts the camera: only in Bob's screen process
     * (`:control` never opens CameraX), and never at start.
     */
    override fun getCameraXConfig(): CameraXConfig = SelfieCamera.cameraXConfig()
}

/**
 * Plan 40.2 (D-40.2-r3): the one Bob of the screen process, shared by every host activity (HOME's MainActivity and the
 * split half's SplitActivity): one controller (ears, socket), one Bob OS, one control bridge, and the follow job. He
 * starts while any host is started and stops when the last one stops ([BoxRuntime]); the activity-only effects go
 * through the current [Host].
 */
class BobProcess(private val app: BobApp) {
    /** What only an activity can do: ask for a permission, open a system panel over Bob, show the pill. */
    interface Host {
        fun askMic()
        fun askCamera()
        fun openWifiPanel()
        fun openPortalSettings()
        /** Bob stopped behind another app (not a configuration change): the privacy pill ([showPill]). */
        fun showPill()
    }

    /** The privacy dot over other apps, while one is in front of Bob (row 13.1). One per process. */
    val overlay by lazy { PrivacyOverlay(app) }

    val controller = BoxController(app)
    private val prefs = app.getSharedPreferences(BoxController.PREFS, Context.MODE_PRIVATE)
    // Bob's own apps: the Gallery's photos from his server, and the Camera's shutter (the selfie's own shot).
    private val photos = GalleryRepo(prefs, BuildConfig.SERVER_URL).also { repo ->
        // The pictures Bob finds (row 42.1) come through the photos' repo and cache, at the screen's long side.
        controller.pictures = { id -> runBlocking { repo.picture(id, PICTURE_PX) } }
    }
    internal val apps: BobApps = object : BobApps {
        override val gallery = photos
        override val weather = WeatherRepo(prefs)
        override val games = GamesRepo(prefs, BuildConfig.SERVER_URL)
        override fun takePhoto(countdownS: Int) = controller.cameraShot(countdownS)
        override fun cancelTimer(id: String) = controller.cancelTimer(id)
        override fun saveDrawing(jpeg: ByteArray) = controller.saveDrawing(jpeg)
    }

    /** Bob OS: the surfaces, the dock and the settings around Bob (the shell on screen is ui/os/BobOs.kt). */
    val os = OsController(load = { prefs.getString(OsController.KEY_SETTINGS, null) },
        // commit, not apply: guest mode must be on disk before a hard kill right after its confirm (a small line, at
        // most one save a second while a slider moves).
        save = { prefs.edit().putString(OsController.KEY_SETTINGS, it).commit() }, setBox = controller::set, log = { Log.i(TAG, it) },
        driven = controller::driven, active = controller::brighten, openPortal = { host()?.openPortalSettings() },
        // The local test build (portal:local) runs scenarios with his link on: its sums are a driven run's, so they
        // can be answered.
        random = { if (BuildConfig.LOCAL) OsController.DRIVEN_SEED else java.security.SecureRandom().nextLong() },
        // OsEffect.Launch reads the installed apps and starts one in a new task from here (D-1.3-b).
        context = app,
        // E-9.2-b5: the room's slow loudness from the mic stream feeds the kitchen signal (never Bob's own voice).
        roomLevel = controller::roomLevel,
        // Quick settings' switches act on the box itself: the stream, the camera, his voice, the window.
        switches = object : OsSwitches {
            override fun mic(on: Boolean) = controller.allowMic(on)
            override fun camera(on: Boolean) = controller.allowCamera(on)
            override fun silent(on: Boolean) = controller.setSilent(on)
            override fun brightness(percent: Int?) = controller.setBrightness(percent)
            override fun say(text: String) = controller.say(text)
            override fun openWifi() { host()?.openWifiPanel() }
            override fun osState(guest: Boolean, dndUntilMs: Long?, personality: Personality?) =
                controller.osState(guest, dndUntilMs, personality)
            override fun night(cap: Int?, night: Boolean, hushed: Boolean) = controller.setNight(cap, night, hushed)
            override fun tick() = controller.tick()
            override fun nudge(n: `fun`.openbob.box.audio.Nudge) = controller.nudge(n)
            override fun deletePhoto(id: String) = photos.hide(id)
            override fun together(block: () -> Unit) = controller.together(block)
            override fun catalog(wire: String) = controller.catalog(wire)
            // D-7.4: the box's own recogniser is built from the same targets the server's ui_catalog names.
            override fun commands(targets: List<Target>) = controller.commands(targets)
            // Row 15.2: the box's Stop ends the mirror before the server hears the tap (it echoes no remote end).
            override fun remoteStop() {
                controller.stopMirror(MirrorPolicy.Stop.REMOTE_ENDED)
                ControlService.start(app, action = ControlService.ACTION_REMOTE_STOP)
            }
        })

    // While a launch is remembered it re-checks for a call or guest mode (it hides over Meta's call screen). One per process.
    val backToBob by lazy {
        BackToBobOverlay(app, inputs = {
            BackToBobOverlay.Inputs(os.launched, CallState.inCall(app), os.model.value.guest != null)
        })
    }

    /** Takes the control service's selfie and screen commands while this Bob lives (one receiver per process). */
    private val bridge = ControlBridge.register(app, controller::control)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** Bob OS follows the box while a host is started. */
    private var follow: Job? = null

    private val runtime = BoxRuntime<Host>(
        start = {
            follow = scope.launch { os.follow(controller.model, controller.live) }
            if (micGranted()) controller.start() else host()?.askMic()
        },
        stop = {
            follow?.cancel(); follow = null
            controller.stop()
        },
        showPill = { it.showPill() },
        close = {
            overlay.hide()
            backToBob.hide()
            controller.close()
            runCatching { app.unregisterReceiver(bridge) }
            scope.cancel()
            app.closed(this)
        },
    )

    init {
        controller.askCamera = { host()?.askCamera() }
        // A mode the server sets while Bob is in a turn here was asked for by voice: the grown-up gate may ask first.
        controller.modeByVoice = os::modeByVoice
        // A Bob OS setting from the web is the owner's from afar: Bob OS applies it, never gated.
        controller.osControl = { c -> os.fromWeb(c.micOff, c.silent, c.dndUntilMs, c.dnd, c.notificationPrivacy, c.personality, c.ambient, c.ambientPhotos, c.voiceCommands) }
        controller.osGo = { target, value -> os.fromControl(target, value) }
        // D24: a control nav go with no accessibility service must open Bob before Bob OS takes it (BoxController.control).
        controller.bobStarted = { runtime.started }
        controller.osRemote = os::remote
        // device_ui: the server's ui command is a voice move at this box (the guest rule, the gate and the confirm card apply).
        controller.osUi = os::fromServer
        // D-7.4-c: the box's own command acts as the same voice move (Go(VOICE)); no ui_result, the server never sent a ui.
        controller.osVoice = { target, value -> os.fromServer(target, value, confirm = false) }
        // E-11.1-c: a reminder, notice, urgent or baby announce is a banner on Bob OS.
        controller.alerts = os::announced
        // Row 4.1: the ambient feed's tasks, once it answers; the Tasks tile appears with the first answer.
        controller.tasksIn = os::tasks
        // Plan 40.1: guest mode starting while an app Bob launched is in front brings Bob back, as the button's tap does.
        // Allowed from behind on Android 10: Bob is the HOME app and holds SYSTEM_ALERT_WINDOW, both exempt from the
        // background activity start limits (as Reclaim relies on). A guard today: nothing turns guest mode on while Bob is
        // stopped (it needs an on-screen confirm or the gate, and the mic is off in the background); it is for a future
        // remote confirm or background mic.
        scope.launch {
            os.model.map { it.guest != null }.distinctUntilChanged().drop(1).collect { on ->
                if (BackToBob.bringsFront(on, !runtime.started, os.launched)) backToBob.home("guest")
            }
        }
        // E-9.2-d: seed from this process's own AudioManager before the service has connected. A false/unknown mode is
        // never forwarded: a saved Call scene and its DND survive until a real non-call signal says otherwise.
        val audio = app.getSystemService(AudioManager::class.java)
        if (CoarseSignals.isCallMode(audio?.mode ?: AudioManager.MODE_NORMAL)) os.call(true)
        // E-9.2-d: the accessibility service's coarse call signal drives the Call scene; nothing else of the foreground
        // app reaches Bob OS (never a package name). A null signal (before the service connects, or after it unbinds)
        // is unknown and is not forwarded.
        scope.launch {
            BobAccessibility.signal.collect { signal -> CallSignals.active(signal)?.let(os::call) }
        }
    }

    /** The host's pill rule (feat's onStop, unchanged): the dot over the app in front, never for a finish or a configuration change. */
    fun showPill(home: Boolean, finishing: Boolean, changing: Boolean) {
        if (PrivacyOverlay.shows(home, BuildConfig.LOCAL, finishing, changing)) overlay.show()
    }

    /**
     * Row 2.1: the slideshow's slide list now, pure ([Slides.build]): the ambient feed's last copy, the photos its cache
     * holds, the box's running timers, the kinds the person chose (E-2.1-d) and whether a guest is here (a guest sees no
     * photos). The shell rebuilds it when the feed or the cache changes ([Live.ambientAt]), the timers move, the kinds or
     * guest mode change.
     */
    fun slides(timers: List<TimerChip>, guest: Boolean, kinds: List<Server.AmbientKind>): List<Slide> =
        Slides.build(controller.ambient(), controller.cachedPhotos(), timers, guest, System.currentTimeMillis(), kinds)

    /** A slideshow photo's file for the shell to decode, or null when the cache lost it (the slide is skipped). */
    fun photo(id: String): java.io.File? = controller.photo(id)

    private fun host(): Host? = runtime.current

    /** Whether any host is started: Bob is in front (or a handover between hosts is under way). */
    val started: Boolean get() = runtime.started

    private fun micGranted(): Boolean =
        ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** A host's onCreate. */
    fun register(host: Host) = runtime.register(host)

    /** A host's onStart. */
    fun attach(host: Host) = runtime.attach(host)

    /** A host's onStop. */
    fun detach(host: Host, changingConfigurations: Boolean) = runtime.detach(host, changingConfigurations)

    /** A host's onDestroy: the last host finishing closes Bob ([BoxRuntime.unregister]). */
    fun unregister(host: Host, finishing: Boolean) = runtime.unregister(host, finishing)

    private companion object {
        const val TAG = "BobBox"
    }
}
