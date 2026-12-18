# Look: paper

Canonical Poimandre warm light paper finish (`#ededeb` ground, `#d7d7d3` raised,
`#171922` ink, `#14967c` Pine green accent): seamless matte daylight cyclorama,
even diffused overhead lighting, zero decorative props, and crisp UI contrast.

## Film

| Field         | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Film length   | 6–12 seconds                                                        |
| Shot count    | 2–4 shots                                                           |
| Shot length   | 1.8–4.0 seconds                                                     |
| Sound         | Muted `pmndre/brand` felt cues (`<= 850 Hz` LPF, `-22 dBFS` peak)   |
| Text on film  | None on 3D shots; title cards carry chapter text                    |
| End card      | Brand `outro.html` (`pine.pmnd.re`) via `compile-release.mjs`       |
| Delivery test | Crisp dark-mode or light-mode UI floating cleanly on matte paper    |

## Studio and light

| Field    | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Backdrop | Flat seamless cyclorama in matte warm paper (`#ededeb`), roughness `0.88`                 |
| Lights   | 1) Broad soft overhead neutral daylight key (`5500K`, 30 W); 2) Gentle wrap fill (`5800K`, 16 W); 3) Clean rim separating hardware edges from paper |
| World    | Neutral warm light ambient matching `#ededeb`, strength `0.45`                            |
| Exposure | `0.0 EV` with `AgX - Medium High Contrast`                                                |
| Devices  | Silver or dark hardware resting cleanly on seamless matte paper plane                     |

## Colour & camera

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| Screens      | Pure black BSDF base (`Roughness 0.04`), pure sRGB emission (`strength 1.20` dark UI / `0.95` light UI) |
| Lenses       | Opening 55–60 mm; detail 68–75 mm; f/4.0–f/5.6                      |
| Cuts         | Quiet `fade` (`0.42s`) between title cards and clips; hard cuts inside clip |

## Render

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Animatic | EEVEE 8 samples, 50%                                                |
| Test     | EEVEE 16 samples, 50%                                               |
| Final    | EEVEE 32 samples, 100% (`3840x2160` 4K60 or target delivery size)   |
