package `fun`.openbob.box.os

/** The line a private banner shows (decision O5): made on the box, so it never carries who or what. */
const val PRIVATE_LINE = "New message"

/**
 * What [alert]'s banner says under [privacy] (row 19): its body for FULL, [PRIVATE_LINE] for PRIVATE, and for AUTO the
 * private line too (decision O6), since the box cannot recognise the household yet; [householdPresent] is kept for that.
 * The private line names only the alert's kind ([privateLine]), never its body or sender: a timer's label is the
 * household's own words but still says what is cooking.
 */
@Suppress("UNUSED_PARAMETER")
fun bannerBody(alert: Alert, privacy: NotificationPrivacy, householdPresent: Boolean): String = when (privacy) {
    NotificationPrivacy.FULL -> alert.body.orEmpty()
    NotificationPrivacy.PRIVATE, NotificationPrivacy.AUTO -> privateLine(alert.kind)
}

/**
 * What [alert]'s banner title says under [privacy] (row 19): its own title for FULL; under PRIVATE and AUTO only its kind's
 * word ([privateTitle]), since a title such as "Baby's awake" or a sender's name says who or what as plainly as a body.
 */
fun bannerTitle(alert: Alert, privacy: NotificationPrivacy): String = when (privacy) {
    NotificationPrivacy.FULL -> alert.title
    NotificationPrivacy.PRIVATE, NotificationPrivacy.AUTO -> privateTitle(alert.kind)
}

/** The neutral title for [kind]: the kind's own word, never the alert's. */
fun privateTitle(kind: AlertKind): String = when (kind) {
    AlertKind.TIMER -> "Timer"
    AlertKind.BABY -> "Baby"
    AlertKind.URGENT -> "Alert"
    AlertKind.INFO -> "Message"
}

/** The private line for [kind]: a timer says it is done, a baby alert stays recognisable (it is urgent), the rest is a message. */
fun privateLine(kind: AlertKind): String = when (kind) {
    AlertKind.TIMER -> "Timer's done"
    AlertKind.BABY -> "Baby alert"
    AlertKind.INFO, AlertKind.URGENT -> PRIVATE_LINE
}
