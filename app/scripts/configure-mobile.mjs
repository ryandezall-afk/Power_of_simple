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
  if (!xml.includes('android:usesCleartextTraffic')) {
    xml = xml.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"'
    );
    fs.writeFileSync(manifestPath, xml, 'utf8');
    console.log('[configure-mobile] Enabled usesCleartextTraffic in AndroidManifest.xml (for LAN/Tailscale HTTP).');
  } else {
    console.log('[configure-mobile] AndroidManifest.xml already configured.');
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
      if (!existing.includes('setOnApplyWindowInsetsListener')) {
        const pkgMatch = existing.match(/^package\s+[^\r\n]+/m);
        const pkgLine = pkgMatch ? pkgMatch[0] : 'package com.powerofsimple.app';
        const patchedKt = `${pkgLine}

import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.statusBarColor = Color.parseColor("#0B0D19")
    window.navigationBarColor = Color.parseColor("#0B0D19")
    WindowCompat.getInsetsController(window, window.decorView)?.apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }
    val rootView = findViewById<View>(android.R.id.content)
    rootView?.setBackgroundColor(Color.parseColor("#0B0D19"))
    if (rootView != null) {
      ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
        val bars = insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
        WindowInsetsCompat.CONSUMED
      }
    }
  }
}
`;
        fs.writeFileSync(mainActPath, patchedKt, 'utf8');
        console.log('[configure-mobile] Patched MainActivity.kt with WindowInsetsCompat system bar & cutout safe padding.');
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

  // Allow connecting to local LAN / Tailscale HTTP servers
  if (!plist.includes('NSAppTransportSecurity')) {
    const atsBlock = `
	<key>NSAppTransportSecurity</key>
	<dict>
		<key>NSAllowsArbitraryLoads</key>
		<true/>
		<key>NSAllowsLocalNetworking</key>
		<true/>
	</dict>
	<key>NSLocalNetworkUsageDescription</key>
	<string>Power of Simple connects to your self-hosted Docker server agent over your local network or Tailscale.</string>
`;
    plist = plist.replace('</dict>\n</plist>', `${atsBlock}</dict>\n</plist>`);
    console.log('[configure-mobile] Added NSAppTransportSecurity & NSLocalNetworkUsageDescription to Info.plist.');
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
