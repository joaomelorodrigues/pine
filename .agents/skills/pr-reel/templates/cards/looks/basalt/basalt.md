# Look: basalt

Honed matte dark volcanic basalt finish (`#14161b` base, linear `rgb (0.032, 0.035, 0.044)`,
`roughness 0.82 +- 0.04`, fine procedural mineral micro-grain, `AgX - Medium High Contrast`).
Shared across directions: used with Cycles grazing E-NE -> W-SW sunlight (`elev 8.2°`,
`azim 106°`, `spread 15.0°`, `sun 6.2`, `exposure 0.48`) under `sculptural`, or as a deep
neutral dark ground under `swiss-flat`.

## Film

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Film length   | 6–12 seconds                                                        |
| Shot count    | 2–4 shots                                                           |
| Shot length   | 2.0–4.0 seconds                                                     |
| Sound         | Muted `pmndre/brand` felt cues (`<= 850 Hz` LPF, `-22 dBFS` peak)   |
| Text on film  | None on 3D shots; title cards carry typography                      |
| End card      | Brand `outro.html` with `--direction sculptural --look basalt`      |
| Delivery test | Velvety basalt texture and long E-NE -> W-SW penumbra with razor-sharp UI |

## Studio and light

| Field    | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Backdrop | Monolithic dark matte basalt slab (`#14161b`, linear `(0.032, 0.035, 0.044)`, roughness `0.78–0.86`, fine micro-mineral bump `0.026`, zero bevels, identical shader on slab and relief blocks) |
| Lights   | Primary low horizontal grazing Sun from E-NE -> W-SW (`elevation 8.2°`, `azimuth 106°`, angular diameter `15.0°`, energy `6.2`, neutral-warm `(1.0, 0.99, 0.97)`) casting a long velvety fading penumbra; zero neon or colored rims |
| World    | Neutral basalt ambient `rgb (0.11, 0.12, 0.15)`, strength `0.34`                          |
| Exposure | `+0.48 EV` with `AgX - Medium High Contrast` and OpenImageDenoise (`RGB_ALBEDO_NORMAL`)   |
| Devices  | Dark/silver hardware resting flush on the basalt slab, framed tight (75–90% UI)           |

## Colour

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| Screens      | Pure black BSDF base (`Roughness 0.03`), calibrated sRGB emission (`strength 1.18` dark UI / `0.90` light UI) with quiet specular sheen |
| Tone mapping | `AgX` with `AgX - Medium High Contrast`                             |

## Camera & motion

| Field           | Value                                                               |
| --------------- | ------------------------------------------------------------------- |
| Lenses          | Opening 60–65 mm; close detail 75–85 mm (architectural compression) |
| Apertures       | f/3.2–f/4.0 with focus locked strictly on the active UI region      |
| Motion limits   | Aim travel 2–4% of screen width; yaw swing 2–3°; distance <= 0.025 m; slow linear drift |
| Cuts            | `dip` (`0.42s` through `#14161b` basalt ground) between cards/clips; dry hard cuts inside clip |

## Render

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Animatic | EEVEE 16 samples, 50%                                               |
| Test     | Cycles GPU Metal 32 samples (OIDN `RGB_ALBEDO_NORMAL`), 50%         |
| Final    | Cycles GPU Metal 64 samples (OIDN `RGB_ALBEDO_NORMAL`), 100% (`3840x2160` 4K60) |
