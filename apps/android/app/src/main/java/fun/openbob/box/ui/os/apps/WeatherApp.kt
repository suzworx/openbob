package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.OsApps
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.WantsStage
import `fun`.openbob.box.ui.os.components.OsButton
import kotlinx.coroutines.launch

/**
 * Weather (row 39.6): today big (a picture a child reads, the temperature now, and an umbrella on a rainy day), the next
 * three days small beside it. With no forecast yet and none to be had, a kind Bob and "Try again"; never a crash.
 */
@Composable
internal fun WeatherApp() {
    val repo = LocalBobApps.current.weather
    if (repo == null) {
        WeatherOffline(null)
        return
    }
    LaunchedEffect(repo) { repo.refresh() }
    val state by repo.state.collectAsState()
    val scope = rememberCoroutineScope()
    val forecast = state.forecast
    when {
        forecast != null -> WeatherToday(forecast)
        state.loading -> WeatherLoading()
        else -> WeatherOffline { scope.launch { repo.refresh() } }
    }
}

/** Today big on the left, the next days in a column of glass cards on the right. */
@Composable
internal fun WeatherToday(f: Forecast) {
    val today = f.days.first()
    Row(Modifier.padding(start = OsLayout.MARGIN.dp).width(CONTENT_W.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OsSpace.s48)) {
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
                WeatherPictureView(f.now, OsApps.weatherToday)
                Column(verticalArrangement = Arrangement.spacedBy(OsSpace.s8)) {
                    Text("${f.nowC}°", style = OsApps.weatherNow, maxLines = 1, modifier = Modifier.lineBox(OsApps.weatherNow.lineHeight))
                    Text(f.now.word, style = OsType.title, maxLines = 1, modifier = Modifier.lineBox(OsType.title.lineHeight))
                    Text("${today.highC}° / ${today.lowC}°", style = OsType.numericS, maxLines = 1)
                }
            }
            if (today.umbrella) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
                Umbrella(OsApps.weatherSmall)
                Text(UMBRELLA, style = OsType.body, maxLines = 1, modifier = Modifier.lineBox(OsType.body.lineHeight))
            }
        }
        Column(Modifier.width(IntrinsicSize.Max), verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
            f.days.drop(1).forEach { DayCard(it) }
        }
    }
}

/** One of the next days: its name, its picture, high and low. */
@Composable
private fun DayCard(d: WeatherDay) {
    Row(Modifier.fillMaxWidth().clip(OsShape.large).background(OsApps.weatherCard).padding(horizontal = OsSpace.s24, vertical = OsSpace.s8),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
        Text(Weather.dayName(d.date), style = OsType.title, maxLines = 1, modifier = Modifier.width(OsApps.weatherDayName))
        WeatherPictureView(d.picture, OsApps.weatherSmall)
        Text("${d.highC}° / ${d.lowC}°", style = OsType.numericS, maxLines = 1)
    }
}

/** The first forecast on its way: Bob looking up at the sky, from the first frame (never a blank screen). */
@Composable
internal fun WeatherLoading() {
    WeatherBob(LOADING, look = LOADING_LOOK, onRetry = null)
}

/** No forecast to show: Bob, sorry and kind, and (when there is a way) "Try again". */
@Composable
private fun WeatherOffline(onRetry: (() -> Unit)?) {
    WeatherBob(OFFLINE, look = OFFLINE_LOOK, onRetry = onRetry)
}

/** Bob in the middle with one line under him (and "Try again" when there is one); [look] moves his eyes up or down. */
@Composable
private fun WeatherBob(line: String, look: Float, onRetry: (() -> Unit)?) {
    WantsStage(WEATHER)
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OsSpace.s24, Alignment.CenterVertically)) {
        AppBob(OsApps.weatherBob, moving = false) { eyeY += look }
        Text(line, style = OsType.title, maxLines = 1, modifier = Modifier.lineBox(OsType.title.lineHeight))
        if (onRetry != null) OsButton(RETRY, onRetry, big = true)
    }
}

/** A weather picture, drawn with big simple shapes in Bob's colours; its word is what a screen reader says. */
@Composable
internal fun WeatherPictureView(p: WeatherPicture, size: Dp) {
    Canvas(Modifier.size(size).semantics { contentDescription = p.word }) {
        when (p) {
            WeatherPicture.SUN -> sun(Offset(this.size.width / 2, this.size.height / 2), this.size.minDimension * 0.28f)
            WeatherPicture.PARTLY -> {
                sun(Offset(this.size.width * 0.62f, this.size.height * 0.36f), this.size.minDimension * 0.2f)
                cloud()
            }
            WeatherPicture.CLOUD -> cloud()
            WeatherPicture.FOG -> repeat(3) { i ->
                val w = this.size.width
                drawRoundRect(OsApps.weatherCloud, Offset(w * (0.12f + 0.06f * (i % 2)), this.size.height * (0.3f + 0.17f * i)),
                    Size(w * 0.7f, this.size.height * 0.1f), CornerRadius(this.size.height * 0.05f))
            }
            WeatherPicture.RAIN -> { cloud(); drops() }
            WeatherPicture.SNOW -> { cloud(); flakes() }
            WeatherPicture.STORM -> { cloud(); bolt() }
        }
    }
}

/** The umbrella: a coral canopy and its hooked handle. */
@Composable
private fun Umbrella(size: Dp) {
    Canvas(Modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = w * 0.07f
        drawLine(OsApps.weatherHandle, Offset(w / 2, h * 0.45f), Offset(w / 2, h * 0.8f), stroke, StrokeCap.Round)
        drawArc(OsApps.weatherHandle, 0f, 180f, false, Offset(w * 0.36f, h * 0.72f), Size(w * 0.14f, h * 0.16f),
            style = Stroke(stroke, cap = StrokeCap.Round))
        drawArc(OsApps.weatherUmbrella, 180f, 180f, true, Offset(w * 0.08f, h * 0.12f), Size(w * 0.84f, h * 0.66f))
    }
}

private fun DrawScope.sun(c: Offset, r: Float) {
    repeat(8) { i ->
        val a = Math.toRadians(i * 45.0)
        val dx = kotlin.math.cos(a).toFloat()
        val dy = kotlin.math.sin(a).toFloat()
        drawLine(OsApps.weatherSun, Offset(c.x + dx * r * 1.3f, c.y + dy * r * 1.3f), Offset(c.x + dx * r * 1.65f, c.y + dy * r * 1.65f),
            r * 0.22f, StrokeCap.Round)
    }
    drawCircle(OsApps.weatherSun, r, c)
}

/** A fat round cloud in the middle of the picture. */
private fun DrawScope.cloud() {
    val w = size.width
    val h = size.height
    drawCircle(OsApps.weatherCloud, w * 0.17f, Offset(w * 0.32f, h * 0.55f))
    drawCircle(OsApps.weatherCloud, w * 0.22f, Offset(w * 0.52f, h * 0.45f))
    drawCircle(OsApps.weatherCloud, w * 0.15f, Offset(w * 0.72f, h * 0.56f))
    drawRoundRect(OsApps.weatherCloud, Offset(w * 0.15f, h * 0.52f), Size(w * 0.72f, h * 0.2f), CornerRadius(h * 0.1f))
}

private fun DrawScope.drops() {
    val w = size.width
    val h = size.height
    listOf(0.32f, 0.52f, 0.72f).forEach { x ->
        drawLine(OsApps.weatherRain, Offset(w * x, h * 0.8f), Offset(w * (x - 0.05f), h * 0.94f), w * 0.06f, StrokeCap.Round)
    }
}

private fun DrawScope.flakes() {
    val w = size.width
    val h = size.height
    listOf(0.32f, 0.52f, 0.72f).forEachIndexed { i, x -> drawCircle(OsApps.weatherCloud, w * 0.045f, Offset(w * x, h * (0.84f + 0.06f * (i % 2)))) }
}

private fun DrawScope.bolt() {
    val w = size.width
    val h = size.height
    val path = Path().apply {
        moveTo(w * 0.56f, h * 0.62f)
        lineTo(w * 0.42f, h * 0.82f)
        lineTo(w * 0.52f, h * 0.82f)
        lineTo(w * 0.44f, h * 0.98f)
        lineTo(w * 0.64f, h * 0.76f)
        lineTo(w * 0.54f, h * 0.76f)
        close()
    }
    drawPath(path, OsApps.weatherSun)
}

/** How far Bob looks down while he cannot see the sky (a rig unit: his eyes' travel inside the visor). */
private const val OFFLINE_LOOK = 3f
private const val OFFLINE = "Bob can't see the sky right now"
/** How far Bob looks up while the forecast is on its way (the same rig unit, the other way). */
private const val LOADING_LOOK = -3f
private const val LOADING = "Looking at the sky…"
private const val RETRY = "Try again"
private const val UMBRELLA = "Take an umbrella"
