package `fun`.openbob.box

import java.io.File

/**
 * The one selfie the box keeps for later (E-10-c2): the newest JPEG whose send did not land, in app-private storage with
 * the moment it was taken. A restart (an overnight update, a crash) keeps it, and the next welcome sends it — under a
 * fresh id, because the server's own id lives only 120 s ([BoxMachine.SELFIE_TTL_MS]) — see [send].
 *
 * One photo only: a newer one replaces the one before. Cleared once its upload got a 201, and only when that 201 is for
 * the photo held now ([clearIf]): a slow upload of an older shot never takes a newer one with it. A photo dropped for
 * privacy (the camera off, a guest here) is cleared too, never sent later: [maySend] holds those rules before sending as
 * the machine holds them before taking. Nothing sits forever: a photo older than [MAX_AGE_MS] is dropped unsent (the
 * person has long stopped expecting it). The journal gets counts and statuses only, never the photo, an id or a byte.
 */
class HeldSelfie(private val dir: File, private val log: (String) -> Unit = {}, private val now: () -> Long = System::currentTimeMillis) {
    /** The photo and the little line beside it (when it was taken, epoch ms): both under [dir]. */
    private val photo = File(dir, PHOTO)
    private val taken = File(dir, TAKEN)

    /** The held JPEG, or null with none; loaded from [dir] at start, so a restart finds it. */
    @Volatile
    var jpeg: ByteArray? = read(photo)
        private set

    /** When the held photo was taken (epoch ms; 0 with none). */
    @Volatile
    var takenAtMs: Long = readAt(taken)
        private set

    init {
        // A photo kept through a long absence (a box in a drawer, a month on a shelf) is not sent on its return.
        if (jpeg != null && expired()) drop("selfie held expired")
    }

    /** Whether a photo is held now. */
    fun has(): Boolean = jpeg != null

    /** Keeps [jpeg] as the held photo, taken at [atMs], replacing the one before (newest wins). A blank one is no photo. */
    @Synchronized
    fun keep(jpeg: ByteArray, atMs: Long) {
        if (jpeg.isEmpty()) return
        this.jpeg = jpeg
        this.takenAtMs = atMs
        val saved = write(photo, jpeg) and write(taken, atMs.toString().toByteArray())
        log(if (saved) "selfie held bytes=${jpeg.size}" else "selfie held not saved bytes=${jpeg.size}")
    }

    /** The photo is sent (a 201), was dropped for privacy or outlived [MAX_AGE_MS]: nothing is held any more. */
    @Synchronized
    fun clear() = drop("selfie held cleared")

    /**
     * A 201 for [jpeg]: cleared only if that is still the photo held (a slow upload of an older shot never clears a newer
     * one kept meanwhile: the newest wins).
     */
    @Synchronized
    fun clearIf(jpeg: ByteArray) {
        if (this.jpeg?.contentEquals(jpeg) == true) drop("selfie held cleared")
    }

    @Synchronized
    private fun drop(why: String) {
        val was = jpeg != null
        jpeg = null
        takenAtMs = 0
        photo.delete()
        taken.delete()
        if (was) log(why)
    }

    /**
     * The held photo's way out, on the caller's thread: a fresh id from [mint] first — never a stored one, which the
     * server has long expired — then the JPEG under it ([post]). A 201 clears this photo ([clearIf]); no id (no private
     * chat, no answer) or any other status keeps it for the next chance. A photo older than [MAX_AGE_MS] is dropped
     * instead of sent. The status: 0 when nothing is held, no id came, or it was too old.
     */
    fun send(mint: () -> String?, post: (String, ByteArray) -> Int): Int {
        val bytes = jpeg ?: return 0
        if (expired()) {
            drop("selfie held expired")
            return 0
        }
        val id = mint()
        if (id == null) {
            log("selfie held send status=0 bytes=${bytes.size}")
            return 0
        }
        val status = post(id, bytes)
        // Numbers only: the id is the server's, never the journal's.
        log("selfie held send status=$status bytes=${bytes.size}")
        if (status == 201) clearIf(bytes)
        return status
    }

    private fun expired(): Boolean = takenAtMs > 0 && now() - takenAtMs >= MAX_AGE_MS

    companion object {
        /** The photo's file and the taken line's, in the box's own [dir] (app-private). */
        private const val PHOTO = "selfie.jpg"
        private const val TAKEN = "selfie.taken"

        /**
         * How long a held photo may wait for its send: a day. Long enough for an overnight update, a day offline or a
         * quiet house, short enough that nobody is surprised by a photo sent a week later.
         */
        const val MAX_AGE_MS = 24 * 60 * 60 * 1000L

        /**
         * Whether a held photo may go up now: the box is paired, the camera is on and nobody else is here. The same rules
         * the machine holds before a selfie is taken (privacy, guest mode) hold before one is sent.
         */
        fun maySend(cameraOff: Boolean, guest: Boolean, hasToken: Boolean): Boolean = !cameraOff && !guest && hasToken

        private fun read(file: File): ByteArray? = try {
            file.takeIf { it.isFile }?.readBytes()?.takeIf { it.isNotEmpty() }
        } catch (e: Exception) {
            null
        }

        private fun readAt(file: File): Long = try {
            file.takeIf { it.isFile }?.readText()?.trim()?.toLongOrNull() ?: 0L
        } catch (e: Exception) {
            0L
        }

        /** Written beside the file and renamed in, so a write that fails half way leaves the photo before it whole. */
        private fun write(file: File, bytes: ByteArray): Boolean {
            file.parentFile?.mkdirs()
            val part = File(file.parentFile, file.name + ".part")
            try {
                part.writeBytes(bytes)
                if (part.renameTo(file)) return true
                file.delete()
                return part.renameTo(file)
            } catch (e: Exception) {
                // A photo that cannot be written stays in memory for this run: never a crash on a shot.
                return false
            } finally {
                part.delete()
            }
        }
    }
}
