# Look: swiss-flat

Baseline Poimandre architectural studio look: neutral matte ground (`#1b1e28`
dark or `#ededeb` paper), even diffused studio lighting, zero decorative props,
and crisp 1:1 UI legibility across fast EEVEE renders.

## Film

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Film length   | 6–12 seconds                                                        |
| Shot count    | 2–4 shots                                                           |
| Shot length   | 1.8–4.0 seconds                                                     |
| Sound         | Muted `pmndre/brand` felt cues (`<= 850 Hz` LPF, `-22 dBFS` peak)   |
| Text on film  | None on 3D shots; Swiss-grid title cards carry chapter text         |
| End card      | Brand `outro.html` (`pine.pmnd.re`) via `compile-release.mjs`       |
| Delivery test | UI fills 75–90% of frame with sharp text and neutral studio ground  |

## Studio and light

| Field    | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Backdrop | Flat seamless cyclorama in matte `pmndre` slate (`#1b1e28`) or warm paper (`#ededeb`), roughness 0.85 |
| Lights   | 1) Broad soft overhead neutral-white area key (`5600K`, 28 W); 2) Quiet fill opposite key (`5800K`, 12 W); 3) Subtle edge rim (`6200K`, 16 W) separating device bevel from ground |
| World    | Neutral dark/light ambient matching backdrop, strength 0.25                               |
| Exposure | 0.0 EV with `AgX - Medium High Contrast`                                                  |
| Devices  | Single device or tight mobile+desktop pair resting cleanly on seamless matte plane        |

## Colour

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| Screens      | Pure black BSDF base (`Roughness 0.04`), pure sRGB emission (`strength 1.15` dark UI / `0.95` light UI) |
| Tone mapping | `AgX` with `AgX - Medium High Contrast`                             |

## Camera

| Field     | Value                                                               |
| --------- | ------------------------------------------------------------------- |
| Lenses    | Opening 55–60 mm; detail 68–75 mm                                   |
| Apertures | f/4.0–f/5.6 for deep UI sharpness across the full active surface    |
| Focus     | Locked on the active UI plane                                       |

## Motion limits

| Field            | Value                                                               |
| ---------------- | ------------------------------------------------------------------- |
| Aim travel       | 2–5% of screen width                                                |
| Swing            | 2–4 degrees yaw per shot                                            |
| Distance         | <= 0.03 m per shot (start tight on the feature)                     |
| Speed profile    | Quiet linear drift                                                  |
| Device movement  | Static                                                              |

## Cuts

| Field       | Value                                                               |
| ----------- | ------------------------------------------------------------------- |
| Transition  | Quiet `fade` (`0.42s`) between title cards and clips; hard cuts inside clip |
| Coverage    | Alternate subtle yaw sides (-8° -> +6° -> -5°)                      |
| Open, close | Open close on active feature; hold clean settled state at close     |
| Lead-in     | 0.15–0.25 s before first interaction                                |

## Screen footage

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Capture scale | 2x Retina native viewport                                           |
| Pointer       | Hidden during keyboard-driven shots; calm direct travel when shown  |
| Typing        | Natural brisk pace (1–3 frames per char at 60 fps)                  |
| Data          | Realistic domain content; zero placeholder stubs                    |

## Render

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Animatic | EEVEE 8 samples, 50%                                                |
| Test     | EEVEE 16 samples, 50%                                               |
| Final    | EEVEE 32 samples, 100% (`3840x2160` 4K60 or target delivery size)   |
