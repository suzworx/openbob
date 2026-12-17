package `fun`.openbob.box.os

import java.time.ZoneId

/** A city the Clock app offers, and its time zone. */
data class City(val name: String, val zone: String)

/**
 * The Clock app's world clocks (row 39.7): at most [MAX] of [CITIES], kept on the box in [OsSettings.worldClocks]. Changing
 * them is a setting, so it goes through the gated catalog target [TARGET] (the grown-up sum, decision D28), whose value is
 * the whole new list ([encode]).
 */
object WorldClocks {
    const val TARGET = "setting:time:world-clocks"
    const val MAX = 3

    /** Where family abroad most often lives; short names that fit a card. */
    val CITIES: List<City> = listOf(
        City("London", "Europe/London"),
        City("Paris", "Europe/Paris"),
        City("New York", "America/New_York"),
        City("Los Angeles", "America/Los_Angeles"),
        City("Toronto", "America/Toronto"),
        City("Mexico City", "America/Mexico_City"),
        City("São Paulo", "America/Sao_Paulo"),
        City("Lagos", "Africa/Lagos"),
        City("Dubai", "Asia/Dubai"),
        City("Delhi", "Asia/Kolkata"),
        City("Manila", "Asia/Manila"),
        City("Singapore", "Asia/Singapore"),
        City("Tokyo", "Asia/Tokyo"),
        City("Sydney", "Australia/Sydney"),
    )
    private val known = CITIES.map { it.zone }.toSet()

    fun name(zone: String): String = CITIES.firstOrNull { it.zone == zone }?.name ?: zone.substringAfterLast('/').replace('_', ' ')

    fun add(list: List<String>, zone: String): List<String> =
        if (zone !in known || zone in list || list.size >= MAX) list else list + zone

    fun remove(list: List<String>, zone: String): List<String> = list - zone

    fun encode(list: List<String>): String = list.joinToString(",")

    /** The list in [raw]: known zones only, each once, [MAX] at most; anything else is skipped. */
    fun parse(raw: String?): List<String> =
        raw.orEmpty().split(',').map { it.trim() }.filter { it in known && runCatching { ZoneId.of(it) }.isSuccess }.distinct().take(MAX)
}
