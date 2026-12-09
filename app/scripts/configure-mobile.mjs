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
