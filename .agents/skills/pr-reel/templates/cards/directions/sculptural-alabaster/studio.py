"""Shared Blender Cycles studio module for sculptural Poimandre directions.

Consumed by both:
  1. 3D device shots (`device-reel`) — import `setup_scene`, `make_mineral_material`,
     `build_slab` so devices rest on the exact same mineral monolith under the
     exact same grazing E->W light as the title cards.
  2. Dynamic sculptural title cards (`render-card.py`) — extrudes Pine marks and
     typography out of the same slab with zero bevels and identical material.
"""

import json
import math
import os
import bpy
import bmesh


PRESETS = {
    "dark": {
        "name": "BasaltMineral",
        "base_rgb": (0.015, 0.017, 0.022),
        "var_rgb": (0.021, 0.023, 0.030),
        "ink_rgb": (0.50, 0.52, 0.57),
        "dim_rgb": (0.26, 0.28, 0.33),
        "roughness": 0.84,
        "bump_strength": 0.035,
        "world_rgb": (0.018, 0.020, 0.027),
        "world_strength": 0.52,
        "sun_energy": 5.2,
        "sun_rgb": (0.96, 0.98, 1.0),
        "elevation_deg": 10.0,
        "spread_deg": 13.5,
        "exposure": 0.15,
    },
    "light": {
        "name": "AlabasterPlaster",
        "base_rgb": (0.84, 0.84, 0.82),
        "var_rgb": (0.79, 0.79, 0.77),
        "ink_rgb": (0.025, 0.028, 0.038),
        "dim_rgb": (0.18, 0.20, 0.24),
        "roughness": 0.88,
        "bump_strength": 0.026,
        "world_rgb": (0.58, 0.58, 0.56),
        "world_strength": 0.60,
        "sun_energy": 2.6,
        "sun_rgb": (1.0, 0.99, 0.97),
        "elevation_deg": 11.0,
        "spread_deg": 14.5,
        "exposure": 0.05,
    },
}


def load_direction_manifest(direction_dir):
    manifest_path = os.path.join(direction_dir, "direction.json")
    if os.path.isfile(manifest_path):
        with open(manifest_path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    return {}


def preset_from_manifest(manifest=None, polarity_override=None):
    manifest = manifest or {}
    pol = polarity_override or manifest.get("polarity") or "dark"
    if pol not in PRESETS:
        pol = "dark"
    cfg = dict(PRESETS[pol])
    light = (manifest.get("surface") or {}).get("light") or {}
    if isinstance(light.get("elevationDeg"), (int, float)):
        cfg["elevation_deg"] = float(light["elevationDeg"])
    if isinstance(light.get("angularSpreadDeg"), (int, float)):
        cfg["spread_deg"] = float(light["angularSpreadDeg"])
    return cfg


def configure_cycles(scene, *, samples=48, width=1280, height=720, engine="CYCLES", exposure=0.0):
    scene.render.engine = engine
    scene.render.resolution_x = int(width)
    scene.render.resolution_y = int(height)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"

    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = float(exposure)

    if engine == "CYCLES":
        scene.cycles.samples = int(samples)
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = 0.02
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        try:
            scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
        except Exception:
            pass
        scene.cycles.max_bounces = 4
        scene.cycles.diffuse_bounces = 2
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
    mat_name = name or cfg["name"]
    mat = bpy.data.materials.new(mat_name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness_override if roughness_override is not None else cfg["roughness"]
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.24

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")

    # Fine mineral grain + subtle macro mineral modulation
    noise_fine = nt.nodes.new("ShaderNodeTexNoise")
    noise_fine.inputs["Scale"].default_value = 180.0
    noise_fine.inputs["Detail"].default_value = 6.0
    noise_fine.inputs["Roughness"].default_value = 0.65

    noise_macro = nt.nodes.new("ShaderNodeTexNoise")
    noise_macro.inputs["Scale"].default_value = 12.0
    noise_macro.inputs["Detail"].default_value = 3.0
    noise_macro.inputs["Roughness"].default_value = 0.55

    nt.links.new(tex_coord.outputs["Object"], noise_fine.inputs["Vector"])
    nt.links.new(tex_coord.outputs["Object"], noise_macro.inputs["Vector"])

    if base_override is not None:
        bsdf.inputs["Base Color"].default_value = (*base_override, 1.0)
    else:
        mix_col = nt.nodes.new("ShaderNodeMix")
        mix_col.data_type = "RGBA"
        mix_col.inputs["A"].default_value = (*cfg["base_rgb"], 1.0)
        mix_col.inputs["B"].default_value = (*cfg["var_rgb"], 1.0)
        nt.links.new(noise_macro.outputs["Fac"], mix_col.inputs["Factor"])
        nt.links.new(mix_col.outputs["Result"], bsdf.inputs["Base Color"])

    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = cfg["bump_strength"]
    bump.inputs["Distance"].default_value = 0.0025
    nt.links.new(noise_fine.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def setup_world_and_light(scene, cfg):
    world = bpy.data.worlds.new("SculpturalWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (*cfg["world_rgb"], 1.0)
        bg.inputs["Strength"].default_value = cfg["world_strength"]

    # Primary East -> West low grazing sun with physical angular penumbra
    sun_data = bpy.data.lights.new("GrazingSun", type="SUN")
    sun_data.energy = cfg["sun_energy"]
    sun_data.color = cfg["sun_rgb"]
    sun_data.angle = math.radians(cfg["spread_deg"])
    sun_obj = bpy.data.objects.new("GrazingSun", sun_data)
    scene.collection.objects.link(sun_obj)

    # Light coming from +X (East, with slight +Y offset) pointing toward -X (West) and down
    elev = math.radians(cfg["elevation_deg"])
    azim = math.radians(6.0)
    dx = -math.cos(elev) * math.cos(azim)
    dy = -math.cos(elev) * math.sin(azim)
    dz = -math.sin(elev)
    from mathutils import Vector

    direction = Vector((dx, dy, dz)).normalized()
    sun_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return sun_obj


def add_slab(scene, material, *, width=12.0, height=12.0, z=0.0, thickness=0.2):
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
