# Power of Simple — Native App Build & Install Guide

Power of Simple is a single **Tauri v2** codebase that compiles into real native apps for **Windows PC**, **macOS**, **Android**, and **iPhone / iPad**.

---

## 1. Triggering Automated Builds (GitHub Actions)

The workflow at `.github/workflows/build-apps.yml` builds all 4 platforms in parallel in the cloud — no need to install Rust, Android Studio, or Xcode on your Windows PC.

### Option A: Create a Downloadable GitHub Release (Recommended)
Push your repo to GitHub and push a version tag:
```bash
git add .
git commit -m "Add Neon Glassmorphic UI and native multi-platform builds"
git push origin main
git tag v0.1.0
git push origin v0.1.0
```
GitHub Actions will automatically build all 4 platforms and publish them under **Releases → v0.1.0**.

### Option B: Manual On-Demand Build
1. Open your GitHub repository → **Actions** tab.
2. Select **Build Native Apps (Windows, macOS, Android, iOS & iPadOS)**.
3. Click **Run workflow**.
4. When finished, download any platform installer from the **Artifacts** section at the bottom of the run.

---

## 2. Installing on Each Device

### Windows PC (`.exe` / `.msi`)
1. Download `Power of Simple_0.1.0_x64-setup.exe` (or `.msi`) from GitHub Releases / Artifacts.
2. Double-click to install (if SmartScreen prompts for an unsigned personal build, click **More info → Run anyway**).
3. Launch **Power of Simple** from the Start Menu and pair with your server (`http://<your-server-ip>:8420` or your Tailscale HTTPS URL).

### macOS (`.dmg`)
1. Download `Power of Simple_0.1.0_aarch64.dmg`.
2. Open the `.dmg` and drag **Power of Simple** into **Applications**.
3. On first launch, right-click → **Open** (or allow in **System Settings → Privacy & Security**).

### Android Phone & Tablet (`.apk`)
1. Download `PowerOfSimple-android-arm64.apk` directly onto your Android device.
2. Tap the `.apk` to install (allow **Install unknown apps** for your browser/Files app if prompted).
3. Open **Power of Simple** and pair using your server URL or QR code.

### iPhone & iPad (`.ipa` — Universal App)
The CI builds a Universal `.ipa` (`PowerOfSimple-iOS-iPadOS-unsigned.ipa`) that supports both **iPhone** and **iPad** layouts natively:
- **Free Sideloading (No $99 Apple Developer Account needed):**
  - Use **AltStore** or **Sideloadly** on your PC/Mac to install `PowerOfSimple-iOS-iPadOS-unsigned.ipa` onto your iPhone and iPad using your regular Apple ID.
  - AltStore automatically refreshes the app over Wi-Fi every 7 days.
- **TestFlight / Permanent Install (With Apple Developer Account):**
  - Open the project on your Mac (`npm run tauri -- ios init && node scripts/configure-mobile.mjs ios && npm run tauri -- ios build`), sign with your Apple Team ID in Xcode, and upload to **TestFlight** so you can install on your iPhone and iPad with 1 tap.
