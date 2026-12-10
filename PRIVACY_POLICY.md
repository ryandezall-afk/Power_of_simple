# Privacy Policy — Power of Simple

**Last Updated:** December 10, 2026

Power of Simple ("the App") is a self-hosted server management client built for Android, iOS, iPadOS, Linux, macOS, and Windows. Your privacy is fundamental to how the App works: **we do not collect, store, sell, or transmit your personal data to any developer-operated servers or third parties.**

---

## 1. Zero Third-Party Analytics, Ads, or Tracking
- **No Analytics or Telemetry:** The App does not include Google Analytics, Firebase, crash-reporting SDKs, advertising SDKs, or behavioral tracking libraries.
- **No Accounts with Us:** You do not create an account with the developers of Power of Simple. Authentication happens strictly between your device and your own self-hosted `pos-agent` server.
- **No Data Sharing:** Because we do not collect user data, no personal or usage data is ever sold, rented, or shared with third parties.

---

## 2. Direct Device-to-Server Communication
- **User-Owned Servers Only:** All server metrics, Docker container controls, storage browsing, download management, and security diagnostics communicate **directly** between your device and the `pos-agent` server URL you configure (for example, over your local Wi-Fi/LAN, private Tailscale/VPN, or your own HTTPS domain).
- **No Cloud Relay:** The developers do not operate any proxy, relay, or intermediary server that sees your traffic, credentials, or server contents.
- **Offline Demo Mode:** When you use Demo Mode, the App runs 100% locally on your device using synthetic sample data and makes zero network requests.

---

## 3. Device Permissions & Why We Request Them

### Camera (`CAMERA` on Android / `NSCameraUsageDescription` on iOS & iPadOS)
- **Purpose:** Used **exclusively** to scan QR codes for pairing your device with your `pos-agent` server and for quick QR sign-in.
- **On-Device Processing:** Camera frames are decoded locally on your device in real time. No photos, videos, or camera frames are ever saved, recorded, or transmitted off your device.
- **Optional:** You can decline camera access and enter your server URL and pairing token manually at any time.

### Local Network Access (`NSLocalNetworkUsageDescription` / LAN & Private VPN)
- **Purpose:** Used **exclusively** to connect to your self-hosted `pos-agent` server on your local network (LAN) or private VPN (such as Tailscale).
- **No Background Scanning:** The App only contacts the server address you explicitly configure or pair.

---

## 4. On-Device Storage
- **What Is Stored Locally:** Your saved server profiles (server name, URL, API key/session token), theme preference, and UI cache are stored locally on your device.
- **How to Delete It:** You can remove any server profile, clear local UI cache in **Settings**, or uninstall the App at any time to erase all locally stored data.

---

## 5. Store-Distributed App Updates
- **Google Play & Apple App Store Builds:** Builds distributed via Google Play or the Apple App Store do not perform external update checks or download binaries outside the respective store. Updates are delivered solely through Google Play or the Apple App Store.
- **GitHub & Linux Builds:** Builds distributed directly via GitHub Releases or Linux packages may optionally check the public GitHub Releases API (`api.github.com`) for new version announcements. No personal identifiers or device telemetry are sent in that request.

---

## 6. Children's Privacy
Power of Simple is a server administration utility and is not directed to children under 13 (or the applicable age in your jurisdiction). We do not knowingly collect personal information from anyone.

---

## 7. Changes to This Policy
If this Privacy Policy is updated, the revised version will be posted in this repository with an updated "Last Updated" date.

---

## 8. Contact
If you have any questions about this Privacy Policy or the App's data practices, please open an issue or review our security disclosures at:
- **Repository:** https://github.com/ryandezall-afk/Power_of_simple
- **Security Policy:** [SECURITY.md](./SECURITY.md)
