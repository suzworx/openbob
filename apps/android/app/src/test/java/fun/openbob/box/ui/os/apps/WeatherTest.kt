package `fun`.openbob.box.ui.os.apps

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Weather (row 39.6): Open-Meteo's answer parsed, a WMO code as a picture a child reads, and the umbrella rule. */
class WeatherTest {
    @Test fun aWeatherCodeIsAPictureAChildReads() {
        assertEquals(WeatherPicture.SUN, Weather.picture(0))
        assertEquals(WeatherPicture.PARTLY, Weather.picture(2))
        assertEquals(WeatherPicture.CLOUD, Weather.picture(3))
        assertEquals(WeatherPicture.FOG, Weather.picture(45))
        assertEquals(WeatherPicture.RAIN, Weather.picture(61))
        assertEquals(WeatherPicture.RAIN, Weather.picture(81))
        assertEquals(WeatherPicture.SNOW, Weather.picture(73))
        assertEquals(WeatherPicture.STORM, Weather.picture(95))
        assertEquals(WeatherPicture.CLOUD, Weather.picture(42))
    }

    @Test fun openMeteosAnswerIsTodayAndTheNextThreeDays() {
        val f = Weather.parse(SAMPLE)!!
        assertEquals(13, f.nowC)
        assertEquals(WeatherPicture.PARTLY, f.now)
        assertEquals(4, f.days.size)
        assertEquals(WeatherDay("2026-11-30", WeatherPicture.PARTLY, 14, 6, 10), f.days[0])
        assertEquals(WeatherPicture.RAIN, f.days[1].picture)
        assertEquals(-2, f.days[3].lowC)
    }

    @Test fun anythingThatIsNotAnAnswerIsNoneNeverACrash() {
        assertNull(Weather.parse(""))
        assertNull(Weather.parse("not json"))
        assertNull(Weather.parse("""{"error":true,"reason":"bad"}"""))
        assertNull(Weather.parse("""{"current":{"temperature_2m":1,"weather_code":0},"daily":{"time":[],"weather_code":[],"temperature_2m_max":[],"temperature_2m_min":[]}}"""))
    }

    @Test fun aRainyOrLikelyRainyDayGetsTheUmbrella() {
        assertTrue(WeatherDay("d", WeatherPicture.RAIN, 10, 5, 0).umbrella)
        assertTrue(WeatherDay("d", WeatherPicture.CLOUD, 10, 5, Weather.UMBRELLA_PCT).umbrella)
        assertFalse(WeatherDay("d", WeatherPicture.SUN, 10, 5, 20).umbrella)
    }

    /** A slow network gives up in 8 s (then one retry), so the kind offline screen comes quickly, never 30 s of blank. */
    @Test fun aReadGivesUpWithinEightSeconds() {
        assertEquals(8_000, WeatherRepo.CLIENT.callTimeoutMillis)
    }

    @Test fun theRequestAsksForFourDaysWithNoKey() {
        val url = Weather.url(51.5, -0.13)
        assertTrue(url.startsWith("https://api.open-meteo.com/v1/forecast?latitude=51.5&longitude=-0.13"))
        assertTrue(url.contains("forecast_days=4"))
        assertFalse(url.contains("key"))
    }

    /** Until a place is set, the box's time zone names its city; an unknown zone is London. */
    @Test fun anUnsetPlaceIsTheCityOfTheBoxsTimeZone() {
        assertEquals(34.05 to -118.24, Weather.placeFor("America/Los_Angeles"))
        assertEquals(40.71 to -74.01, Weather.placeFor("America/New_York"))
        assertEquals(28.61 to 77.21, Weather.placeFor("Asia/Kolkata"))
        assertEquals(-33.87 to 151.21, Weather.placeFor("Australia/Sydney"))
        assertEquals(51.51 to -0.13, Weather.placeFor("Europe/London"))
        assertEquals(51.51 to -0.13, Weather.placeFor("Africa/Nairobi"))
        assertEquals(51.51 to -0.13, Weather.placeFor(""))
    }

    @Test fun aDayHasItsShortName() {
        assertEquals("Mon", Weather.dayName("2026-11-30").take(3))
        assertEquals("soon", Weather.dayName("soon"))
    }

    companion object {
        val SAMPLE = """{"latitude":51.5,"current":{"time":"2026-11-30T10:00","temperature_2m":12.6,"weather_code":2},
            "daily":{"time":["2026-11-30","2026-12-01","2026-12-02","2026-12-03"],"weather_code":[1,63,0,71],
            "temperature_2m_max":[14.2,11.0,9.4,3.1],"temperature_2m_min":[5.8,4.0,1.2,-2.4],
            "precipitation_probability_max":[10,90,0,40]}}"""
    }
}
