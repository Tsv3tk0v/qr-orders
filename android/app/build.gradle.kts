plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Постоянният ключ идва от GitHub (тайна ANDROID_SIGNING, виж .github/workflows/android.yml).
// Без него се подписва с временен ключ за проба: такъв APK не може да обнови друг.
val keystoreFile: String? = System.getenv("ANDROID_KEYSTORE_FILE")
val buildNo = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

android {
    namespace = "bg.qrorders.device"
    compileSdk = 35
    defaultConfig {
        applicationId = "bg.qrorders.device"
        minSdk = 24          // Android 7 — повечето евтини таблети и Android TV кутии
        targetSdk = 35
        versionCode = buildNo  // расте с всяка версия, иначе Android отказва обновяване
        versionName = "1.1.$buildNo"
    }
    signingConfigs {
        if (keystoreFile != null) create("release") {
            storeFile = file(keystoreFile)
            storeType = "pkcs12"
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = "qr"
            keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
}
