package `fun`.openbob.box.ui.os

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Icons

/**
 * The Lucide icons (ISC) the shell needs, built as Theme.kt's [Icons]: 24 x 24, stroke 2, round caps and joins, one ink
 * that a tint paints. Paths are lucide-static 1.83.0's, with each circle written as two arcs and each rect as lines and
 * quarter arcs (the same shapes). The glyphs v2 already has (mic, moon, timer, volume, battery-low, check, x, cloud-off)
 * are its own, named here too so the shell has one place to look.
 */
internal object OsIcons {
    internal fun icon(name: String, vararg paths: String): ImageVector {
        val b = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
        for (d in paths) b.addPath(addPathNodes(d), stroke = SolidColor(Color.White), strokeLineWidth = 2f,
            strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        return b.build()
    }

    /** house: the dock's Home. */
    val home = icon("house", "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8",
        "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z")
    /** An app's Back. */
    val chevronLeft = icon("chevron-left", "m15 18-6-6 6-6")
    /** All apps. */
    val layoutGrid = icon("layout-grid", "M4 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z",
        "M15 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z",
        "M15 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z",
        "M4 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z")
    /** The dock's Recents. */
    val history = icon("history", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2")
    /** Brightness, up and down. */
    val sun = icon("sun", "M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0", "M12 2v2", "M12 20v2", "m4.93 4.93 1.41 1.41", "m17.66 17.66 1.41 1.41",
        "M2 12h2", "M20 12h2", "m6.34 17.66-1.41 1.41", "m19.07 4.93-1.41 1.41")
    val sunDim = icon("sun-dim", "M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0", "M12 4h.01", "M20 12h.01", "M12 20h.01", "M4 12h.01",
        "M17.657 6.343h.01", "M17.657 17.657h.01", "M6.343 17.657h.01", "M6.343 6.343h.01")
    val camera = icon("camera",
        "M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z",
        "M15 13a3 3 0 1 1-6 0a3 3 0 1 1 6 0")
    val cameraOff = icon("camera-off", "M14.564 14.558a3 3 0 1 1-4.122-4.121", "m2 2 20 20",
        "M20 20H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 .819-.175",
        "M9.695 4.024A2 2 0 0 1 10.004 4h3.993a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v7.344")
    val micOff = icon("mic-off", "M12 19v3", "M15 9.34V5a3 3 0 0 0-5.68-1.33", "M16.95 16.95A7 7 0 0 1 5 12v-2",
        "M18.89 13.23A7 7 0 0 0 19 12v-2", "m2 2 20 20", "M9 9v3a3 3 0 0 0 5.12 2.12")
    val wifi = icon("wifi", "M12 20h.01", "M2 8.82a15 15 0 0 1 20 0", "M5 12.859a10 10 0 0 1 14 0", "M8.5 16.429a5 5 0 0 1 7 0")
    val wifiOff = icon("wifi-off", "M12 20h.01", "M8.5 16.429a5 5 0 0 1 7 0", "M5 12.859a10 10 0 0 1 5.17-2.69",
        "M19 12.859a10 10 0 0 0-2.007-1.523", "M2 8.82a15 15 0 0 1 4.177-2.643", "M22 8.82a15 15 0 0 0-11.288-3.764", "m2 2 20 20")
    /** Privacy (the kill switch). */
    val shieldCheck = icon("shield-check",
        "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
        "m9 12 2 2 4-4")
    /** Tasks. */
    val listChecks = icon("list-checks", "M13 5h8", "M13 12h8", "M13 19h8", "m3 17 2 2 4-4", "m3 7 2 2 4-4")
    val calendar = icon("calendar", "M8 2v3", "M16 2v3", "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-14a2 2 0 0 1 2-2Z",
        "M3 9h18")
    /** Photos. */
    val image = icon("image", "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-14a2 2 0 0 1 2-2Z",
        "M11 9a2 2 0 1 1-4 0a2 2 0 1 1 4 0", "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21")
    val music = icon("music", "M21 16V3a1 1 0 0 0-1.28-.96l-10 2.917a1 1 0 0 0-.72.96V19", "M21 16a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
        "M9 19a3 3 0 1 1-6 0a3 3 0 1 1 6 0")
    /** Smart home. */
    val lightbulb = icon("lightbulb", "M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5",
        "M9 18h6", "M10 22h4")
    val baby = icon("baby", "M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5", "M15 12h.01",
        "M19.38 6.813A9 9 0 0 1 20.8 10.2a2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1",
        "M9 12h.01")
    /** Video calls. */
    val video = icon("video", "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5",
        "M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z")
    /** The selfie. */
    val sparkles = icon("sparkles",
        "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z",
        "M20 2v4", "M22 4h-4", "M6 20a2 2 0 1 1-4 0a2 2 0 1 1 4 0")
    /** A guest. */
    val userRound = icon("user-round", "M17 8a5 5 0 1 1-10 0a5 5 0 1 1 10 0", "M20 21a8 8 0 0 0-16 0")
    /** An info alert. */
    val bell = icon("bell", "M10.268 21a2 2 0 0 0 3.464 0",
        "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326")
    /** An urgent alert. */
    val triangleAlert = icon("triangle-alert", "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3", "M12 9v4",
        "M12 17h.01")
    /** Talk to Bob (the dock's round button inside an app). */
    val messageCircle = icon("message-circle",
        "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719")
    /** Settings. */
    val slidersHorizontal = icon("sliders-horizontal", "M10 5H3", "M12 19H3", "M14 3v4", "M16 17v4", "M21 12h-9", "M21 19h-5", "M21 5h-7",
        "M8 10v4", "M8 12H3")
    /** Remote control. */
    val monitorSmartphone = icon("monitor-smartphone", "M10 14v4", "M18 5a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h7", "M7 18h4",
        "M17 9h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z")
    /** A noisy room. */
    val ear = icon("ear", "M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0", "M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4")
    val batteryCharging = icon("battery-charging", "m11 7-3 5h4l-3 5", "M14.856 6H16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.935", "M22 14v-4",
        "M5.14 18H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2.936")

    /** Unlocked for grown-ups (the strip's padlock; a tap locks). */
    val lockOpen = icon("lock-open", "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z", "M7 11V7a5 5 0 0 1 9.9-1")
    /** The number pad's backspace. */
    val delete = icon("delete",
        "M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z",
        "m12 9 6 6", "m18 9-6 6")

    /** The Gallery: remove a photo; the slideshow's play and pause. */
    val trash = icon("trash-2", "M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2")
    val play = icon("play", "M6 3 20 12 6 21 6 3Z")
    val pause = icon("pause", "M6 4h4v16H6z", "M14 4h4v16h-4z")
    /** gamepad-2: the Games app. */
    val gamepad = icon("gamepad-2", "M6 11h4", "M8 9v4", "M15 12h.01", "M18 10h.01",
        "M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z")
    /** paw-print: Animal Riddles. */
    val pawPrint = icon("paw-print", "M13 4a2 2 0 1 1-4 0a2 2 0 1 1 4 0", "M20 8a2 2 0 1 1-4 0a2 2 0 1 1 4 0",
        "M22 16a2 2 0 1 1-4 0a2 2 0 1 1 4 0", "M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z")
    /** hand: Simon Says. */
    val hand = icon("hand", "M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2", "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2",
        "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8",
        "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15")
    /** images (a photo stack): the Slideshow preset. */
    val images = icon("images", "m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16", "M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2",
        "M14 7a1 1 0 1 1-2 0a1 1 0 1 1 2 0", "M10 2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2Z")
    /** brush: the Pictionary preset. */
    val brush = icon("brush", "m11 10 3 3", "M6.5 21A3.5 3.5 0 1 0 3 17.5a2.62 2.62 0 0 1-.708 1.792A1 1 0 0 0 3 21z",
        "M9.969 17.031 21.378 5.624a1 1 0 0 0-3.002-3.002L6.967 14.031")
    /** alarm-clock: the Timers app's alarms. */
    val alarmClock = icon("alarm-clock", "M20 13a8 8 0 1 1-16 0a8 8 0 1 1 16 0", "M12 9v4l2 2", "M5 3 2 6", "m22 6-3-3",
        "M6.38 18.7 4 21", "M17.64 18.67 20 21")

    /** v2's own glyphs (Theme.kt), not copies. */
    val x = Icons.close
    val mic = Icons.mic
    val moon = Icons.moon
    val timer = Icons.timer
    val volume = Icons.volume
    val batteryLow = Icons.batteryLow
    val check = Icons.check
    val cloudOff = Icons.cloudOff
}
