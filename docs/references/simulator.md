# iOS simulators and Android emulators

The bundled `simulator` MCP server lets an agent boot, view, install apps on, and drive local iOS simulators (macOS + Xcode) and Android emulators or connected USB/Wi-Fi phones (macOS, Linux, Windows).

Everything stays lazy until you use it: Pine never probes Xcode or the Android SDK at startup, and the **Simulator** tab in the Code pane stays hidden until a device is started or you run `/simulator`.

## Requirements and availability

- Registered only for owner conversations in `auto` or `bypass` mode (never untrusted or sandboxed runs).
- **iOS (macOS only):** Requires Xcode with at least one iOS simulator runtime installed. Pine compiles its small native IndigoHID helper on first use (packed macOS builds carry it prebuilt) and sends touches, swipes, keys, and hardware buttons directly without moving your cursor.
- **Android (macOS, Linux, Windows):** Requires the Android SDK (`adb` and/or `emulator` on `ANDROID_HOME`, `ANDROID_SDK_ROOT`, the OS default SDK folder, or `PATH`). Emulators boot headlessly with gRPC enabled and relay LAN mDNS into the guest so apps see local services. USB and Wi-Fi phones work over `adb`.

## Tools

| Tool | What it does |
|---|---|
| `sim_devices` | List available iOS simulators, Android AVDs, and connected USB/Wi-Fi Android phones |
| `sim_boot` | Boot or attach to a simulator, emulator, or phone and open the Simulator tab |
| `sim_shutdown` | Shut down a booted simulator or emulator (physical phones are never shut down) |
| `sim_screenshot` | Capture the current screen with its pixel size for `sim_tap` and `sim_swipe` |
| `sim_tap` | Tap at pixel coordinates `(x, y)` from the last screenshot (`holdMs` for long press) |
| `sim_swipe` | Swipe or scroll from `(x, y)` to `(to_x, to_y)` |
| `sim_type` | Type literal text into the focused input field (`submit: true` presses Enter) |
| `sim_button` | Press a hardware or navigation button (`home`, `back`, `recents`, `lock`, `volume_up`, `volume_down`, `rotate_left`, `rotate_right`, `shake`) |
| `sim_install` | Install a built `.app` (iOS) or `.apk` (Android) onto the active device |
| `sim_launch` | Launch an app by bundle ID or package name (`stop: true` terminates it) |
| `sim_open_url` | Open a web URL or custom deep link on the device |
| `sim_logs` | Read recent iOS unified logs or Android `logcat` output |

## Code pane

When an agent boots or interacts with a device (or when you run `/simulator`), the **Simulator** tab appears inside the Code pane beside the conversation. Click or drag directly on the screen to tap and swipe, type while the screen is focused, or use the toolbar for device switching, hardware buttons, rotation, and shutdown. Frame capture pauses whenever the tab or window is hidden.
