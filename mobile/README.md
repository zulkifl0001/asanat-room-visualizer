# Floor Studio in Expo Go

The iPhone interface uses native React Native material cards, tool tabs, sliders, photo picking, crop sheet and sharing. Only the floor-rendering canvas runs inside a WebView. Expanding the preview preserves that same canvas and keeps a native before/after slider visible. The rendering snapshot is in `web/`.

## Test on iPhone

1. Install/update Expo Go. This project uses SDK 57 (iOS 16.4 or later).
2. Put the iPhone and laptop on the same trusted Wi-Fi. Keep the laptop awake and plugged in.
3. Run `mobile/start-iphone.ps1` from PowerShell. The laptop model environment and downloaded weights from this workspace must be present.
4. Scan the Expo QR using the iPhone camera and open Expo Go.
5. In Floor Studio, enter the laptop's Wi-Fi IPv4 address. No verification code is required.
6. Choose a room photo or take a photo, select materials, then use Share preview to save/share the PNG.

If Windows blocks the connection, run `mobile/allow-iphone.ps1` once from Administrator PowerShell. It allows TCP 4175 and 8081 only on Private networks from the local subnet. No public tunnel or router port-forwarding is needed. Allow Expo Go's Local Network permission when prompted. Guest Wi-Fi may isolate devices.

To remove the optional rule later, run `Remove-NetFirewallRule -Name FloorStudio-iPhone-Test` as administrator. Stop the launcher with Ctrl+C. The pre-existing model service is left running for the desktop app.

## Architecture and limits

- Expo Metro: port 8081, local development bundle.
- Local mobile gateway: port 4175, bound to the selected laptop Wi-Fi address, serves `mobile/web` and forwards only the model routes.
- GPU inference: existing loopback-only service on port 4174. Uses OneFormer plus close-up refinement.
- No pairing code or session authentication is required for this single-user test. Other devices on the same reachable Wi-Fi can access the test server. Host and cross-origin checks remain enabled. Use trusted Wi-Fi. The separate website testing tunnel targets the authenticated loopback gateway on 4177; it never exposes this code-free LAN gateway.
- The model server processes images in memory without saving uploads. Native export files are temporarily cached for sharing and deleted afterward.
- Native camera, picker and sharing must be verified on the physical iPhone. A successful bundle build does not replace that device check.
- Expo Go is a test client, not a standalone App Store build. Future remote users will need secured HTTPS GPU hosting and a production mobile build.

Validation: `npx expo export --platform ios --output-dir ../work/mobile-export` compiles the iPhone bundle. The gateway's code-free access, GPU health proxy and foreign-origin rejection were exercised locally.
