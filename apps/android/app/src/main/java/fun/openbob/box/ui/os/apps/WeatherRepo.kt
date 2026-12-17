package `fun`.openbob.box.ui.os.apps

import android.content.SharedPreferences
import android.util.Log
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

/** What the Weather app shows: the last forecast (null before the first), and whether a fresh one is on its way. */
internal interface WeatherSource {
    data class State(val forecast: Forecast? = null, val loading: Boolean = true)

    val state: StateFlow<State>
    suspend fun refresh()
}

/**
 * Where the Weather comes from (D39): Open-Meteo for the box's place, a lat/lon kept beside Bob's settings (the box has
 * no location of its own), else the city of its time zone ([Weather.placeFor]). The last answer is kept on disk, so an
 * offline box still shows it. The journal line has the outcome only, never the place.
 */
internal class WeatherRepo(private val prefs: SharedPreferences, private val client: OkHttpClient = CLIENT) : WeatherSource {
    private val _state = MutableStateFlow(WeatherSource.State(prefs.getString(KEY_LAST, null)?.let(Weather::parse)))
    override val state: StateFlow<WeatherSource.State> = _state

    override suspend fun refresh() {
        _state.value = _state.value.copy(loading = true)
        // One retry: a slow network gets a second chance, and the kind offline screen still comes within ~16 s.
        val body = withContext(Dispatchers.IO) { get() ?: get() }
        val forecast = body?.let(Weather::parse)
        Log.i(TAG, "weather read ok=${forecast != null}")
        if (forecast != null) prefs.edit().putString(KEY_LAST, body).apply()
        _state.value = WeatherSource.State(forecast ?: _state.value.forecast, loading = false)
    }

    private fun get(): String? = try {
        val (zoneLat, zoneLon) = Weather.placeFor(TimeZone.getDefault().id)
        val lat = if (prefs.contains(KEY_LAT)) prefs.getFloat(KEY_LAT, 0f).toDouble() else zoneLat
        val lon = if (prefs.contains(KEY_LON)) prefs.getFloat(KEY_LON, 0f).toDouble() else zoneLon
        client.newCall(Request.Builder().url(Weather.url(lat, lon)).build()).execute().use { r -> if (r.isSuccessful) r.body?.string() else null }
    } catch (e: Exception) {
        Log.w(TAG, "weather read failed error=${e.javaClass.simpleName}")
        null
    }

    companion object {
        private const val TAG = "BobBox"
        private const val KEY_LAST = "weather_last"
        const val KEY_LAT = "weather_lat"
        const val KEY_LON = "weather_lon"
        /** A whole read (connect, ask, answer) gives up after this long, so a slow network is not 30 s of waiting. */
        const val TIMEOUT_S = 8L
        internal val CLIENT: OkHttpClient = OkHttpClient.Builder().callTimeout(TIMEOUT_S, TimeUnit.SECONDS).build()
    }
}
