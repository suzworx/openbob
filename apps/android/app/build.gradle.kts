import java.awt.Color as AwtColor
import java.awt.Font as AwtFont
import java.awt.RenderingHints
import java.awt.image.BufferedImage
import javax.imageio.ImageIO
import org.gradle.api.artifacts.type.ArtifactTypeDefinition

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("app.cash.paparazzi")
}

// -PbobLocal=true: a separate test Bob for proving server work on a real Portal against the PC's own server
// (npm run portal:local, decision D35). Its own package beside the household's Bob, its own label, the PC's server
// through `adb reverse` (cleartext to 127.0.0.1 and localhost only), and none of production Bob's device roles: no HOME,
// no boot or crash relaunch, no control service (so no screensaver guard and no fights over the screen). A debug build
// only (its driver for portal:shots and its network config live in src/debug), built into app/build-local so its APK
// never stands where npm run install:device and portal:install look for the household's Bob.
val local = (project.findProperty("bobLocal") as String?) == "true"
if (local) layout.buildDirectory.set(layout.projectDirectory.dir("build-local"))

android {
    namespace = "org.openbob.box"
    compileSdk = 36

    defaultConfig {
        applicationId = if (local) "org.openbob.box.local" else "org.openbob.box"
        // Android 9: every Meta Portal, and most tablets still in a drawer.
        minSdk = 28
        targetSdk = 36
        // A release sets both (scripts/release.mjs); versionCode must rise every release.
        versionCode = (project.findProperty("bobVersionCode") as String?)?.toInt() ?: 1
        versionName = (project.findProperty("bobVersionName") as String?) ?: "0.1.0"
        // The device socket. Override with -PbobServer=wss://host/v2/cardputer for a dev server.
        val server = (project.findProperty("bobServer") as String?)
            ?: if (local) "ws://127.0.0.1:7444/v2/cardputer" else "wss://api.heybob.xyz/v2/cardputer"
        buildConfigField("String", "SERVER_URL", "\"$server\"")
        // The local test build's sums at the grown-up gate are a driven run's (MainActivity), so portal:shots --live can answer them.
        buildConfigField("boolean", "LOCAL", local.toString())
        manifestPlaceholders["bobLabel"] = if (local) "Bob (local)" else "@string/app_name"
        // Production Bob's device roles (AndroidManifest.xml): off in the local build.
        manifestPlaceholders["bobDeviceRoles"] = (!local).toString()
        manifestPlaceholders["bobNetworkConfig"] = if (local) "@xml/network_local" else "@xml/network_debug"
        ndk {
            // -PbobAbi=<abi> builds for one ABI only: a smaller APK, for the upload limit of a release.
            abiFilters += (project.findProperty("bobAbi") as String?)?.let(::listOf) ?: listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }

    // Release signing only from the environment, never git: BOB_ANDROID_KEYSTORE (a path) switches it on, and the
    // three passwords and alias come with it. Without it a release build is unsigned; debug builds keep the debug key.
    val keystore = providers.environmentVariable("BOB_ANDROID_KEYSTORE").orNull
    if (keystore != null) {
        signingConfigs.create("release") {
            storeFile = file(keystore)
            storePassword = providers.environmentVariable("BOB_ANDROID_KEYSTORE_PASSWORD").orNull
            keyAlias = providers.environmentVariable("BOB_ANDROID_KEY_ALIAS").orNull
            keyPassword = providers.environmentVariable("BOB_ANDROID_KEY_PASSWORD").orNull
        }
    }

    ndkVersion = "27.2.12479018"
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/wakeAssets"))
    androidResources {
        noCompress += "tflite"
    }

    buildTypes {
        release {
            // R8 off today. If it is ever turned on, proguard-rules.pro keeps BoxModel's member names: its toString
            // redacts the person's words by field name, and renamed fields would print them raw.
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlin {
        jvmToolchain(17)
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
        // The real merged resources (the rig art in drawable-nodpi among them) for Robolectric tests that compose the
        // whole shell (ShellImmersiveTest), where painterResource must find each rig part. The flag is module-wide (AGP has
        // no per-class switch), so every unit test runs against the same merged resources the app ships.
        unitTests.isIncludeAndroidResources = true
        // Several tests compose the whole shell, and a JVM that has already run a few crosses Gradle's 512 m default: the
        // E-4.3-c merge gate died with OutOfMemoryError inside a recomposition (NightClockBannerTest, 2026-12-03), and the
        // full suite then filled 3 g in the same place, with ShadowTrace's per-JVM section deque and each activity's
        // recomposer still growing. Recycle the JVM every 25 test classes, with 2 g for the classes it holds.
        unitTests.all { it.maxHeapSize = "2g"; it.forkEvery = 25 }
    }
}

// Wake models are synced in at build time (Sync, so a model removed from disk leaves the APK too), never committed here: the Apache-2.0 "Alexa" model from the
// firmware's library, and "Hey Bob" only when the git-ignored private test copy exists
// (data/wake-test/hey_bob.tflite at the repo root, or -PbobWakeModel=<path>); its reuse rights are
// unclear (docs/cardputer/hey-bob-model-inspection.md), so it stays out of git and out of shared builds.
// A roll-forward build runs in a temporary worktree whose root has no git-ignored data/: -PbobRepo=<main checkout>
// points both model tasks at the checkout that does (scripts/release.mjs --ref).
val bobRepo = (project.findProperty("bobRepo") as String?)?.let(::file) ?: rootDir.resolve("../..")
val copyWakeModels by tasks.registering(Sync::class) {
    val repo = bobRepo
    from(repo.resolve("apps/cardputer/lib/wake_models")) { include("alexa.tflite") }
    val bob = (project.findProperty("bobWakeModel") as String?)?.let(::file) ?: repo.resolve("data/wake-test/hey_bob.tflite")
    if (bob.exists()) from(bob) { rename { "hey_bob.tflite" } }
    else logger.warn("WARNING: no Hey Bob wake model at ${bob.normalize()}, so this APK wakes on \"Alexa\". " +
        "Pass -PbobWakeModel=<main checkout>/data/wake-test/hey_bob.tflite (apps/android/README.md)")
    into(layout.buildDirectory.dir("generated/wakeAssets/wake"))
}
// The wake word's second stage: Vosk's small English model (Apache-2.0, ~68 MB unpacked), git-ignored at
// data/vosk/vosk-model-small-en-us-0.15 (from alphacephei.com/vosk/models). Builds without it run stage one only.
val copyVoskModel by tasks.registering(Sync::class) {
    val vosk = bobRepo.resolve("data/vosk/vosk-model-small-en-us-0.15")
    if (vosk.exists()) from(vosk) { exclude("README") }
    else logger.warn("WARNING: no Vosk model at ${vosk.normalize()}, so this APK has no second-stage wake check. " +
        "Copy data/vosk from the main checkout (apps/android/README.md)")
    into(layout.buildDirectory.dir("generated/wakeAssets/vosk"))
}
tasks.named("preBuild") { dependsOn(copyWakeModels, copyVoskModel) }

// Every box state rendered on the JVM at the Portal's 1280 x 800 / 160 dpi (src/test/.../ui/BoxScreenShots.kt, Paparazzi):
// the unit tests write the PNGs to build/bob-screens; this adds a contact sheet and the six-frame strips of Bob's moves
// (strip-<move>.png from strip-<move>-<n>.png, plus his eyes at 3x through the blink), and copies all of it to the
// git-ignored data/portal/qa/v2 at the repo root (-PbobScreensOut=<dir> from a worktree).
val bobScreensDir = layout.buildDirectory.dir("bob-screens")
// Paparazzi puts layoutlib's real android.* ahead of the mockable android.jar on every unit test's classpath, where a
// plain Log call would need layoutlib's natives. So the box's JVM tests run without layoutlib and without the renders,
// and the renders run in their own task with Paparazzi's full classpath and settings.
val renders = "*Shots"
val layoutlib = Regex("layoutlib-\\d.*\\.jar")
// The wake check's noise evaluation (WakeNoiseEvalTest) runs the real Vosk on the JVM: the desktop build of the same
// org.vosk API, ahead of the Android AAR's classes (whose JNA binding names an Android-only library).
val voskDesktop by configurations.creating
// After AGP and Paparazzi have set the unit test task's classpath (both do it in their own afterEvaluate).
afterEvaluate {
    tasks.named<Test>("testDebugUnitTest") {
        extra["paparazziClasspath"] = classpath
        classpath = voskDesktop + classpath.filter { !layoutlib.matches(it.name) }
        filter { excludeTestsMatching(renders) }
        systemProperty("bob.repo", rootDir.resolve("../..").absolutePath)
        // -Pbob.shots: the tests that save evidence PNGs into docs/ write them; routine runs never change tracked files.
        if (project.hasProperty("bob.shots")) {
            systemProperty("bob.shots", "1")
            outputs.upToDateWhen { false }
        }
        // DebugBusTest plays portal:shots' scenarios: a change to one alone reruns the tests.
        inputs.dir("../scripts/scenarios").withPropertyName("osShotsScenarios").withPathSensitivity(PathSensitivity.RELATIVE)
    }
}
val bobScreensTest by tasks.registering(Test::class) {
    description = "Renders every Bob box state at 1280 x 800 / 160 dpi into build/bob-screens (Paparazzi)."
    val unit = tasks.named<Test>("testDebugUnitTest").get()
    dependsOn(unit.taskDependencies)
    testClassesDirs = unit.testClassesDirs
    classpath = unit.extra["paparazziClasspath"] as FileCollection
    javaLauncher.set(unit.javaLauncher)
    filter { includeTestsMatching(renders) }
    outputs.dir(bobScreensDir)
    outputs.upToDateWhen { false }
    // Paparazzi's settings as the plugin gives its own test task: the module's resources and dirs, plus layoutlib's
    // unzipped runtime and resources (the plugin's own configurations and unzip transform).
    fun unzipped(name: String) = configurations.getByName(name).incoming.artifactView {
        attributes { attribute(ArtifactTypeDefinition.ARTIFACT_TYPE_ATTRIBUTE, ArtifactTypeDefinition.DIRECTORY_TYPE) }
    }.files
    val runtime = unzipped("layoutlibRuntime")
    val resources = unzipped("layoutlibResources")
    inputs.files(runtime, resources)
    doFirst {
        project.delete(bobScreensDir)
        jvmArgs(unit.jvmArgs)
        systemProperties(unit.systemProperties)
        systemProperty("paparazzi.layoutlib.runtime.root", runtime.singleFile.absolutePath)
        systemProperty("paparazzi.layoutlib.resources.root", resources.singleFile.absolutePath)
        systemProperty("paparazzi.test.record", false)
        systemProperty("paparazzi.test.verify", false)
        // The renders' clocks read the fixed CLOCK_AT (ShotClock.kt) in one zone on every machine.
        systemProperty("user.timezone", "UTC")
    }
}
val bobScreens by tasks.registering {
    dependsOn(bobScreensTest)
    val shots = bobScreensDir.map { it.asFile }
    val out = (project.findProperty("bobScreensOut") as String?)?.let(::file) ?: rootDir.resolve("../../data/portal/qa/v2")
    doLast {
        val dir = shots.get()
        val all = dir.listFiles { f -> f.extension == "png" && f.name != "contact-sheet.png" }.orEmpty().sortedBy { it.name }
        val states = all.filterNot { it.name.startsWith("strip-") }
        val cols = 4
        val (tw, th, label) = Triple(640, 400, 40)
        val sheet = BufferedImage(cols * tw, (states.size + cols - 1) / cols * (th + label), BufferedImage.TYPE_INT_RGB)
        sheet.createGraphics().apply {
            setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC)
            setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON)
            color = AwtColor(0x0E2A3D)
            fillRect(0, 0, sheet.width, sheet.height)
            font = AwtFont(AwtFont.SANS_SERIF, AwtFont.BOLD, 22)
            states.forEachIndexed { i, f ->
                val x = i % cols * tw
                val y = i / cols * (th + label)
                drawImage(ImageIO.read(f), x, y, tw, th, null)
                color = AwtColor(0xFFFDF6)
                drawString(f.nameWithoutExtension, x + 14, y + th + 28)
            }
            dispose()
        }
        ImageIO.write(sheet, "png", dir.resolve("contact-sheet.png"))
        // Each move's frames side by side at 1:1, cropped to Bob: centred (his rig's canvas at 400,145), asleep at night
        // (0.86x, feet at 712), or on his way beside a card; the blink also as his eyes at 3x (the visor at 160,91 on his
        // canvas).
        val frame = Regex("strip-(.+)-(\\d+)\\.png")
        val moves = all.filter { frame.matches(it.name) }.groupBy { frame.find(it.name)!!.groupValues[1] }
        fun strip(name: String, frames: List<File>, box: List<Int>, zoom: Int) {
            val (x0, y0, w, h) = box
            val gap = 8
            val image = BufferedImage(frames.size * (w * zoom + gap) - gap, h * zoom, BufferedImage.TYPE_INT_RGB)
            image.createGraphics().apply {
                color = AwtColor(0x0E2A3D)
                fillRect(0, 0, image.width, image.height)
                frames.forEachIndexed { i, f -> drawImage(ImageIO.read(f).getSubimage(x0, y0, w, h), i * (w * zoom + gap), 0, w * zoom, h * zoom, null) }
                dispose()
            }
            ImageIO.write(image, "png", dir.resolve("strip-$name.png"))
        }
        for ((name, files) in moves) {
            val frames = files.sortedBy { frame.find(it.name)!!.groupValues[2].toInt() }
            // A trip goes from the middle to beside a card (his body at x 384): a crop wide enough for both.
            val box = when (name) {
                "sleep" -> listOf(400, 280, 480, 460)
                "trip" -> listOf(150, 100, 760, 560)
                else -> listOf(380, 120, 520, 540)
            }
            strip(name, frames, box, 1)
            if (name == "blink") strip("blink-eyes", frames, listOf(550, 226, 180, 90), 3)
        }
        project.copy { from(dir); into(out) }
        logger.lifecycle("bobScreens: ${states.size} states, ${moves.size} move strips -> ${out.normalize()}")
    }
}

dependencies {
    implementation("org.tensorflow:tensorflow-lite:2.16.1")
    implementation("com.alphacephei:vosk-android:0.3.75@aar")
    implementation("net.java.dev.jna:jna:5.13.0@aar")
    val composeBom = platform("androidx.compose:compose-bom:2025.09.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // The selfie: the front camera's live preview and one still photo.
    val camerax = "1.6.2"
    implementation("androidx.camera:camera-camera2:$camerax")
    implementation("androidx.camera:camera-lifecycle:$camerax")
    implementation("androidx.camera:camera-view:$camerax")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    // AccessibilityCostTest: the real AndroidComposeView with an accessibility service on, as the Portal always has.
    testImplementation("org.robolectric:robolectric:4.14.1")
    // SlideshowImmersiveTest: the slideshow page under a test clock (the Compose test rule on Robolectric; the test
    // registers its own host activity, so nothing test-only reaches the APK's manifest).
    testImplementation("androidx.compose.ui:ui-test-junit4")
    voskDesktop("com.alphacephei:vosk:0.3.45")
    voskDesktop("net.java.dev.jna:jna:5.13.0")
}
