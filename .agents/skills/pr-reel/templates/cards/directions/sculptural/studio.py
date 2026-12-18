"""Shared Blender Cycles studio module for sculptural Poimandre directions.

Calibrated verbatim to the approved Poimandre sculptural references
(`sculptural-basalt` / "Basalte Pur" and `sculptural-alabaster` / "Albâtre Pur"):
  - Pure 90-degree zero-bevel mathematical extrusion
  - Identical monolithic mineral shader on slab and relief
  - Low grazing E-NE -> W-SW sunlight (`elev ~8.2 deg`, `azim 106 deg`, `angle 15-16.5 deg`)
  - Cycles Metal GPU + `AgX - Medium High Contrast` + OIDN `RGB_ALBEDO_NORMAL`

Consumed by both:
  1. 3D device shots (`device-reel`) — import `configure_cycles`, `make_mineral_material`,
     `setup_world_and_light`, `add_slab` so devices rest on the exact same mineral
     monolith under the exact same grazing light as the title cards.
  2. Dynamic sculptural title cards & wallpapers (`render-card.py`).
"""

import json
import math
import os
import bpy
import bmesh


PRESETS = {
    "dark": {
        "name": "BasaltMono",
        "rgb": (0.032, 0.035, 0.044),
        "grain_var": 0.028,
        "roughness": 0.82,
        "specular": 0.20,
        "bump_strength": 0.026,
        "noise_scale": 180.0,
        "ink_rgb": (0.58, 0.61, 0.68),
        "dim_rgb": (0.28, 0.31, 0.37),
        "world_rgb": (0.11, 0.12, 0.15),
        "world_strength": 0.34,
        "sun_energy": 6.2,
        "sun_rgb": (0.95, 0.97, 1.0),
        "elevation_deg": 8.2,
        "azimuth_deg": 106.0,
        "spread_deg": 15.0,
        "exposure": 0.48,
    },
    "light": {
        "name": "AlabasterMono",
        "rgb": (0.87, 0.87, 0.855),
        "grain_var": 0.015,
        "roughness": 0.90,
        "specular": 0.09,
        "bump_strength": 0.018,
        "noise_scale": 180.0,
        "ink_rgb": (0.04, 0.045, 0.055),
        "dim_rgb": (0.26, 0.28, 0.32),
        "world_rgb": (0.90, 0.905, 0.92),
        "world_strength": 0.52,
        "sun_energy": 4.6,
        "sun_rgb": (1.0, 0.993, 0.982),
        "elevation_deg": 8.0,
        "azimuth_deg": 106.0,
        "spread_deg": 16.5,
        "exposure": 0.72,
    },
}


def load_direction_manifest(direction_dir):
    manifest_path = os.path.join(direction_dir, "direction.json")
    if os.path.isfile(manifest_path):
        with open(manifest_path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    return {}


def load_look_manifest(look_spec=None, *, direction_dir=None, brand_dir=None):
    """Load a canonical `looks/<slug>/look.json` from a file path, slug, or env var."""
    spec = look_spec or os.environ.get("PINE_DA_LOOK_JSON") or os.environ.get("PINE_DA_LOOK")
    if not spec:
        return {}
    if os.path.isfile(spec):
        with open(spec, "r", encoding="utf-8") as fh:
            return json.load(fh)
    if os.path.isdir(spec):
        candidate = os.path.join(spec, "look.json")
        if os.path.isfile(candidate):
            with open(candidate, "r", encoding="utf-8") as fh:
                return json.load(fh)
    search_roots = []
    if brand_dir:
        search_roots.append(os.path.join(brand_dir, "looks"))
    if direction_dir:
        search_roots.append(os.path.normpath(os.path.join(direction_dir, "..", "..", "looks")))
    search_roots.append(os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "looks")))
    for root in search_roots:
        candidate = os.path.join(root, str(spec), "look.json")
        if os.path.isfile(candidate):
            with open(candidate, "r", encoding="utf-8") as fh:
                return json.load(fh)
    return {}


def preset_from_look(look_manifest=None, *, polarity_override=None):
    """Build a Cycles studio preset from a canonical `look.json` manifest (N:M registry)."""
    look = look_manifest or {}
    pol = polarity_override or look.get("polarity") or "dark"
    if pol not in PRESETS:
        pol = "dark"
    cfg = dict(PRESETS[pol])
    if look.get("slug"):
        cfg["look_slug"] = str(look["slug"])
    if look.get("name"):
        cfg["name"] = f"{look['name']}Mono"
    mat = look.get("material") or {}
    if isinstance(mat.get("rgb"), list) and len(mat["rgb"]) == 3:
        cfg["rgb"] = tuple(float(v) for v in mat["rgb"])
    if isinstance(mat.get("grainVar"), (int, float)):
        cfg["grain_var"] = float(mat["grainVar"])
    if isinstance(mat.get("roughness"), (int, float)):
        cfg["roughness"] = float(mat["roughness"])
    if isinstance(mat.get("specular"), (int, float)):
        cfg["specular"] = float(mat["specular"])
    if isinstance(mat.get("bumpStrength"), (int, float)):
        cfg["bump_strength"] = float(mat["bumpStrength"])
    if isinstance(mat.get("noiseScale"), (int, float)):
        cfg["noise_scale"] = float(mat["noiseScale"])
    if isinstance(mat.get("inkRgb"), list) and len(mat["inkRgb"]) == 3:
        cfg["ink_rgb"] = tuple(float(v) for v in mat["inkRgb"])
    if isinstance(mat.get("dimRgb"), list) and len(mat["dimRgb"]) == 3:
        cfg["dim_rgb"] = tuple(float(v) for v in mat["dimRgb"])
    light = look.get("light") or {}
    if isinstance(light.get("elevationDeg"), (int, float)):
        cfg["elevation_deg"] = float(light["elevationDeg"])
    if isinstance(light.get("azimuthDeg"), (int, float)):
        cfg["azimuth_deg"] = float(light["azimuthDeg"])
    if isinstance(light.get("angularSpreadDeg"), (int, float)):
        cfg["spread_deg"] = float(light["angularSpreadDeg"])
    if isinstance(light.get("sunEnergy"), (int, float)):
        cfg["sun_energy"] = float(light["sunEnergy"])
    if isinstance(light.get("sunColor"), list) and len(light["sunColor"]) == 3:
        cfg["sun_rgb"] = tuple(float(v) for v in light["sunColor"])
    if isinstance(light.get("worldRgb"), list) and len(light["worldRgb"]) == 3:
        cfg["world_rgb"] = tuple(float(v) for v in light["worldRgb"])
    if isinstance(light.get("worldStrength"), (int, float)):
        cfg["world_strength"] = float(light["worldStrength"])
    if isinstance(light.get("exposure"), (int, float)):
        cfg["exposure"] = float(light["exposure"])
    return cfg


def preset_from_manifest(manifest=None, polarity_override=None, *, look_manifest=None):
    """Resolve a Cycles preset from a look manifest (preferred) or legacy direction manifest."""
    if look_manifest:
        return preset_from_look(look_manifest, polarity_override=polarity_override)
    manifest = manifest or {}
    pol = polarity_override or manifest.get("polarity") or "dark"
    if pol not in PRESETS:
        pol = "dark"
    cfg = dict(PRESETS[pol])
    light = (manifest.get("surface") or {}).get("light") or {}
    if isinstance(light.get("elevationDeg"), (int, float)):
        cfg["elevation_deg"] = float(light["elevationDeg"])
    if isinstance(light.get("azimuthDeg"), (int, float)):
        cfg["azimuth_deg"] = float(light["azimuthDeg"])
    if isinstance(light.get("angularSpreadDeg"), (int, float)):
        cfg["spread_deg"] = float(light["angularSpreadDeg"])
    return cfg


def configure_cycles(scene, *, samples=64, width=1280, height=720, engine="CYCLES", exposure=0.0):
    scene.render.engine = engine
    scene.render.resolution_x = int(width)
    scene.render.resolution_y = int(height)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 85

    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = float(exposure)

    if engine == "CYCLES":
        scene.cycles.samples = int(samples)
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = 0.015
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        try:
            scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
        except Exception:
            pass
        scene.cycles.max_bounces = 8
        scene.cycles.diffuse_bounces = 6
        scene.cycles.glossy_bounces = 2
        scene.cycles.transparent_max_bounces = 2
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = "METAL"
            prefs.get_devices()
            gpu_found = False
            for dev in prefs.devices:
                if dev.type == "METAL":
                    dev.use = True
                    gpu_found = True
            scene.cycles.device = "GPU" if gpu_found else "CPU"
        except Exception:
            scene.cycles.device = "CPU"


def make_mineral_material(cfg, *, name=None, base_override=None, roughness_override=None):
    """Unified monolithic honed volcanic basalt or mineral alabaster plaster shader."""
    mat_name = name or cfg["name"]
    mat = bpy.data.materials.new(mat_name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = cfg["noise_scale"]
    noise.inputs["Detail"].default_value = 10.0
    noise.inputs["Roughness"].default_value = 0.65
    nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

    if base_override is not None:
        bsdf.inputs["Base Color"].default_value = (*base_override, 1.0)
    else:
        rgb = cfg["rgb"]
        gvar = cfg["grain_var"]
        lo = tuple(max(0.0, c * (1.0 - gvar)) for c in rgb)
        hi = tuple(min(1.0, c * (1.0 + gvar)) for c in rgb)
        mix_col = nt.nodes.new("ShaderNodeMix")
        mix_col.data_type = "RGBA"
        mix_col.inputs["A"].default_value = (*lo, 1.0)
        mix_col.inputs["B"].default_value = (*hi, 1.0)
        nt.links.new(noise.outputs["Fac"], mix_col.inputs["Factor"])
        nt.links.new(mix_col.outputs["Result"], bsdf.inputs["Base Color"])

    roughness = roughness_override if roughness_override is not None else cfg["roughness"]
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.25
    mr.inputs["From Max"].default_value = 0.75
    mr.inputs["To Min"].default_value = max(0.10, roughness - 0.04)
    mr.inputs["To Max"].default_value = min(0.98, roughness + 0.04)
    nt.links.new(noise.outputs["Fac"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])

    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = cfg["specular"]

    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = cfg["bump_strength"]
    bump.inputs["Distance"].default_value = 0.002
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def setup_world_and_light(scene, cfg):
    world = bpy.data.worlds.new("SculpturalWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (*cfg["world_rgb"], 1.0)
        bg.inputs["Strength"].default_value = cfg["world_strength"]

    # Low grazing E-NE -> W-SW sun matching approved render_final_basalt.py / render_r9.py
    sun_data = bpy.data.lights.new("GrazingSun", type="SUN")
    sun_data.energy = cfg["sun_energy"]
    sun_data.color = cfg["sun_rgb"]
    sun_data.angle = math.radians(cfg["spread_deg"])
    sun_obj = bpy.data.objects.new("GrazingSun", sun_data)
    sun_obj.location = (0.0, 0.0, 10.0)
    sun_obj.rotation_euler = (
        math.radians(90.0 - cfg["elevation_deg"]),
        0.0,
        math.radians(cfg["azimuth_deg"]),
    )
    scene.collection.objects.link(sun_obj)
    return sun_obj


def add_slab(scene, material, *, width=20.0, height=20.0, z=0.0, thickness=0.2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= width
        v.co.y *= height
        v.co.z = (v.co.z - 0.5) * thickness + z
    mesh = bpy.data.meshes.new("MonolithSlab")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("MonolithSlab", mesh)
    obj.data.materials.append(material)
    scene.collection.objects.link(obj)
    return obj


def extrude_polygon_2d(scene, name, points_xy, *, z0=0.0, height=0.08, material=None):
    """Create a pure 90-degree sharp extrusion (zero bevel) from 2D CCW polygon points."""
    bm = bmesh.new()
    bottom_verts = [bm.verts.new((x, y, z0)) for (x, y) in points_xy]
    top_verts = [bm.verts.new((x, y, z0 + height)) for (x, y) in points_xy]
    bm.faces.new(list(reversed(bottom_verts)))
    bm.faces.new(top_verts)
    n = len(points_xy)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([bottom_verts[i], bottom_verts[j], top_verts[j], top_verts[i]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    if material is not None:
        obj.data.materials.append(material)
    scene.collection.objects.link(obj)
    return obj


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
