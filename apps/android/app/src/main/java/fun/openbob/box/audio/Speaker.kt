package `fun`.openbob.box.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaFormat
import android.util.Log
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Plays one reply's MP3 as it streams in: audio_down chunks are split into frames, decoded by the
 * platform MP3 decoder and written to a streaming AudioTrack. [end] means no more audio is coming;
 * [onDrained] fires once the last sample has played. [stop] drops everything at once (barge-in).
 * [onLevel] hears Bob's voice as it is heard, 0..1 and smoothed, about 60 times a second while he speaks, then 0: the
 * track's audible frame looks the level up in [PlayedLevels]. [onHeard] says how much of his voice has been heard as it
 * grows (ms to that frame, so a stall adds nothing), for the captions. Nothing is heard from it after [stop].
 */
class Speaker(private val onDrained: () -> Unit, private val onLevel: (Float) -> Unit, private val onHeard: (Long) -> Unit = {}) {
    private sealed interface Item {
        class Data(val bytes: ByteArray) : Item
        data object End : Item
    }

    /** The track playing and its levels by frame: replaced on a format change, gone once playback ends. */
    private class Playing(val track: AudioTrack, val levels: PlayedLevels)

    private val queue = LinkedBlockingQueue<Item>()
    /** Orders [running] and [finished] against a late level, and [playing] against its track's release. */
    private val lock = Any()
    @Volatile private var running = true
    @Volatile private var finished = false
    @Volatile private var playing: Playing? = null
    /** The decoder is still being fed: the writes' lead on the ear is measured only then. */
    @Volatile private var streaming = true
    private val thread = Thread({ run() }, "bob-speaker").also { it.start() }
    private val levelThread = Thread({ followLevel() }, "bob-speak-level").also { it.start() }

    fun write(mp3: ByteArray) {
        if (running) queue.put(Item.Data(mp3))
    }

    fun end() {
        if (running) queue.put(Item.End)
    }

    fun stop() {
        synchronized(lock) { running = false }
        thread.interrupt()
        levelThread.interrupt()
    }

    private fun run() {
        val frames = Mp3Frames()
        var codec: MediaCodec? = null
        var track: AudioTrack? = null
        var framesWritten = 0L
        var ptsUs = 0L
        var inputEnded = false
        val info = MediaCodec.BufferInfo()
        try {
            loop@ while (running) {
                // Feed what has arrived.
                val item = if (inputEnded) null else queue.poll(10, TimeUnit.MILLISECONDS)
                when (item) {
                    is Item.Data -> for (frame in frames.push(item.bytes)) {
                        if (codec == null) {
                            val f = frames.format!!
                            codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_MPEG).apply {
                                configure(MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_MPEG, f.sampleRate, f.channels), null, null, 0)
                                start()
                            }
                        }
                        val c = codec!!
                        var index = c.dequeueInputBuffer(20_000)
                        while (index < 0 && running) {
                            track = drain(c, info, track) { framesWritten += it }
                            index = c.dequeueInputBuffer(20_000)
                        }
                        if (!running) break@loop
                        c.getInputBuffer(index)!!.apply { clear(); put(frame) }
                        c.queueInputBuffer(index, 0, frame.size, ptsUs, 0)
                        ptsUs += frames.format!!.samplesPerFrame * 1_000_000L / frames.format!!.sampleRate
                    }
                    Item.End -> {
                        inputEnded = true
                        streaming = false
                        val c = codec
                        if (c == null) break@loop // nothing was ever played
                        // The marker must reach the decoder or the drain below never sees end of stream.
                        var index = c.dequeueInputBuffer(20_000)
                        while (index < 0 && running) {
                            track = drain(c, info, track) { framesWritten += it }
                            index = c.dequeueInputBuffer(20_000)
                        }
                        if (!running) break@loop
                        c.queueInputBuffer(index, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    }
                    null -> Unit
                }
                val c = codec ?: continue
                track = drain(c, info, track) { framesWritten += it }
                if (inputEnded && info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
            }
            // Let the track play out what it holds.
            val t = track
            if (running && t != null) {
                val deadline = System.currentTimeMillis() + 5_000
                while (running && t.playbackHeadPosition < framesWritten && System.currentTimeMillis() < deadline) Thread.sleep(20)
            }
        } catch (_: InterruptedException) {
        } catch (e: Exception) {
            Log.w(TAG, "playback failed: ${e.javaClass.simpleName}")
        } finally {
            try { codec?.stop() } catch (_: Exception) {}
            codec?.release()
            val last = synchronized(lock) {
                finished = true
                playing?.track.also { playing = null }
            }
            last?.let {
                try { it.pause(); it.flush() } catch (_: Exception) {}
                it.release()
            }
            synchronized(lock) { if (running) onLevel(0f) }
            if (running) onDrained()
        }
    }

    /** Moves decoded PCM to the track, its levels recorded first; makes the track on the decoder's first output format. */
    private fun drain(c: MediaCodec, info: MediaCodec.BufferInfo, current: AudioTrack?, wrote: (Int) -> Unit): AudioTrack? {
        var track = current
        while (true) {
            val index = c.dequeueOutputBuffer(info, 0)
            when {
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> track = replaceTrack(c.outputFormat)
                index < 0 -> return track
                else -> {
                    val out = c.getOutputBuffer(index)!!
                    if (info.size > 0) {
                        val t = track ?: replaceTrack(c.outputFormat).also { track = it }
                        val pcm = ByteArray(info.size)
                        out.position(info.offset)
                        out.get(pcm)
                        playing?.levels?.write(pcm, pcm.size, t.channelCount)
                        t.write(pcm, 0, pcm.size)
                        wrote(pcm.size / (2 * t.channelCount))
                    }
                    c.releaseOutputBuffer(index, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return track
                }
            }
        }
    }

    /** A new playing track for [format]; the one before it goes once the level thread can no longer read it. */
    private fun replaceTrack(format: MediaFormat): AudioTrack {
        val track = newTrack(format)
        val old = synchronized(lock) { playing?.track.also { playing = Playing(track, PlayedLevels(track.sampleRate)) } }
        old?.release()
        return track
    }

    private fun newTrack(format: MediaFormat): AudioTrack {
        val rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        val mask = if (channels == 1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
        val min = AudioTrack.getMinBufferSize(rate, mask, AudioFormat.ENCODING_PCM_16BIT)
        return AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(mask).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(maxOf(min, rate / 2 * 2 * channels)) // ~0.5 s
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
            .also { it.play() }
    }

    /**
     * About 60 times a second until playback ends: the level of the frame being heard, smoothed, and how much of his voice
     * has been heard up to it (a starved track stops where its audio ran out, so a stall adds nothing). The frame comes from
     * the track's timestamp, fetched now and then and moved on by the clock between fetches (as AudioTrack asks), or
     * from its playback head until a timestamp is there. Then one line says how far the writes ran ahead of the ear.
     */
    private fun followLevel() {
        val follower = Follower(ATTACK_MS, RELEASE_MS)
        val ts = AudioTimestamp()
        var stamped: AudioTrack? = null
        var stampedAt = 0L
        var last = System.nanoTime()
        var leadSum = 0L
        var leadCount = 0
        var leadMax = 0L
        var heardMs = 0L
        try {
            while (running && !finished) {
                Thread.sleep(PERIOD_MS)
                val now = System.nanoTime()
                val target = synchronized(lock) {
                    val p = playing ?: return@synchronized 0f
                    val t = p.track
                    if (stamped !== t || now - stampedAt >= TIMESTAMP_EVERY_NS) {
                        stamped = if (t.getTimestamp(ts) && ts.framePosition > 0) t else null
                        stampedAt = now
                    }
                    val written = p.levels.written
                    val heard = if (stamped === t) PlayedLevels.audibleFrame(ts.framePosition, ts.nanoTime, now, p.levels.rate, written)
                    else minOf(written, t.playbackHeadPosition.toLong() and 0xffffffffL)
                    val ms = heard * 1000 / p.levels.rate
                    if (ms > heardMs && running) {
                        heardMs = ms
                        onHeard(ms)
                    }
                    if (streaming && written > 0) {
                        val lead = (written - heard) * 1000 / p.levels.rate
                        leadSum += lead
                        leadCount += 1
                        if (lead > leadMax) leadMax = lead
                    }
                    p.levels.at(heard)
                }
                val level = follower.next(target, (now - last) / 1_000_000f)
                last = now
                synchronized(lock) { if (running && !finished) onLevel(level) }
            }
        } catch (_: InterruptedException) {
        } catch (e: Exception) {
            Log.w(TAG, "speaker level failed: ${e.javaClass.simpleName}")
        }
        // How far a level taken as PCM was written would have run ahead of the voice (the bug this thread fixes).
        if (leadCount > 0) Log.i(TAG, "speaker lead_ms=${leadSum / leadCount} max_ms=$leadMax")
    }

    companion object {
        private const val TAG = "BobBox"
        private const val PERIOD_MS = 16L
        /** Bob's voice: quick to rise with a syllable, a little slower to fall (data/bob-ds/critique-ux.md, speaking). */
        private const val ATTACK_MS = 30f
        private const val RELEASE_MS = 120f
        /** A fresh AudioTrack timestamp this often; the clock carries it in between. */
        private const val TIMESTAMP_EVERY_NS = 1_000_000_000L
    }
}
