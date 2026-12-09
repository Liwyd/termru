import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}
val releaseKeystorePath = System.getenv("TERMRU_ANDROID_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }

// Which edition this is: "github" (the default: the APK that Termru publishes
// itself, which updates itself) or "play" (Google Play, which delivers the
// updates; the same switch is the cargo feature `play` and the Vite variable
// VITE_TERMRU_DISTRIBUTION). Only the self-updating edition gets the update
// permission, the installer query, the file provider and the Kotlin plugin
// (src/selfupdate); the Play edition ships without any of them.
val distribution = (System.getenv("TERMRU_DISTRIBUTION")?.takeIf { it.isNotBlank() } ?: "github")
require(distribution.matches(Regex("[a-z0-9_-]+"))) {
    "TERMRU_DISTRIBUTION must be lowercase letters, digits, - or _ (got '$distribution')"
}
val selfUpdates = distribution != "play"

android {
    compileSdk = 37
    buildToolsVersion = "37.0.0"
    ndkVersion = "29.0.14206865"
    namespace = "com.liwyd.termru"
    defaultConfig {
        // Self-hosted sync servers may only offer plain http on a trusted
        // network or behind a VPN. The app warns about it in the sync form;
        // Android must also permit the request in release builds.
        manifestPlaceholders["usesCleartextTraffic"] = "true"
        applicationId = "com.liwyd.termru"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
        buildConfigField("String", "DISTRIBUTION", "\"$distribution\"")
    }
    signingConfigs {
        create("release") {
            releaseKeystorePath?.let { storeFile = file(it) }
            storePassword = System.getenv("TERMRU_ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("TERMRU_ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("TERMRU_ANDROID_KEY_PASSWORD")
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (releaseKeystorePath != null) {
                signingConfig = signingConfigs.getByName("release")
            }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**", "src/selfupdate/**")
                }.files.toTypedArray()
            )
            if (selfUpdates) {
                proguardFile("src/selfupdate/proguard-rules.pro")
            }
        }
    }
    // Native libraries stay page-aligned and uncompressed in the APK and the
    // bundle, so a device with 16 KB pages can map them directly (Google Play
    // requires this from Android 15 on).
    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }
    // The build-type manifests merge with src/main. The self-update parts are
    // added to both build types, and only in the self-updating edition (this is
    // not a product flavor: Tauri's CLI expects its own ABI flavor task names).
    if (selfUpdates) {
        listOf("debug", "release").forEach { buildType ->
            val sourceSet = sourceSets.getByName(buildType)
            sourceSet.manifest.srcFile("src/selfupdate/AndroidManifest.xml")
            sourceSet.java.srcDir("src/selfupdate/java")
            sourceSet.res.srcDir("src/selfupdate/res")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))

// Ship the licenses with the APK without duplicating their source files.
val bundledLicenses = tasks.register<Copy>("bundleLicenses") {
    from(rootProject.file("../../../../../LICENSE"))
    from(rootProject.file("../../../src/assets/fonts/OFL-Geist.txt"))
    from(rootProject.file("../../../../../packaging/linux/IBM-Plex-Mono-OFL.txt"))
    into(layout.buildDirectory.dir("generated/termru-licenses/licenses"))
}
android.sourceSets.getByName("main").assets.srcDir(
    layout.buildDirectory.dir("generated/termru-licenses").get().asFile
)
tasks.named("preBuild").configure { dependsOn(bundledLicenses) }
