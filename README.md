# Nook Social project
## What's included
- PWA-ready web app with offline shell caching and install metadata.
- Desktop Electron wrapper source (Windows NSIS installer build configuration).
- Android WebView wrapper source (Android Studio/Gradle project).
- Existing Nook features plus group chat creation, voice-room join/leave preview, profile activity, and connected-app settings UI.

## Important integration status
This package does not implement live third-party OAuth, real-time game/music detection, remote multi-user presence, or live voice transport. The connected-app controls are local prototype toggles, and voice rooms are UI previews. Those require provider credentials, a secure backend, and a voice service. The original Claude artifact database integration also only works in the Claude environment; this package preserves the current UI code and does not silently claim a production backend.

## Build
- Windows installer: see `desktop/README.md`; build on Windows with Node.js.
- Android APK: see `android/README.md`; build with Android Studio/SDK.
- Web/PWA: serve the `web` folder over HTTPS (or localhost) to enable service-worker install/offline behavior.
