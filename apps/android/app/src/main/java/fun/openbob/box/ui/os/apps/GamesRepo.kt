package `fun`.openbob.box.ui.os.apps

import android.content.SharedPreferences
import android.util.Log
import `fun`.openbob.box.BoxController
import `fun`.openbob.box.net.DeviceHttp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

/** The Games app's tiles: the server's list, refreshed each time the app opens. */
internal interface GameSource {
    val state: StateFlow<List<Game>>
    suspend fun refresh()
}

/**
 * The games this account may play (GET /v2/device/ambient/games, list_games's list) with the box's device token. No
 * answer or a bad body keeps what was shown (the built-in [GAMES] at first). The journal line has a count only.
 */
internal class GamesRepo(private val prefs: SharedPreferences, private val serverUrl: String, private val client: OkHttpClient = OkHttpClient()) :
    GameSource {
    private val _state = MutableStateFlow(GAMES)
    override val state: StateFlow<List<Game>> = _state

    override suspend fun refresh() {
        val games = withContext(Dispatchers.IO) { get()?.let(::parseGames) }
        Log.i(TAG, "games list ok=${games != null} games=${games?.size ?: 0}")
        if (!games.isNullOrEmpty()) _state.value = games
    }

    private fun get(): String? {
        val token = prefs.getString(BoxController.KEY_TOKEN, null) ?: return null
        return try {
            val request = Request.Builder().url(DeviceHttp.url(serverUrl, PATH)).header("Authorization", "Bearer $token").build()
            client.newCall(request).execute().use { r -> if (r.isSuccessful) r.body?.string() else null }
        } catch (e: Exception) {
            Log.w(TAG, "games read failed error=${e.javaClass.simpleName}")
            null
        }
    }

    private companion object {
        const val TAG = "BobBox"
        const val PATH = "/v2/device/ambient/games"
    }
}
