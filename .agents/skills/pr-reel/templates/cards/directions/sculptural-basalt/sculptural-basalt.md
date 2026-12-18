# Look: sculptural-basalt

Monolithic matte dark basalt architectural look (Cycles path tracing): pure
90-degree mineral geometry with zero bevels, identical micro-mineral shader
across slab and architectural risers, and a single low horizontal E->W grazing
sun casting long soft physical penumbras.

## Film

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Film length   | 6–12 seconds                                                        |
| Shot count    | 2–4 shots                                                           |
| Shot length   | 2.0–4.0 seconds                                                     |
| Sound         | Muted `pmndre/brand` felt cues (`<= 850 Hz` LPF, `-22 dBFS` peak)   |
| Text on film  | None on 3D shots; `sculptural-basalt` title cards carry typography  |
| End card      | Brand `outro.html` with `--da sculptural-basalt`                    |
| Delivery test | Pure monolithic basalt texture and long E->W grazing shadow contrast with razor-sharp UI |

## Studio and light

| Field    | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Backdrop | Monolithic dark matte basalt slab (`#14161b`, roughness `0.78–0.86`, fine procedural micro-mineral bump, zero bevels on architectural edges, identical shader on slab and relief blocks) |
| Lights   | 1) Primary low horizontal grazing Sun or narrow distant Area light from East -> West (`elevation ~10 deg`, angular diameter `13.5 deg`, neutral-cool `5600K`) casting a long, soft, breathable penumbra; 2) Whisper-quiet zenith sky fill (`6500K`, low strength) so shadows stay legible without crushing blacks; zero neon or colored rims |
| World    | Deep neutral basalt ambient (`#0b0d11`), strength `0.18`                                  |
| Exposure | 0.0 EV with `AgX - Medium High Contrast` and OpenImageDenoise (`RGB_ALBEDO_NORMAL`)       |
| Devices  | Dark/silver hardware resting flush on the monolithic basalt slab, framed tight (75–90% UI) |

## Colour

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| Screens      | Pure black BSDF base (`Roughness 0.03`), calibrated sRGB emission (`strength 1.18` dark UI / `0.90` light UI) with quiet specular sheen |
| Tone mapping | `AgX` with `AgX - Medium High Contrast`                             |

## Camera

| Field     | Value                                                               |
| --------- | ------------------------------------------------------------------- |
| Lenses    | Opening 60–65 mm; close detail 75–85 mm (architectural compression) |
| Apertures | f/3.2–f/4.0 with focus locked strictly on the active UI region      |
| Focus     | Tracked aim empty on the screen plane                               |

## Motion limits

| Field            | Value                                                               |
| ---------------- | ------------------------------------------------------------------- |
| Aim travel       | 2–4% of screen width                                                |
| Swing            | 2–3 degrees yaw per shot (monumental stillness)                     |
| Distance         | <= 0.025 m per shot                                                 |
| Speed profile    | Slow, unhurried linear drift                                        |
| Device movement  | Static, planted flush in the basalt ground                          |

## Cuts

| Field       | Value                                                               |
| ----------- | ------------------------------------------------------------------- |
| Transition  | `dip` (`0.42s` through `#14161b` basalt ground) between cards/clips; dry hard cuts inside clip |
| Coverage    | Alternate subtle yaw sides (-8° -> +6°) while preserving constant E->W light direction |
| Open, close | Open close on the active UI; hold calm settled final frame          |
| Lead-in     | 0.2 s before first interaction                                      |

## Screen footage

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Capture scale | 2x Retina native viewport                                           |
| Pointer       | Hidden for keyboard shots; restrained direct travel when required   |
| Typing        | Calm deliberate pace (2–3 frames per char at 60 fps)                |
| Data          | Authentic dark or light Pine interface; zero test noise             |

## Render

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Animatic | EEVEE 16 samples, 50%                                               |
| Test     | Cycles GPU Metal 32 samples (OIDN `RGB_ALBEDO_NORMAL`), 50%         |
| Final    | Cycles GPU Metal 64 samples (OIDN `RGB_ALBEDO_NORMAL`), 100% (`3840x2160` 4K60) |
