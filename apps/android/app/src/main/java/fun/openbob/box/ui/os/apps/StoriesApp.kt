package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.components.Tile

/*
 * Stories (Bob OS row 39.10): four big picture tiles, open to everyone (D39). A tap asks Bob for a short story about that
 * picture the way a spoken ask would ([LocalAsk], a typed turn), then goes home, where Bob is the hero and tells it. The
 * story and its kid-safety are the server's (its kid-safe handling of every turn); the box only names the topic.
 */

/** One story picture: its [topic] (what the ask names), its tile title, a short invitation and its glyph. */
internal data class Story(val topic: String, val title: String, val line: String, val icon: ImageVector)

internal val STORIES = listOf(
    Story("animals", "Animals", "Furry friends", OsIcons.pawPrint),
    Story("space", "Space", "Up to the stars", AppIcons.rocket),
    Story("princesses", "Princesses", "Castles and crowns", AppIcons.crown),
    Story("trucks", "Trucks", "Big and busy", AppIcons.truck),
)

/** What a story's tap says for the person: "Tell me a short kid-safe story about trucks". */
internal fun storyAsk(s: Story): String = "Tell me a short kid-safe story about ${s.topic}"

@Composable
internal fun StoriesApp(onGo: (String, String?) -> Unit) {
    val ask = LocalAsk.current
    val gap = Arrangement.spacedBy(OsLayout.GRID_GAP.dp)
    // Two by two (never more than three a row): wide tiles, two grid cells each.
    Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8), verticalArrangement = gap) {
        for (row in STORIES.chunked(2)) Row(horizontalArrangement = gap) {
            for (s in row) key(s.topic) {
                Tile(s.title, s.line, s.icon, onClick = {
                    ask(storyAsk(s), false, null)
                    onGo(HOME, null)
                }, modifier = Modifier.size(OsLayout.TILE_BIG.dp, OsLayout.TILE_H.dp))
            }
        }
    }
}

private const val HOME = "home"
