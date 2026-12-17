plugins {
    id("com.android.application") version "8.13.0" apply false
    id("org.jetbrains.kotlin.android") version "2.2.20" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.20" apply false
    id("org.jetbrains.kotlin.plugin.serialization") version "2.2.20" apply false
    // Renders the box screen on the JVM (layoutlib, no device, no Robolectric): app/src/test/.../ui/BoxScreenShots.kt.
    id("app.cash.paparazzi") version "2.0.0-alpha02" apply false
}
