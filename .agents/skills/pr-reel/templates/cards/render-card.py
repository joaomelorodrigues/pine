"""Pine-specific Blender Cycles title-card renderer for sculptural directions.

Owns ONLY Pine's video card templates (`intro.html`, `feature.html`, `outro.html`)
and imports generic mineral/lighting primitives dynamically from `@pmndre/brand`'s
`directions/sculptural/studio.py` (`--studio-module <path>` / `PINE_DA_STUDIO_MODULE`).

Usage:
  blender -b --python render-card.py -- --jobs jobs.json [--studio-module .../studio.py] [--samples 48] [--engine CYCLES]
"""

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import textwrap
import bpy

THIS_DIR = os.path.dirname(os.path.abspath(__file__))


def _load_studio_module(studio_path=None, brand_dir=None):
    candidates = [
        studio_path,
        os.environ.get("PINE_DA_STUDIO_MODULE"),
        os.path.join(brand_dir, "directions", "sculptural", "studio.py") if brand_dir else None,
        os.path.expanduser("~/code/pmndre/brand/directions/sculptural/studio.py"),
        os.path.expanduser("~/.cache/pmndre-brand/directions/sculptural/studio.py"),
    ]
    resolved = next((p for p in candidates if p and os.path.isfile(p)), None)
    if not resolved:
        raise SystemExit("render-card.py: studio.py not found (pass --studio-module or --brand-dir)")
    spec = importlib.util.spec_from_file_location("pmndre_brand_studio", resolved)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, os.path.dirname(os.path.abspath(resolved))


studio = None


# Exact pixel-grid Pine chevron (`logos/pine-mark-centered-*.svg`, viewBox 280 0 520 520)
CHEVRON_POLY = [
    (280, 0),
    (800, 0),
    (800, 520),
    (560, 520),
    (560, 240),
    (280, 240),
]

# Exact pixel-grid PINE wordmark (`logos/pine-wordmark-*.svg`, viewBox 0 0 3280 800)
WORDMARK_PRIMARY = [
    # P chevron
    [(280, 0), (800, 0), (800, 520), (560, 520), (560, 240), (280, 240)],
    # I chevron
    [(920, 280), (1440, 280), (1440, 800), (1200, 800), (1200, 520), (920, 520)],
    # N chevron
    [(1840, 0), (2360, 0), (2360, 520), (2120, 520), (2120, 240), (1840, 240)],
    # E lower L
    [(2480, 280), (2720, 280), (2720, 560), (3000, 560), (3000, 800), (2480, 800)],
]

WORDMARK_SECONDARY = [
    # P secondary blocks
    (280, 560, 240, 240),
    (280, 280, 240, 240),
    (0, 280, 240, 240),
    # I secondary block
    (1200, 0, 240, 240),
    # N secondary blocks
    (1560, 280, 240, 240),
    (1560, 560, 240, 240),
    (2120, 560, 240, 240),
    # E secondary blocks
    (2760, 0, 240, 240),
    (3040, 0, 240, 240),
    (2760, 280, 240, 240),
    (3040, 560, 240, 240),
]


def _find_brand_font_woff2(filename, brand_dir=None):
    candidates = []
    if brand_dir:
        candidates.append(os.path.join(brand_dir, "fonts", filename))
    candidates.append(os.path.expanduser(os.path.join("~/code/pmndre/brand/fonts", filename)))
    candidates.append(os.path.expanduser(os.path.join("~/.cache/pmndre-brand/fonts", filename)))
    for p in candidates:
        if os.path.isfile(p):
            return p
    return None


def _ensure_static_fonts(brand_dir=None):
    cache_dir = os.path.join("/tmp", "pmndre-blender-fonts")
    os.makedirs(cache_dir, exist_ok=True)
    specs = {
        "wide": ("archivo.woff2", "archivo-wide-800.ttf", ["wght=800", "wdth=115"]),
        "cond": ("archivo.woff2", "archivo-cond-900.ttf", ["wght=900", "wdth=65"]),
        "regular": ("archivo.woff2", "archivo-reg-400.ttf", ["wght=400", "wdth=100"]),
        "mono": ("jetbrains-mono.woff2", "jbmono-med-500.ttf", ["wght=500"]),
    }
    fonttools = shutil.which("fonttools")
    resolved = {}
    for key, (woff2_name, out_name, axes) in specs.items():
        out_path = os.path.join(cache_dir, out_name)
        if not os.path.isfile(out_path) and fonttools:
            src = _find_brand_font_woff2(woff2_name, brand_dir)
            if src:
                try:
                    subprocess.run(
                        [fonttools, "varLib.instancer", src, *axes, "-o", out_path],
                        check=True,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                except Exception:
                    pass
        if os.path.isfile(out_path):
            resolved[key] = out_path
        else:
            fallback = "/System/Library/Fonts/Menlo.ttc" if key == "mono" else "/System/Library/Fonts/HelveticaNeue.ttc"
            resolved[key] = fallback if os.path.isfile(fallback) else None
    return resolved


def _load_font(path):
    if not path:
        return None
    try:
        return bpy.data.fonts.load(path, check_existing=True)
    except Exception:
        return None


def _svg_poly_to_world(poly, *, origin_x, origin_y, scale, vb_x=0.0, vb_y=0.0, vb_h=800.0):
    """Map SVG (y-down) coordinates into Blender XY plane (y-up), CCW winding."""
    pts = []
    for (sx, sy) in poly:
        wx = origin_x + (sx - vb_x) * scale
        wy = origin_y + (vb_h - (sy - vb_y)) * scale
        pts.append((wx, wy))
    # Ensure CCW winding for clean upward normals
    area2 = sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
    if area2 < 0:
        pts.reverse()
    return pts


def _add_rect_block(scene, name, x, y, w, h, *, z0=0.0, height=0.08, material=None):
    pts = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
    height_val = float(height)
    if height_val <= 0.0:
        # Flush hairline/rule on the mineral slab: zero shadow cast
        mesh = bpy.data.meshes.new(name)
        verts = [(px, py, z0 + 0.0005) for (px, py) in pts]
        mesh.from_pydata(verts, [], [(0, 1, 2, 3)])
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        obj.visible_shadow = False
        if material is not None:
            obj.data.materials.append(material)
        scene.collection.objects.link(obj)
        return obj
    return studio.extrude_polygon_2d(scene, name, pts, z0=z0, height=height_val, material=material)


def _add_wordmark(scene, material, *, x0, y0, target_w, relief_h):
    scale = target_w / 3280.0
    for idx, poly in enumerate(WORDMARK_PRIMARY):
        pts = _svg_poly_to_world(poly, origin_x=x0, origin_y=y0, scale=scale, vb_h=800.0)
        studio.extrude_polygon_2d(scene, f"WordmarkP_{idx}", pts, z0=0.0, height=relief_h, material=material)
    for idx, (rx, ry, rw, rh) in enumerate(WORDMARK_SECONDARY):
        poly = [(rx, ry), (rx + rw, ry), (rx + rw, ry + rh), (rx, ry + rh)]
        pts = _svg_poly_to_world(poly, origin_x=x0, origin_y=y0, scale=scale, vb_h=800.0)
        studio.extrude_polygon_2d(scene, f"WordmarkS_{idx}", pts, z0=0.0, height=relief_h, material=material)
    return 800.0 * scale


def _add_chevron(scene, material, *, cx, cy, size, relief_h):
    scale = size / 520.0
    x0 = cx - size * 0.5
    y0 = cy - size * 0.5
    pts = _svg_poly_to_world(CHEVRON_POLY, origin_x=x0, origin_y=y0, scale=scale, vb_x=280.0, vb_y=0.0, vb_h=520.0)
    return studio.extrude_polygon_2d(scene, "PineChevron", pts, z0=0.0, height=relief_h, material=material)


def _add_text(
    scene,
    name,
    body,
    *,
    x,
    y,
    size,
    extrude,
    material,
    font=None,
    align_x="LEFT",
    align_y="BOTTOM",
    space_char=1.0,
    space_line=1.05,
    z0=0.0,
):
    if not body:
        return None
    extrude_val = float(extrude)
    curve = bpy.data.curves.new(name, type="FONT")
    curve.body = str(body)
    curve.size = float(size)
    curve.extrude = extrude_val * 0.5 if extrude_val > 0.0 else 0.0
    curve.bevel_depth = 0.0
    curve.align_x = align_x
    curve.align_y = align_y
    curve.space_character = float(space_char)
    curve.space_line = float(space_line)
    if font is not None:
        curve.font = font
    obj = bpy.data.objects.new(name, curve)
    if extrude_val > 0.0:
        obj.location = (x, y, z0 + extrude_val * 0.5)
    else:
        # Flush printed ink on the mineral slab: razor-sharp small mono/subtitles with zero soft shadow halo
        obj.location = (x, y, z0 + 0.0005)
        obj.visible_shadow = False
    obj.data.materials.append(material)
    scene.collection.objects.link(obj)
    return obj


def _setup_ortho_camera(scene, frame_w, frame_h):
    cam_data = bpy.data.cameras.new("OrthoCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = max(frame_w, frame_h)
    cam_data.clip_start = 0.1
    cam_data.clip_end = 100.0
    cam_obj = bpy.data.objects.new("OrthoCam", cam_data)
    cam_obj.location = (0.0, 0.0, 10.0)
    cam_obj.rotation_euler = (0.0, 0.0, 0.0)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    return cam_obj


def _build_card_scene(job, cfg, fonts, *, width, height, samples, engine):
    studio.clear_scene()
    scene = bpy.context.scene
    studio.configure_cycles(scene, samples=samples, width=width, height=height, engine=engine, exposure=cfg["exposure"])
    studio.setup_world_and_light(scene, cfg)

    aspect = float(width) / float(height)
    if aspect >= 1.0:
        frame_h = 2.0
        frame_w = 2.0 * aspect
    else:
        frame_w = 2.0
        frame_h = 2.0 / aspect
    S = min(frame_w, frame_h)  # short side = 2.0

    _setup_ortho_camera(scene, frame_w, frame_h)

    mat_slab = studio.make_mineral_material(cfg, name="MineralSlab")
    mat_ink = studio.make_mineral_material(cfg, name="MineralInk", base_override=cfg["ink_rgb"], roughness_override=0.92)
    mat_dim = studio.make_mineral_material(cfg, name="MineralDim", base_override=cfg["dim_rgb"], roughness_override=0.92)

    studio.add_slab(scene, mat_slab, width=frame_w * 2.4, height=frame_h * 2.4, z=0.0, thickness=0.3)

    safe_l = -frame_w * 0.5 + frame_w * 0.07
    safe_r = frame_w * 0.5 - frame_w * 0.07
    safe_t = frame_h * 0.5 - frame_h * 0.08
    safe_b = -frame_h * 0.5 + frame_h * 0.08
    safe_w = safe_r - safe_l
    safe_h = safe_t - safe_b

    template = os.path.basename(job.get("template", "intro.html"))
    params = job.get("params") or {}

    f_wide = _load_font(fonts.get("wide"))
    f_cond = _load_font(fonts.get("cond"))
    f_reg = _load_font(fonts.get("regular"))
    f_mono = _load_font(fonts.get("mono"))

    if template == "intro.html":
        # Monumental pure same-material 3D PINE wordmark (inset slightly right so West shadow breathes)
        wm_w = min(safe_w * 0.88, safe_h * 0.44 * (3280.0 / 800.0))
        wm_h = wm_w * (800.0 / 3280.0)
        wm_x = safe_l + (safe_w - wm_w) * 0.65
        wm_y = safe_t - wm_h
        _add_wordmark(scene, mat_slab, x0=wm_x, y0=wm_y, target_w=wm_w, relief_h=S * 0.095)

        # Hairline architectural rule (flush level 0, zero shadow)
        rule_y = wm_y - S * 0.055
        _add_rect_block(scene, "Rule", safe_l, rule_y, safe_w, S * 0.0022, z0=0.0, height=0.0, material=mat_dim)

        # Release tag (bottom-left) — shallow 3D sculpted mineral ink so it catches light AND reads crisp
        tag = str(params.get("tag") or "pine").upper()
        _add_text(
            scene,
            "IntroTag",
            tag,
            x=safe_l,
            y=safe_b,
            size=S * 0.145,
            extrude=S * 0.018,
            material=mat_ink,
            font=f_wide,
            align_x="LEFT",
            align_y="BOTTOM",
            space_char=0.96,
        )

        # Kicker + date (bottom-right)
        kicker = str(params.get("kicker") or "").upper()
        meta4 = str(params.get("meta4") or "").upper()
        meta_x = safe_r if aspect >= 1.1 else safe_l
        meta_align = "RIGHT" if aspect >= 1.1 else "LEFT"
        meta_y = safe_b if aspect >= 1.1 else safe_b + S * 0.19
        if kicker:
            _add_text(
                scene,
                "IntroKicker",
                kicker,
                x=meta_x,
                y=meta_y + S * 0.052,
                size=S * 0.036,
                extrude=0.0,
                material=mat_ink,
                font=f_mono,
                align_x=meta_align,
                align_y="BOTTOM",
                space_char=1.08,
            )
        if meta4:
            _add_text(
                scene,
                "IntroDate",
                meta4,
                x=meta_x,
                y=meta_y,
                size=S * 0.034,
                extrude=0.0,
                material=mat_dim,
                font=f_mono,
                align_x=meta_align,
                align_y="BOTTOM",
                space_char=1.08,
            )

    elif template == "feature.html":
        idx_num = max(1, int(params.get("index") or 1))
        total = max(idx_num, int(params.get("total") or idx_num))
        idx_pad = f"{idx_num:02d}"
        kicker = str(params.get("kicker") or "").upper()
        title_raw = str(params.get("title") or "").upper()
        subtitle = str(params.get("subtitle") or "")

        if aspect >= 1.1:
            # Left: monumental same-material sculpted index ("01") with breathing room for West shadow
            idx_x = safe_l + safe_w * 0.03
            idx_y = -S * 0.14
            _add_text(
                scene,
                "FeatureIndex",
                idx_pad,
                x=idx_x,
                y=idx_y,
                size=S * 0.42,
                extrude=S * 0.11,
                material=mat_slab,
                font=f_cond,
                align_x="LEFT",
                align_y="BOTTOM",
                space_char=0.95,
            )

            # Subtle relief progress ticks under index
            bar_w = safe_w * 0.20
            seg_gap = S * 0.012
            seg_w = (bar_w - seg_gap * (total - 1)) / total
            for i in range(total):
                bx = idx_x + i * (seg_w + seg_gap)
                is_on = (i + 1) <= idx_num
                _add_rect_block(
                    scene,
                    f"Prog_{i}",
                    bx,
                    idx_y - S * 0.055,
                    seg_w,
                    S * (0.006 if is_on else 0.0025),
                    z0=0.0,
                    height=S * (0.008 if is_on else 0.003),
                    material=mat_ink if is_on else mat_dim,
                )

            # Vertical divider hairline (flush level 0) + right copy block
            div_x = safe_l + safe_w * 0.30
            _add_rect_block(scene, "FeatDivider", div_x, -S * 0.26, S * 0.0022, S * 0.52, z0=0.0, height=0.0, material=mat_dim)
            copy_x = div_x + S * 0.065
            wrap_chars = 15
            headline_size = S * 0.102
        else:
            # Portrait / square stacked layout
            _add_text(
                scene,
                "FeatureIndex",
                idx_pad,
                x=safe_l,
                y=safe_t - S * 0.32,
                size=S * 0.30,
                extrude=S * 0.044,
                material=mat_slab,
                font=f_cond,
                align_x="LEFT",
                align_y="BOTTOM",
            )
            copy_x = safe_l
            wrap_chars = 12
            headline_size = S * 0.092

        wrapped = "\n".join(textwrap.wrap(title_raw, width=wrap_chars)[:3])
        lines = wrapped.count("\n") + 1
        title_top_y = S * 0.14 if aspect >= 1.1 else -S * 0.02

        if kicker:
            _add_text(
                scene,
                "FeatKicker",
                kicker,
                x=copy_x,
                y=title_top_y + S * 0.065,
                size=S * 0.036,
                extrude=0.0,
                material=mat_dim,
                font=f_mono,
                align_x="LEFT",
                align_y="BOTTOM",
                space_char=1.08,
            )

        _add_text(
            scene,
            "FeatTitle",
            wrapped,
            x=copy_x,
            y=title_top_y,
            size=headline_size,
            extrude=S * 0.014,
            material=mat_ink,
            font=f_wide,
            align_x="LEFT",
            align_y="TOP",
            space_char=0.98,
            space_line=1.02,
        )

        if subtitle:
            sub_y = title_top_y - lines * headline_size * 1.12 - S * 0.03
            sub_wrapped = "\n".join(textwrap.wrap(subtitle, width=38 if aspect >= 1.1 else 26)[:2])
            _add_text(
                scene,
                "FeatSub",
                sub_wrapped,
                x=copy_x,
                y=sub_y,
                size=S * 0.042,
                extrude=0.0,
                material=mat_dim,
                font=f_reg,
                align_x="LEFT",
                align_y="TOP",
                space_line=1.24,
            )

    elif template in ("wallpaper", "wallpaper.png", "wallpaper.html"):
        # Quiet monolithic mineral wallpaper: zero logo/text clutter.
        # Two shallow 90-degree architectural ledges placed near the perimeter so grazing
        # E->W light creates subtle relief visible around centered desktop windows and menubar.
        _add_rect_block(
            scene,
            "WallTerraceEast",
            frame_w * 0.28,
            -frame_h * 0.60,
            frame_w * 0.45,
            frame_h * 1.20,
            z0=0.0,
            height=S * 0.022,
            material=mat_slab,
        )
        _add_rect_block(
            scene,
            "WallTerraceSouthWest",
            -frame_w * 0.60,
            -frame_h * 0.60,
            frame_w * 0.66,
            frame_h * 0.34,
            z0=0.0,
            height=S * 0.014,
            material=mat_slab,
        )
        _add_rect_block(
            scene,
            "WallPlinthNorth",
            -frame_w * 0.14,
            frame_h * 0.32,
            frame_w * 0.30,
            frame_h * 0.30,
            z0=0.0,
            height=S * 0.016,
            material=mat_slab,
        )

    elif template in ("preview", "preview.png", "preview.webp"):
        # Full 16:9 Art Direction specimen sheet calibrated verbatim to render_final_basalt.py / render_r9.py:
        # top/bottom Swiss metadata + hairlines, left typography & stepped mineral swatches,
        # right monumental 90-degree Pine chevron monolith (height/width = 0.576) casting its E-NE -> W-SW penumbra.
        is_light = cfg.get("name", "").lower().startswith("alabaster")
        num_label = str(params.get("index") or ("02" if is_light else "01"))
        title_text = str(params.get("title") or ("SCULPTURAL\nALABASTER" if is_light else "SCULPTURAL\nBASALT"))
        kicker_text = str(params.get("kicker") or (f"{num_label} / LIGHT MONOLITH" if is_light else f"{num_label} / DARK MONOLITH"))
        subtitle_text = str(
            params.get("subtitle")
            or (
                "Raw carved mineral plaster.\nPure 90° relief, grazing E->W light."
                if is_light
                else "Honed volcanic basalt slab.\nPure 90° relief, grazing E->W light."
            )
        )
        elev_str = f"{cfg['elevation_deg']:.1f}°"
        top_left = str(params.get("topLeft") or f"PMNDRE  ·  ART DIRECTION {num_label}")
        top_right = str(params.get("topRight") or f"CYCLES  ·  {elev_str} E->W  ·  0° BEVEL")
        bot_left = str(params.get("botLeft") or "ARCHIVO 800 / JETBRAINS MONO  ·  PINE.PMND.RE")
        bot_right = str(params.get("botRight") or "90° ORTHO  ·  MONOLITHIC MINERAL  ·  AGX")

        top_bar_y = safe_t - S * 0.032
        top_rule_y = safe_t - S * 0.076
        bot_rule_y = safe_b + S * 0.076
        bot_bar_y = safe_b + S * 0.018

        # Top metadata bar + full-width architectural hairline (flush level 0, zero shadow)
        _add_text(
            scene, "PrevTopL", top_left,
            x=safe_l, y=top_bar_y, size=S * 0.025, extrude=0.0,
            material=mat_dim, font=f_mono, align_x="LEFT", align_y="BOTTOM", space_char=1.08,
        )
        _add_text(
            scene, "PrevTopR", top_right,
            x=safe_r, y=top_bar_y, size=S * 0.025, extrude=0.0,
            material=mat_dim, font=f_mono, align_x="RIGHT", align_y="BOTTOM", space_char=1.08,
        )
        _add_rect_block(scene, "PrevRuleTop", safe_l, top_rule_y, safe_w, S * 0.002, z0=0.0, height=0.0, material=mat_dim)

        # Left editorial column: flush kicker + sculpted Archivo Wide display title + flush descriptor + mineral swatches
        _add_text(
            scene, "PrevKicker", kicker_text,
            x=safe_l, y=S * 0.270, size=S * 0.028, extrude=0.0,
            material=mat_dim, font=f_mono, align_x="LEFT", align_y="BOTTOM", space_char=1.08,
        )
        _add_text(
            scene, "PrevTitle", title_text,
            x=safe_l, y=S * 0.232, size=S * 0.094, extrude=S * 0.014,
            material=mat_ink, font=f_wide, align_x="LEFT", align_y="TOP", space_char=0.96, space_line=0.98,
        )
        _add_text(
            scene, "PrevSub", subtitle_text,
            x=safe_l, y=-S * 0.088, size=S * 0.036, extrude=0.0,
            material=mat_dim, font=f_reg, align_x="LEFT", align_y="TOP", space_line=1.34,
        )

        # 4 tactile mineral palette swatches (clean sculpted relief with flush labels)
        sw_size = S * 0.056
        sw_gap = S * 0.072
        sw_y = -S * 0.278
        if is_light:
            sw_specs = [
                ("SLAB", mat_slab),
                ("STONE", studio.make_mineral_material(cfg, name="SwStone", base_override=(0.68, 0.68, 0.66), roughness_override=0.90)),
                ("DIM", mat_dim),
                ("INK", mat_ink),
            ]
        else:
            sw_specs = [
                ("SLAB", mat_slab),
                ("STONE", studio.make_mineral_material(cfg, name="SwStone", base_override=(0.085, 0.092, 0.115), roughness_override=0.88)),
                ("DIM", mat_dim),
                ("INK", mat_ink),
            ]
        for idx_sw, (sw_lbl, sw_mat) in enumerate(sw_specs):
            sx = safe_l + idx_sw * (sw_size + sw_gap)
            _add_rect_block(scene, f"Swatch_{idx_sw}", sx, sw_y, sw_size, sw_size, z0=0.0, height=S * 0.011, material=sw_mat)
            _add_text(
                scene, f"SwatchLbl_{idx_sw}", sw_lbl,
                x=sx, y=sw_y - S * 0.028, size=S * 0.019, extrude=0.0,
                material=mat_dim, font=f_mono, align_x="LEFT", align_y="BOTTOM", space_char=1.06,
            )

        # Right architectural showcase: monumental pure same-material 90-degree Pine chevron monolith
        mark_size = S * 0.36
        relief_h = mark_size * 0.576
        _add_chevron(scene, mat_slab, cx=frame_w * 0.27, cy=S * 0.01, size=mark_size, relief_h=relief_h)

        # Subtle drafting spec callout top-right of monolith zone (flush level 0, aligned with kicker baseline)
        spec_callout = f"H 0.58x  ·  AZ {int(round(cfg['azimuth_deg']))}°  ·  EL {elev_str}"
        _add_text(
            scene, "PrevSpec", spec_callout,
            x=safe_r, y=S * 0.270, size=S * 0.023, extrude=0.0,
            material=mat_dim, font=f_mono, align_x="RIGHT", align_y="BOTTOM", space_char=1.08,
        )

        # Bottom hairline + footer metadata bar (flush level 0, zero shadow)
        _add_rect_block(scene, "PrevRuleBot", safe_l, bot_rule_y, safe_w, S * 0.002, z0=0.0, height=0.0, material=mat_dim)
        _add_text(
            scene, "PrevBotL", bot_left,
            x=safe_l, y=bot_bar_y, size=S * 0.023, extrude=0.0,
            material=mat_dim, font=f_mono, align_x="LEFT", align_y="BOTTOM", space_char=1.08,
        )
        _add_text(
            scene, "PrevBotR", bot_right,
            x=safe_r, y=bot_bar_y, size=S * 0.023, extrude=0.0,
            material=mat_dim, font=f_mono, align_x="RIGHT", align_y="BOTTOM", space_char=1.08,
        )

    else:
        # Outro: centered pure same-material 3D Pine chevron monolith + long E->W shadow
        mark_size = S * 0.34
        _add_chevron(scene, mat_slab, cx=0.0, cy=S * 0.075, size=mark_size, relief_h=mark_size * 0.42)

        _add_rect_block(scene, "OutroRule", -S * 0.055, -S * 0.175, S * 0.11, S * 0.0022, z0=0.0, height=0.0, material=mat_dim)

        url = str(params.get("url") or "pine.pmnd.re").upper()
        _add_text(
            scene,
            "OutroUrl",
            url,
            x=0.0,
            y=-S * 0.255,
            size=S * 0.038,
            extrude=0.0,
            material=mat_dim,
            font=f_mono,
            align_x="CENTER",
            align_y="BOTTOM",
            space_char=1.12,
        )

    scene.render.filepath = os.path.abspath(job["outPath"])
    bpy.ops.render.render(write_still=True)


def _parse_args(argv):
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    out = {"jobs": None, "samples": None, "engine": None, "brand_dir": None, "polarity": None, "look": None, "studio_module": None}
    i = 0
    while i < len(args):
        k = args[i]
        v = args[i + 1] if i + 1 < len(args) else None
        if k == "--jobs":
            out["jobs"] = v
            i += 2
        elif k == "--samples":
            out["samples"] = int(v)
            i += 2
        elif k == "--engine":
            out["engine"] = v.upper()
            i += 2
        elif k == "--brand-dir":
            out["brand_dir"] = v
            i += 2
        elif k == "--polarity":
            out["polarity"] = v
            i += 2
        elif k == "--look":
            out["look"] = v
            i += 2
        elif k == "--studio-module":
            out["studio_module"] = v
            i += 2
        else:
            i += 1
    return out


def main():
    global studio
    opts = _parse_args(sys.argv)
    if not opts["jobs"]:
        raise SystemExit("render-card.py: --jobs <jobs.json> is required")
    with open(opts["jobs"], "r", encoding="utf-8") as fh:
        payload = json.load(fh)

    brand_dir = opts["brand_dir"] or payload.get("brandDir")
    studio_path = opts["studio_module"] or payload.get("studioModule")
    studio, studio_dir = _load_studio_module(studio_path, brand_dir=brand_dir)

    manifest = studio.load_direction_manifest(studio_dir)
    width = int(payload.get("width") or 1280)
    height = int(payload.get("height") or 720)
    polarity = opts["polarity"] or payload.get("polarity")
    look_spec = (
        opts["look"]
        or payload.get("lookJson")
        or payload.get("look")
        or os.environ.get("PINE_DA_LOOK_JSON")
        or os.environ.get("PINE_DA_LOOK")
        or ("alabaster" if polarity == "light" else manifest.get("defaultLook"))
    )
    look_manifest = studio.load_look_manifest(look_spec, direction_dir=studio_dir, brand_dir=brand_dir)
    palette_override = payload.get("palette") or None
    cfg = studio.preset_from_manifest(manifest, polarity_override=polarity, look_manifest=look_manifest or None)
    if palette_override and hasattr(studio, "apply_palette_override"):
        cfg = studio.apply_palette_override(cfg, palette_override)

    # Auto-scale samples for small preview renders unless explicitly overridden
    default_samples = int((manifest.get("reel") or {}).get("samples", {}).get("final", 48))
    if opts["samples"] is not None:
        samples = opts["samples"]
    elif payload.get("samples") is not None:
        samples = int(payload["samples"])
    elif width <= 720 and height <= 720:
        samples = min(32, default_samples)
    else:
        samples = default_samples

    engine = opts["engine"] or payload.get("engine") or "CYCLES"
    if engine == "EEVEE":
        engine = "BLENDER_EEVEE"

    fonts = _ensure_static_fonts(brand_dir)
    for job in payload.get("jobs", []):
        _build_card_scene(job, cfg, fonts, width=width, height=height, samples=samples, engine=engine)


if __name__ == "__main__":
    main()
