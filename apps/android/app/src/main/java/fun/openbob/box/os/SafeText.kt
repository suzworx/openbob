package `fun`.openbob.box.os

/**
 * A character a name shown on the box never carries: a control character, or a Unicode format character (zero-width
 * spaces and joiners, bidi overrides and isolates), which would hide or reorder what the household reads.
 */
internal fun unsafeCodePoint(cp: Int): Boolean = Character.isISOControl(cp) || Character.getType(cp) == Character.FORMAT.toInt()

/** [text] without its [unsafeCodePoint] characters. */
internal fun withoutUnsafe(text: String): String =
    buildString { text.codePoints().filter { !unsafeCodePoint(it) }.forEach(::appendCodePoint) }
