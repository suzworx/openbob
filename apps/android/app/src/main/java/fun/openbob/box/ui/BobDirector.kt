package `fun`.openbob.box.ui

import `fun`.openbob.box.Pose
import `fun`.openbob.box.ui.motion.BobPhysics
import `fun`.openbob.box.ui.motion.Feel
import `fun`.openbob.box.ui.motion.Inertia
import `fun`.openbob.box.ui.motion.MotionProfile
import `fun`.openbob.box.ui.motion.PersonalityMotion
import `fun`.openbob.box.ui.motion.Travel
import `fun`.openbob.box.wire.Personality
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * Bob's performance as a function of time (data/bob-ds-v2/SPEC.md; vocabulary from data/bob-ds/critique-character.md):
 * a base life that never stops (breath, sway, blinks, eye darts), the state's attitude blended in from the last one,
 * gestures that start at an event and end at rest (perk, ear prick, nod, settle, giggle, squish, shrug, peek, the selfie
 * pose, the gift, a hop or the rare backflip, idle micros), a dance while a timer rings, a feeling the server asks for
 * (its pose's arms while it lasts), and the voice on top (lean-in on the mic, talk bounce and belly pulse on the
 * speaker). Arm pairs swap only inside a quick tuck, so a pose never cuts. Every curve is a closed form of time and
 * seeded hashes; the only memory is the voice envelopes and the event times, so a JVM render at a pinned time is exact
 * and a frame allocates nothing. Times are the stage's frame clock in ms; wall-clock inputs convert with [frame]'s `wall`.
 *
 * On top of that keyed performance (the target), a physical layer of real-time springs (ui/motion): an event that
 * changes the target at once ([interrupt]: a tap cutting an idle look short, a state change mid-gesture, a new trip) has
 * its jump absorbed by [Inertia], so he carries on from where he was and catches the new move up on each part's own
 * spring (body, then head, then arms); between interruptions the target is shown as authored. [BobPhysics] answers
 * people: a finger near him (his eyes, then his head, then his body follow it), a poke (a jelly squish), a drag (he
 * leans and slides with it and wobbles back), his voice (the button pops with the bounce, the arms lift with it) and
 * the voice he hears (the lean and the halo follow it smoothly, the button perks up); quick pokes tickle him, and a trip
 * between spots ([travel]) winds up, steps and settles. Sounds nobody said to him move nothing (D23).
 */
internal class BobDirector(internal val seed: Int) {
    val pose = RigPose()
    private val idle = IdleScheduler(seed)
    internal val physics = BobPhysics()
    private val inertia = Inertia(PoseChannels.SPRINGS)
    /** The target before and after an interruption (scratch: never shown). */
    private val before = RigPose()
    private val after = RigPose()
    private var inertiaAt = Long.MIN_VALUE
    private var inertiaRests = true
    private var hourNow = 12
    /** A frame has been shown since he was placed: from then on a change of target is an interruption. */
    private var framed = false

    internal var act = Act.READY
        private set
    internal var actAt = 0L
        private set
    internal var prevAct = Act.READY
        private set
    private var begun = false
    internal val from = Attitude()
    internal val aim = Attitude()
    internal val now = Attitude()

    private var quietNow = false
    private var reducedNow = false
    private var cardNow = false

    /**
     * How this personality moves (row 16, owner O15 a): the one profile read for the idle gaps, the hop size, the body
     * spring, the blinks and the lean (ui/motion [PersonalityMotion]). Cheerful is the baseline; the setter retunes the
     * springs once, never a frame. Reduced motion keeps the baseline (no springs, no hops); night and Silent already
     * change what he does (asleep, words only) and keep their own rules.
     */
    internal var motion: MotionProfile = PersonalityMotion.BASELINE
        private set
    internal var personality: Personality? = null
        set(v) {
            if (v == field) return
            field = v
            motion = PersonalityMotion.of(v)
            idle.profile = motion
            applyMotion()
        }

    /** The profile in force this frame: the personality, or the baseline with the system's animations off. */
    internal val effectiveMotion: MotionProfile
        get() = if (reducedNow) PersonalityMotion.BASELINE else motion

    /** [effectiveMotion] on the springs that can be retuned (the inertia's body channels and the touch body springs). */
    private fun applyMotion() {
        val m = effectiveMotion
        inertia.tune(m.channels(PoseChannels.SPRINGS))
        physics.tune(m)
    }

    /** Something to read is up (a notice, a sheet, the pairing code): idle micros wait. */
    var quiet: Boolean
        get() = quietNow
        set(v) { if (v != quietNow) interrupt(at) { quietNow = v } }
    /**
     * The system's animations are off: only blinks, gaze and the voice-led light move, and the eyes' feeling where a move's
     * spec keeps it (the Gift's happy eyes and look at the sheet, RingDance's happy and sparkling eyes, the Shrug's
     * worried eyes, half lids and hope, the SelfiePose's happy eyes and sparkle). No inertia and no springs but the eyes'.
     */
    var reduced: Boolean
        get() = reducedNow
        set(v) {
            if (v == reducedNow) return
            reducedNow = v
            if (v) {
                inertia.clear()
                inertiaRests = true
                physics.calm()
            }
            applyMotion()
        }
    /** The prop he wears to show a state (mic off: the earmuffs); a change fades the old one out, then the new one in. */
    var prop = Prop.NONE
    /** Silent's shh ([Prop.SHH]): how far his hand is up at the visor (0..1, eased on the way), and when it last set off. */
    internal var shh = 0f
        private set
    internal var shhAt = NEVER
        private set

    /** The shh's hand, [step] ms on: up over a gesture's time while he wears it, down after (at once on the first frame). */
    private fun stepShh(t: Long, step: Float) {
        val on = prop == Prop.SHH
        if (step < 0f || reduced) {
            shh = if (on) 1f else 0f
            return
        }
        val was = shh
        shh = (shh + (if (on) step else -step) / Motion.GESTURE).coerceIn(0f, 1f)
        // Setting off up, or just down: the arms change from here (the pair swaps inside its tuck).
        if (on && was == 0f && shh > 0f || !on && was > 0f && shh == 0f) shhAt = t
    }

    /** The prop slot, [step] ms on ([step] < 0: the first frame, shown at once; with animations off a change swaps at once). */
    private fun stepProp(p: RigPose, step: Float) {
        if (step < 0f || reduced) {
            p.prop = prop
            p.propA = if (prop == Prop.NONE) 0f else 1f
            return
        }
        val d = step / PROP_FADE_MS
        if (p.prop != prop) {
            p.propA = (p.propA - d).coerceAtLeast(0f)
            if (p.propA <= 0f) p.prop = prop
        } else if (prop != Prop.NONE) p.propA = (p.propA + d).coerceAtMost(1f)
    }

    /** The mode is Push to talk: his top button glows softly (a slow breath; steady with animations off). */
    var pushToTalk = false

    /** A card (an answer, the pairing code) is up beside him. */
    var card: Boolean
        get() = cardNow
        set(v) { if (v != cardNow) interrupt(at) { cardNow = v } }

    private var idleSince = 0L
    /** The last finger on the screen: down, or lifted (idle micros wait 8 s after it, as after a tap). */
    private var touchAt = NEVER
    /** A rub tickles him: when this tickle began, and the rub's last stroke (it keeps its energy while they come). */
    internal var tickleFrom = NEVER
        private set
    internal var tickleAt = NEVER
        private set
    /** The final sentence understood landed ([heardFinal]); a banner arrived to one side ([pointAt]). */
    private var heardAt = NEVER
    private var pointedAt = NEVER
    /** Meet Bob's wave ([tourWave]) began at [tourWaveAt]: its sway runs until [TOUR_WAVE_MS]. */
    private var tourWaveAt = NEVER
    internal var pointSide = 1f
        private set
    /** A trip between spots: its wind-up began at [tripAt] toward [tripDir]; under way [walking] at [tripK], [tripV]. */
    internal var tripAt = NEVER
        private set
    internal var tripDir = 0f
        private set
    internal var arrivedAt = NEVER
        private set
    internal var walking = false
        private set
    internal var tripK = 0f
        private set
    internal var tripV = 0f
        private set
    internal var tripLift = 0f
        private set
    private var tapAt = NEVER
    internal var pressAt = NEVER
        private set
    internal var releaseAt = NEVER
        private set
    private var peekAt = NEVER
    internal var cheerAt = NEVER
        private set
    internal var flipping = false
        private set
    private var lastFlipAt = NEVER
    internal var selfieAt = NEVER
        private set
    internal var selfieEnd = NEVER
        private set
    internal var glanceAt = NEVER
        private set
    private var perkAt = NEVER
    private var prickAt = NEVER
    private var settleAt = NEVER
    private var nodAt = NEVER
    private var nodBig = false
    internal var shrugAt = NEVER
        private set
    /** When the sorry turns to hope: [HOPE_MS] after the error, or the moment the error screen goes, if sooner. */
    internal var hopeAt = NEVER
        private set
    private var giftAt = NEVER
    internal var ringAt = NEVER
        private set
    internal var ringEnd = NEVER
        private set
    /** How much he was at Ready when the state last changed (a ring's dance blends from it, never jumps). */
    internal var readyFrom = 1f
        private set
    private var wakeUpAt = NEVER
    /** The arms of the feeling the server asked for ([express]), from [expressAt] until [expressEnd]. */
    internal var expressing: Arms? = null
        private set
    internal var expressAt = NEVER
        private set
    internal var expressEnd = NEVER
        private set

    private var at = Long.MIN_VALUE
    internal val levels = Levels()
    internal val arms = ArmsChange()
    private var micro: Micro? = null

    val currentAct: Act get() = act

    /** The body spring in force (row 16): the house's stiffness and damping, scaled by the personality's body multipliers. */
    internal val bodyK: Float get() = Feel.BODY_K * effectiveMotion.bodyStiffness
    internal val bodyZ: Float get() = (Feel.BODY_Z * effectiveMotion.bodyDamping).coerceIn(0.05f, 2f)

    /** The screen's state changed at [t]. The first call only places him (no reactions), as long settled. */
    fun setAct(next: Act, t: Long) {
        if (!begun) {
            start(next, t - SETTLED)
            return
        }
        if (next == act) return
        interrupt(t) {
            attitudeAt(t)
            from.set(now)
            readyFrom = readyK(t)
            prevAct = act
            act = next
            actAt = t
            when {
                next == Act.LISTENING -> if (t - tapAt > 1_500 && t - perkAt > 1_000) perkAt = t
                next == Act.THINKING && prevAct == Act.LISTENING -> { nodAt = t; nodBig = false }
                next == Act.SORRY -> { shrugAt = t; hopeAt = t + HOPE_MS }
                prevAct == Act.SPEAKING -> { nodAt = t; nodBig = true }
            }
            if (prevAct == Act.SORRY) hopeAt = min(hopeAt, t)
            if (prevAct == Act.ASLEEP) wakeUpAt = t
            // Back at Ready he settles with an exhale; after a mistake the hope has already brought him back, firm (no bounce).
            if (next == Act.READY && prevAct != Act.ASLEEP && prevAct != Act.WAITING && prevAct != Act.SORRY) {
                settleAt = t + if (prevAct == Act.SPEAKING) 400 else 0
            }
            idleSince = t
        }
    }

    /** Places him in [act] as if it began [age] ms before [t], coming from [before] (the JVM renders and tests). */
    fun place(act: Act, t: Long, age: Long, before: Act = act) {
        if (before == act) start(act, t - age)
        else {
            start(before, t - age - SETTLED)
            setAct(act, t - age)
        }
    }

    private fun start(act: Act, at: Long) {
        begun = true
        this.act = act
        prevAct = act
        actAt = at
        physics.reset()
        inertia.clear()
        inertiaRests = true
        inertiaAt = Long.MIN_VALUE
        framed = false
        aimFor(from, act, 0)
        readyFrom = if (act == Act.READY) 1f else 0f
        arms.reset(armsFor(act, SETTLED))
        idleSince = at
    }

    /**
     * A tap on Bob at [t]. At rest it talks (D20), so he perks up exactly as he does for the wake word (row 3.2: one
     * acknowledgement for both ways to call him, the tap without the chime), from the tap's own frame; the turn's
     * Listening that follows does not perk him twice. Elsewhere a giggle (a one-eye peek while he sleeps); quick taps are
     * each a giggle (a tickle is a rub). Not while a ring dances him: that tap is its stop, whichever the screen tells him
     * first, the tap or [ringDone].
     */
    fun tap(t: Long) {
        interrupt(t) {
            when {
                act == Act.ASLEEP -> peekAt = t
                danceK(t) > 0f -> Unit
                act == Act.READY || act == Act.FOLLOW_UP -> if (t - perkAt > 1_000) perkAt = t
                else -> tapAt = t
            }
            idleSince = t
        }
    }

    fun press(t: Long) { pressAt = t; releaseAt = NEVER }
    fun release(t: Long) { if (pressAt != NEVER && releaseAt == NEVER) releaseAt = t }

    /**
     * A finger came down on the screen at ([x], [y]) in his canvas px at [t]: he looks at it (eyes, then head, then
     * body); on him it pokes him (a jelly squish), and if it then moves he is dragged. Idle micros make way.
     */
    fun touchDown(x: Float, y: Float, t: Long) {
        interrupt(t) {
            physics.down(x, y, awake = act != Act.ASLEEP, reduced = reduced)
            touchAt = t
            idleSince = t
        }
    }

    /**
     * The finger moved to ([x], [y]) at [t]: his eyes follow it; on him it drags him, and back and forth across him it
     * rubs him, which tickles him (a squirm with happy eyes and the heart) for as long as the rub goes on. True while the
     * finger is his (a drag or a rub): the screen leaves it alone, so it is no tap and no long-press.
     */
    fun touchMove(x: Float, y: Float, t: Long): Boolean {
        if (physics.move(x, y, t) && act != Act.ASLEEP && !reduced && danceK(t) <= 0f) rubbed(t)
        return physics.grabbed
    }

    /** The last finger on him became a drag or a rub: its lift is not a tap (it must not talk). */
    val dragged: Boolean get() = physics.dragged

    /** A rub's stroke turned at [t]: a tickle begins, or one going on keeps its energy (no new start, so nothing cuts). */
    private fun rubbed(t: Long) {
        if (tickleFrom != NEVER && t - tickleAt <= BobPhysics.RUB_GAP_MS) {
            tickleAt = t
            return
        }
        interrupt(t) {
            tickleFrom = t
            tickleAt = t
            idleSince = t
        }
    }

    /** The finger lifted at [t]: his eyes come home, and a drag lets him go with the speed he has. */
    fun touchUp(t: Long) {
        physics.up()
        touchAt = t
    }

    /**
     * A success at [t]: a happy hop, or the backflip when [celebrate] and none in the last ten minutes. Not on top of a
     * ring's dance or another success's hop or flip: one hero motion at a time.
     */
    fun cheer(t: Long, celebrate: Boolean) {
        if (danceK(t) > 0f || within(t - cheerAt, if (flipping) 1_300L else 900L)) return
        interrupt(t) {
            cheerAt = t
            flipping = celebrate && t - lastFlipAt >= FLIP_EVERY_MS && !reduced
            if (flipping) lastFlipAt = t
        }
    }

    /** The camera is about to open at [t]: a crouch, then a jump with both arms up, held while the camera covers him. */
    fun selfie(t: Long) = interrupt(t) { selfieAt = t; selfieEnd = NEVER }

    /** The camera went at [t]: he lands with a squash and a giggle, and his arms come down. */
    fun selfieDone(t: Long) = interrupt(t) { if (selfieAt != NEVER && selfieEnd == NEVER) selfieEnd = t }

    /** A card arrived beside him at [t]: he looks at it once. */
    fun glance(t: Long) = interrupt(t) { glanceAt = t }

    /**
     * A banner arrived at the top of the screen at [t], to his left ([side] below 0) or right: he glances up at it (eyes
     * first, his head after them) and points at it with the arm on that side, a small swing out on the follow spring,
     * held a moment, back down. An arm that is not hanging at his side (a hand at his ear or cheek) stays; with the
     * system's animations off only his eyes go.
     */
    fun pointAt(side: Float, t: Long) = interrupt(t) {
        pointedAt = t
        pointSide = if (side < 0f) -1f else 1f
        idleSince = t
    }

    /**
     * Meet Bob's move for [card] at [t] (plan section 34, E-34-c): the greeting is his wave, and the other cards point
     * where they ask — the dock's Home and the left/top edges are all to his left. A wave still up is ended at [t], so a
     * quick Next points at once with the arm on its side, never the waving one.
     */
    fun tourMove(card: Int, t: Long) {
        if (card == 0) {
            tourWave(t)
            return
        }
        // The tour's wave has a finite end; a running one is cut at [t] (a held one, which only a server feeling makes,
        // has no end yet and gets the same t).
        if (expressing == Arms.WAVE) expressEnd = if (expressEnd == NEVER) t else minOf(expressEnd, t)
        pointAt(-1f, t)
    }

    /**
     * Meet Bob's greeting at [t] (plan section 34, E-34-c): his wave. The wave cut comes up inside its tuck, sways twice
     * and settles by [TOUR_WAVE_MS]; a card arriving before that ends it at once ([tourMove]). Never on top of a dance or
     * a cheer: those keep the arms they already have, as they do over any feeling.
     */
    private fun tourWave(t: Long) {
        if (within(t - tourWaveAt, TOUR_WAVE_MS)) return
        interrupt(t) {
            tourWaveAt = t
            expressAt = t
            expressing = Arms.WAVE
            expressEnd = t + TOUR_WAVE_MS
        }
    }

    /**
     * The final sentence he understood landed at [t]: the server's `transcript` message with `final: true` (D27: the plan's
     * `heard` caption is that message, not one of its own). A quick look up with his eyes brightening, as if to say "got
     * it", his face lifting a little with them.
     */
    fun heardFinal(t: Long) = interrupt(t) { heardAt = t }

    /** The update sheet rose at [t]: he presents it like a present (Gift), eyes first; one he is presenting plays on. */
    fun gift(t: Long) = interrupt(t) { if (!within(t - giftAt, GIFT_MS)) giftAt = t }

    /** A timer or alarm began ringing at [t]: he dances to it (RingDance) until [ringDone], an hour at most. */
    fun ring(t: Long) {
        if (ringing(t)) return
        interrupt(t) {
            ringAt = t
            ringEnd = NEVER
            idleSince = t
        }
    }

    /**
     * The ring stopped at [t] (its Stop, "stop", a tap): a thank-you nod with happy eyes while the dance settles back to
     * rest from wherever it is, then the settle's exhale.
     */
    fun ringDone(t: Long) {
        if (!ringing(t)) return
        interrupt(t) {
            ringEnd = t
            nodAt = t
            nodBig = false
            settleAt = t + GOT_IT_MS
            idleSince = t
        }
    }

    /**
     * A trip to another spot begins at [t] toward [dirX] (-1 left, 1 right, 0 up or down; [Travel]): for [Travel.WIND_UP_MS]
     * his placement holds while he winds up (a 3 % crouch, a lean back), then he launches with a little stretch.
     */
    fun travel(t: Long, dirX: Float) = interrupt(t) {
        tripAt = t
        tripDir = dirX
        idleSince = t
    }

    /**
     * Each frame of a trip ([Travel]): [walking] while a glide across the screen is under way, [k] how far along (0..1),
     * [vx] his speed across the screen (art px a ms) and [lift] the trip's arc (art px up). He leans into the trip by his
     * speed, takes two steps (the leading foot first) and leaves the floor a little on the arc.
     */
    fun moving(walking: Boolean, k: Float, vx: Float, lift: Float) {
        this.walking = walking
        tripK = k
        tripV = vx
        tripLift = lift
    }

    /**
     * A trip under way at once at [t] ([Travel.Start.AT_ONCE]: a new spot mid-trip, or a firm ride): its way [dirX] and
     * its first frame's [moving] values replace the last trip's at once, so the change of steps, lean and gaze is an
     * interruption (inertia carries him through it).
     */
    fun turn(t: Long, dirX: Float, walking: Boolean, k: Float, vx: Float, lift: Float) = interrupt(t) {
        tripDir = dirX
        moving(walking, k, vx, lift)
    }

    /** He arrived at his new spot at [t]: the settle's small exhale as he lands, his eyes back home. */
    fun arrive(t: Long) = interrupt(t) {
        arrivedAt = t
        settleAt = t
    }

    /** A ring is on at [t]: begun, not stopped, under an hour old. */
    private fun ringing(t: Long): Boolean = ringAt != NEVER && t >= ringAt && ringEnd == NEVER && t - ringAt < RING_MAX_MS

    /** When the dance stops: at [ringDone], or an hour after the ring began. */
    internal fun ringStop(): Long = if (ringEnd != NEVER) ringEnd else ringAt + RING_MAX_MS

    /**
     * The feeling the server asked for (express, as BoxMachine.poseFor) from [t], or none from [t] ([pose] null): while it
     * lasts he wears that pose's own arms (the owner's four originals), swapped in and out inside a tuck.
     */
    fun express(pose: Pose?, t: Long) {
        if (pose == null) {
            if (expressing != null && expressEnd == NEVER) interrupt(t) { expressEnd = t }
            return
        }
        interrupt(t) {
            expressing = when (pose) {
                Pose.HELPER -> Arms.WAVE
                Pose.CURIOUS -> Arms.EAR
                Pose.THOUGHTFUL -> Arms.CHIN
                Pose.PLAYFUL -> Arms.UP
            }
            expressAt = t
            expressEnd = NEVER
        }
    }

    /**
     * Fills [pose] for [t]. [wall] is [t] on the wall clock (the wake times are wall ms); [hour] the local hour.
     * [micLevel] and [speakLevel] are the live levels (0..1); a wake candidate or acknowledgement at [wakeCandidateAt] /
     * [wakeAckAt] (wall ms, 0 for none: fun.openbob.box.BoxVisuals) pricks his ears or perks him up from that very frame;
     * the final transcript at [heardAt] (wall ms, 0 for none) is his look up ([heardFinal]), once per sentence.
     * The keyed performance first, then the physical layer on it (the inertia of the last interruptions, the springs that
     * answer people), then the clamps that keep him inside his own pixels and his eyes inside the visor.
     */
    fun frame(t: Long, wall: Long, hour: Int, micLevel: Float, speakLevel: Float, wakeAckAt: Long, wakeCandidateAt: Long,
        heardAt: Long = 0): RigPose {
        if (t == at) return pose
        val first = at == Long.MIN_VALUE
        val dt = if (first) -1L else (t - at).coerceIn(0, 200)
        val step = if (first) -1f else (t - at).coerceAtLeast(0L).toFloat()
        at = t
        hourNow = hour
        levels.follow(t, dt, micLevel, speakLevel, act)
        physics.levels(dt.toFloat(), levels.mic)
        if (wakeAckAt > 0) {
            val ack = t - (wall - wakeAckAt)
            if (within(t - ack, 1_500) && ack > perkAt + 1_000) interrupt(t) { perkAt = ack; idleSince = ack }
        }
        if (heardAt > 0) {
            val heard = t - (wall - heardAt)
            if (within(t - heard, HEARD_MS) && heard > this.heardAt) heardFinal(heard)
        }
        if (wakeCandidateAt > 0) {
            val cand = t - (wall - wakeCandidateAt)
            if (within(t - cand, 600) && cand > prickAt + 600 && (act == Act.READY || act == Act.FOLLOW_UP)) prickAt = cand
        }
        stepShh(t, step)
        compose(t, hour, pose)
        physical(t, step, pose)
        stepProp(pose, step)
        pose.buttonGlow = if (!pushToTalk) 0f else if (reduced) PTT_GLOW else PTT_GLOW * (1f - PTT_BREATH * breathe(t, PTT_BREATH_MS))
        finish(pose)
        framed = true
        return pose
    }

    /**
     * True while something besides the slow base life moves (a state, a gesture, the voice, a finger, a trip, a spring
     * still settling): the stage then draws every frame. At rest it draws every other frame, and asleep every fourth.
     */
    val busy: Boolean
        get() = (act != Act.READY && act != Act.ASLEEP && act != Act.WAITING) || at - actAt < 1_000 || levels.mic > 0.02f || levels.voice > 0.02f ||
            live(perkAt, 700) || live(tapAt, 1_600) || live(settleAt, 900) || live(cheerAt, 1_300) || live(selfieAt, 1_500) ||
            live(peekAt, 1_900) || live(nodAt, 900) || live(arms.at, 600) || live(glanceAt, 900) || live(prickAt, 600) ||
            live(wakeUpAt, 900) || live(shrugAt, SORRY_MS) || live(selfieEnd, SELFIE_LAND_MS) || live(giftAt, GIFT_MS) ||
            ringing(at) || live(ringStop(), RING_STOP_MS) || (pressAt != NEVER && (releaseAt == NEVER || live(releaseAt, 700))) ||
            micro != null || !inertiaRests || !physics.atRest() || walking || live(tripAt, Travel.WIND_UP_MS + 400) ||
            live(arrivedAt, 400) || live(tickleAt, BobPhysics.RUB_GAP_MS + TICKLE_FADE_MS) || live(heardAt, HEARD_MS) ||
            live(pointedAt, POINT_MS) || live(tourWaveAt, TOUR_WAVE_MS)

    private fun live(since: Long, len: Long): Boolean = within(at - since, len)

    private var listenLineAt = NEVER

    /**
     * The debug log's line while he listens, at most every [LISTEN_LINE_MS] (null otherwise): the mic level he follows,
     * his lean (0..1) and his halo, numbers only: `listen level= lean= halo=`.
     */
    fun listenLine(): String? {
        if (act != Act.LISTENING || at - listenLineAt < LISTEN_LINE_MS) return null
        listenLineAt = at
        return String.format(Locale.ROOT, "listen level=%.2f lean=%.2f halo=%.2f", levels.mic, physics.micLean.value, pose.halo)
    }

    // ---------------------------------------------------------------------------------------------------- the pose

    /**
     * The keyed performance at [t] into [p] (the target: [frame] shows it with the physical layer on top; [interrupt]
     * compares two of them). Clamps come after, in [finish].
     */
    private fun compose(t: Long, hour: Int, p: RigPose) {
        p.t = t
        attitudeAt(t)
        val a = now
        val alive = if (reduced) 0f else 1f
        val asleep = act == Act.ASLEEP

        // Base life: breath (slower asleep or offline; awake, each breath a little longer or shorter, deeper or shallower),
        // sway on periods that never line up.
        // While he hears a voice he holds still for it: his breath and sway hush as his lean comes in.
        val hush = if (act == Act.LISTENING) 1f - 0.6f * physics.micLean.value else 1f
        val bk = ramp(t - actAt, 0f, 1_000f)
        val breath = alive * hush * lerp(breath(t, breathMs(prevAct)), breath(t, breathMs(act)), bk)
        val bellyBreath = alive * hush * lerp(breath(t - 600, breathMs(prevAct)), breath(t - 600, breathMs(act)), bk)
        val sway = alive * hush * if (asleep) 0.4f else 1f
        p.liftY = 0f
        p.flipDeg = 0f
        p.shiftX = 0f
        p.rootY = a.rootY
        p.rootSy = 1f - BREATH * breath
        p.rootSx = 1f - BREATH_X * breath
        p.rootDeg = a.rootDeg + sway * 0.5f * wave(t, 7_300)
        p.footLY = 0f
        p.footRY = 0f
        p.bellyS = a.belly * (1f - 0.008f * bellyBreath)
        p.headDeg = a.headDeg + sway * 0.8f * wave(t, 5_100)
        p.headY = 0f
        p.visorX = 0f
        p.visorY = 0f
        p.buttonDeg = sway * 2.2f * wave(t, 3_300)
        p.buttonY = 0f
        p.buttonSx = 1f
        // Every arm angle below adds to these: the sway, the gestures, then the tuck of a swap.
        p.armLDeg = sway * 1.1f * wave(t, 4_200)
        p.armRDeg = sway * 1.1f * wave(t + 1_300, 4_200)
        p.glow = a.glow
        p.halo = a.halo
        p.haloS = if (act == Act.LISTENING || act == Act.FOLLOW_UP) 0.92f + 0.08f * physics.micHalo.value else 0.92f
        p.dots = a.dots
        p.heart = -1f

        // Eyes: the attitude's gaze, the darts (smaller while focused; held still on the Gift's sheet, while he is sorry
        // and while he dances), blinks.
        var open = a.open
        val look = giftLook(t - giftAt)
        val held = max(max(look, sorryHeld(t)), max(danceFace(t), max(pointK(t - pointedAt), heardK(t - heardAt))))
        val darts = if (asleep) 0f else a.focus * (1f - held)
        p.eyeX = a.eyeX + darts * dartX(t)
        p.eyeY = a.eyeY + darts * dartY(t)
        val blinked = if (asleep) 1f else blink(t, act)

        // Faces: where he looks and how his eyes feel. They play with the system's animations off too (the moves' specs
        // keep the eyes then), as the gaze does. Happy eyes (^ ^) squeeze and sit higher, and never blink (performance.md:
        // lids are for open, half, sparkle and worried eyes); half lids sit lower (sorryFace), so joy never reads as sorry.
        p.eyeX += GIFT_X * look
        p.eyeY += GIFT_Y * look
        val happy = max(max(max(giftHappy(t - giftAt), ringFace(t, p)), selfieFace(t, p)), tickleFace(t))
        open *= (1f - HAPPY * happy) * (1f - (1f - blinked) * (1f - happy))
        p.eyeY -= HAPPY_LIFT * happy
        open *= sorryFace(t, p)
        heard(t - heardAt, p)
        pointLook(t - pointedAt, p)

        // His voice: the talk bounce and the grille pulse ride it; stressed beats nod, or squint, by turns. None of it with
        // the system's animations off.
        if (act == Act.SPEAKING && !reduced) {
            p.rootY -= TALK_LIFT * levels.voice
            p.bellyS = (a.belly + 0.015f * levels.voice) * (1f - 0.008f * bellyBreath)
            val beat = t - levels.onsetAt
            if (within(beat, 299)) {
                val e = 1f - beat / 300f
                if (levels.onsets % 2 == 0) p.headY += 2.5f * e * e else open *= 1f - 0.15f * e
            }
        }

        // Gestures, each from its event back to rest.
        var squash = 1f
        if (!reduced) {
            squash *= perk(t - perkAt, p)
            prick(t - prickAt, p)
            nod(t - nodAt, nodBig, 1f, p)
            nod(t - levels.pauseNodAt, false, 0.6f, p)
            squash *= settle(t - settleAt, p)
            shrug(t, p)
            // A rub tickles him: the tickle takes over the giggle's body, and its heart floats up.
            val tk = tickleK(t)
            if (tk > 0f) {
                tickle(t, tk, p)
                if (within(t - tickleFrom, 1_500)) p.heart = (t - tickleFrom) / 1_500f
            } else open *= 1f - 0.45f * giggle(t - tapAt, p)
            val sq = squish(t, p)
            squash *= 1f - 0.07f * sq
            open *= 1f - 0.35f * sq
            wakeUp(t - wakeUpAt, p)
            squash *= selfiePose(t, p)
            squash *= cheerMove(t - cheerAt, p)
            giftBody(t - giftAt, p)
            squash *= ringDance(t, p)
            squash *= trip(t, p)
        }
        glanceAtCard(t, p)

        // Idle micros at Ready only: never with something to read, a card, a ring, near a tap, a touch or a wake, or
        // asleep.
        micro = null
        if (act == Act.READY && !quiet && !card && !reduced && !ringing(t) && t - tapAt > 8_000 && t - perkAt > 8_000 &&
            t - actAt > 3_000 && t - touchAt > 8_000 && !physics.touching) {
            val m = idle.at(idleSince, t, hour)
            if (m != null) {
                micro = m
                open *= playMicro(m, t, p)
            }
        }

        // Arms: the state's pair, swapped inside a tuck; a hand on the face follows the head; a point at a banner.
        arms.show(t, want(t), reduced, p)
        if (p.armL == Shh.ARM) p.armLDeg += Shh.DEG * ease(shh)
        if (p.armL.front) p.armLDeg += p.headDeg
        if (!reduced) pointArm(t - pointedAt, p)
        if (!reduced) tourWaveArm(t - tourWaveAt, p)

        // Eyes shut while he sleeps; a tap opens one for a peek.
        var openL = open
        var openR = open
        if (asleep) {
            openL = SHUT
            openR = max(SHUT, peek(t - peekAt))
        }
        p.eyeLOpen = openL
        p.eyeROpen = openR
        p.rootSy *= squash
    }

    /**
     * The physical layer on the composed [p] at [t], [stepMs] after the last frame (-1 for the first): the inertia of
     * the last interruptions (none with the system's animations off), then the springs that answer people. A hand on his
     * face keeps to his head through both.
     */
    private fun physical(t: Long, stepMs: Float, p: RigPose) {
        if (!reduced) {
            if (inertiaAt != Long.MIN_VALUE && t > inertiaAt) inertia.step((t - inertiaAt).toFloat())
            inertiaAt = t
            inertiaRests = inertia.atRest(Inertia.EPS)
            if (!inertiaRests) {
                for (i in 0 until PoseChannels.COUNT) PoseChannels.add(p, i, inertia.offset(i))
                if (p.armL.front) p.armLDeg += inertia.offset(PoseChannels.HEAD_DEG)
            }
        }
        val speaking = act == Act.SPEAKING && !reduced
        val hearing = (act == Act.LISTENING || act == Act.FOLLOW_UP) && !reduced
        val awake = act != Act.ASLEEP
        physics.step(stepMs, awake = awake, eyesOpen = awake || peek(t - peekAt) > 0.5f, reduced = reduced, talking = speaking,
            talkY = if (speaking) -TALK_LIFT * levels.voice else 0f, armsTalk = if (speaking) ARMS_TALK * levels.voice else 0f,
            earPerk = if (hearing) EAR_PERK * physics.micHalo.value else 0f)
        physics.apply(p)
    }

    /** The clamps: never above his own pixels, his eyes inside the visor (the visor trailing them), the shadow under him. */
    private fun finish(p: RigPose) {
        p.eyeLOpen = p.eyeLOpen.coerceIn(SHUT, 1f)
        p.eyeROpen = p.eyeROpen.coerceIn(SHUT, 1f)
        p.eyeX = p.eyeX.coerceIn(-Rig.GAZE_X, Rig.GAZE_X)
        p.eyeY = p.eyeY.coerceIn(-Rig.GAZE_Y, Rig.GAZE_Y)
        p.visorX += 0.18f * p.eyeX
        p.visorY += 0.12f * p.eyeY

        p.rootSy = p.rootSy.coerceAtMost(1f)
        p.rootSx = p.rootSx.coerceAtMost(1f)
        p.bellyS = p.bellyS.coerceAtMost(1f)
        p.buttonSx = p.buttonSx.coerceIn(0.05f, 1f)
        val up = min(1f, (-p.liftY).coerceAtLeast(0f) / 72f)
        p.shadowS = p.rootSx * (1f - 0.28f * up)
        p.shadowA = 1f - 0.4f * up
    }

    /**
     * An interruption at [t]: [change] alters the target at once (an event, a gate). The target is composed before and
     * after it, at the same moment, and the difference goes to [inertia], so what is shown starts from where he was and
     * catches the new move up on each part's spring. Nothing to absorb before the first frame, or with the system's
     * animations off (changes are instant then).
     */
    private inline fun interrupt(t: Long, change: () -> Unit) {
        if (!framed || reduced) {
            change()
            return
        }
        val tc = max(t, at)
        arms.keep()
        compose(tc, hourNow, before)
        arms.restore()
        change()
        compose(tc, hourNow, after)
        arms.restore()
        if (inertiaAt != Long.MIN_VALUE && tc > inertiaAt) inertia.step((tc - inertiaAt).toFloat())
        inertiaAt = tc
        val head = before.headDeg - after.headDeg
        for (i in 0 until PoseChannels.COUNT) {
            var jump = PoseChannels.get(before, i) - PoseChannels.get(after, i)
            // A hand on his face rides his head: its own jump is what is left of the arm's after the head's.
            if (i == PoseChannels.ARM_L_DEG && after.armL.front) jump -= head
            inertia.absorb(i, jump)
        }
        inertiaRests = inertia.atRest(Inertia.EPS)
    }

    companion object {
        const val NEVER = Long.MIN_VALUE / 4
        /** A prop fades out, then the next fades in, over this each. */
        const val PROP_FADE_MS = 240f
        /** Push to talk's button glow: this bright, dipping this much of it over a slow breath of this long. */
        const val PTT_GLOW = 0.85f
        const val PTT_BREATH = 0.3f
        const val PTT_BREATH_MS = 3_200
        const val LISTEN_LINE_MS = 250L
        const val BREATH_MS = 4_000
        const val NIGHT_BREATH_MS = 5_000
        /** The breath (motion.md: 2 % over 4 s): 0.98..1 tall, a third of that narrower, toward the feet; never above his pixels. */
        const val BREATH = 0.02f
        const val BREATH_X = 0.0067f
        const val SHUT = 0.12f
        /** Happy eyes (`^ ^`): the painted eyes squeezed to this much less of their height. */
        const val HAPPY = 0.45f
        /** Half lids (sheepish, sorry): this much of the painted eyes shows. */
        const val HALF = 0.55f
        /** Happy eyes sit this much higher (an arc's crown), half lids this much lower (a lid from above), in px. */
        const val HAPPY_LIFT = 2f
        const val HALF_DROP = 2.5f
        const val FACE_MS = 100f
        const val BODY_MS = 350f
        const val TALK_LIFT = 6f
        const val TUCK_MS = 110L
        const val TUCK_DEG = 20f
        /** A press longer than this is a hold (a squish); a shorter one is a tap. */
        const val HOLD_MS = 120L
        const val FLIP_EVERY_MS = 600_000L
        /**
         * The springs of data/bob-ds-v2 performance.md (ui/motion [Feel], shared with the real-time springs): the body's
         * (about 4 % over) and the arms' and button's looser one.
         */
        const val BODY_Z = Feel.BODY_Z
        const val BODY_K = Feel.BODY_K
        const val LOOSE_Z = Feel.FOLLOW_Z
        const val LOOSE_K = Feel.FOLLOW_K
        /** Each breath awake is up to this much longer or shorter, deeper or shallower (seeded). */
        const val BREATH_VARY = 0.08f
        /** A tickle's wiggle (six a second and a bit), and how long it fades once the rub's strokes stop coming. */
        const val WIGGLE_MS = 200f
        const val TICKLE_FADE_MS = 800L
        /** Heard's look up, and a point at a banner (its length and the arm's swing out, degrees). */
        const val HEARD_MS = 900L
        const val POINT_MS = 1_900L
        const val POINT_DEG = 35f
        /** Meet Bob's greeting ([BobDirector.tourMove]): the wave's whole length, its arm swaying inside it (E-34-c). */
        const val TOUR_WAVE_MS = 1_800L
        const val TOUR_WAVE_DEG = 9f
        /** His voice lifts his arms out this far at full voice (degrees); the voice he hears perks his button this far (px). */
        const val ARMS_TALK = 5f
        const val EAR_PERK = 2.5f
        /** A trip: the lean into it at [TRIP_V] (art px a ms) and over (degrees); each step's lift (px). */
        const val TRIP_LEAN = 2f
        const val TRIP_V = 1.6f
        const val STEP = 6f
        /** Gift: the look at the sheet (6 px right, 3 down), held this long; everything is back at rest by [GIFT_MS]. */
        const val GIFT_X = 6f
        const val GIFT_Y = 3f
        const val GIFT_LOOK_MS = 2_400L
        const val GIFT_MS = 2_600L
        /** A gesture's length (the house's `duration-gesture`). */
        const val GESTURE_MS = 650f
        /** SelfiePose: the shot after the crouch; the landing's length; the arms come down this long after the camera goes. */
        const val SHOT_MS = 300L
        const val SELFIE_LAND_MS = 1_100L
        const val ARMS_BACK_MS = 800L
        /**
         * Shrug: the worried eyes lead the body by [SHRUG_FROM]; it is down from [SHRUG_DOWN] (0.62 of a gesture in);
         * half lids from [HALF_FROM]; the droop from [DROOP_FROM]; hope at [HOPE_MS], its look held [HOPE_LOOK_MS]; the
         * whole sorry over by [SORRY_MS]. The eyes look [LOOK_UP] px up, worried and hopeful.
         */
        const val SHRUG_FROM = 280f
        const val SHRUG_DOWN = 683L
        const val HALF_FROM = 440f
        const val DROOP_FROM = 700L
        const val HOPE_MS = 1_280L
        const val HOPE_LOOK_MS = 800L
        const val SORRY_MS = 2_600L
        const val LOOK_UP = 1.5f
        /** RingDance: a beat in step with the ring, calmer from 30 s; an hour at most; the stop's thank-you. */
        const val BEAT_MS = 400L
        const val CALM_MS = 30_000L
        const val CALM_BEAT_MS = 600L
        /** [CALM_MS] in beats of [BEAT_MS]. */
        const val CALM_BEATS = 75.0
        const val RING_MAX_MS = 3_600_000L
        const val RING_STOP_MS = 600L
        /** The got-it nod (and the thank-you after a ring). */
        const val GOT_IT_MS = 400L
        /** The sparkle in his eyes (a wave, a selfie's shot), as their glow. */
        const val SPARKLE = 0.35f
        /** Blinks in conversation: 2 to 4 s apart, whatever the personality (the resting interval is its own, row 16). */
        const val TALK_BLINK_SLOT = 3_000L
        const val TALK_BLINK_JITTER = 1_000f
        const val DOUBLE_BLINK_MS = 380L
        const val DART_SLOT = 1_625L
        const val DART_JITTER = 625f
        /** How long a placed state counts as settled. */
        internal const val SETTLED = 60_000L
    }
}
