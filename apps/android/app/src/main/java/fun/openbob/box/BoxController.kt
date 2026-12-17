package `fun`.openbob.box

import android.Manifest
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.view.Choreographer
import android.view.Window
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.camera.view.PreviewView
import `fun`.openbob.box.access.BobAccessibility
import `fun`.openbob.box.audio.AudioIn
import `fun`.openbob.box.audio.Barge
import `fun`.openbob.box.audio.Chime
import `fun`.openbob.box.audio.CommandEar
import `fun`.openbob.box.audio.Endpointer
import `fun`.openbob.box.control.BoxUse
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.audio.FollowUpListener
import `fun`.openbob.box.audio.Follower
import `fun`.openbob.box.audio.HeardWord
import `fun`.openbob.box.audio.LocalCommand
import `fun`.openbob.box.audio.LocalListen
import `fun`.openbob.box.audio.Loudness
import `fun`.openbob.box.audio.Nudge
import `fun`.openbob.box.audio.PictureAsk
import `fun`.openbob.box.audio.RingTone
import `fun`.openbob.box.audio.RoomMeter
import `fun`.openbob.box.audio.Speaker
import `fun`.openbob.box.audio.TurnCapture
import `fun`.openbob.box.audio.TurnCommands
import `fun`.openbob.box.audio.VoskEar
import `fun`.openbob.box.audio.WakeVerifier
import `fun`.openbob.box.audio.WakeWord
import `fun`.openbob.box.os.CommandGrammar
import `fun`.openbob.box.os.CommandEntry
import `fun`.openbob.box.os.Target
import `fun`.openbob.box.control.ControlBridge
import `fun`.openbob.box.control.ControlService
import `fun`.openbob.box.control.NavGo
import `fun`.openbob.box.net.DeviceHttp
import `fun`.openbob.box.net.DeviceLink
import `fun`.openbob.box.net.Ambient
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.net.AmbientFeed
import `fun`.openbob.box.net.PhotoCache
import `fun`.openbob.box.ui.os.apps.timerCancelUrl
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.Olx2
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import java.time.LocalDate
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.math.abs

/**
 * "Bob update ready": the build's [versionName], [blocked] once a tap found Bob may not install apps, and [later] once
 * the sheet was put away: the update then waits as a glyph in the status strip until it is offered again.
 */
/** A picture's decoded bytes, by the id the machine shows ([BoxModel.picture]). */
data class PictureImage(val id: String, val bitmap: Bitmap)

/** D-7.4: the box's own command list and its Vosk grammar, built together (and read together by a turn's ear). */
private data class VoiceBook(val targets: List<Target>, val grammar: String)

data class UpdatePrompt(val versionName: String, val blocked: Boolean = false, val later: Boolean = false)

/**
 * Runs the box: every input becomes a [BoxEvent] on the main thread, [BoxMachine] decides, and the
 * effects drive the socket, the mic and the speaker. One mic stream ([AudioIn]) feeds the wake word
 * and, during a turn, the uplink. Logs carry states and counts only (never audio, transcripts, reply
 * text, tokens or URLs).
 */
class BoxController(context: Context) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private val claim: String = prefs.getString(KEY_CLAIM, null) ?: Messages.claim().also { prefs.edit().putString(KEY_CLAIM, it).apply() }
    private val machine = BoxMachine(BuildConfig.VERSION_NAME, Build.MODEL.ifBlank { "Android" }.take(64), claim)

    private val audio = app.getSystemService(AudioManager::class.java)
    private val sensors = app.getSystemService(SensorManager::class.java)
    private val light: Sensor? = sensors?.getDefaultSensor(Sensor.TYPE_LIGHT)
    private val connectivity = app.getSystemService(ConnectivityManager::class.java)

    private val _model = MutableStateFlow(BoxModel(hasToken = prefs.getString(KEY_TOKEN, null) != null, settings = storedSettings()))
    val model: StateFlow<BoxModel> = _model
    private val _live = MutableStateFlow(Live(nightCalm = prefs.getBoolean(KEY_NIGHT_CALM, true)))
    val live: StateFlow<Live> = _live
    private val _visuals = MutableStateFlow(BoxVisuals())
    /** Row 27.1: what the control service was last told of the box's use, and when (its overnight install window). */
    private var lastInstallUse: BoxUse? = null
    private var installUseAt = 0L
    /** Bob's per-frame inputs ([BoxVisuals]): read them in the draw phase. */
    val visuals: StateFlow<BoxVisuals> = _visuals
    /** The mic level's follower and whether it was live on the last chunk: the audio thread's own. */
    private val micFollower = Follower(MIC_ATTACK_MS, MIC_RELEASE_MS)
    private var micLive = false
    /**
     * E-9.2-b5: the room's own loudness for the kitchen signal, from the one mic stream, with Bob's own voice marked out
     * while it plays ([RoomMeter.speech]). The audio thread feeds it; the OS tick reads [roomLevel] from the main thread.
     */
    private val room = RoomMeter()
    /** Row 3.3: when a loud chunk was last reported as voice ([Live.speechAt]); the audio thread's own, for the throttle. */
    private var speechReportedAt = 0L

    @Volatile private var audioIn: AudioIn? = null
    /**
     * The one mic stream, open only while started and allowed ([Ears]): Bob OS's mic switch, the Mic off mode and privacy
     * really close it, and the privacy dot reads what it tells here.
     */
    private val ears = Ears(open = ::openMic, close = ::closeMic, sensed = { s -> _live.update { it.sensed(s) } },
        feed = { if (BuildConfig.DEBUG) DebugBus.mic else null })
    private var wake: WakeWord? = null
    @Volatile private var wakeArmed = false
    /** Bob is speaking and the wake word may stop him ([BoxMachine.bargeable]): it listens at the stricter cutoff then. */
    @Volatile private var bargeArmed = false
    @Volatile private var capture: TurnCapture? = null
    /** The follow-up window's ear while it is open ([Effect.OpenFollowUp]): it hears, it sends nothing. */
    @Volatile private var followUp: FollowUpListener? = null
    @Volatile private var verifier: WakeVerifier? = null
    private val verifyThread = Executors.newSingleThreadExecutor { Thread(it, "bob-wake-verify") }
    @Volatile private var verifying = false
    /**
     * D-7.4-a/b: the targets voice may reach here (the server's ui_catalog list) and their Vosk grammar, as last told.
     * Built off the main thread (a few thousand phrases), so a catalog change never stalls a frame; until the first
     * book lands the box's ear stays closed and every command takes the server path, as before.
     */
    @Volatile private var voiceBook: VoiceBook? = null
    private val commandThread = Executors.newSingleThreadExecutor { Thread(it, "bob-commands") }
    /** This turn's command ear (D-7.4-c): created at capture start, fed while the turn captures, closed at its end. */
    private val turnCommands = TurnCommands(
        open = ::openEar,
        targets = { voiceBook?.targets.orEmpty() },
        // Row 42.1 B1: a partial or segment-final ask is posted to the main thread while the capture is still open, so
        // the machine sends it before turn_end (the server's capturing stage lasts until it).
        onAsk = { query, phase -> post(BoxEvent.PictureAsk(query, phase)) },
    )
    /** When the final result began (end of speech), for `local_command ms=`. */
    private var commandAt = 0L
    /** D-7.4-f: the box's own window while the socket is down; a wake word opens it, its endpointer (or a tap) closes it. */
    @Volatile private var localListen: LocalListen? = null
    private val localEnd = Runnable { finishLocalListen(decide = false) }
    private val preroll = ShortArray(Olx2.SAMPLE_RATE_HZ * 2) // the last two seconds heard
    private var prerollPos = 0
    private var prerollFilled = 0
    private var speaker: Speaker? = null
    private val chime by lazy { Chime() }
    /** The volume tick: on the media stream, so it sounds at the level just set. */
    private val volumeTick by lazy { Chime(Chime.TICK, AudioAttributes.USAGE_MEDIA) }
    /** A timer or alarm ringing: the machine starts and stops it. */
    private val ringTone = RingTone()
    /** The countdown starts from the preview's first frame, so the 3-2-1 plays over the person's face. */
    private val selfieCamera = SelfieCamera(app).apply { onFirstFrame = { dispatch(BoxEvent.SelfiePreview) } }
    /** The selfie taken, until it is posted or the selfie ends. */
    private var photo: SelfieCamera.Photo? = null

    /** Set by the activity: asks for the camera permission; the answer comes back through [cameraPermission]. */
    var askCamera: (() -> Unit)? = null
    private var started = false
    /** Bob's dispatch on [DebugBus] while started; only a debug build's driver calls it. */
    private val driven: (BoxEvent) -> Unit = ::dispatch
    /** A debug build keeps the voice socket off ([DebugBus.linkOff], read at every connect): only driven events reach Bob. */
    private var linkOff = false
    /** A driven run that moves the real speaker ([DebugBus.realAudio], read at every connect with [linkOff]). */
    private var realAudio = false
    private var lastPeakLogAt = 0L
    /** The battery and charging last reported on this socket; null until a device_state went up on it. */
    private var reportedBattery: Pair<Int?, Boolean?>? = null
    /** The speaker stream (index, muted) as last read or set by Bob; any other reading is a local change. */
    private var lastStream: Pair<Int, Boolean>? = null

    private val lightListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            // The reading itself is the walk-up's light signal (row 3.3); [dark] is Bob OS's night from it (NightCalm).
            val lux = event.values[0]
            val was = _live.value
            val dark = NightCalm.dark(lux, was.dark)
            if (dark != was.dark || lux != was.lux) _live.update { it.copy(dark = dark, lux = lux) }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    }

    /** The default network coming and going (the strip's Wi-Fi glyph); its callbacks arrive on the main thread. */
    private val networkListener = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
            setOnline(capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))

        override fun onLost(network: Network) = setOnline(false)
    }

    private val link = DeviceLink(BuildConfig.SERVER_URL, DeviceLink.USER_AGENT, object : DeviceLink.Listener {
        override fun onOpen() {
            post(BoxEvent.SocketOpened)
            main.post(tasksRefresh)
        }
        override fun onClosed(unauthorized: Boolean, code: Int) = post(BoxEvent.SocketClosed(unauthorized))
        override fun onText(text: String) {
            val msg = Messages.parse(text) ?: return
            post(BoxEvent.Message(msg))
        }
        override fun onBinary(bytes: ByteArray) {
            val frame = Olx2.decode(bytes) ?: return
            if (frame.kind != Olx2.KIND_DOWN) return
            // Ordered behind playback_start on the same main-thread queue.
            // In Silent his voice is dropped: the reply shows as words only, and the speaker drains at once.
            main.post { if (!_model.value.silent) speaker?.write(frame.payload) }
        }
    })

    /**
     * Row 15.2: the live mirror of Bob's own window (PixelCopy, never MediaProjection), a frame POSTed to
     * /v2/device/mirror/frame with the device bearer at 1..5 fps. The host hands it the window on resume and takes it
     * away on pause; the control channel starts it and stops it. Never built until it is first touched.
     */
    private val mirror = lazy {
        MirrorCapture(app, link.client, BuildConfig.SERVER_URL,
            token = { prefs.getString(KEY_TOKEN, null).takeUnless { linkOff } },
            cameraOn = { _live.value.cameraOn })
    }

    /** Bob closed (the last host finished): a late host callback must never build a fresh mirror. */
    private var closed = false

    /**
     * The mirror while Bob lives. After [close] a late callback (a pause, a remote end, a stop) gets null instead of a
     * new [MirrorCapture], whose executor would never be shut down.
     */
    private fun mirrorOrNull(): MirrorCapture? = if (closed) null else mirror.value

    private val ticker = object : Runnable {
        override fun run() {
            dispatch(BoxEvent.Tick)
            readBattery()
            readSpeaker()
            // The shot follows the countdown's last digit closely.
            main.postDelayed(this, if (_model.value.selfie?.stage == SelfieStage.COUNTDOWN) 100 else 500)
        }
    }

    fun start() {
        if (started) return
        started = true
        if (wake == null) wake = WakeWord.load(app, prefs.getInt(KEY_WAKE_CUTOFF, -1).takeIf { it in 1..255 })
        // The verifier's phrase is "Hey Bob": it must never judge another phrase (the Alexa fallback).
        if (verifier == null && wake?.phrase == WakeVerifier.PHRASE) verifyThread.execute { verifier = WakeVerifier.load(app) }
        _live.value = _live.value.copy(wakePhrase = wake?.phrase)
        // What the privacy dot shows: the stream really open (and it opens only while the mic is allowed).
        ears.start()
        // The network as it is now, read once (the callback follows it from here), so a start with the Wi-Fi up never
        // flashes "No Wi-Fi".
        val online = connectivity?.let { c -> c.getNetworkCapabilities(c.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) } == true
        _live.update { it.copy(online = online) }
        connectivity?.registerDefaultNetworkCallback(networkListener, main)
        // The stream is the truth for volume and mute (the Portal's keys move it): adopt it, never overwrite it.
        lastStream = null
        readSpeaker()
        if (light != null) sensors?.registerListener(lightListener, light, SensorManager.SENSOR_DELAY_NORMAL, main)
        Log.i(TAG, "light sensor=${light != null}")
        ScreensaverGuard.apply(app)
        if (BuildConfig.DEBUG) {
            DebugBus.box = driven
            DebugBus.model = { _model.value }
        }
        connect()
        main.post(ticker)
    }

    /** Opens the mic stream ([Ears]); false when it could not be opened: no mic, and a turn then ends at once. */
    private fun openMic(): Boolean {
        audioIn = AudioIn(prefs.getInt(KEY_MIC_SOURCE, AudioIn.DEFAULT_SOURCE), ::onAudio).takeIf { it.start() }
        // A new stream starts the room meter from silence (E-9.2-b5).
        if (audioIn != null) room.reset()
        Log.i(TAG, if (audioIn != null) "mic open" else "mic unavailable")
        return audioIn != null
    }

    /** Closes it ([Ears]): the audio thread is done, so nothing moves the mic's level again until it reopens. */
    private fun closeMic() {
        audioIn?.stop(); audioIn = null
        // The audio thread is done: nothing heard before the mic went off survives it (the preroll, the wake word's window).
        synchronized(preroll) {
            preroll.fill(0)
            prerollPos = 0
            prerollFilled = 0
        }
        wake?.reset()
        Log.i(TAG, "mic closed")
        micLive = false
        micFollower.reset()
        room.reset()
        // No ear survives the stream that fed it (D-7.4-f: the offline window too).
        closeLocalListen()
        // Row 3.3: no voice is heard through a closed stream, so the walk-up starts from silence at the next one.
        speechReportedAt = 0
        _live.update { it.copy(speechAt = 0) }
        setMic(0f)
    }

    /** The voice socket, unless a debug build keeps it off ([DebugBus.linkOff]). */
    private fun connect() {
        linkOff = DebugBus.linkOff(prefs)
        realAudio = linkOff && DebugBus.realAudio(prefs)
        if (realAudio) Log.i(TAG, "real audio (debug): a driven run moves the speaker")
        if (linkOff) Log.i(TAG, "link off (debug): driven events only") else link.connect(prefs.getString(KEY_TOKEN, null))
    }

    fun stop() {
        // A stop without a start (the mic was never granted) has nothing to undo, and no network callback to take back.
        if (started) runCatching { connectivity?.unregisterNetworkCallback(networkListener) }
        started = false
        if (DebugBus.box === driven) {
            DebugBus.box = null
            DebugBus.model = null
        }
        sensors?.unregisterListener(lightListener)
        main.removeCallbacksAndMessages(null)
        capture?.abort(); capture = null
        turnCommands.abort()
        closeLocalListen()
        ears.stop()
        speaker?.stop(); speaker = null
        // The speaker is torn down directly, so PlaybackDrained never comes: free the room meter here, or every later
        // reading would be marked his own and the kitchen signal would never see a busy room again (E-9.2-b5).
        room.speech(false)
        // The speaker's thread is done: nothing moves this again until the next start.
        setSpeak(0f)
        link.close()
        dispatch(BoxEvent.Stopped)
    }

    /** For good (the activity is finishing): stop the mirror, then free the wake model, frontend and verifier. */
    fun close() {
        if (closed) return
        closed = true
        if (mirror.isInitialized()) mirror.value.close()
        stop()
        verifyThread.execute {
            verifier?.close(); verifier = null
        }
        verifyThread.shutdown()
        commandThread.shutdown()
        wake?.close(); wake = null
        selfieCamera.close()
    }

    /**
     * At night the tap that ends the glow only brightens the screen, as one on a blanked screen only lights it (the
     * machine's call, as is a selfie's tap over it); the next one talks.
     */
    fun tap() {
        if (_live.value.calm && !_model.value.dark) return dispatch(BoxEvent.Brighten)
        _live.update { it.copy(tappedDay = LocalDate.now().toEpochDay()) }
        dispatch(BoxEvent.Tap)
    }

    /** The review's Keep (E-10-b): the photo in hand goes up once; a second tap sends nothing. */
    fun selfieKeep() = dispatch(BoxEvent.SelfieKeep)

    /** The review's Retake: the shot is dropped unsent and the countdown runs again for a new one. */
    fun selfieRetake() = dispatch(BoxEvent.SelfieRetake)

    /** The system's Back: true when it closed a picture up (I-42.1-c), so it goes no further; false leaves it to Bob OS. */
    fun closePicture(): Boolean {
        if (!BoxMachine.pictureTakesBack(_model.value)) return false
        dispatch(BoxEvent.ClosePicture)
        return true
    }

    private var inCall = false

    /** I-42.1-c2: a call coming up ([CallState.inCall] turning true) closes a picture up, once per call. */
    fun call(inCall: Boolean) {
        val started = inCall && !this.inCall
        this.inCall = inCall
        if (started && closePicture()) Log.i(TAG, "picture closed reason=call")
    }

    /** A tap on the person's sentence under Bob (D-7.3-b): [turnRef]'s turn stops if that line still shows (the machine's call). */
    fun heardTap(turnRef: String) = dispatch(BoxEvent.HeardTap(turnRef))

    /**
     * The Camera app's shutter (row 39.2): the server mints a selfie id for this box's own chat, then it is the selfie as
     * the server's message starts it ([countdownS], 3-2-1 with the timer), so the camera's rules, the live mirrored
     * preview, the shot and the upload into the Gallery are the selfie's own. Nothing while one is on screen.
     */
    fun cameraShot(countdownS: Int) {
        if (_model.value.selfie?.shown == true) return
        val token = prefs.getString(KEY_TOKEN, null).takeUnless { linkOff } ?: return say(CAMERA_UNREACHED)
        thread(name = "bob-camera-mint") {
            val id = SelfieUpload.mint(link.client, SelfieUpload.mintUrl(BuildConfig.SERVER_URL), token)
            Log.i(TAG, "camera shot minted=${id != null}")
            post(if (id != null) BoxEvent.Message(Server.Selfie(id, countdownS, Server.Selfie.PREVIEW_S)) else BoxEvent.Notice(CAMERA_UNREACHED))
        }
    }

    /**
     * A Timers row's Stop (row 39.3): cancels that timer by its id with the device bearer, no model turn and no speech.
     * The server then pushes timers_state, which takes the row away; a 404 means it was already gone. Only when the
     * server cannot be reached does Bob say so.
     */
    fun cancelTimer(id: String) {
        val token = prefs.getString(KEY_TOKEN, null).takeUnless { linkOff } ?: return say(TIMER_UNREACHED)
        thread(name = "bob-timer-cancel") {
            val status = DeviceHttp.delete(link.client, timerCancelUrl(BuildConfig.SERVER_URL, id), token, "timer cancel")
            Log.i(TAG, "timer cancel status=$status")
            if (status != 200 && status != 404) post(BoxEvent.Notice(TIMER_UNREACHED))
        }
    }

    /**
     * A command from the control service (control/ControlBridge.kt): a selfie under the server's [selfieId], the same
     * selfie the server's selfie message starts (at once when Bob is free; it shows over a blanked screen), the
     * screen off or on, and a verified [update] to offer. [ControlBridge.TAKEN], or [ControlBridge.BUSY] while a
     * selfie is on screen. [remote] is row 15.4's notice; [mirrorStart] (row 15.2) starts the live mirror and
     * [mirrorStop] ends it. A mirror start is accepted only while this window is in front and unlocked, so a refused
     * start is an error ack and nothing captures.
     */
    fun control(selfieId: String?, screenOn: Boolean?, update: String?, go: Pair<String, String?>? = null,
        remote: Pair<Boolean, String?>? = null, mirrorStart: Int? = null, mirrorStop: Boolean = false): Int {
        if (mirrorStop) mirrorOrNull()?.stop(MirrorPolicy.Stop.STOPPED)
        if (remote != null) {
            osRemote?.invoke(remote.second, remote.first)
            // The owner ended the remote session: the mirror must not keep posting frames for it.
            if (!remote.first) mirrorOrNull()?.stop(MirrorPolicy.Stop.REMOTE_ENDED)
        }
        if (mirrorStart != null) {
            val capture = mirrorOrNull() ?: return ControlBridge.NOBODY
            if (!capture.start(mirrorStart)) return ControlBridge.NOBODY
        }
        if (selfieId != null) {
            if (_model.value.selfie?.shown == true) return ControlBridge.BUSY
            dispatch(BoxEvent.Message(Server.Selfie(selfieId, Server.Selfie.COUNTDOWN_S, Server.Selfie.PREVIEW_S)))
        }
        if (screenOn != null) dispatch(BoxEvent.ScreenOff(!screenOn))
        if (update != null) {
            Log.i(TAG, "update prompt")
            _live.update { it.copy(update = UpdatePrompt(update)) }
        }
        if (go != null) {
            val target = Catalog.canonical(go.first)
            // The companion's Back closes a picture up before Bob OS's stack moves under it (I-42.1-c).
            if (target == Catalog.BACK && closePicture()) return ControlBridge.TAKEN
            // D24: Home, Back and Recents over another app are the accessibility service's global actions, never Bob OS's
            // own stack. With no service (or a screen that is not started), nobody takes it here: the control service
            // opens Bob and hands the same target again.
            val action = BobAccessibility.globalFor(target)
            val handled = NavGo.control(
                nav = action != null,
                overAnotherApp = BobAccessibility.overAnotherApp(app.packageName),
                bobStarted = bobStarted?.invoke() != false,
                keyguardLocked = keyguardLocked(),
            ) { action != null && BobAccessibility.perform(action) }
            if (handled != null) return handled
            val os = osGo ?: return ControlBridge.NOBODY
            when (os(go.first, go.second)) {
                GoOutcome.REFUSED -> return ControlBridge.REFUSED
                GoOutcome.BUSY -> return ControlBridge.BUSY
                else -> Unit
            }
        }
        return ControlBridge.TAKEN
    }

    /** A host's onResume: the live mirror (row 15.2) copies this window while Bob is in front. */
    fun mirrorResumed(window: Window) { mirrorOrNull()?.resumed(window) }

    /** A host's onPause: the live mirror ends (nothing is copied behind another app or the lock screen). */
    fun mirrorPaused() { mirrorOrNull()?.paused() }

    /** mirror_stop, the box's Stop or a remote end: the live mirror ends at once, before the server hears it. */
    fun stopMirror(reason: MirrorPolicy.Stop) { mirrorOrNull()?.stop(reason) }

    /**
     * The prompt's "Install": the control service starts Android's installer, which asks the person to confirm. When
     * Android does not let Bob install apps, the prompt says what to allow instead (and the service reports it).
     */
    fun installUpdate() {
        val blocked = !app.packageManager.canRequestPackageInstalls()
        Log.i(TAG, "update install blocked=$blocked")
        _live.update { it.copy(update = if (blocked) it.update?.copy(blocked = true) else null) }
        ControlService.start(app, action = ControlService.ACTION_INSTALL)
    }

    /**
     * "Later" (or a tap beside the prompt): the build waits, as a glyph in the status strip; it is offered again at the next
     * check or screen open.
     */
    fun laterUpdate() = _live.update { it.copy(update = it.update?.copy(later = true)) }

    /** Activity that is not a turn (a tile, the dock, a slider in Settings): ends night calm and restarts its idle minute. */
    fun brighten() = dispatch(BoxEvent.Brighten)

    /**
     * A change made on the box itself (Bob OS's Settings): the speaker's [volume] (0..10), the wire's mode and do not
     * disturb, null leaving one as it is. It takes the web's way in (device_control), so it is applied, saved and
     * reported the same: a volume above 0 unmutes, and a mode or do not disturb asked for mid-turn waits for Bob to be free.
     */
    fun set(volume: Int? = null, wireMode: String? = null, dnd: Boolean? = null) = dispatch(BoxEvent.Message(
        Server.DeviceControl(volume = volume?.coerceIn(0, 10), muted = if (volume != null && volume > 0) false else null,
            mode = DeviceMode.of(wireMode), dnd = dnd), own = true))

    /**
     * A mode asked for by voice in a turn at this box ([Effect.ModeByVoice]), as its wire name: Bob OS takes it (the
     * grown-up gate may ask first). With no shell listening it is applied as before.
     */
    var modeByVoice: ((String) -> Unit)? = null

    /**
     * A Bob OS setting from the web ([Effect.OsControl]): Bob OS applies it as a remote move, at once and before the
     * device_state that answers it, so that report already says what it did. With no shell listening it is not applied.
     */
    var osControl: ((Server.DeviceControl) -> Unit)? = null

    /**
     * The household's pending tasks, each time the ambient feed has answered (row 4.1: [OsController.tasks]): read when the
     * socket opens and every [TASKS_REFRESH_MS] after. A feed that never answered tells nothing, so the tile stays off.
     */
    var tasksIn: ((List<TaskItem>) -> Unit)? = null
    // The last copy lives in app storage: a restart or an offline boot still shows it (row 2.1).
    private val tasksFeed = AmbientFeed(java.io.File(app.filesDir, "ambient-feed.json"))
    private val photoCache = PhotoCache(java.io.File(app.filesDir, "ambient-photos"))
    /**
     * E-10-c2: the one selfie whose send did not land, on disk with when it was taken, so a restart (an overnight update,
     * a crash) never loses it. Cleared when a send gets its 201, or when privacy drops the photo before it could go. The
     * journal gets counts and statuses only: never the photo, an id or a byte.
     */
    private val held = HeldSelfie(java.io.File(app.filesDir, "held-selfie"), log = { Log.i(TAG, it) })
    /** One held photo goes up at a time (two welcomes racing must not send it twice). */
    private val sending = AtomicBoolean(false)
    private val tasksRefresh: Runnable = object : Runnable {
        override fun run() {
            main.removeCallbacks(this)
            main.postDelayed(this, TASKS_REFRESH_MS)
            val token = prefs.getString(KEY_TOKEN, null).takeUnless { linkOff } ?: return
            thread(name = "bob-tasks-feed") {
                // The feed logs its status and a count only: titles are household content.
                val list = tasksFeed.fetch(link.client, BuildConfig.SERVER_URL, token).tasks
                if (tasksFeed.answered) main.post { tasksIn?.invoke(list) }
                photoCache.fetch(link.client, BuildConfig.SERVER_URL, token, tasksFeed.ambient.photos)
                // Row 2.1: the feed's copy and the photos on disk changed for the slideshow: the shell rebuilds its slides.
                main.post { _live.update { it.copy(ambientAt = System.currentTimeMillis()) } }
            }
        }
    }

    /** A control go for Bob OS (control/ControlBridge.kt): [OsController.fromControl] applies it under the box's rules. */
    var osGo: ((target: String, value: String?) -> GoOutcome)? = null
    /**
     * Whether any host of Bob's screen is started (plan 40.2, [BobProcess]): a nav go from the control channel with no
     * accessibility service must open Bob first, so the control service hands it again.
     */
    var bobStarted: (() -> Boolean)? = null

    /** The keyguard is up: a nav go is never acted on (neither a global action nor Bob OS's own stack). */
    private fun keyguardLocked(): Boolean = app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

    /** A remote session from the control channel (row 15.4): who, and whether it is on. */
    var osRemote: ((by: String?, active: Boolean) -> Unit)? = null

    /** One device_state per change, with the values it ended with ([ReportGate]). */
    private val reports = ReportGate { report(_model.value) }

    /** Bob OS's guest mode and timed do not disturb's end, for device_state (Bob OS tells the box on every change). */
    fun osState(guest: Boolean, dndUntilMs: Long?, personality: Personality?) = dispatch(BoxEvent.OsState(guest, dndUntilMs, personality))

    /** Bob OS's voice catalog (Catalog.wire), sent as ui_catalog to a server that answered ui, and again on every change. */
    fun catalog(wire: String) = dispatch(BoxEvent.VoiceCatalog(wire))

    /**
     * D-7.4-b: the targets behind that catalog ([Catalog.fitTargets]), the box's own recogniser's grammar. The grammar is
     * built once per change, off the main thread (a few thousand phrases), never per turn; a turn only opens a recogniser
     * over it. Counts only in the log: a phrase may be the household's own words (an alias).
     */
    fun commands(targets: List<Target>) {
        val copy = targets.toList()
        commandThread.execute {
            runCatching {
                // The catalog's commands and the local picture asks on the one grammar (row 42.1 B1): the same shared
                // Vosk model, one phrase list, never a second recogniser or model.
                val entries = LinkedHashMap<String, CommandEntry>()
                for (entry in CommandGrammar.entries(copy)) entries.putIfAbsent(entry.phrase, entry)
                val asks = PictureAsk.entries()
                for (entry in asks) entries.putIfAbsent(entry.phrase, entry)
                voiceBook = VoiceBook(copy, CommandGrammar.jsonOf(entries.values.toList()))
                Log.i(TAG, "local commands targets=${copy.count { it.phrases.isNotEmpty() }} phrases=${entries.size} asks=${asks.size}")
            }.onFailure { Log.w(TAG, "local commands failed: ${it.javaClass.simpleName}") }
        }
    }

    /**
     * The server's ui command (device_ui): Bob OS applies it as a voice move and its verdict goes back as one ui_result.
     * With no shell listening it is dropped (and nothing is sent).
     */
    var osUi: ((target: String, value: String?, confirm: Boolean) -> VoiceVerdict)? = null

    /**
     * D-7.4-c: the box's own command as the same voice move ([OsController.fromServer], Go(VOICE)): Bob OS applies its
     * rules (the guest lock, the grown-up gate, the confirm card). No ui_result follows; the server sent no ui.
     */
    var osVoice: ((target: String, value: String?) -> VoiceVerdict)? = null

    /** A reminder, notice, urgent or baby announce for Bob OS's banners (E-11.1-c); with no shell listening it is dropped. */
    var alerts: ((Effect.Alert) -> Unit)? = null

    /** A cleared picture's bitmap by its id (blocking, off the main thread), or null when it cannot be had (row 42.1). */
    var pictures: ((id: String) -> Bitmap?)? = null

    /** One Bob OS move, which may reach the box in several steps: they go up as one device_state. */
    fun together(block: () -> Unit) = reports.held(block)

    /** An app that holds the box in use (a running Calm): no night calm while it runs, nor for [NightCalm.AFTER_USE_MS] after. */
    private var inUse = false
    private var inUseEndedAt = 0L

    /** [on]: an app holds the box in use (a running Calm); off counts its end, so the night's calm waits a while longer. */
    fun inUse(on: Boolean) {
        if (on == inUse) return
        val now = System.currentTimeMillis()
        if (!on) inUseEndedAt = now
        inUse = on
        updateCalm(_model.value, now)
    }

    /** Settings' Night calm switch: off, Bob never dims to the night's glow (the box's own setting, kept across restarts). */
    fun setNightCalm(on: Boolean) {
        prefs.edit().putBoolean(KEY_NIGHT_CALM, on).apply()
        _live.update { it.copy(nightCalm = on) }
        Log.i(TAG, "night calm setting=$on")
        updateCalm(_model.value, System.currentTimeMillis())
    }

    /** A debug build driven with its link off (portal:shots): whatever is done to it is kept in memory only. */
    fun driven(): Boolean = linkOff

    /**
     * Bob OS's night came (with [cap], the loudest Bob may speak) or went (null), plan section 18: the calm may come, the
     * wake chime is silent ([BoxEvent.Night]), and the speaker is lowered to the cap; the morning gives the household's
     * volume back unless a person changed it in the night ([NightCalm.givenBack]). What was lowered is kept in the prefs,
     * so a restart overnight still gives it back; a driven run keeps it in memory only.
     */
    fun setNight(cap: Int?, on: Boolean = cap != null, hushed: Boolean = cap != null) {
        Log.i(TAG, "night ${if (on) "on" else "off"} cap=${cap != null}")
        _live.update { it.copy(night = on) }
        // The wake chime keeps the nudges' hush (OsModel.hushed: the quiet [cap] is, or Bob OS's do not disturb, E-35-c2).
        dispatch(BoxEvent.Night(hushed))
        val s = _model.value.settings
        val volume = if (driven()) drivenNight else savedNight
        volume.told(cap, s.volume, s.muted)?.let { v ->
            Log.i(TAG, "night volume ${if (cap != null) "capped" else "given back"}=$v")
            set(volume = v)
        }
        updateCalm(_model.value, System.currentTimeMillis())
    }

    /** The night's cap kept in the prefs across a restart; a driven run's in memory only. */
    private val savedNight by lazy { NightVolume(NightVolume.prefs(prefs)) }
    private val drivenNight = NightVolume(NightVolume.memory())

    private fun setOnline(online: Boolean) {
        if (online != _live.value.online) _live.update { it.copy(online = online) }
    }

    fun cameraPermission(granted: Boolean) = dispatch(BoxEvent.CameraPermission(granted))

    /** Bob OS's mic (its switch, the Mic off mode, privacy): off closes the stream, on opens it again ([Effect.Ears]). */
    fun allowMic(on: Boolean) = dispatch(BoxEvent.MicAllowed(on))

    /** Bob OS's camera (its switch, privacy): off, a selfie is refused kindly. */
    fun allowCamera(on: Boolean) = dispatch(BoxEvent.CameraAllowed(on))

    /** The Silent mode: no chime, and his voice is dropped (the reply shows as words). */
    fun setSilent(on: Boolean) = dispatch(BoxEvent.Silent(on))

    /**
     * Quick settings' volume tick, at the level just set (plan section 5); Bob OS asks for it only out of Silent and night.
     * A driven run that holds the speaker makes none: its level would be the household's, not the one shown.
     */
    fun tick() {
        if (linkOff && !realAudio) return
        volumeTick.play()
    }

    /** One of Bob OS's nudges, on the volume tick's path: the person's volume (and the night cap) does the rest. */
    fun nudge(n: Nudge) {
        if (linkOff && !realAudio) return
        Chime.play(n.pcm, AudioAttributes.USAGE_MEDIA)
    }

    /** A kind line of Bob OS's, shown under Bob for a moment. */
    fun say(text: String) = dispatch(BoxEvent.Notice(text))

    /** An app's tap speaks for the person, a typed turn ([BoxEvent.Ask]); [converse] opens the follow-up window after. */
    fun ask(text: String, converse: Boolean = false, game: String? = null) {
        Log.i(TAG, "ask chars=${text.length} converse=$converse game=${game != null}")
        dispatch(BoxEvent.Ask(text, converse, game))
    }

    /** The screen's brightness as set in quick settings, 0..100; null leaves the system's own in charge. */
    fun setBrightness(percent: Int?) = _live.update { it.copy(brightness = percent) }

    /**
     * E-9.2-b5: the room's slow loudness (0..1) for the kitchen signal, or null while the mic stream is closed (no
     * reading, so the signal leaves noise out). Numbers only: never audio or words.
     */
    fun roomLevel(): Float? = if (_live.value.micOn) room.level else null

    /**
     * Row 2.1: the ambient feed's last copy (the photos it lists, the tasks, the routines and the agenda), as the
     * slideshow's slide list reads it. Household content: never logged.
     */
    fun ambient(): Ambient = tasksFeed.ambient

    /** The slideshow's photos cached on disk now (what the slideshow can show offline). */
    fun cachedPhotos(): Set<String> = photoCache.ids()

    /** One slideshow photo's file, or null when it is not cached (a missing one is skipped). */
    fun photo(id: String): java.io.File? = photoCache.file(id)

    /** The selfie overlay's live view while it shows, null once it goes. */
    fun attachPreview(view: PreviewView?) = selfieCamera.attach(view)


    /** The audio thread: keep a second of history, feed the turn, listen for the wake word. */
    private fun onAudio(pcm: ShortArray, count: Int) {
        ears.heard(pcm, count)
        synchronized(preroll) {
            for (i in 0 until count) {
                preroll[prerollPos] = pcm[i]
                prerollPos = (prerollPos + 1) % preroll.size
            }
            prerollFilled = minOf(preroll.size, prerollFilled + count)
        }
        val c = capture
        // D-7.4: the box's command ear hears only what a capturing turn sends up (never the idle stream, never the
        // follow-up window); nothing is recognized once the turn stopped. It is fed before the capture's endpointer
        // (row 42.1 B1): a picture ask found in this chunk is posted before the SpeechEnded that same chunk can raise,
        // so the main thread still sends it while the server's capturing stage is open.
        if (c != null) turnCommands.feed(pcm, count)
        c?.push(pcm, count)
        // D-7.4-f: with no socket, the box's own window takes the same audio; its endpointer says when the command ended.
        val l = localListen
        if (l != null) when (l.push(pcm, count)) {
            Endpointer.Result.SPEECH_ENDED -> {
                commandAt = SystemClock.elapsedRealtime()
                main.post { finishLocalListen(decide = true) }
            }
            Endpointer.Result.NO_SPEECH -> main.post { finishLocalListen(decide = false) }
            else -> Unit
        }
        val f = followUp
        if (f != null) when (f.push(pcm, count, System.currentTimeMillis())) {
            FollowUp.Decision.SPEECH -> post(BoxEvent.FollowUpSpeech(f.prerollMs))
            FollowUp.Decision.SILENCE -> post(BoxEvent.FollowUpSilence)
            FollowUp.Decision.NONE -> Unit
        }
        // While Bob listens (a turn, or the follow-up window past its guard), his halo follows each 10 ms of the mic; once
        // he stops, it goes to 0 (this thread's last word).
        val listening = c != null || f?.hearing == true
        if (listening || micLive) {
            micLive = listening
            if (!listening) micFollower.reset()
            setMic(if (listening) micFollower.next(Loudness.of(Endpointer.rms(pcm, count)), count * 1000f / Olx2.SAMPLE_RATE_HZ) else 0f)
        }
        // E-9.2-b5: the room's own loudness, from the one stream, for the kitchen signal. Bob speaking or playing is
        // marked out inside the meter, so his voice is never room noise and the room's last reading holds through it.
        room.feed(Endpointer.rms(pcm, count), count * 1000f / Olx2.SAMPLE_RATE_HZ)
        // Row 3.3: a chunk as loud as speech while the stream is open is someone in the room talking (never a wake word
        // and never a word itself: a number only). Throttled to about five a second, so the shell is not redrawn at 100 Hz.
        val at = System.currentTimeMillis()
        if (at - speechReportedAt >= SPEECH_SAMPLE_MS && Loudness.of(Endpointer.rms(pcm, count)) >= SPEECH_LEVEL) {
            speechReportedAt = at
            _live.update { it.copy(speechAt = at) }
        }
        val w = wake ?: return
        val overBob = bargeArmed
        if (w.push(pcm, count, strict = overBob) && (wakeArmed || overBob) && !verifying) onWakeCandidate(w, overBob)
        val now = System.currentTimeMillis()
        if (now - lastPeakLogAt >= 5_000) {
            lastPeakLogAt = now
            val peak = w.takePeak()
            if (peak >= 64) Log.i(TAG, "wake peak=$peak") // tuning aid: the loudest near miss in 5 s
        }
    }

    /**
     * Stage one fired: Bob pricks his ears, the verifier confirms off the audio thread, then the turn starts. A rejection
     * goes to the machine too: over a ring it still stops the ring. [overBob]: it fired over his voice (row 30's barge-in),
     * where a line says how surely against the stricter cutoff, and whether the echo canceller runs.
     */
    private fun onWakeCandidate(w: WakeWord, overBob: Boolean) {
        val score = w.score
        if (overBob) Log.i(TAG, "barge aec=${audioIn?.aec ?: "none"} score=$score threshold=${Barge.cutoff(w.cutoff)}")
        post(BoxEvent.WakeCandidate)
        val v = verifier
        if (v == null) {
            Log.i(TAG, "wake word heard (no verifier)")
            post(BoxEvent.Wake(score = score, cutoff = w.cutoff))
            return
        }
        verifying = true
        val heardAt = System.currentTimeMillis()
        val window = recent(WakeVerifier.WINDOW_MS)
        verifyThread.execute {
            val ok = try { v.verify(window) } catch (e: Throwable) { Log.w(TAG, "verify failed: ${e.javaClass.simpleName}"); true }
            val tookMs = (System.currentTimeMillis() - heardAt).toInt()
            Log.i(TAG, "wake word heard verified=$ok took_ms=$tookMs")
            verifying = false
            if (!ok) {
                post(BoxEvent.WakeRejected)
                return@execute
            }
            main.post {
                dispatch(BoxEvent.Wake(BoxMachine.WAKE_PREROLL_MS + tookMs, score, w.cutoff))
                // D-7.4-f: with the socket down no turn can start (the machine is Offline), so the box hears the command
                // itself, here, for one window; a catalog command acts locally, anything else ends at the window's end.
                if (_model.value.screen is Screen.Offline) startLocalListen()
            }
        }
    }

    private fun post(event: BoxEvent) {
        main.post { dispatch(event) }
    }

    /**
     * D-7.4-a/c: one ear over the wake model's grammar, created when a turn starts capturing (the model is never loaded
     * twice). Null when this build has no wake model, the catalog is not in yet, or a driven debug run keeps the link off
     * (a sample run must not act on the room). [onPartial]/[onSegment] are the picture ask's streaming and segment-final
     * listeners (row 42.1 B1) on this same recogniser: no second model, recognizer or thread.
     */
    private fun openEar(onPartial: ((String) -> Unit)?, onSegment: ((List<HeardWord>) -> Unit)?): CommandEar? {
        if (linkOff) return null
        val model = verifier?.shared ?: return null
        val grammar = voiceBook?.grammar ?: return null
        return try {
            VoskEar.open(model, grammar, onPartial, onSegment)
        } catch (e: Throwable) {
            Log.w(TAG, "local command ear failed: ${e.javaClass.simpleName}")
            null
        }
    }

    /** D-7.4-f: the box's own window while offline; one at a time, and none in a driven (link-off) run. */
    private fun startLocalListen() {
        if (linkOff || localListen != null) return
        val ear = openEar(null, null) ?: return
        // The ear starts clean at the wake's end: the grammar has no "hey bob", and the person speaks after it.
        localListen = LocalListen(ear)
        Log.i(TAG, "local listen offline")
        main.postDelayed(localEnd, LOCAL_WINDOW_MS)
    }

    /** The offline window ends: its final words decide once, and the ear closes on every way out. */
    private fun finishLocalListen(decide: Boolean) {
        main.removeCallbacks(localEnd)
        val listen = localListen ?: return
        localListen = null
        val words = listen.finish(decide)
        if (!decide) {
            Log.i(TAG, "local listen closed reason=no_speech")
            return
        }
        val match = LocalCommand.of(words, voiceBook?.targets.orEmpty())
        if (match == null) {
            Log.i(TAG, "local listen closed reason=no_command")
            return
        }
        dispatch(BoxEvent.LocalCommand(match.target.id, match.value))
    }

    /** The offline window is dropped unheard (a tap, the mic closing, the socket coming back, a stop). */
    private fun closeLocalListen() {
        main.removeCallbacks(localEnd)
        val listen = localListen ?: return
        localListen = null
        listen.close()
    }

    private fun storedPairing(): StoredPairing? = prefs.getString(KEY_PAIRING, null)?.let {
        StoredPairing(it, prefs.getString(KEY_PAIRING_CODE, null), prefs.getString(KEY_PAIRING_URI, null), prefs.getLong(KEY_PAIRING_EXPIRES, 0))
    }

    private fun dispatch(event: BoxEvent) {
        if (event == BoxEvent.SocketOpened || event is BoxEvent.SocketClosed || event == BoxEvent.Stopped) reportedBattery = null
        // D-7.4-f: the offline window is the box's own and never outlives its moment: the socket coming back, a tap (the
        // person is done), or a stop ends it unheard.
        if (event == BoxEvent.SocketOpened || event == BoxEvent.Tap || event == BoxEvent.Stopped) closeLocalListen()
        // The last of Bob's voice is out (E-9.2-b5): the room meter reads the room again.
        if (event == BoxEvent.PlaybackDrained) room.speech(false)
        val before = _model.value
        val now = System.currentTimeMillis()
        val step = machine.step(before, event, now, storedPairing())
        _model.value = step.model
        val c = capture
        if (c != null && step.effects.any { it is Effect.FinishCapture || it is Effect.AbortCapture }) {
            val by = if (event is BoxEvent.Message) event.msg::class.simpleName else event::class.simpleName
            Log.i(TAG, "turn capture ended by=$by frames=${c.lastSeq + 1} peak=${"%.4f".format(c.peakLevel)}")
        }
        if (step.model.screen::class != before.screen::class) Log.i(TAG, "state ${name(before.screen)} -> ${name(step.model.screen)}")
        if (event is BoxEvent.Message && event.msg is Server.DeviceControl && (step.model.heldMode != null || step.model.heldDnd != null)) {
            Log.i(TAG, "device_control mode/dnd held until Bob is free")
        }
        if (event is BoxEvent.Message && event.msg is Server.Selfie) {
            Log.i(TAG, when {
                step.model.selfie?.id == event.msg.selfieId -> "selfie pending"
                step.model.guest -> "selfie dropped reason=guest"
                else -> "selfie dropped reason=busy"
            })
        }
        // Kind and counts only: the title is the person's words.
        if (event is BoxEvent.Message && event.msg is Server.Announce) {
            Log.i(TAG, "announce kind=${event.msg.kind} ring=${event.msg.ring} rings=${step.model.rings.size}")
        }
        step.effects.forEach(::run)
        // E-10-c2: privacy holds for a photo the box kept across a restart too — no selfie is on screen there, so no
        // EndSelfie comes; the camera going off or a guest arriving drops the held photo itself, never sent later.
        if ((event is BoxEvent.CameraAllowed && !event.on) || (event is BoxEvent.OsState && event.guest)) held.clear()
        // E-10-c2: a welcome says the link is back: a photo the box kept across a restart goes up now, under a fresh id.
        // (The machine's own held preview asks in the same step; then a selfie is on screen and this says nothing.)
        if (event is BoxEvent.Message && event.msg is Server.Welcome && _model.value.selfie == null) sendHeld(null)
        if (event is BoxEvent.FollowUpSpeech && step.effects.any { it is Effect.StartCapture }) Log.i(TAG, "followup turn preroll_ms=${event.prerollMs}")
        // The model as it is now: an effect may have dispatched again (Bob OS applying a web control).
        val m = _model.value
        // Row 27.1: the control service cannot see a turn, a guest, a ring or a selfie. It is told whenever that changes,
        // and every few minutes in case its process restarted, so its overnight install never opens over any of them.
        val use = m.installUse()
        val useAt = SystemClock.elapsedRealtime()
        if (use != lastInstallUse || useAt - installUseAt >= INSTALL_USE_HEARTBEAT_MS) {
            lastInstallUse = use
            installUseAt = useAt
            ControlService.start(app, idle = use.idle)
        }
        // Also in a follow-up turn: a "Hey Bob" the window's ear took as speech is still a new wake (BoxMachine.wakeRenews).
        // A ring sounding offline arms it too: the wake word stops that ring as a tap does (row 17). Offline, a wake opens
        // the box's own command window (D-7.4-f), so stage one stays armed there.
        wakeArmed = BoxMachine.wakeArmed(m)
        bargeArmed = BoxMachine.bargeable(m)
        // The app's screen setting goes to the control service, whose status says whether the screen is on; a voice
        // turn only lights it for a while.
        if (m.screenOff != before.screenOff) {
            Log.i(TAG, "screen blank=${m.screenOff}")
            ControlService.start(app, m.screenOff)
        }
        if (m.dark != _live.value.blank) {
            Log.i(TAG, "screen dark=${m.dark}")
            _live.update { it.copy(blank = m.dark) }
        }
        val until = (m.screen as? Screen.Reply)?.untilMs ?: 0L
        val v = _visuals.value
        if (until != v.followUpUntil || m.wakeAckAt != v.wakeAckAt || m.wakeCandidateAt != v.wakeCandidateAt || m.heardAt != v.heardAt) {
            _visuals.update { it.copy(followUpUntil = until, wakeAckAt = m.wakeAckAt, wakeCandidateAt = m.wakeCandidateAt, heardAt = m.heardAt) }
        }
        updateCalm(m, now)
    }

    /** Dims at once when calm starts and brightens at once on a tap, a wake or a turn (they reset lastActiveAtMs). */
    private fun updateCalm(m: BoxModel, now: Long) {
        val idle = NightCalm.idle(m.screen == Screen.Ready, now - m.lastActiveAtMs)
        // Bob's line on screen counts as in use until it goes, and its end as the end of a use.
        val speaking = m.noticeUntilMs > now
        if (!speaking && m.noticeUntilMs > inUseEndedAt && m.noticeUntilMs <= now) inUseEndedAt = m.noticeUntilMs
        val held = NightCalm.held(now, inUse || speaking, inUseEndedAt)
        val calm = NightCalm.calm(m.screen == Screen.Ready, now - m.lastActiveAtMs, _live.value.night, on = _live.value.nightCalm, held = held)
        if (calm == _live.value.calm && idle == _live.value.idle) return
        if (calm != _live.value.calm) Log.i(TAG, "night calm ${if (calm) "on" else "off"}")
        _live.update { it.copy(calm = calm, idle = idle) }
    }

    private fun run(effect: Effect) {
        // Driven with the link off (debug): a sample message changes Bob in memory only.
        if (linkOff && DebugBus.heldWhileDriven(effect, realAudio)) return
        when (effect) {
            is Effect.Send -> link.send(effect.json)
            Effect.Chime -> chime.play()
            is Effect.StartCapture -> {
                capture?.abort()
                // D-7.4-a: this turn's command ear opens with its capture (a second wake over a turn closes the first).
                // The uplink starts first, so opening the ear never holds back a word of the turn the server hears.
                closeLocalListen()
                val c = TurnCapture(effect.turnHandle,
                    sendFrame = { link.send(it) },
                    onEndpoint = { r -> post(if (r == Endpointer.Result.NO_SPEECH) BoxEvent.NoSpeech else BoxEvent.SpeechEnded) })
                val preroll = if (effect.prerollMs > 0) recent(effect.prerollMs) else null
                if (preroll != null) c.push(preroll, preroll.size)
                capture = c
                // The ear hears the turn from its capture on (the early buffer inside holds what arrives while the
                // recogniser is built). The wake's own pre-roll is left out: the grammar has no "hey bob".
                turnCommands.start()
                if (audioIn == null) post(BoxEvent.NoSpeech)
            }
            // The mic level goes to 0 on the audio thread's next chunk once no capture takes it.
            is Effect.FinishCapture -> {
                val c = capture
                capture = null
                // The end of speech is this moment: the local path's 400 ms bar runs from here.
                commandAt = SystemClock.elapsedRealtime()
                c?.finish()
                link.send(Messages.turnEnd(effect.turnRef, c?.lastSeq ?: 0))
                // D-7.4-c: the final result now. A sure catalog command acts at once and cancels the server's turn once;
                // anything else changes nothing and the server's own answer is on its way. The picture ask does not run
                // here: this final comes after turn_end, when the server's capturing stage is over (row 42.1 B1); its
                // partial and segment-final paths have already had the turn.
                turnCommands.finish()?.let { match -> dispatch(BoxEvent.LocalCommand(match.target.id, match.value)) }
            }
            Effect.AbortCapture -> {
                capture?.abort(); capture = null
                turnCommands.abort()
            }
            Effect.StartPlayback -> {
                speaker?.stop()
                // Bob's own voice is not room noise (E-9.2-b5): the meter holds until the playback drains.
                room.speech(true)
                _visuals.update { it.copy(heardMs = 0) }
                speaker = Speaker(onDrained = { post(BoxEvent.PlaybackDrained) }, onLevel = ::setSpeak,
                    onHeard = { ms -> _visuals.update { it.copy(heardMs = ms) } })
            }
            Effect.EndPlayback -> speaker?.end()
            Effect.StopPlayback -> {
                speaker?.stop(); speaker = null
                room.speech(false)
                setSpeak(0f)
                _visuals.update { it.copy(heardMs = 0) }
            }
            is Effect.StoreToken -> prefs.edit().putString(KEY_TOKEN, effect.token).apply()
            Effect.ForgetToken -> prefs.edit().remove(KEY_TOKEN).apply()
            is Effect.StorePairing -> effect.pairing.let { p ->
                prefs.edit().putString(KEY_PAIRING, p?.pairingId).putString(KEY_PAIRING_CODE, p?.userCode)
                    .putString(KEY_PAIRING_URI, p?.verificationUri).putLong(KEY_PAIRING_EXPIRES, p?.expiresAtMs ?: 0).apply()
            }
            is Effect.Reconnect -> {
                link.close()
                main.postDelayed({ if (started) connect() }, effect.delayMs)
            }
            is Effect.ApplyAudio -> applyAudio(effect.volume, effect.muted)
            is Effect.StoreSettings -> effect.settings.let { s ->
                prefs.edit().putInt(KEY_VOLUME, s.volume).putBoolean(KEY_MUTED, s.muted)
                    .putString(KEY_MODE, s.mode.wire).putBoolean(KEY_DND, s.dnd).apply()
            }
            // The model as it is now: Bob OS may have changed it since this step (a web control it applied, above).
            is Effect.ReportState -> reports.report()
            is Effect.OsControl -> reports.answered { osControl?.invoke(effect.control) }
            is Effect.Ears -> ears.allow(effect.open)
            // After this dispatch, as ModeByVoice: Bob OS's move may ask the box for a setting ([set] dispatches).
            // Then exactly one ui_result per ui, on the socket the ui came on.
            is Effect.OsUi -> main.post { osUi?.invoke(effect.target, effect.value, effect.confirm)?.let { v -> link.send(Messages.uiResult(v.target, v.ok, v.line)) } }
            // D-7.4-c: the box's own command, after this dispatch as the other OS hand-offs. The one log line carries the
            // milliseconds from the end of speech and the catalog id and value only (never what was said).
            is Effect.OsVoice -> main.post {
                val ms = if (commandAt == 0L) 0L else SystemClock.elapsedRealtime() - commandAt
                commandAt = 0
                Log.i(TAG, LocalCommand.line(effect.target, effect.value, ms))
                osVoice?.invoke(effect.target, effect.value)
            }
            // After this dispatch: Bob OS may ask for the mode straight back ([set] dispatches).
            is Effect.ModeByVoice -> main.post { modeByVoice?.invoke(effect.mode.wire) ?: set(wireMode = effect.mode.wire) }
            Effect.RequestCamera -> {
                val ask = askCamera
                when {
                    app.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> post(BoxEvent.CameraPermission(true))
                    ask != null -> ask()
                    else -> post(BoxEvent.CameraPermission(false))
                }
            }
            // The privacy dot says the camera is on from the moment it is asked to open (never later than the camera
            // itself) until it is released: after the shot, or when the selfie ends or the camera never opened.
            Effect.StartSelfieCamera -> {
                _live.update { it.sensed(Sensing.CAMERA_OPENING) }
                selfieCamera.open { id ->
                    if (id != null) Log.i(TAG, "selfie countdown camera=$id")
                    else {
                        _live.update { it.sensed(Sensing.CAMERA_FAILED) }
                        dispatch(BoxEvent.SelfieCaptured(ok = false))
                    }
                }
            }
            Effect.CapturePhoto -> selfieCamera.capture { p ->
                photo = p
                // E-10-c2: the shot is kept on disk at once, so a crash, a kill or an update before its send never loses
                // it. A driven run with the link off saves nothing (its sample shots stay in memory, as its settings do).
                if (!linkOff) p?.let { held.keep(it.jpeg, System.currentTimeMillis()) }
                // The shot releases the camera.
                _live.update { it.sensed(Sensing.CAMERA_SHOT).copy(selfiePhoto = p?.bitmap ?: it.selfiePhoto) }
                if (p != null) Log.i(TAG, "selfie captured bytes=${p.jpeg.size} w=${p.bitmap.width} h=${p.bitmap.height}")
                dispatch(BoxEvent.SelfieCaptured(ok = p != null))
            }
            is Effect.UploadPhoto -> if (effect.fresh) sendHeld(effect.selfieId) else upload(effect.selfieId)
            is Effect.EndSelfie -> {
                effect.reason?.let { Log.i(TAG, "selfie dropped reason=$it") }
                selfieCamera.release()
                photo = null
                _live.update { it.sensed(Sensing.CAMERA_RELEASED).copy(selfiePhoto = null) }
            }
            is Effect.OpenFollowUp -> {
                followUp = FollowUpListener(effect.listenAtMs, effect.untilMs)
                Log.i(TAG, "followup open ms=${effect.untilMs - effect.listenAtMs}")
            }
            is Effect.CloseFollowUp -> {
                followUp = null
                Log.i(TAG, "followup closed reason=${effect.reason}")
            }
            is Effect.StartRing -> {
                ringTone.start(effect.alarm)
                Log.i(TAG, "ring started alarm=${effect.alarm}")
            }
            is Effect.StopRing -> {
                ringTone.stop()
                Log.i(TAG, "ring stopped reason=${effect.reason} ms=${effect.rangMs}")
            }
            is Effect.FetchPicture -> fetchPicture(effect.id)
            // Row 42.1 B1: one line, the subject's length only (never the words), with the phase that found it, and the
            // picture surface's loading state has already been put up by the machine (B3).
            is Effect.PictureAsk -> {
                link.send(Messages.pictureAsk(effect.turnRef, effect.query))
                Log.i(TAG, "picture_ask_sent chars=${effect.query.length} phase=${effect.phase}")
                // Row 42.1 B3: the ticker's 500 ms cadence would let the loading state linger past its 4 s; this one
                // scheduled tick ends it on time (a stale one finds no wait, or a newer one not yet due).
                main.postDelayed({ dispatch(BoxEvent.Tick) }, BoxMachine.PICTURE_WAIT_MS)
            }
            is Effect.PictureAskSkipped -> Log.i(TAG, "picture_ask_skipped reason=${effect.reason}")
            // Bob OS shows it as a banner (E-11.1-c), after this dispatch as the other OS hand-offs; the kind only, never the title.
            is Effect.Alert -> {
                Log.i(TAG, "alert kind=${effect.kind}")
                main.post { alerts?.invoke(effect) }
            }
            // Numbers and states only: never the caption, the source or the id.
            is Effect.PictureShown -> Log.i(TAG, "picture_shown ms=${effect.ms}")
            is Effect.EndPicture -> {
                if (effect.failed) Log.i(TAG, "picture_failed")
                _live.update { it.copy(picture = null) }
            }
        }
    }

    /**
     * Blocking (Draw's own coroutine, off the main thread): Draw's page into Photos the Camera's way, the selfie mint for
     * this box's private chat and then the selfie upload, so the Gallery lists it like a photo. True on a 201; false with
     * the link off, no token, no chat or no answer. Never throws.
     */
    fun saveDrawing(jpeg: ByteArray): Boolean {
        val token = prefs.getString(KEY_TOKEN, null).takeUnless { linkOff } ?: return false
        val startedAt = SystemClock.elapsedRealtime()
        val id = SelfieUpload.mint(link.client, SelfieUpload.mintUrl(BuildConfig.SERVER_URL), token)
        val status = if (id == null) 0 else SelfieUpload.post(link.client, SelfieUpload.url(BuildConfig.SERVER_URL, id), token, jpeg)
        Log.i(TAG, "drawing save minted=${id != null} status=$status bytes=${jpeg.size} ms=${SystemClock.elapsedRealtime() - startedAt}")
        return status == 201
    }

    /**
     * Off the main thread, through [pictures] (the Gallery's repo and cache). The bitmap goes on screen only while the
     * machine still shows [id]; its first frame (the next vsync) is [BoxEvent.PictureShown], a miss [BoxEvent.PictureFailed].
     */
    private fun fetchPicture(id: String) {
        val source = pictures ?: return dispatch(BoxEvent.PictureFailed(id))
        thread(name = "bob-picture") {
            val bitmap = runCatching { source(id) }.getOrNull()
            main.post {
                when {
                    _model.value.picture?.id != id -> Unit
                    bitmap == null -> dispatch(BoxEvent.PictureFailed(id))
                    else -> {
                        _live.update { it.copy(picture = PictureImage(id, bitmap)) }
                        Choreographer.getInstance().postFrameCallback { dispatch(BoxEvent.PictureShown(id)) }
                    }
                }
            }
        }
    }

    /**
     * Off the main thread; the status goes back to the machine. The server id it was taken with is still good for a
     * keep or a retry (its 120 s window), so this is the plain post; a held photo outlives that id and goes through
     * [sendHeld] instead (E-10-c2). A 201 clears the kept copy — only if it is still this photo.
     */
    private fun upload(selfieId: String) {
        val jpeg = photo?.jpeg ?: return noUpload(selfieId)
        // With the link off (debug) nothing goes to the server.
        val token = prefs.getString(KEY_TOKEN, null).takeUnless { linkOff } ?: return noUpload(selfieId)
        thread(name = "bob-selfie-upload") {
            val startedAt = SystemClock.elapsedRealtime()
            val status = SelfieUpload.post(link.client, SelfieUpload.url(BuildConfig.SERVER_URL, selfieId), token, jpeg)
            if (status == 201) held.clearIf(jpeg)
            Log.i(TAG, "selfie upload status=$status bytes=${jpeg.size} ms=${SystemClock.elapsedRealtime() - startedAt}")
            post(BoxEvent.SelfieUploaded(selfieId, status))
        }
    }

    /** No photo or no token: the machine hears the same "nothing went up" a dead connection gives, at once. */
    private fun noUpload(selfieId: String) {
        Log.i(TAG, "selfie upload status=0 ms=0")
        post(BoxEvent.SelfieUploaded(selfieId, 0))
    }

    /**
     * E-10-c2: the photo the box kept, off to the server under a fresh id ([HeldSelfie.send]: the id it was taken with
     * expired long ago), on a bare thread. The machine's own held preview (a welcome mid-session) asks through
     * [Effect.UploadPhoto] `fresh` with its token, so its print hears the status as [tell]; a photo kept across a restart
     * has no print, so [tell] is null. One send at a time: a welcome racing the machine's own held send never posts it
     * twice. Privacy holds before sending as before taking: with the camera off, a guest here or no token, nothing goes
     * (a photo with a print still hears the "nothing went up" the dead link gives).
     */
    private fun sendHeld(tell: String?) {
        if (!held.has()) {
            tell?.let(::noUpload)
            return
        }
        val token = prefs.getString(KEY_TOKEN, null).takeUnless { linkOff }
        if (token == null || !HeldSelfie.maySend(_model.value.cameraOff, _model.value.guest, hasToken = true)) {
            tell?.let(::noUpload)
            return
        }
        if (!sending.compareAndSet(false, true)) return
        thread(name = "bob-selfie-upload") {
            try {
                val status = held.send(
                    mint = { SelfieUpload.mint(link.client, SelfieUpload.mintUrl(BuildConfig.SERVER_URL), token) },
                    post = { id, bytes -> SelfieUpload.post(link.client, SelfieUpload.url(BuildConfig.SERVER_URL, id), token, bytes) },
                )
                tell?.let { post(BoxEvent.SelfieUploaded(it, status)) }
            } finally {
                sending.set(false)
            }
        }
    }

    /** Saved settings (the wake word on, no DND at first); the speaker stream then corrects volume and mute. */
    private fun storedSettings(): DeviceSettings = DeviceSettings(
        volume = prefs.getInt(KEY_VOLUME, DeviceSettings().volume).coerceIn(0, 10),
        muted = prefs.getBoolean(KEY_MUTED, false),
        // An earlier build could store announce_only; the Portal cannot honour it yet.
        mode = DeviceMode.of(prefs.getString(KEY_MODE, null))?.let(DeviceSettings::honouredMode) ?: DeviceMode.WAKE,
        dnd = prefs.getBoolean(KEY_DND, false),
    )

    /** The speaker stream (Bob's voice plays as USAGE_ASSISTANT, which follows music): (index, muted). */
    private fun stream(): Pair<Int, Boolean> =
        audio.getStreamVolume(AudioManager.STREAM_MUSIC) to audio.isStreamMute(AudioManager.STREAM_MUSIC)

    /** A change of the stream that Bob did not make (the volume keys) becomes the setting, stored and reported. */
    private fun readSpeaker() {
        val reading = stream()
        if (reading == lastStream) return
        lastStream = reading
        val before = _model.value.settings
        dispatch(BoxEvent.SpeakerChanged(reading.first, reading.second, audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)))
        val after = _model.value.settings
        if (after != before) Log.i(TAG, "speaker set on the box volume=${after.volume} muted=${after.muted}")
    }

    /**
     * A web change: the 0..10 volume on the stream, then mute. A non-zero setStreamVolume unmutes, and one of 0
     * mutes, so volume 0 is never unmuted (that would lift it off 0).
     */
    private fun applyAudio(volume: Int, muted: Boolean) {
        val music = AudioManager.STREAM_MUSIC
        try {
            val index = DeviceSettings.streamIndex(volume, audio.getStreamMaxVolume(music))
            audio.setStreamVolume(music, index, 0)
            if (muted) audio.adjustStreamVolume(music, AudioManager.ADJUST_MUTE, 0)
            else if (index > 0) audio.adjustStreamVolume(music, AudioManager.ADJUST_UNMUTE, 0)
            Log.i(TAG, "audio volume=$volume muted=$muted")
        } catch (e: SecurityException) {
            Log.w(TAG, "audio not applied error=${e.javaClass.simpleName}")
        }
        lastStream = stream()
    }

    /** device_state: the settings, Bob OS's keys when the server takes them, and the battery. */
    private fun report(m: BoxModel) {
        val s = m.settings
        val os = m.osReport
        val live = _live.value
        val mode = DeviceSettings.reportedMode(s.mode, hasWakeWord = wake != null)
        val charging = live.charging.takeIf { live.batteryPct != null }
        val sent = link.send(Messages.deviceState(s.volume, s.muted, mode, s.dnd, live.batteryPct, charging, BuildConfig.VERSION_NAME, os))
        if (sent) reportedBattery = live.batteryPct to charging
        val osLine = os?.let { " mic_off=${it.micOff} silent=${it.silent} dnd_timed=${it.dndUntilMs != null} guest=${it.guest} camera_off=${it.cameraOff}" }.orEmpty()
        Log.i(TAG, "device_state volume=${s.volume} muted=${s.muted} mode=${mode.wire} dnd=${s.dnd}$osLine sent=$sent")
    }

    /** The audio thread's: [BoxVisuals.micLevel]. */
    private fun setMic(level: Float) = _visuals.update { it.copy(micLevel = level) }

    /** The speaker's level thread's: [BoxVisuals.speakLevel]. */
    private fun setSpeak(level: Float) = _visuals.update { it.copy(speakLevel = level) }

    /** The last [ms] of audio, oldest first. */
    private fun recent(ms: Int): ShortArray = synchronized(preroll) {
        val want = minOf(preroll.size, Olx2.SAMPLE_RATE_HZ / 1000 * ms)
        val n = minOf(prerollFilled, want)
        val out = ShortArray(want)
        val start = (prerollPos - n + preroll.size) % preroll.size
        for (i in 0 until n) out[out.size - n + i] = preroll[(start + i) % preroll.size]
        out
    }

    private fun readBattery() {
        val status = app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return
        val level = status.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = status.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        val plugged = status.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
        val pct = if (level >= 0 && scale > 0) level * 100 / scale else null
        val live = _live.value
        if (live.batteryPct == pct && live.charging == plugged) return
        _live.update { it.copy(batteryPct = pct, charging = plugged) }
        // The web's battery stays fresh without a report per percent.
        val (lastPct, lastCharging) = reportedBattery ?: return
        val charging = plugged.takeIf { pct != null }
        val moved = if (lastPct == null || pct == null) lastPct != pct else abs(lastPct - pct) >= 5
        if (moved || lastCharging != charging) dispatch(BoxEvent.BatteryMoved)
    }

    private fun name(s: Screen): String = s::class.simpleName ?: "?"

    companion object {
        private const val TAG = "BobBox"
        /** The Camera's shutter got no selfie id (offline, or no chat of the owner's yet). */
        const val CAMERA_UNREACHED = "Hmm, I can't save photos right now. Try again soon?"
        const val TIMER_UNREACHED = "Hmm, I couldn't stop that timer. Try again?"
        /** The ambient feed's tasks are read again this often while the box runs (and at every socket open). */
        const val TASKS_REFRESH_MS = 10 * 60_000L
        /** Row 27.1: the control service's install window hears the box's use at least this often (its own process may restart). */
        private const val INSTALL_USE_HEARTBEAT_MS = 5 * 60_000L
        /** Also read, never written, by the control service's process (control/TokenFile.kt). */
        const val KEY_TOKEN = "device_token"
        private const val KEY_CLAIM = "pair_claim"
        private const val KEY_PAIRING = "pairing_id"
        private const val KEY_PAIRING_CODE = "pairing_code"
        private const val KEY_PAIRING_URI = "pairing_uri"
        private const val KEY_PAIRING_EXPIRES = "pairing_expires_at"
        private const val KEY_VOLUME = "volume"
        private const val KEY_MUTED = "muted"
        private const val KEY_MODE = "mode"
        private const val KEY_DND = "dnd"
        private const val KEY_NIGHT_CALM = "night_calm"
        const val PREFS = "bob-box"
        const val KEY_MIC_SOURCE = "mic_source"
        const val KEY_WAKE_CUTOFF = "wake_cutoff"
        /** The listening halo: quick to follow a voice, slower to let go (data/bob-ds/critique-ux.md, listening). */
        private const val MIC_ATTACK_MS = 50f
        private const val MIC_RELEASE_MS = 200f
        /**
         * Row 3.3: a chunk at least this loud (Loudness 0..1) is someone talking, and the walk-up's voice signal is
         * reported at most once every [SPEECH_SAMPLE_MS] (about five a second).
         */
        private const val SPEECH_LEVEL = 0.2f
        private const val SPEECH_SAMPLE_MS = 200L
        /**
         * D-7.4-f: how long the box's own window stays open offline, at most. Its endpointer closes it sooner (8 s with
         * nothing said, 900 ms after the last word); a person who said nothing at all gets no command from it.
         */
        private const val LOCAL_WINDOW_MS = 10_000L
    }
}
