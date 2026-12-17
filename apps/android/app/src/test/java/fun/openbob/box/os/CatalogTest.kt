package `fun`.openbob.box.os

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CatalogTest {
    private val everyApp = Catalog.appIds
    private val voice = Catalog.targets(everyApp)

    private fun match(said: String, targets: List<Target> = voice): Pair<String, String?>? =
        Catalog.match(said, targets)?.let { it.target.id to it.value }

    private fun ids(targets: List<Target>, kind: TargetKind? = null): List<String> =
        targets.filter { kind == null || it.kind == kind }.map { it.id }

    @Test
    fun everyTargetHasItsStableIdAndKind() {
        val nav = listOf("home", "back", "close", "recents", "qs", "qs:close", "cancel", "meet", "meet:next", "meet:skip")
        val apps = listOf("app:tasks", "app:time:timers", "app:calendar", "app:media:gallery", "app:music", "app:smarthome", "app:baby", "app:calls",
            "app:media:camera", "app:apps", "app:settings", "app:play:games", "app:play:draw", "app:calm:breathe", "app:time:clock",
            "app:play:stories", "app:family:board", "app:info:weather")
        val settings = listOf("qs:volume", "qs:brightness", "qs:mic", "qs:camera", "qs:wifi", "portal", "dnd", "privacy", "mode", "personality", "night", "ambient",
            "scene", "pin", "unpin", "guest", "photo:delete", "setting:time:world-clocks",
            "setting:family:note", "setting:family:note-delete",
            "setting:clock:bedtime", "setting:clock:wake", "setting:sounds:touch", "setting:sounds:hear")
        assertEquals(nav + apps + settings, ids(Catalog.all))
        assertEquals(nav, ids(Catalog.all, TargetKind.NAV))
        assertEquals(apps, ids(Catalog.all, TargetKind.APP))
        assertEquals(settings, ids(Catalog.all, TargetKind.SETTING))
        assertEquals(apps.toSet(), everyApp)
        assertNull(Catalog.find("mode:silent"))
    }

    /** D40: Timers is app:time:timers now; the old id (saved pins, the server's settings, an old command) still finds it. */
    @Test
    fun anOldIdResolvesToItsNewOne() {
        assertEquals("app:time:timers", Catalog.canonical("app:timers"))
        assertEquals("app:time:timers", Catalog.find("app:timers")?.id)
        assertEquals("app:settings", Catalog.canonical("app:settings"))
        assertTrue(Catalog.ALIASES.values.all { Catalog.find(it) != null })
        assertTrue(Catalog.ALIASES.keys.none { old -> Catalog.all.any { it.id == old } })
    }

    @Test
    fun anAppIsOpenedShownGoneToOrSwitchedToByItsLabel() {
        assertEquals("All apps", Catalog.find("app:apps")!!.label)
        assertEquals(listOf("open all apps", "show all apps", "go to all apps", "switch to all apps"), Catalog.find("app:apps")!!.phrases)
        assertEquals("app:music" to null, match("Bob, switch to Music")) // the plan's own example (section 1)
        assertEquals("app:time:timers" to null, match("switch to timers"))
    }

    /** "switch to" is also how a mode and a scene are named: the app's whole phrase is the longer one, so it wins. */
    @Test
    fun switchToStillNamesAModeOrASceneAndAnAppOfTheSameNameWins() {
        assertEquals("mode" to "push_to_talk", match("switch to push to talk"))
        assertEquals("scene" to "kitchen", match("switch to kitchen"))
        assertEquals("app:media:camera" to null, match("switch to selfie"))
    }

    /** One word on its tile and in the dock ("Smart home" ran past both); voice takes either name. */
    @Test
    fun smartHomeIsLightsOnScreenAndEitherNameByVoice() {
        val lights = Catalog.find("app:smarthome")!!
        assertEquals("Lights", lights.label)
        assertEquals(listOf("open lights", "show lights", "go to lights", "switch to lights", "open smart home", "show smart home",
            "go to smart home", "switch to smart home"), lights.phrases)
        assertEquals("app:smarthome" to null, match("open smart home"))
        assertEquals("app:smarthome" to null, match("switch to lights"))
    }

    /** A tile's title and a dock button hold one line of about eight letters (the gallery measures the pixels). */
    @Test
    fun everyAppsLabelIsShortEnoughForItsTileAndTheDock() {
        for (app in Catalog.all.filter { it.kind == TargetKind.APP }) assertTrue(app.label, app.label.length <= 8)
    }

    @Test
    fun placesAndSettingsHaveNaturalPhrasesInTheFormMatchCompares() {
        assertTrue(Catalog.find("home")!!.phrases.containsAll(listOf("go home", "home screen")))
        assertTrue(Catalog.find("recents")!!.phrases.containsAll(listOf("show recents", "switch apps")))
        assertEquals(listOf("close this", "close app"), Catalog.find("close")!!.phrases) // "close the app"
        assertEquals(listOf("wifi", "wifi settings", "open wifi"), Catalog.find("qs:wifi")!!.phrases) // "Wi-Fi" said as one word
        for (t in Catalog.all) {
            // Portal settings is a tap in Bob's Settings only: voice and the wire never name it.
            assertEquals(t.id, t.id in NO_PHRASE, t.phrases.isEmpty())
            for (p in t.phrases) assertEquals(p, Catalog.normalise(p))
        }
    }

    /** Owner requirement 26: photos, music and timers, the way around and the volume; no selfie, no slideshow switch, no setting. */
    @Test
    fun aGuestGetsThePlacesPhotosMusicTimersAndTheVolumeOnly() {
        assertEquals(setOf("home", "back", "close", "recents", "qs", "qs:close", "cancel", "qs:volume", "app:media:gallery", "app:music", "app:time:timers"),
            Catalog.guestTargets.toSet())
        assertEquals(Catalog.all.filter { it.guest }.map { it.id }, Catalog.guestTargets)
        assertFalse(Catalog.all.any { it.guest && it.gated })
    }

    /** The one rule behind targets(), OsModel.allowed() and OsMachine's refusals. */
    @Test
    fun aTargetIsReachableWhenItsAppIsOnThisBoxAndAGuestMayUseIt() {
        fun reachable(id: String, apps: Set<String>, guest: Boolean): Boolean = Catalog.reachable(Catalog.find(id)!!, apps, guest)
        assertTrue(reachable("app:media:gallery", setOf("app:media:gallery"), guest = true))
        assertFalse(reachable("app:music", setOf("app:media:gallery"), guest = false))
        assertFalse(reachable("app:tasks", everyApp, guest = true))
        assertTrue(reachable("app:tasks", everyApp, guest = false))
        assertTrue(reachable("qs:mic", emptySet(), guest = false))
        assertFalse(reachable("qs:mic", everyApp, guest = true))
        assertTrue(reachable("guest", everyApp, guest = true)) // guest mode's own way out
    }

    @Test
    fun onlyPrivacyAndGuestModeAskFirst() {
        assertEquals(setOf("privacy", "guest"), Catalog.all.filter { it.risk == Risk.CONFIRM }.map { it.id }.toSet())
    }

    @Test
    fun valuesAreDescribedForTheServer() {
        fun spec(id: String): String? = Catalog.find(id)!!.value?.describe()
        assertEquals("0..10", spec("qs:volume"))
        assertEquals("0..100 percent|auto", spec("qs:brightness"))
        assertEquals("on|off", spec("qs:mic"))
        assertEquals("1..720 minutes|on|off|morning", spec("dnd"))
        assertEquals("hands_free|push_to_talk|announce_only|mic_off|silent", spec("mode"))
        assertEquals("on|off|auto", spec("night"))
        assertEquals("conversation|game|video_call|selfie|kitchen|normal", spec("scene"))
        assertEquals("<app>", spec("pin"))
        assertEquals("<name>|on|off", spec("guest"))
        assertNull(spec("qs:wifi"))
        assertNull(spec("app:tasks"))
        assertNull(spec("home"))
    }

    /** Decision D10: never a dead tile. */
    @Test
    fun onlyAppsThatWorkOnThisBoxAreOffered() {
        val targets = Catalog.targets(setOf("app:time:timers", "app:media:gallery"))
        assertEquals(listOf("app:time:timers", "app:media:gallery"), ids(targets, TargetKind.APP))
        assertEquals(ids(Catalog.all, TargetKind.SETTING), ids(targets, TargetKind.SETTING))
        assertEquals(ids(Catalog.all, TargetKind.NAV), ids(targets, TargetKind.NAV))
    }

    /** D-37-e2: "cancel" drops an announced move; a guest may say it too, and it is navigation (never announced itself). */
    @Test
    fun cancelIsAGuestNavTarget() {
        val t = Catalog.find("cancel")!!
        assertEquals(TargetKind.NAV, t.kind)
        assertTrue(t.guest)
        for (said in listOf("cancel", "never mind")) assertEquals(said, "cancel" to null, match(said))
        // Not "stop that" (music, a ringing timer) nor "that's not right" (a correction of Bob's answer).
        assertEquals(listOf("cancel", "never mind"), t.phrases)
    }

    @Test
    fun guestModeOffersOnlyGuestTargetsAndItsOwnWayOut() {
        assertEquals(setOf("home", "back", "close", "recents", "qs", "qs:close", "cancel", "qs:volume", "app:media:gallery", "app:music", "app:time:timers",
            "guest"), ids(Catalog.targets(everyApp, guest = true)).toSet())
        assertEquals(listOf("app:media:gallery"), ids(Catalog.targets(setOf("app:media:gallery", "app:tasks"), guest = true), TargetKind.APP))
    }

    @Test
    fun aliasesAddPhrasesLowercaseTrimmedAndOnce() {
        val edits = CommandEdits(aliases = mapOf("app:music" to listOf("  Tunes ", "OPEN MUSIC", "tunes", "Play some tunes, please!", "bob")))
        val targets = Catalog.targets(everyApp, edits)
        val music = targets.single { it.id == "app:music" }
        assertEquals(listOf("open music", "show music", "go to music", "switch to music", "tunes", "play some tunes"), music.phrases)
        assertEquals("app:music" to null, match("Tunes!", targets))
    }

    @Test
    fun aSwitchedOffCommandKeepsItsTileButLeavesVoice() {
        val targets = Catalog.targets(everyApp, CommandEdits(aliases = mapOf("app:music" to listOf("tunes")), disabled = setOf("app:music")))
        assertEquals(emptyList<String>(), targets.single { it.id == "app:music" }.phrases)
        val wire = Catalog.wire(targets)
        assertFalse(wire.contains("app:music"))
        assertTrue(wire.contains("app:media:gallery"))
        assertNull(match("open music", targets))
        assertNull(match("tunes", targets))
    }

    @Test
    fun aPhraseMatchesExactlyWhateverTheCaseFillersAndPunctuation() {
        assertEquals("home" to null, match("Go home!"))
        assertEquals("app:tasks" to null, match("open tasks please"))
        assertEquals("app:calendar" to null, match("Hey Bob, open the calendar."))
        assertEquals("app:smarthome" to null, match("show my smart home"))
        assertEquals("qs:wifi" to null, match("Open Wi-Fi"))
        assertEquals("recents" to null, match("bob switch apps"))
        assertEquals("close" to null, match("Close the app"))
        assertEquals("close" to null, match("close this"))
    }

    @Test
    fun aValueMayFollowThePhrase() {
        assertEquals("qs:volume" to "4", match("volume 4"))
        assertEquals("qs:volume" to "7", match("Set the volume to 7."))
        assertEquals("qs:volume" to "4", match("volume four")) // the on-device recogniser writes numbers as words
        assertEquals("qs:volume" to "0", match("volume zero"))
        assertEquals("dnd" to "30", match("do not disturb for 30 minutes"))
        assertEquals("dnd" to "45", match("Do not disturb for forty-five minutes"))
        assertEquals("dnd" to "25", match("do not disturb for twenty five minutes"))
        assertEquals("dnd" to "60", match("do not disturb for an hour"))
        assertEquals("dnd" to "120", match("do not disturb for 2 hours"))
        assertEquals("dnd" to "off", match("do not disturb off"))
        assertEquals("dnd" to "morning", match("Do not disturb until morning"))
        assertEquals("qs:brightness" to "50", match("brightness 50%"))
        assertEquals("qs:brightness" to "100", match("brightness one hundred percent"))
        assertEquals("qs:brightness" to "100", match("brightness a hundred"))
        assertEquals("qs:brightness" to "75", match("set brightness to seventy five"))
        assertEquals("qs:brightness" to "auto", match("brightness auto"))
        assertEquals("qs:mic" to "off", match("mic off"))
        assertEquals("night" to "auto", match("night mode auto"))
        assertEquals("mode" to "push_to_talk", match("switch to push to talk"))
        assertEquals("mode" to "hands_free", match("Switch to hands-free"))
        assertEquals("mode" to "silent", match("mode silent"))
        assertEquals("scene" to "kitchen", match("switch to kitchen"))
        assertEquals("scene" to "video_call", match("scene video call"))
        // Plan section 9's voice (E-9.1-a): each scene phrase sets its scene.
        assertEquals("scene" to "kitchen", match("Bob, kitchen mode"))
        assertEquals("scene" to "game", match("game mode"))
        assertEquals("scene" to "normal", match("normal mode"))
        assertEquals("night" to null, match("night mode"))
        assertEquals("pin" to "app:smarthome", match("pin smart home"))
        assertEquals("unpin" to "app:music", match("unpin music"))
        assertEquals("guest" to "Grandma", match("guest mode for grandma"))
        assertEquals("guest" to "Aunt Sue", match("guest aunt sue"))
    }

    @Test
    fun onAndOffMayGoUnsaidButOtherValuesMayNot() {
        assertEquals("qs:mic" to null, match("mic"))
        assertEquals("privacy" to null, match("privacy mode"))
        assertEquals("guest" to null, match("guest mode"))
        assertEquals("dnd" to null, match("do not disturb"))
        assertNull(match("volume"))
        assertNull(match("switch to"))
        assertNull(match("pin"))
        assertNull(match("night mode tomorrow"))
    }

    @Test
    fun aValueOutsideItsRangeIsNoMatch() {
        assertNull(match("volume 11"))
        assertNull(match("volume eleven"))
        assertNull(match("do not disturb for 0 minutes"))
        assertNull(match("do not disturb for 13 hours"))
        assertNull(match("do not disturb for minutes"))
        assertNull(match("brightness 150"))
        assertNull(match("mode disco"))
        assertNull(match("pin the moon"))
        assertNull(match("volume 4 5"))
    }

    /** One number word or a proper compound; never a sum of words. */
    @Test
    fun numberWordsAreOneWordOrAProperCompound() {
        assertNull(match("volume four five"))
        assertNull(match("volume two two"))
        assertNull(match("do not disturb for twenty twenty minutes"))
        assertNull(match("do not disturb for five twenty minutes"))
        assertNull(match("do not disturb for twenty zero minutes"))
        assertNull(match("brightness hundred hundred"))
        assertNull(match("brightness one hundred hundred"))
        assertEquals("dnd" to "40", match("do not disturb for forty minutes"))
        assertEquals("dnd" to "1", match("do not disturb for a minute"))
        assertEquals("dnd" to "105", match("do not disturb for one hundred five minutes"))
    }

    @Test
    fun neverFuzzy() {
        assertNull(match("go hom"))
        assertNull(match("open task"))
        assertNull(match("please go home now"))
        assertNull(match("open tasks today")) // an app takes no value by voice
        assertNull(match(""))
        assertNull(match("Please, Bob!"))
        assertNull(match("pin baby", Catalog.targets(setOf("app:music")))) // only apps on this box
    }

    @Test
    fun aPhraseTwoTargetsShareMatchesNeither() {
        val targets = Catalog.targets(everyApp, CommandEdits(aliases = mapOf("app:music" to listOf("relax"), "app:media:gallery" to listOf("relax"))))
        assertNull(match("relax", targets))
        assertEquals("app:music" to null, match("open music", targets))
    }

    @Test
    fun theLongerPhraseWins() {
        assertEquals("guest" to "off", match("guest mode off")) // not a guest named "Mode Off"
        val targets = Catalog.targets(everyApp, CommandEdits(aliases = mapOf("guest" to listOf("open"))))
        assertEquals("app:tasks" to null, match("open tasks", targets)) // not guest mode for "Tasks"
    }

    @Test
    fun theVoiceCatalogIsCompactJsonOfIdLabelPhrasesRiskAndValue() {
        val wire = Catalog.wire(voice)
        // Portal settings, a photo's removal, the world clocks, bedtime, wake-up, a note's removal and the Sounds page have no phrase: the wire never names them.
        assertEquals(ids(voice) - NO_PHRASE,
            Json.parseToJsonElement(wire).jsonArray.map { it.jsonObject["id"]!!.jsonPrimitive.content })
        assertTrue(wire, wire.contains("""{"id":"qs:volume","label":"Volume","phrases":["volume","set volume"],"value":"0..10"}"""))
        assertTrue(wire, wire.contains("""{"id":"home","label":"Home","phrases":["go home","home screen","home"]},"""))
        val privacy = """{"id":"privacy","label":"Privacy","phrases":["privacy","privacy mode"],"risk":"confirm","value":"on|off"}"""
        assertTrue(wire, wire.contains(privacy))
        val note = """{"id":"setting:family:note","label":"Leave a note","phrases":["leave a note"],"value":"Everyone|Mum|Dad|Kids: <note>"}"""
        assertTrue(wire, wire.contains(note))
    }

    @Test
    fun theDefaultVoiceCatalogStaysWellInsideTheWiresSixKilobytes() {
        // The server takes a ui_catalog up to 6 KB (UI_CATALOG_LIMIT_BYTES); the base catalog stays well under it so
        // the household's aliases have room — Catalog.fit drops them one by one from the end until the whole message
        // fits. Meet Bob's three targets (plan section 34) cost about 170 B of that room, so the line is 4.8 KB now:
        // still 1.3 KB for aliases before the hard limit, which CatalogWireFixtureTest asserts on the whole message.
        val bytes = Catalog.wire(voice).toByteArray(Charsets.UTF_8).size
        println("voice catalog: $bytes bytes")
        assertTrue("$bytes bytes", bytes < 4800)
    }

    /** D-25.2-c: the web's voice commands reach the wire catalog: an alias joins its target, a disabled target is left out. */
    @Test
    fun theWireCatalogCarriesTheWebsAliasesAndLeavesDisabledTargetsOut() {
        val m = OsModel(enabledApps = Catalog.appIds, voiceCommands = VoiceCommands(mapOf("app:time:clock" to listOf("What time?")), setOf("app:calendar")))
        val (wire, dropped) = Catalog.fit(m.enabledApps, m.voiceEdits)
        val byId = Json.parseToJsonElement(wire).jsonArray.associate { it.jsonObject["id"]!!.jsonPrimitive.content to it.jsonObject }
        assertEquals(0, dropped)
        assertTrue(byId.getValue("app:time:clock")["phrases"]!!.jsonArray.map { it.jsonPrimitive.content }.contains("what time"))
        assertFalse(byId.containsKey("app:calendar"))
        assertTrue(byId.containsKey("app:tasks"))
    }

    /** D-25.2-c: aliases that would pass the server's 6 KB limit are dropped from the end (by target id), and only counted. */
    @Test
    fun aliasesPastTheCatalogLimitAreDroppedDeterministically() {
        val many = Catalog.appIds.sorted().associateWith { id -> (1..5).map { n -> "${id.replace(Regex("[^a-z]"), " ")} extra phrase $n" } }
        val edits = CommandEdits(aliases = many)
        val (wire, dropped) = Catalog.fit(Catalog.appIds, edits)
        assertTrue(dropped > 0)
        assertTrue(`fun`.openbob.box.wire.Messages.uiCatalog(wire) != null)
        assertEquals(Catalog.fit(Catalog.appIds, edits), Catalog.fit(Catalog.appIds, CommandEdits(aliases = many.toList().reversed().toMap())))
        assertTrue(wire.contains(Catalog.normalise(many.getValue(many.keys.first()).first())))
    }

    /** D-25.2-c2: only aliases that would reach the wire count as dropped: never a duplicate, a disabled or an absent target's. */
    @Test
    fun onlyAliasesThatWouldReachTheWireCountAsDropped() {
        val edits = CommandEdits(
            aliases = mapOf(
                "app:music" to listOf("tunes", "Tunes!", "tunes", "Open music"),
                "app:calendar" to listOf("dates"),
                "app:tasks" to listOf("chores"),
            ),
            disabled = setOf("app:calendar"),
        )
        val (wire, dropped) = Catalog.fit(Catalog.appIds - "app:tasks", edits) { false }
        assertEquals(1, dropped)
        assertFalse(wire.contains("tunes"))
    }

    /** D-40.4-e: "turn on the slideshow" opens Photos at its slideshow; the idle slideshow setting has its own words. */
    @Test
    fun theSlideshowIsThePhotosSlideshowAndTheIdleOneHasItsOwnWords() {
        assertEquals("app:media:gallery" to "slideshow", match("Hey Bob, turn on the slideshow"))
        assertEquals("app:media:gallery" to "slideshow", match("start the slideshow"))
        assertEquals("app:media:gallery" to null, match("open photos"))
        assertEquals("ambient" to null, match("slideshow when idle"))
        assertEquals("ambient" to "off", match("slideshow when idle off"))
        assertEquals("Idle slideshow", Catalog.find("ambient")!!.label)
        // D-40.4-e3: a page may follow the app's name; a photo's page still fits; stopping it never reaches the idle switch.
        assertEquals("app:media:gallery" to "slideshow", match("open photos slideshow"))
        assertTrue(Catalog.accepts(Catalog.find("app:media:gallery")!!, "photo:abc123"))
        assertEquals("back" to null, match("stop the slideshow"))
        assertEquals("back" to null, match("turn off the slideshow"))
        assertFalse("slideshow" in Catalog.find("ambient")!!.phrases)
    }

    private companion object {
        /** The tap-only targets: voice and the wire never name them. */
        val NO_PHRASE = setOf(Catalog.PORTAL, Catalog.PHOTO_DELETE, WorldClocks.TARGET, FamilyBoard.DELETE, Catalog.BEDTIME, Catalog.WAKE,
            Catalog.TOUCH_SOUNDS, Catalog.HEAR)
    }
}
