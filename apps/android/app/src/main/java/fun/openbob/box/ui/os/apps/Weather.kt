package `fun`.openbob.box.ui.os.apps

import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

/** The Weather app's catalog id (row 39.6). */
internal const val WEATHER = "app:info:weather"

/** What a child sees for a day's weather: one big simple picture. */
internal enum class WeatherPicture(val word: String) {
    SUN("Sunny"), PARTLY("Some clouds"), CLOUD("Cloudy"), FOG("Foggy"), RAIN("Rainy"), SNOW("Snowy"), STORM("Stormy")
}

/** One day: its date (ISO), picture, high and low (whole °C) and the chance of rain (0..100). */
internal data class WeatherDay(val date: String, val picture: WeatherPicture, val highC: Int, val lowC: Int, val rainPct: Int) {
    /** An umbrella day: rain or a storm, or a good chance of either. */
    val umbrella: Boolean get() = picture == WeatherPicture.RAIN || picture == WeatherPicture.STORM || rainPct >= Weather.UMBRELLA_PCT
}

/** Today's temperature and picture now, and today plus the next days. */
internal data class Forecast(val nowC: Int, val now: WeatherPicture, val days: List<WeatherDay>)

/**
 * The Weather app's rules, pure (D39: Open-Meteo, free and keyless): the request for a place, its answer parsed (anything
 * that is not one is null, never a crash), and a WMO weather code as a picture.
 */
internal object Weather {
    /** A day this likely to rain gets the umbrella. */
    const val UMBRELLA_PCT = 50
    /** Today and the next three. */
    const val DAYS = 4

    fun url(lat: Double, lon: Double): String =
        "https://api.open-meteo.com/v1/forecast?latitude=$lat&longitude=$lon&current=temperature_2m,weather_code" +
            "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=$DAYS"

    /**
     * Where the forecast is for until a grown-up sets a place: the city of the box's own time zone ([zoneId], from
     * TimeZone.getDefault()), London for any zone not in the table. No location permission, no paid lookup.
     */
    fun placeFor(zoneId: String): Pair<Double, Double> = PLACES[zoneId] ?: LONDON

    private val LONDON = 51.51 to -0.13
    private val PLACES: Map<String, Pair<Double, Double>> = mapOf(
        "America/Los_Angeles" to (34.05 to -118.24),
        "America/Denver" to (39.74 to -104.99),
        "America/Chicago" to (41.88 to -87.63),
        "America/New_York" to (40.71 to -74.01),
        "Europe/London" to LONDON,
        "Europe/Paris" to (48.86 to 2.35),
        "Europe/Berlin" to (52.52 to 13.40),
        "Asia/Kolkata" to (28.61 to 77.21),
        "Asia/Tokyo" to (35.68 to 139.69),
        "Australia/Sydney" to (-33.87 to 151.21),
    )

    /** A WMO code (Open-Meteo's weather_code) as the picture a child reads; an unknown code is a cloud. */
    fun picture(code: Int): WeatherPicture = when (code) {
        0 -> WeatherPicture.SUN
        1, 2 -> WeatherPicture.PARTLY
        45, 48 -> WeatherPicture.FOG
        in 51..67, in 80..82 -> WeatherPicture.RAIN
        in 71..77, 85, 86 -> WeatherPicture.SNOW
        in 95..99 -> WeatherPicture.STORM
        else -> WeatherPicture.CLOUD
    }

    /** Open-Meteo's answer, or null when it is not one (no days, or no current reading). */
    fun parse(json: String): Forecast? = runCatching {
        val root = Json.parseToJsonElement(json) as JsonObject
        val current = root["current"] as JsonObject
        val daily = root["daily"] as JsonObject
        fun col(name: String): JsonArray = daily[name] as JsonArray
        val dates = col("time")
        val codes = col("weather_code")
        val highs = col("temperature_2m_max")
        val lows = col("temperature_2m_min")
        val rain = daily["precipitation_probability_max"] as? JsonArray
        val days = dates.indices.mapNotNull { i ->
            val date = dates[i].jsonPrimitive.contentOrNull ?: return@mapNotNull null
            val code = codes.getOrNull(i)?.jsonPrimitive?.intOrNull ?: return@mapNotNull null
            val high = highs.getOrNull(i)?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null
            val low = lows.getOrNull(i)?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null
            val pct = rain?.getOrNull(i)?.jsonPrimitive?.intOrNull ?: 0
            WeatherDay(date, picture(code), high.roundToInt(), low.roundToInt(), pct)
        }.take(DAYS)
        val nowC = current["temperature_2m"]!!.jsonPrimitive.doubleOrNull!!.roundToInt()
        val now = picture(current["weather_code"]!!.jsonPrimitive.intOrNull!!)
        if (days.isEmpty()) null else Forecast(nowC, now, days)
    }.getOrNull()

    /** A day's short name ("Mon"), or the date as it came when it is not one. */
    fun dayName(date: String): String =
        runCatching { LocalDate.parse(date).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.getDefault()) }.getOrDefault(date)
}
