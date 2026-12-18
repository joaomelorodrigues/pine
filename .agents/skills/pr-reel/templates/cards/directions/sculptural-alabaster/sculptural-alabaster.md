# Look: sculptural-alabaster

Monolithic light matte alabaster plaster look (`pmnd.re` twin, Cycles path
tracing): pure 90-degree white-on-white mineral geometry with zero bevels,
identical plaster shader across slab and risers, and a low horizontal E->W
grazing sun casting soft architectural penumbras.

## Film

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Film length   | 6–12 seconds                                                        |
| Shot count    | 2–4 shots                                                           |
| Shot length   | 2.0–4.0 seconds                                                     |
| Sound         | Muted `pmndre/brand` felt cues (`<= 850 Hz` LPF, `-22 dBFS` peak)   |
| Text on film  | None on 3D shots; `sculptural-alabaster` title cards carry type     |
| End card      | Brand `outro.html` with `--da sculptural-alabaster`                 |
| Delivery test | Quiet white-on-white alabaster relief with crisp dark UI contrast   |

## Studio and light

| Field    | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Backdrop | Monolithic matte alabaster plaster slab (`#f4f4f2`, roughness `0.82–0.90`, subtle procedural mineral plaster micro-grain, zero bevels, identical shader on slab and relief blocks) |
| Lights   | 1) Primary low horizontal grazing Sun from East -> West (`elevation ~11 deg`, angular diameter `14.5 deg`, clean daylight `5500K`) casting long soft shadows; 2) Soft overhead skylight fill (`6000K`, gentle bounce) keeping alabaster shadows luminous and neutral |
| World    | Soft warm-neutral alabaster ambient (`#e9e9e5`), strength `0.30`                          |
| Exposure | +0.1 EV with `AgX - Medium High Contrast` and OpenImageDenoise (`RGB_ALBEDO_NORMAL`)      |
| Devices  | Silver/graphite hardware resting flush on alabaster plaster, pairing dark-mode app UI for strong polarity contrast (75–90% UI fill) |

## Colour

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| Screens      | Pure black BSDF base (`Roughness 0.03`), calibrated sRGB emission (`strength 1.22` dark UI) so dark app UI stays crisp against bright plaster |
| Tone mapping | `AgX` with `AgX - Medium High Contrast`                             |

## Camera

| Field     | Value                                                               |
| --------- | ------------------------------------------------------------------- |
| Lenses    | Opening 60–65 mm; close detail 75–85 mm                             |
| Apertures | f/3.5–f/4.5 for clean architectural depth                           |
| Focus     | Tracked aim empty on the active UI plane                            |

## Motion limits

| Field            | Value                                                               |
| ---------------- | ------------------------------------------------------------------- |
| Aim travel       | 2–4% of screen width                                                |
| Swing            | 2–3 degrees yaw per shot                                            |
| Distance         | <= 0.025 m per shot                                                 |
| Speed profile    | Slow linear drift                                                   |
| Device movement  | Static, resting flush on the alabaster slab                         |

## Cuts

| Field       | Value                                                               |
| ----------- | ------------------------------------------------------------------- |
| Transition  | `dip` (`0.42s` through `#f4f4f2` alabaster ground) between cards/clips; dry hard cuts inside clip |
| Coverage    | Alternate subtle yaw sides (-8° -> +6°) while preserving constant E->W sun direction |
| Open, close | Open close on the active UI; settle calmly on final frame           |
| Lead-in     | 0.2 s before first interaction                                      |

## Screen footage

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Capture scale | 2x Retina native viewport                                           |
| Pointer       | Hidden for keyboard shots; restrained direct travel when required   |
| Typing        | Calm deliberate pace (2–3 frames per char at 60 fps)                |
| Data          | Authentic dark-mode Pine interface (maximizes contrast on alabaster) |

## Render

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Animatic | EEVEE 16 samples, 50%                                               |
| Test     | Cycles GPU Metal 32 samples (OIDN `RGB_ALBEDO_NORMAL`), 50%         |
| Final    | Cycles GPU Metal 64 samples (OIDN `RGB_ALBEDO_NORMAL`), 100% (`3840x2160` 4K60) |
