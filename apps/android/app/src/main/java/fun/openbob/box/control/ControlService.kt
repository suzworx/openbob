package `fun`.openbob.box.control

import android.Manifest
import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import `fun`.openbob.box.Autostart
import `fun`.openbob.box.BuildConfig
import `fun`.openbob.box.CallState
import `fun`.openbob.box.access.BobAccessibility
import `fun`.openbob.box.access.InstallerGate
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.R
import `fun`.openbob.box.net.DeviceHttp
import `fun`.openbob.box.net.DeviceLink
import java.io.File
import java.time.Clock
import java.time.LocalDate
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Bob's control channel: the owner manages the box from the companion app through the server, without adb. A
 * foreground service in its own process (:control), so a crash of Bob's screen never takes it down, holding one
 * outbound control socket (no ports on the box). It reports `status`, `crashes` and `update`, streams Bob's own log
 * lines on request, posts a diagnostics bundle, runs the [Updater] (and installs its verified build overnight, row
 * 27.1), and answers `command`s with one ack each. It never writes Bob's settings and changes no Meta setting. Logs:
 * states, names and numbers only.
 */
class ControlService : Service() {
    private val thread = HandlerThread("bob-control")
    private lateinit var handler: Handler
    private lateinit var link: DeviceLink
    private lateinit var updater: Updater
    private val updates = Executors.newSingleThreadExecutor { Thread(it, "bob-update") }
    private val backoff = Backoff()
    private val gate = StatusGate()
    private val dispatcher = ControlDispatcher(Actions())
    @Volatile private var open = false
    private var connecting = false
    /** Bob's screen is blanked: it says so on every change ([start] with blank). */
    @Volatile private var blanked = false
    private val crashDir by lazy { CrashLog.dir(filesDir) }
    /** The crash records last sent on this socket; null until the first went up. */
    private var sentCrashes: List<CrashItem>? = null
    /** The log stream (logs_start) and its logcat follower, both on the control thread. */
    private var logs: LogStream? = null
    private var follow: Logcat.Follow? = null
    private val diagnosing = AtomicBoolean()
    /** The first update check waits for the first socket, so an `installed` from [Updater.start] goes up first. */
    private var checked = false
    /** Row 15.4: Stop was tapped but `remote_stop` has not reached a socket yet; it goes on the next one. */
    private var stopOwed = false
    /** Row 27.1: what Bob's screen last said it was doing (it is told on every change and every few minutes). */
    @Volatile private var reportedUse: BoxUse? = null
    @Volatile private var reportedUseAt = 0L
    private val controlPrefs by lazy { getSharedPreferences(CONTROL_PREFS, Context.MODE_PRIVATE) }
    /** Row 27.1: 02:00-05:00 local, once per window, carried across a restart by [KEY_AUTO_INSTALL]. */
    private val installWindow by lazy {
        InstallWindow(Clock.systemDefaultZone(), installedOn = storedInstallWindow(),
            keep = { day -> controlPrefs.edit().putString(KEY_AUTO_INSTALL, day.toString()).apply() })
    }

    private val retry = Runnable { connect() }
    private val logTick = object : Runnable {
        override fun run() {
            val s = logs ?: return
            send(s.tick(SystemClock.elapsedRealtime()))
            if (s.done) endLogs(LogStream.TIME) else handler.postDelayed(this, LOG_TICK_MS)
        }
    }
    private val periodicCheck = Runnable { checkNow() }
    private val installTimeout = Runnable {
        InstallerGate.revoke(filesDir)
        updater.expire()
    }
    private val tick = object : Runnable {
        override fun run() {
            checkStatus()
            autoInstall()
            // Row 27.1: only while a health window runs (the first 10 min after an install) is a crash record read.
            if (updater.healthPending()) updater.healthTick(CrashLog.read(crashDir))
            handler.postDelayed(this, StatusGate.CHECK_MS)
        }
    }
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(net: Network) {
            // The network came back: knock at once instead of waiting out the backoff.
            if (!open && !connecting) {
                backoff.reset()
                connect()
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        // Row 27.1, defense in depth: a gate left by an earlier control service can never outlive this start.
        InstallerGate.revoke(filesDir)
        thread.start()
        handler = Handler(thread.looper)
        foreground()
        link = DeviceLink(ControlCodec.url(BuildConfig.SERVER_URL), DeviceLink.USER_AGENT, object : DeviceLink.Listener {
            override fun onOpen() {
                handler.post(::opened)
            }

            override fun onText(text: String) {
                handler.post { command(text) }
            }

            override fun onBinary(bytes: ByteArray) = Unit

            override fun onClosed(unauthorized: Boolean, code: Int) {
                handler.post { closed(unauthorized, code) }
            }
        })
        updater = Updater(BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME, File(cacheDir, UPDATE_APK), File(filesDir, UPDATE_MARKER),
            UpdateHttp(link.client, BuildConfig.SERVER_URL) { TokenFile.read(TokenFile.prefs(dataDir)) }, PackageUpdates(this),
            SystemClock::elapsedRealtime, updates::execute, onState = { s -> handler.post { updated(s) } }, log = { Log.i(TAG, it) },
            health = UpdateHealthMonitor(File(filesDir, UPDATE_HEALTH), BuildConfig.VERSION_CODE, log = { Log.i(TAG, it) }))
        updater.start(CrashLog.read(crashDir))
        connectivity().registerDefaultNetworkCallback(network, handler)
        handler.post { if (!open && !connecting) connect() }
        handler.post(tick)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        foreground()
        if (intent?.hasExtra(EXTRA_BLANK) == true) {
            val blank = intent.getBooleanExtra(EXTRA_BLANK, false)
            handler.post {
                blanked = blank
                checkStatus()
            }
        }
        // Row 27.1: Bob's screen says whether the box is free (no turn, guest, ring or selfie); a call is read here.
        if (intent?.hasExtra(EXTRA_IDLE) == true) {
            val idle = intent.getBooleanExtra(EXTRA_IDLE, false)
            reportedUse = BoxUse(turn = !idle)
            reportedUseAt = SystemClock.elapsedRealtime()
            handler.post { autoInstall() }
        }
        when (intent?.action) {
            // Bob's screen just opened: a build still waiting for its tap is offered again.
            ACTION_OPENED -> handler.post { if (updater.state.phase == UpdatePhase.READY) promptBob() }
            ACTION_INSTALL -> updater.install()
            // The person at the box tapped Stop on the remote notice: the server ends the session (no ack, no echo).
            // A closed socket keeps it owed (the notice is already gone): it is sent on the next open, never dropped.
            ACTION_REMOTE_STOP -> handler.post { stopOwed = true; sendRemoteStop() }
            ACTION_INSTALL_STATUS -> installStatus(intent)
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        runCatching { connectivity().unregisterNetworkCallback(network) }
        handler.removeCallbacksAndMessages(null)
        InstallerGate.revoke(filesDir)
        follow?.stop()
        Logcat.kill()
        link.close()
        updates.shutdownNow()
        thread.quitSafely()
        super.onDestroy()
    }

    /** On the control thread from here on. The token is read fresh from Bob's prefs file on every attempt. */
    private fun connect() {
        handler.removeCallbacks(retry)
        val token = TokenFile.read(TokenFile.prefs(dataDir))
        if (token == null) {
            waitFor(Backoff.SLOW_MS) // unpaired: Bob's screen pairs; look again later
            return
        }
        connecting = true
        link.connect(token)
    }

    private fun opened() {
        connecting = false
        open = true
        backoff.opened(SystemClock.elapsedRealtime())
        gate.reset()
        Log.i(TAG, "control connected")
        foreground()
        checkStatus()
        sentCrashes = null
        sendCrashes()
        link.send(ControlCodec.update(updater.state, updater.acceptsUnavailable, acceptsHealth = updater.acceptsHealth))
        if (stopOwed) sendRemoteStop()
        if (!checked) {
            checked = true
            checkNow()
        }
    }

    /** Sends the owed `remote_stop`; while no socket takes it, it stays owed for [opened]. */
    private fun sendRemoteStop() {
        stopOwed = !(open && link.send(ControlCodec.remoteStop()))
        Log.i(TAG, "control remote_stop sent=${!stopOwed}")
    }

    private fun closed(unauthorized: Boolean, code: Int) {
        open = false
        connecting = false
        // Nobody left to stream to: the server asks again after it reconnects.
        endLogs("closed")
        backoff.closed(SystemClock.elapsedRealtime())
        Log.i(TAG, "control closed code=$code")
        foreground()
        // A refused token is an unpaired Bob: his screen re-pairs and writes the new token.
        waitFor(if (unauthorized) Backoff.SLOW_MS else backoff.next())
    }

    private fun waitFor(ms: Long) {
        Log.i(TAG, "control retry in_ms=$ms")
        handler.removeCallbacks(retry)
        handler.postDelayed(retry, ms)
    }

    private fun command(text: String) {
        dispatcher.dispatch(text) { ack ->
            link.send(ack.json)
            Log.i(TAG, "control command name=${ack.name} ok=${ack.ok} ms=${ack.ms}")
            handler.post(::checkStatus)
        }
    }

    private fun checkStatus() {
        if (!open) return
        val s = status()
        // Row 27.1: the health window's welcome is the new build connecting and reporting Bob in front.
        if (s.bobInFront) updater.welcome()
        val now = SystemClock.elapsedRealtime()
        if (gate.due(s, now) && link.send(ControlCodec.status(s))) gate.sent(s, now)
        sendCrashes()
    }

    /** On connect, and whenever a process wrote a new record (read with the 5 s status check). */
    private fun sendCrashes() {
        if (!open) return
        val items = CrashLog.read(crashDir)
        if (items != sentCrashes && link.send(ControlCodec.crashes(items))) sentCrashes = items
    }

    private fun send(frames: List<String>) = frames.forEach { link.send(it) }

    /** logs_start: a new stream (seq 0, fresh caps) on the follower already running, or a new follower. */
    private fun startLogs(maxSeconds: Int, maxBytes: Int) {
        val now = SystemClock.elapsedRealtime()
        logs?.let { send(it.tick(now)) } // what the last stream still held goes up under its own seq
        logs = LogStream(maxSeconds, maxBytes, now)
        if (follow == null) {
            follow = Logcat.follow(System.currentTimeMillis(), onLine = { line -> handler.post { logLine(line) } },
                onEnd = { handler.post { logcatEnded() } })
        }
        if (follow == null) {
            send(logs!!.finish(LogStream.ERROR))
            endLogs(LogStream.ERROR)
            return
        }
        Log.i(TAG, "control logs start max_s=$maxSeconds max_bytes=$maxBytes")
        handler.removeCallbacks(logTick)
        handler.postDelayed(logTick, LOG_TICK_MS)
    }

    private fun logLine(line: String) {
        val s = logs ?: return
        send(s.add(line, SystemClock.elapsedRealtime()))
        if (s.done) endLogs(LogStream.BYTES) // or the time cap, which s.reason says
    }

    private fun logcatEnded() {
        follow = null
        logs?.let { send(it.finish(LogStream.ERROR)) }
        endLogs(LogStream.ERROR)
    }

    /** The stream is over (its done frame went up, or the socket is gone): the logcat child is killed. */
    private fun endLogs(why: String) {
        handler.removeCallbacks(logTick)
        follow?.stop()
        follow = null
        val s = logs ?: return
        logs = null
        Log.i(TAG, "control logs done reason=${s.reason ?: why} lines=${s.lines} bytes=${s.bytes}")
    }

    /** A bundle at a time, on its own thread: build, POST, log the status. Never throws. */
    private fun diagnose(): Boolean {
        if (!diagnosing.compareAndSet(false, true)) return false
        val s = status()
        val crashes = CrashLog.read(crashDir)
        kotlin.concurrent.thread(name = "bob-diagnostics") {
            val startedAt = SystemClock.elapsedRealtime()
            try {
                val token = TokenFile.read(TokenFile.prefs(dataDir))
                val bundle = Diagnostics.bundle(System.currentTimeMillis(), s, crashes, Logcat.dump(Diagnostics.MAX_LINES))
                val code = if (token == null) 0
                else DeviceHttp.post(link.client, Diagnostics.url(BuildConfig.SERVER_URL), token, DeviceHttp.json(bundle), "control diagnostics")
                Log.i(TAG, "control diagnostics status=$code ms=${SystemClock.elapsedRealtime() - startedAt}")
            } catch (e: Throwable) {
                Log.w(TAG, "control diagnostics failed error=${e.javaClass.simpleName}")
            } finally {
                diagnosing.set(false)
            }
        }
        return true
    }

    /** An update check now; the next periodic one [Updater.CHECK_EVERY_MS] from now. */
    private fun checkNow(): UpdatePhase {
        handler.removeCallbacks(periodicCheck)
        handler.postDelayed(periodicCheck, Updater.CHECK_EVERY_MS)
        return updater.check()
    }

    /**
     * Row 27.1 (owner OTA a): a downloaded, verified build installs by itself, once per window, while the box is idle
     * and has the power; the display is woken first so Android's confirmation is not drawn on a dark screen. The tap
     * prompt and the 10-minute give-up are untouched, and a manual check or a tap is never held back by the window.
     */
    private fun autoInstall() {
        if (updater.state.phase != UpdatePhase.READY) return
        if (!installWindow.eligible(installUse(), power())) return
        installWindow.used()
        Log.i(TAG, "update auto install")
        // The session copies the build before it commits: the screen must stay awake past that copy, not just a moment.
        wakeDisplay(INSTALL_WAKE_MS)
        updater.install()
    }

    /**
     * What Bob's screen last said, as a call added here: fresh only while his screen process is up and the word is
     * recent. Anything else (never told, too old, no screen) is busy, so the window fails closed.
     */
    private fun installUse(): BoxUse {
        val said = reportedUse
        val fresh = said != null && SystemClock.elapsedRealtime() - reportedUseAt <= USE_STALE_MS && bob() != null
        return if (fresh) said.copy(inCall = CallState.inCall(this)) else BoxUse(turn = true)
    }

    /** The battery as the window's power rule reads it: an unknown reading is never enough ([InstallWindow]). */
    private fun power(): BoxPower {
        val (percent, charging) = batteryReading()
        return BoxPower(percent, charging)
    }

    /** The window already installed in, from the control process's own prefs; unreadable counts as none. */
    private fun storedInstallWindow(): LocalDate? = try {
        controlPrefs.getString(KEY_AUTO_INSTALL, null)?.let(LocalDate::parse)
    } catch (_: Exception) {
        null
    }

    /** Every update state goes up; a verified build asks Bob's screen to offer it; an install no status ends is given up. */
    private fun updated(s: UpdateState) {
        if (open) link.send(ControlCodec.update(s, updater.acceptsUnavailable, acceptsHealth = updater.acceptsHealth))
        Log.i(TAG, "control update state=${s.phase.wire} target=${s.targetCode ?: 0} progress=${s.progress ?: -1} " +
            "error=${s.error?.code ?: "none"} health=${s.health?.state?.wire ?: "none"}")
        if (s.phase == UpdatePhase.READY) promptBob()
        if (s.phase == UpdatePhase.INSTALLING) {
            handler.removeCallbacks(installTimeout)
            handler.postDelayed(installTimeout, Updater.INSTALL_TIMEOUT_MS)
        }
    }

    private fun promptBob() {
        val name = updater.state.targetName ?: return
        hand(ControlBridge.intent(this, update = name), HANDOFF_TRIES) { code -> Log.i(TAG, "control update prompt taken=${code == ControlBridge.TAKEN}") }
    }

    /** The install session's word: Android's confirm dialog to show, or how it ended. A session given up is not heard. */
    private fun installStatus(intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        val current = updater.current(session)
        Log.i(TAG, "control install status=$status current=$current")
        if (!current) return
        val result = InstallResult.of(status)
        if (result != null) {
            // The install is over: the clicker may not press anything more for it.
            InstallerGate.revoke(filesDir)
            return updater.installResult(session, result)
        }
        val confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
        try {
            startActivity(confirm!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Log.w(TAG, "control install confirm failed error=${e.javaClass.simpleName}")
            InstallerGate.revoke(filesDir)
            updater.installResult(session, InstallResult.FAILED)
        }
    }

    private fun status(): BoxStatus {
        val audio = getSystemService(AudioManager::class.java)
        val (percent, charging) = batteryReading()
        val (rssi, wifiLevel) = wifi()
        return BoxStatus(
            appVersion = BuildConfig.VERSION_NAME,
            versionCode = BuildConfig.VERSION_CODE,
            bobInFront = bob()?.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND,
            screenOn = screenOn(),
            volume = streamVolume(audio),
            batteryPercent = percent,
            // As device_state reports it: on the charger, known only with a battery reading.
            charging = charging,
            mic = granted(Manifest.permission.RECORD_AUDIO),
            camera = granted(Manifest.permission.CAMERA),
            rssiDbm = rssi,
            wifiLevel = wifiLevel,
        )
    }

    /** (percent 0..100|null, charging|null): charging is known only with a reading, as device_state reports it. */
    private fun batteryReading(): Pair<Int?, Boolean?> {
        val battery = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        val percent = if (level >= 0 && scale > 0) level * 100 / scale else null
        val charging = battery?.let { it.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0 }?.takeIf { percent != null }
        return percent to charging
    }

    private fun screenOn(): Boolean = getSystemService(PowerManager::class.java).isInteractive && !blanked

    /** The keyguard is up: a global action would hit the lock screen, so a nav go opens Bob first. */
    private fun keyguardLocked(): Boolean = getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

    /** Bob's 0..10, as device_control sets it. */
    private fun streamVolume(audio: AudioManager): Int =
        DeviceSettings.volumeOf(audio.getStreamVolume(AudioManager.STREAM_MUSIC), audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC))

    private fun granted(permission: String): Boolean = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** (rssi dBm, level 0..4) on Wi-Fi, else nulls. RSSI needs no location permission. */
    @Suppress("DEPRECATION")
    private fun wifi(): Pair<Int?, Int?> {
        val cm = connectivity()
        if (cm.getNetworkCapabilities(cm.activeNetwork)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) != true) return null to null
        val rssi = applicationContext.getSystemService(WifiManager::class.java)?.connectionInfo?.rssi ?: return null to null
        if (rssi !in -126..0) return null to null // -127: WifiInfo's invalid RSSI
        return rssi to WifiManager.calculateSignalLevel(rssi, 5)
    }

    private fun connectivity(): ConnectivityManager = getSystemService(ConnectivityManager::class.java)

    /** Bob's screen: the UI process, named after the package (this one is :control). */
    private fun bob(): ActivityManager.RunningAppProcessInfo? =
        getSystemService(ActivityManager::class.java).runningAppProcesses?.firstOrNull { it.processName == packageName }

    /** The display on for [ms]; Bob's window keeps it on from there (unless he is blanked). */
    @Suppress("DEPRECATION")
    private fun wakeDisplay(ms: Long = WAKE_MS) {
        val flags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE
        getSystemService(PowerManager::class.java).newWakeLock(flags, "bob:control-wake").acquire(ms)
    }

    /** Hands [intent] to Bob's screen, again every [HANDOFF_RETRY_MS] while nobody takes it, [tries] in all. */
    private fun hand(intent: Intent, tries: Int, done: (Int) -> Unit) {
        sendOrderedBroadcast(intent, null, object : BroadcastReceiver() {
            override fun onReceive(context: Context, result: Intent) {
                val code = resultCode
                if (code == ControlBridge.NOBODY && tries > 1) handler.postDelayed({ hand(intent, tries - 1, done) }, HANDOFF_RETRY_MS)
                else done(code)
            }
        }, handler, ControlBridge.NOBODY, null, null)
    }

    private fun foreground() {
        val notifications = getSystemService(NotificationManager::class.java)
        if (notifications.getNotificationChannel(CHANNEL) == null) {
            notifications.createNotificationChannel(NotificationChannel(CHANNEL, "Bob control", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        }
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(if (open) "Bob control: connected" else "Bob control: reconnecting")
            .setOngoing(true)
            .setShowWhen(false)
            .build()
        // Android 14 asks for the type; below it the manifest's type is enough and none is passed.
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
    }

    private inner class Actions : ControlActions {
        override fun uptimeS(): Long = SystemClock.elapsedRealtime() / 1000

        override fun bringToFront() = Autostart.open(this@ControlService, WHY)

        override fun restartBob() {
            blanked = false // a new screen starts unblanked
            bob()?.let { Process.killProcess(it.pid) }
            handler.postDelayed({ Autostart.open(this@ControlService, WHY) }, RESTART_DELAY_MS)
        }

        override fun takeSelfie(selfieId: String, done: (Handoff) -> Unit) {
            wakeDisplay()
            Autostart.open(this@ControlService, WHY)
            hand(ControlBridge.intent(this@ControlService, selfieId = selfieId), HANDOFF_TRIES) { code ->
                done(when (code) {
                    ControlBridge.TAKEN -> Handoff.TAKEN
                    ControlBridge.BUSY -> Handoff.BUSY
                    else -> Handoff.NOBODY
                })
            }
        }

        override fun setVolume(volume: Int): Int {
            val audio = getSystemService(AudioManager::class.java)
            val music = AudioManager.STREAM_MUSIC
            // Bob's screen sees the stream move and takes it as his setting, as he does for the volume keys.
            audio.setStreamVolume(music, DeviceSettings.streamIndex(volume, audio.getStreamMaxVolume(music)), 0)
            return streamVolume(audio)
        }

        override fun screen(on: Boolean, done: (Boolean?) -> Unit) {
            if (on) {
                wakeDisplay()
                // No screen up means nothing is blanked: on either way.
                hand(ControlBridge.intent(this@ControlService, screenOn = true), 1) {
                    blanked = false
                    done(screenOn())
                }
            } else {
                Autostart.open(this@ControlService, WHY)
                hand(ControlBridge.intent(this@ControlService, screenOn = false), HANDOFF_TRIES) { code ->
                    if (code == ControlBridge.TAKEN) blanked = true
                    done(if (code == ControlBridge.TAKEN) screenOn() else null)
                }
            }
        }

        override fun go(target: String, value: String?, done: (Handoff) -> Unit) {
            val wasOn = screenOn()
            val locked = keyguardLocked()
            wakeDisplay()
            // D24: Home, Back and Recents may be meant for the app in front of Bob. Hand the target to his screen first,
            // without opening Bob, so his accessibility service can perform the global action over that app. Nobody
            // there (his screen was killed, or it is not started), or a screen that was off or locked, opens him and
            // hands the same target again: a global Back from a dark or locked screen would hit the lock screen, not
            // the app the person saw.
            if (!NavGo.handFirst(BobAccessibility.globalFor(target) != null, wasOn, locked)) return openAndGo(target, value, done)
            hand(ControlBridge.intent(this@ControlService, go = target to value), 1) { code ->
                if (code == ControlBridge.NOBODY) openAndGo(target, value, done) else done(handoff(code))
            }
        }

        private fun openAndGo(target: String, value: String?, done: (Handoff) -> Unit) {
            Autostart.open(this@ControlService, WHY)
            hand(ControlBridge.intent(this@ControlService, go = target to value), HANDOFF_TRIES) { code -> done(handoff(code)) }
        }

        private fun handoff(code: Int): Handoff = when (code) {
            ControlBridge.TAKEN -> Handoff.TAKEN
            ControlBridge.BUSY -> Handoff.BUSY
            ControlBridge.REFUSED -> Handoff.REFUSED
            else -> Handoff.NOBODY
        }

        // Row 15.4: the notice is Bob's screen's to show; it is not opened for it (a go or a selfie brings it forward).
        override fun remote(by: String?, active: Boolean) {
            hand(ControlBridge.intent(this@ControlService, remote = active to by), HANDOFF_TRIES) { code ->
                Log.i(TAG, "control remote active=$active taken=${code == ControlBridge.TAKEN}")
            }
        }

        // Row 15.2: the mirror runs in Bob's own process, on his own window. One try: a screen that is not up cannot
        // start it, and the ack says so (the web shows the error); the box is never opened just to be mirrored.
        override fun mirrorStart(fps: Int, done: (Handoff) -> Unit) {
            hand(ControlBridge.intent(this@ControlService, mirrorStart = fps), 1) { code -> done(handoff(code)) }
        }

        override fun mirrorStop() {
            hand(ControlBridge.intent(this@ControlService, mirrorStop = true), 1) { code ->
                Log.i(TAG, "control mirror stop taken=${code == ControlBridge.TAKEN}")
            }
        }

        override fun logsStart(maxSeconds: Int, maxBytes: Int) = startLogs(maxSeconds, maxBytes)

        override fun logsStop() {
            val s = logs ?: return
            send(s.finish(LogStream.STOPPED))
            endLogs(LogStream.STOPPED)
        }

        override fun collectDiagnostics(): Boolean = diagnose()

        override fun checkUpdate(): String = checkNow().wire
    }

    companion object {
        private const val TAG = "BobBox"
        private const val WHY = "control"
        private const val CHANNEL = "bob-control"
        private const val NOTIFICATION_ID = 7444
        private const val EXTRA_BLANK = "blank"
        /** Row 27.1: Bob's screen says the box is free (no turn, guest, ring or selfie); a call the service reads itself. */
        private const val EXTRA_IDLE = "idle"
        /** Row 27.1's own prefs: the one window that already auto-installed. */
        private const val CONTROL_PREFS = "control"
        private const val KEY_AUTO_INSTALL = "auto-install-window"
        /** A use report older than this is not trusted: Bob's screen says again every few minutes. */
        private const val USE_STALE_MS = 10 * 60_000L
        private const val WAKE_MS = 3_000L
        /** Row 27.1: long enough to outlast the install session's copy of the build and reach Android's confirm dialog. */
        private const val INSTALL_WAKE_MS = 60_000L
        /** restart_bob: Bob opens again this long after his screen ended. */
        private const val RESTART_DELAY_MS = 1_500L
        /** A hand-off waits up to ~6 s for Bob's screen to come up (the ack is due within 10 s). */
        private const val HANDOFF_TRIES = 12
        private const val HANDOFF_RETRY_MS = 500L
        /** The log stream's waiting lines go up this often. */
        private const val LOG_TICK_MS = 1_000L
        /** The downloaded build (cache, deleted after it installed or failed a check) and the pending install's target. */
        private const val UPDATE_APK = "bob-update.apk"
        private const val UPDATE_MARKER = "update-pending"
        /** Row 27.1: the 2 min / 10 min health window, carried across a restart and a reboot. */
        private const val UPDATE_HEALTH = "update-health.json"

        /** Bob's screen opened ([MainActivity]): a build waiting for its tap is offered again. */
        const val ACTION_OPENED = "fun.openbob.box.action.CONTROL_OPENED"
        /** The tap on "Install" in Bob's update prompt. */
        const val ACTION_INSTALL = "fun.openbob.box.action.INSTALL_UPDATE"
        /** The Stop on Bob's remote notice (row 15.4). */
        const val ACTION_REMOTE_STOP = "fun.openbob.box.action.REMOTE_STOP"
        /** PackageInstaller's word on the session ([PackageUpdates]). */
        const val ACTION_INSTALL_STATUS = "fun.openbob.box.action.INSTALL_STATUS"

        /**
         * Starts the service (boot, update, Bob's screen opening), tells it Bob's screen [blank] state or whether the box
         * is [idle], or hands it an [action] from Bob's screen. Safe to call any number of times: it is one service.
         */
        fun start(context: Context, blank: Boolean? = null, action: String? = null, idle: Boolean? = null) {
            val intent = Intent(context, ControlService::class.java).setAction(action)
            if (blank != null) intent.putExtra(EXTRA_BLANK, blank)
            if (idle != null) intent.putExtra(EXTRA_IDLE, idle)
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (e: Exception) {
                Log.w(TAG, "control start failed error=${e.javaClass.simpleName}")
            }
        }
    }
}
