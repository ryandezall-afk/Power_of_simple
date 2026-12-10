import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tauriDir = path.resolve(__dirname, '..', 'src-tauri');

const target = process.argv[2] || 'all';

function patchAndroid() {
  const manifestPath = path.join(
    tauriDir,
    'gen',
    'android',
    'app',
    'src',
    'main',
    'AndroidManifest.xml'
  );
  if (!fs.existsSync(manifestPath)) {
    console.log('[configure-mobile] AndroidManifest.xml not found, skipping Android patch.');
    return;
  }

  let xml = fs.readFileSync(manifestPath, 'utf8');
  let manifestChanged = false;
  if (!xml.includes('android.permission.CAMERA')) {
    xml = xml.replace(
      '<application',
      '    <uses-permission android:name="android.permission.CAMERA" />\n    <uses-feature android:name="android.hardware.camera" android:required="false" />\n    <application'
    );
    manifestChanged = true;
  }
  if (!xml.includes('android:usesCleartextTraffic')) {
    xml = xml.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"'
    );
    manifestChanged = true;
  }
  if (manifestChanged) {
    fs.writeFileSync(manifestPath, xml, 'utf8');
    console.log('[configure-mobile] Configured AndroidManifest.xml (usesCleartextTraffic + CAMERA permission).');
  } else {
    console.log('[configure-mobile] AndroidManifest.xml already configured.');
  }

  // Verify and enforce Android targetSdk >= 35 and uncompressed 16 KB-aligned jniLibs
  const appGradlePath = path.join(tauriDir, 'gen', 'android', 'app', 'build.gradle.kts');
  if (fs.existsSync(appGradlePath)) {
    let gradle = fs.readFileSync(appGradlePath, 'utf8');
    let gradleChanged = false;

    const targetMatch = gradle.match(/targetSdk\s*=\s*(\d+)/);
    if (targetMatch) {
      const currentTarget = parseInt(targetMatch[1], 10);
      if (currentTarget < 35) {
        gradle = gradle.replace(/targetSdk\s*=\s*\d+/, 'targetSdk = 35');
        gradleChanged = true;
      }
    }

    const compileMatch = gradle.match(/compileSdk\s*=\s*(\d+)/);
    if (compileMatch) {
      const currentCompile = parseInt(compileMatch[1], 10);
      if (currentCompile < 35) {
        gradle = gradle.replace(/compileSdk\s*=\s*\d+/, 'compileSdk = 35');
        gradleChanged = true;
      }
    }

    if (!gradle.includes('useLegacyPackaging')) {
      gradle = gradle.replace(
        /android\s*\{/,
        'android {\n    packaging {\n        jniLibs {\n            useLegacyPackaging = false\n        }\n    }'
      );
      gradleChanged = true;
    }

    if (gradleChanged) {
      fs.writeFileSync(appGradlePath, gradle, 'utf8');
      console.log('[configure-mobile] Updated app/build.gradle.kts (targetSdk >= 35, jniLibs.useLegacyPackaging = false).');
    } else {
      console.log(`[configure-mobile] Verified app/build.gradle.kts (targetSdk=${targetMatch ? targetMatch[1] : 'default'}, 16KB jniLibs packaging).`);
    }
  }

  // Ensure Android 15+ edge-to-edge doesn't let the status bar / camera cutout /
  // gesture navigation bar overlap the WebView by applying WindowInsetsCompat padding
  // on the root content view in MainActivity.kt.
  const javaRoot = path.join(tauriDir, 'gen', 'android', 'app', 'src', 'main', 'java');
  if (fs.existsSync(javaRoot)) {
    const findMainActivity = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = findMainActivity(full);
          if (found) return found;
        } else if (entry.name === 'MainActivity.kt') {
          return full;
        }
      }
      return null;
    };

    const mainActPath = findMainActivity(javaRoot);
    if (mainActPath) {
      const existing = fs.readFileSync(mainActPath, 'utf8');
      if (
        !existing.includes('--native-sat') ||
        !existing.includes('__POS_NATIVE_SECRETS__') ||
        !existing.includes('__POS_HANDLE_BACK__')
      ) {
        const pkgMatch = existing.match(/^package\s+[^\r\n]+/m);
        const pkgLine = pkgMatch ? pkgMatch[0] : 'package com.powerofsimple.app';
        const patchedKt = `${pkgLine}

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class NativeSecretsBridge(private val context: Context) {
  companion object {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "com.powerofsimple.app.secrets"
    private const val PREFS_NAME = "pos_secure_prefs"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
  }

  private fun getOrCreateKey(): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
    if (existing != null) return existing
    val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    keyGen.init(spec)
    return keyGen.generateKey()
  }

  @JavascriptInterface
  fun getSecret(key: String): String? {
    return try {
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val packed = prefs.getString(key, null) ?: return null
      val parts = packed.split(":", limit = 2)
      if (parts.size != 2) return null
      val iv = Base64.decode(parts[0], Base64.NO_WRAP)
      val cipherBytes = Base64.decode(parts[1], Base64.NO_WRAP)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
      String(cipher.doFinal(cipherBytes), Charsets.UTF_8)
    } catch (_: Exception) {
      null
    }
  }

  @JavascriptInterface
  fun setSecret(key: String, value: String): Boolean {
    return try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
      val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
      val encrypted = Base64.encodeToString(cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      prefs.edit().putString(key, "$iv:$encrypted").commit()
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun deleteSecret(key: String): Boolean {
    return try {
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      prefs.edit().remove(key).commit()
    } catch (_: Exception) {
      false
    }
  }
}

class MainActivity : TauriActivity() {
  private var lastTopDp = 0
  private var lastBottomDp = 0
  private var lastLeftDp = 0
  private var lastRightDp = 0
  private var cachedWebView: WebView? = null
  private var backCallback: OnBackPressedCallback? = null

  private fun findWebView(view: View?): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val found = findWebView(view.getChildAt(i))
        if (found != null) return found
      }
    }
    return null
  }

  private fun ensureWebViewSetup(): WebView? {
    val wv = cachedWebView ?: findWebView(window.decorView)?.also {
      cachedWebView = it
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        it.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
      }
      it.addJavascriptInterface(NativeSecretsBridge(this), "__POS_NATIVE_SECRETS__")
    }
    return wv
  }

  private fun pushSafeAreaCss() {
    val wv = ensureWebViewSetup() ?: return
    val js = """
      (function(){
        var r = document.documentElement.style;
        r.setProperty('--native-sat', '\${lastTopDp}px');
        r.setProperty('--native-sab', '\${lastBottomDp}px');
        r.setProperty('--native-sal', '\${lastLeftDp}px');
        r.setProperty('--native-sar', '\${lastRightDp}px');
      })();
    """.trimIndent()
    wv.post { wv.evaluateJavascript(js, null) }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val callback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = ensureWebViewSetup()
        if (wv == null) {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
          return
        }
        wv.evaluateJavascript("(function(){ return typeof window.__POS_HANDLE_BACK__ === 'function' ? Boolean(window.__POS_HANDLE_BACK__()) : false; })()") { result ->
          if (result != "true") {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    }
    backCallback = callback
    onBackPressedDispatcher.addCallback(this, callback)

    // True edge-to-edge transparent system bars so the app background & glass header
    // flow seamlessly behind the phone's time/battery status bar and bottom gesture bar.
    WindowCompat.setDecorFitsSystemWindows(window, false)
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
      window.isStatusBarContrastEnforced = false
    }

    val isNight = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    WindowCompat.getInsetsController(window, window.decorView)?.apply {
      isAppearanceLightStatusBars = !isNight
      isAppearanceLightNavigationBars = !isNight
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      window.decorView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
    }

    val rootView = findViewById<View>(android.R.id.content)
    if (rootView != null) {
      ViewCompat.setOnApplyWindowInsetsListener(rootView) { _, insets ->
        val bars = insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        lastTopDp = Math.ceil((bars.top / density).toDouble()).toInt()
        lastBottomDp = Math.ceil((bars.bottom / density).toDouble()).toInt()
        lastLeftDp = Math.ceil((bars.left / density).toDouble()).toInt()
        lastRightDp = Math.ceil((bars.right / density).toDouble()).toInt()
        pushSafeAreaCss()
        rootView.postDelayed({ pushSafeAreaCss() }, 400)
        rootView.postDelayed({ pushSafeAreaCss() }, 1200)
        insets
      }
    }
  }

  override fun onResume() {
    super.onResume()
    pushSafeAreaCss()
  }
}
`;
        fs.writeFileSync(mainActPath, patchedKt, 'utf8');
        console.log('[configure-mobile] Patched MainActivity.kt with AndroidKeyStore secrets bridge, hardware Back handler, edge-to-edge bars, and autofill.');
      }
    }
  }
}

function patchIOS() {
  const appleDir = path.join(tauriDir, 'gen', 'apple');
  if (!fs.existsSync(appleDir)) {
    console.log('[configure-mobile] gen/apple not found, skipping iOS/iPadOS patch.');
    return;
  }

  // Locate Info.plist under gen/apple/*_iOS/Info.plist
  const entries = fs.readdirSync(appleDir, { withFileTypes: true });
  const iosFolder = entries.find((e) => e.isDirectory() && e.name.endsWith('_iOS'));
  const plistPath = iosFolder
    ? path.join(appleDir, iosFolder.name, 'Info.plist')
    : path.join(appleDir, 'Info.plist');

  if (!fs.existsSync(plistPath)) {
    console.log(`[configure-mobile] Info.plist not found at ${plistPath}`);
    return;
  }

  let plist = fs.readFileSync(plistPath, 'utf8');

  // Allow connecting to local LAN / Tailscale HTTP servers (NSAllowsLocalNetworking)
  if (!plist.includes('NSAppTransportSecurity')) {
    const atsBlock = `
	<key>NSAppTransportSecurity</key>
	<dict>
		<key>NSAllowsLocalNetworking</key>
		<true/>
	</dict>
`;
    plist = plist.replace('</dict>\n</plist>', `${atsBlock}</dict>\n</plist>`);
    console.log('[configure-mobile] Added NSAppTransportSecurity (NSAllowsLocalNetworking = true) to Info.plist.');
  }

  // Local Network permission for connecting to pos-agent on LAN / Tailscale
  if (!plist.includes('NSLocalNetworkUsageDescription')) {
    const localNetBlock = `
	<key>NSLocalNetworkUsageDescription</key>
	<string>Power of Simple connects to your self-hosted Docker server agent over your local network or Tailscale.</string>
`;
    plist = plist.replace('</dict>\n</plist>', `${localNetBlock}</dict>\n</plist>`);
    console.log('[configure-mobile] Added NSLocalNetworkUsageDescription to Info.plist.');
  }

  // Camera permission for QR Sign-In & server pairing scanner
  if (!plist.includes('NSCameraUsageDescription')) {
    const camBlock = `
	<key>NSCameraUsageDescription</key>
	<string>Power of Simple uses the camera to scan Sign-In and server pairing QR codes.</string>
`;
    plist = plist.replace('</dict>\n</plist>', `${camBlock}</dict>\n</plist>`);
    console.log('[configure-mobile] Added NSCameraUsageDescription to Info.plist.');
  }

  // Ensure Universal iPhone + iPad support (UIDeviceFamily 1 = iPhone, 2 = iPad)
  if (!plist.includes('UIDeviceFamily')) {
    const deviceFamilyBlock = `
	<key>UIDeviceFamily</key>
	<array>
		<integer>1</integer>
		<integer>2</integer>
	</array>
`;
    plist = plist.replace('</dict>\n</plist>', `${deviceFamilyBlock}</dict>\n</plist>`);
    console.log('[configure-mobile] Enabled Universal iPhone + iPad support (UIDeviceFamily 1 & 2).');
  }

  fs.writeFileSync(plistPath, plist, 'utf8');

  // Verify all required iOS Info.plist keys are present
  const requiredKeys = [
    'NSCameraUsageDescription',
    'NSLocalNetworkUsageDescription',
    'NSAppTransportSecurity',
    'NSAllowsLocalNetworking',
  ];
  const missingKeys = requiredKeys.filter((k) => !plist.includes(k));
  if (missingKeys.length > 0) {
    throw new Error(`[configure-mobile] Missing required iOS Info.plist keys: ${missingKeys.join(', ')}`);
  }
  console.log('[configure-mobile] Verified required iOS Info.plist permissions and ATS settings.');

  // When building unsigned in CI without `tauri ios build` server, replace the
  // `tauri ios xcode-script` shell phase in project.pbxproj with a no-op since CI
  // pre-builds the frontend (assets/) and Rust staticlib (Externals/arm64/Release/libapp.a).
  if (process.env.CI === 'true') {
    const xcodeproj = entries.find((e) => e.isDirectory() && e.name.endsWith('.xcodeproj'));
    if (xcodeproj) {
      const pbxPath = path.join(appleDir, xcodeproj.name, 'project.pbxproj');
      if (fs.existsSync(pbxPath)) {
        const pbx = fs.readFileSync(pbxPath, 'utf8');
        let patched = false;
        const nextLines = pbx.split('\n').map((line) => {
          if (line.includes('shellScript =') && line.includes('xcode-script')) {
            patched = true;
            return line.replace(
              /shellScript = .*;/,
              'shellScript = "echo \\"Using prebuilt Rust staticlib and web assets from CI\\"\\n";'
            );
          }
          return line;
        });
        if (patched) {
          fs.writeFileSync(pbxPath, nextLines.join('\n'), 'utf8');
          console.log('[configure-mobile] Patched Xcode Build Rust Code phase for unsigned CI build.');
        } else {
          console.warn('[configure-mobile] Warning: did not find xcode-script shellScript line in project.pbxproj');
        }
      }
    }
  }
}

if (target === 'android' || target === 'all') patchAndroid();
if (target === 'ios' || target === 'all') patchIOS();
