# Look: slate

Canonical Poimandre dark blue-slate finish (`#1b1e28` ground, `#232633` raised,
`#d4e0ec` ink, `#5de4c7` Pine mint accent): seamless matte cyclorama, even diffused
studio lighting, zero decorative props, and crisp 1:1 UI legibility.

## Film

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Film length   | 6–12 seconds                                                        |
| Shot count    | 2–4 shots                                                           |
| Shot length   | 1.8–4.0 seconds                                                     |
| Sound         | Muted `pmndre/brand` felt cues (`<= 850 Hz` LPF, `-22 dBFS` peak)   |
| Text on film  | None on 3D shots; title cards carry chapter text                    |
| End card      | Brand `outro.html` (`pine.pmnd.re`) via `compile-release.mjs`       |
| Delivery test | UI fills 75–90% of frame with sharp text and neutral slate ground   |

## Studio and light

| Field    | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Backdrop | Flat seamless cyclorama in matte `pmndre` slate (`#1b1e28`), roughness `0.85`             |
| Lights   | 1) Broad soft overhead neutral-white area key (`5600K`, 28 W); 2) Quiet fill opposite key (`5800K`, 12 W); 3) Subtle edge rim (`6200K`, 16 W) separating device bevel from ground |
| World    | Neutral dark slate ambient matching `#1b1e28`, strength `0.25`                            |
| Exposure | `0.0 EV` with `AgX - Medium High Contrast`                                                |
| Devices  | Single device or tight mobile+desktop pair resting cleanly on seamless matte plane        |

## Colour & camera

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| Screens      | Pure black BSDF base (`Roughness 0.04`), pure sRGB emission (`strength 1.15` dark UI / `0.95` light UI) |
| Lenses       | Opening 55–60 mm; detail 68–75 mm; f/4.0–f/5.6                      |
| Cuts         | Quiet `fade` (`0.42s`) between title cards and clips; hard cuts inside clip |

## Render

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Animatic | EEVEE 8 samples, 50%                                                |
| Test     | EEVEE 16 samples, 50%                                               |
| Final    | EEVEE 32 samples, 100% (`3840x2160` 4K60 or target delivery size)   |
