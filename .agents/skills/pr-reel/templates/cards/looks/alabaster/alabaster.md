# Look: alabaster

Raw carved light mineral plaster finish (`#f4f4f2` base, linear `rgb (0.87, 0.87, 0.855)`,
`roughness 0.88 +- 0.04`, subtle plaster micro-grain, `AgX - Medium High Contrast`).
Shared across directions: used with Cycles grazing E-NE -> W-SW sunlight (`elev 8.0°`,
`azim 106°`, `spread 16.5°`, `sun 4.6`, `exposure 0.72`) under `sculptural`, or as a warm
mineral light ground under `swiss-flat`.

## Film

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Film length   | 6–12 seconds                                                        |
| Shot count    | 2–4 shots                                                           |
| Shot length   | 2.0–4.0 seconds                                                     |
| Sound         | Muted `pmndre/brand` felt cues (`<= 850 Hz` LPF, `-22 dBFS` peak)   |
| Text on film  | None on 3D shots; title cards carry typography                      |
| End card      | Brand `outro.html` with `--direction sculptural --look alabaster`   |
| Delivery test | Airy white-on-white alabaster relief and soft long shadow with crisp dark UI contrast |

## Studio and light

| Field    | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Backdrop | Monolithic matte alabaster plaster slab (`#f4f4f2`, linear `(0.87, 0.87, 0.855)`, roughness `0.84–0.92`, subtle plaster micro-bump `0.022`, zero bevels, identical shader on slab and relief blocks) |
| Lights   | Primary low horizontal grazing Sun from E-NE -> W-SW (`elevation 8.0°`, `azimuth 106°`, angular diameter `16.5°`, energy `4.6`, daylight `(1.0, 0.992, 0.975)`) casting long luminous architectural penumbras |
| World    | Soft warm-neutral alabaster ambient `rgb (0.90, 0.905, 0.92)`, strength `0.52`            |
| Exposure | `+0.72 EV` with `AgX - Medium High Contrast` and OpenImageDenoise (`RGB_ALBEDO_NORMAL`)   |
| Devices  | Silver/graphite hardware resting flush on alabaster plaster, pairing dark-mode app UI for strong polarity contrast (75–90% UI fill) |

## Colour

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| Screens      | Pure black BSDF base (`Roughness 0.03`), calibrated sRGB emission (`strength 1.22` dark UI) so dark app UI stays crisp against bright plaster |
| Tone mapping | `AgX` with `AgX - Medium High Contrast`                             |

## Camera & motion

| Field           | Value                                                               |
| --------------- | ------------------------------------------------------------------- |
| Lenses          | Opening 60–65 mm; close detail 75–85 mm                             |
| Apertures       | f/3.5–f/4.5 for clean architectural depth                           |
| Motion limits   | Aim travel 2–4% of screen width; yaw swing 2–3°; distance <= 0.025 m; slow linear drift |
| Cuts            | `dip` (`0.42s` through `#f4f4f2` alabaster ground) between cards/clips; dry hard cuts inside clip |

## Render

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Animatic | EEVEE 16 samples, 50%                                               |
| Test     | Cycles GPU Metal 32 samples (OIDN `RGB_ALBEDO_NORMAL`), 50%         |
| Final    | Cycles GPU Metal 64 samples (OIDN `RGB_ALBEDO_NORMAL`), 100% (`3840x2160` 4K60) |
