package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.layout.Arrangement
import `fun`.openbob.box.os.Catalog
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.components.Glyph
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.OsApps
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.WantsStage
import `fun`.openbob.box.ui.os.components.OneLine
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/*
 * Tasks (Bob OS row 4.1): the household's pending tasks as the ambient feed last answered (OsModel.tasks), read-only.
 * Each row is the title and, when the task has one, its due day ("Due Dec 2", or "Was due Dec 2" once it has passed).
 * Each task is a glass card, its due day a small chip (coral glyph once it has passed). With none left, Bob and one cheerful line. Titles are household content: shown, never logged.
 */

/** One task as the screen shows it: its title, its due line (null when it has no day) and whether that day has passed. */
internal data class TaskRow(val title: String, val due: String?, val overdue: Boolean)

private val DAY = DateTimeFormatter.ofPattern("MMM d", Locale.US)
private const val TASKS_SHOWN = 5
internal const val TASKS_DONE = "All done for now"

/** [tasks] in the feed's order as rows on [today]; a due that is not a day (the first ten characters, ISO) shows none. */
internal fun taskRows(tasks: List<TaskItem>, today: LocalDate): List<TaskRow> = tasks.map { t ->
    val day = t.due?.take(10)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    val overdue = day != null && day.isBefore(today)
    TaskRow(t.title, day?.let { (if (overdue) "Was due " else "Due ") + DAY.format(it) }, overdue)
}

/** The friendly line under the title: "1 thing to do", "3 things to do", or [TASKS_DONE] with none. */
internal fun tasksHeader(count: Int): String = when (count) {
    0 -> TASKS_DONE
    1 -> "1 thing to do"
    else -> "$count things to do"
}

@Composable
internal fun TasksApp(tasks: List<TaskItem>) {
    if (tasks.isEmpty()) return TasksDone()
    val rows = taskRows(tasks, LocalDate.now())
    Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.s12)) {
        OneLine(tasksHeader(rows.size), OsType.body.copy(color = OsColor.textMuted), Modifier.padding(bottom = OsSpace.s12))
        for ((i, r) in rows.take(TASKS_SHOWN).withIndex()) key(tasks[i].id) { TaskCard(r) }
        if (rows.size > TASKS_SHOWN) OneLine("and ${rows.size - TASKS_SHOWN} more", OsType.caption, Modifier.padding(start = OsSpace.space4))
    }
}

/** One task on glass-1, the title at label-plus size for the room, its due day as a small chip at the end. */
@Composable
private fun TaskCard(r: TaskRow) {
    Row(Modifier.fillMaxWidth().heightIn(min = OsLayout.TARGET.dp).background(OsColor.glass1, OsShape.radiusM)
        .padding(horizontal = OsSpace.space4, vertical = OsSpace.s12)
        .clearAndSetSemantics { contentDescription = listOfNotNull(r.title, r.due).joinToString(", ") },
        horizontalArrangement = Arrangement.spacedBy(OsSpace.space3), verticalAlignment = Alignment.CenterVertically) {
        Glyph(OsIcons.listChecks, OsColor.textMuted, OsApps.taskGlyph)
        OneLine(r.title, OsType.title, Modifier.weight(1f))
        if (r.due != null) DueChip(r.due, r.overdue)
    }
}

/** The due day as a quiet chip (glass-2): a calendar glyph, or the attention glyph in coral once the day has passed; words in text. */
@Composable
private fun DueChip(due: String, overdue: Boolean) {
    Row(Modifier.background(OsColor.glass2, OsShape.pill).padding(horizontal = OsSpace.s16, vertical = OsSpace.space2),
        horizontalArrangement = Arrangement.spacedBy(OsSpace.space2), verticalAlignment = Alignment.CenterVertically) {
        Glyph(if (overdue) OsIcons.alarmClock else OsIcons.calendar, if (overdue) OsColor.coral else OsColor.textMuted, OsApps.dueGlyph)
        OneLine(due, OsType.label)
    }
}

/** Nothing left to do: Bob, pleased (his happy eyes), and one line. */
@Composable
internal fun TasksDone() {
    WantsStage(Catalog.TASKS)
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OsSpace.s24, Alignment.CenterVertically)) {
        AppBob(OsApps.weatherBob, moving = false) { happy() }
        Text(TASKS_DONE, style = OsType.title, maxLines = 1, modifier = Modifier.lineBox(OsType.title.lineHeight))
    }
}
