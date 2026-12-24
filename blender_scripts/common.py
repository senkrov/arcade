"""Shared configuration, styling parameters, and geometry utilities for
Machine #1 (Pass 1) modular Blender asset scripts.

Reads `src/config/tableSpec.json` as the single source of truth so all
exported .glb meshes match the 2.5D Rapier physics colliders 1:1.

Coordinate mapping (Blender Z-up -> glTF/Three.js Y-up with export_yup=True):
  Playfield 2D (px, py) + elevation h  -->  Blender (px, -py, h)
  After glTF export_yup=True           -->  Three.js (px, h, py)
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Iterable, Sequence, Tuple

import bmesh
import bpy
from mathutils import Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parent.parent
TABLE_SPEC_PATH = REPO_ROOT / "src" / "config" / "tableSpec.json"
MODELS_OUTPUT_DIR = REPO_ROOT / "public" / "assets" / "models"


# ---------------------------------------------------------------------------
# Parameterized Visual Style Configuration (easy to tweak & re-export!)
# ---------------------------------------------------------------------------
STYLE = {
    # Geometry beveling for chunky, clean, stylized silhouettes
    "bevel_small": 0.0022,
    "bevel_medium": 0.0045,
    "bevel_cabinet": 0.012,
    "bevel_segments": 3,
    "circle_segments": 44,

    # Palette (high-contrast moody cosmic arcade aesthetic inspired by Space Cadet)
    "colors": {
        "cabinet_body": (0.042, 0.068, 0.165, 1.0),       # Deep satin royal midnight navy
        "cabinet_stripe_coral": (0.96, 0.18, 0.22, 1.0),  # Punchy arcade crimson-coral stripe
        "cabinet_stripe_gold": (1.0, 0.72, 0.12, 1.0),    # Warm arcade gold stripe
        "cabinet_trim_dark": (0.025, 0.03, 0.052, 1.0),   # Deep obsidian satin trim
        "chrome_metal": (0.86, 0.90, 0.96, 1.0),          # Bright polished chrome
        "steel_ball": (0.94, 0.96, 1.0, 1.0),             # Mirror steel pinball
        "playfield_deck": (0.028, 0.042, 0.105, 1.0),     # Deep cosmic midnight blue deck
        "playfield_inlay": (0.08, 0.12, 0.25, 1.0),       # Subtle graphic inlay tone
        "playfield_accent": (0.98, 0.68, 0.14, 1.0),      # Warm gold graphic accent
        "rail_metal": (0.72, 0.78, 0.88, 1.0),            # Satin guide rails
        "flipper_body": (0.95, 0.96, 0.98, 1.0),          # Crisp classic ivory-white flipper bat
        "flipper_rubber": (0.94, 0.13, 0.18, 1.0),        # Vivid red flipper rubber
        "ramp_deck": (0.34, 0.20, 0.72, 1.0),             # Translucent cosmic violet ramp deck
        "ramp_stripe": (0.64, 0.48, 0.96, 1.0),           # Raised lavender chevron ramp ribs
        "ramp_rail": (0.58, 0.78, 0.98, 1.0),             # Glossy chrome-cyan ramp rail
        "plunger_knob": (0.94, 0.16, 0.22, 1.0),          # Glossy red plunger pull knob
        "apron_body": (0.045, 0.06, 0.12, 1.0),           # Deep dark lower cabinet apron
        "tray_bed": (0.018, 0.022, 0.04, 1.0),            # Recessed obsidian ball tray trough
        "room_floor": (0.028, 0.034, 0.058, 1.0),         # Cozy dark matte arcade floor
        "room_mat": (0.05, 0.064, 0.11, 1.0),             # Deep satin cabinet floor mat
        "room_wall": (0.036, 0.044, 0.075, 1.0),          # Moody uncluttered arcade wall
        "room_baseboard": (0.02, 0.024, 0.042, 1.0),      # Crisp wall baseboard
        "room_neon": (0.14, 0.76, 1.0, 1.0),              # Electric cyan wall cove accent
    },

    # Material roughness / metallic presets
    "roughness": {
        "matte": 0.82,
        "satin": 0.34,
        "glossy": 0.18,
        "rubber": 0.52,
        "chrome": 0.24,
        "steel_ball": 0.05,
    },

    # Emissive default strengths (boosted dynamically in Three.js + selective bloom)
    "emissive_strength": {
        "bumper_cap": 0.75,
        "slingshot_cap": 0.65,
        "drop_target": 0.45,
        "standup_target": 0.45,
        "led_cap": 0.9,
        "ramp_led": 1.0,
        "room_neon": 1.4,
    },

    # Cabinet macro dimensions derived cleanly around playfield spec
    "cabinet": {
        "wall_thickness": 0.032,
        "front_overhang": 0.068,
        "rear_overhang": 0.056,
        "box_depth": 0.275,
        "backbox_width_extra": 0.044,
        "backbox_height": 0.44,
        "backbox_depth": 0.185,
        "backbox_center_y": 1.24,   # Three.js Y (world height)
        "backbox_center_z": -0.57,  # Three.js Z (rear of cabinet)
        "backbox_tilt_rad": 0.16,   # ~9.2 deg angled gently down toward play camera
    },
}


def load_table_spec() -> dict:
    with open(TABLE_SPEC_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def hex_int_to_rgba(hex_val: int, alpha: float = 1.0) -> Tuple[float, float, float, float]:
    """Convert 0xRRGGBB integer from tableSpec.json into linear RGBA for Blender PBR."""
    r = ((hex_val >> 16) & 0xFF) / 255.0
    g = ((hex_val >> 8) & 0xFF) / 255.0
    b = (hex_val & 0xFF) / 255.0

    def srgb_to_linear(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), alpha)


def pf_to_blender(px: float, py: float, height: float = 0.0) -> Tuple[float, float, float]:
    """Convert playfield 2D (px, py) + elevation height to Blender Z-up coordinates."""
    return (px, -py, height)


def world_three_to_blender(tx: float, ty: float, tz: float) -> Tuple[float, float, float]:
    """Convert Three.js world (X, Y-up, Z) to Blender Z-up (X, -Z, Y)."""
    return (tx, -tz, ty)


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def ensure_output_dir() -> None:
    os.makedirs(MODELS_OUTPUT_DIR, exist_ok=True)


def make_pbr_material(
    name: str,
    color: Tuple[float, float, float, float],
    roughness: float = 0.38,
    metallic: float = 0.08,
    emissive_color: Tuple[float, float, float, float] | None = None,
    emissive_strength: float = 0.0,
    alpha: float = 1.0,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")

    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic

    if emissive_color is not None and emissive_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = emissive_color
        bsdf.inputs["Emission Strength"].default_value = emissive_strength

    if alpha < 0.999:
        bsdf.inputs["Alpha"].default_value = alpha
        if hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"

    return mat


def make_glass_material(
    name: str,
    tint: Tuple[float, float, float, float] = (0.88, 0.95, 1.0, 1.0),
    alpha: float = 0.14,
    roughness: float = 0.06,
) -> bpy.types.Material:
    return make_pbr_material(
        name=name,
        color=tint,
        roughness=roughness,
        metallic=0.05,
        alpha=alpha,
    )


def shade_smooth_auto(obj: bpy.types.Object) -> None:
    mesh = obj.data
    if not isinstance(mesh, bpy.types.Mesh):
        return
    for poly in mesh.polygons:
        poly.use_smooth = True


def apply_bm_smooth_by_angle(
    bm: bmesh.types.BMesh,
    angle: float = 0.78,
    keep_flat_faces: bool = True,
) -> None:
    """Smooth curved faces while marking crease edges > `angle` rad sharp (`use_edge_sharp` in Blender 4.3)."""
    bm.normal_update()
    if not keep_flat_faces:
        for f in bm.faces:
            f.smooth = True
    for e in bm.edges:
        if len(e.link_faces) == 2:
            f0, f1 = e.link_faces[0], e.link_faces[1]
            if keep_flat_faces and (not f0.smooth or not f1.smooth):
                e.smooth = False
            else:
                e.smooth = e.calc_face_angle(0.0) <= angle
        else:
            e.smooth = True


def shade_smooth_by_angle(
    obj: bpy.types.Object,
    angle: float = 0.78,
    keep_sharp_edges: bool = False,
) -> None:
    """Blender 4.3 angle-based smooth shading (`angle` in radians; default 0.78 rad ≈ 44.7 deg)."""
    mesh = obj.data
    if not isinstance(mesh, bpy.types.Mesh):
        return
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.normal_update()
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        if keep_sharp_edges and not e.smooth:
            continue
        if len(e.link_faces) == 2:
            e.smooth = e.calc_face_angle(0.0) <= angle
        else:
            e.smooth = True
    bm.to_mesh(mesh)
    bm.free()


def add_bevel_modifier(
    obj: bpy.types.Object,
    width: float,
    segments: int = 3,
    angle_limit_deg: float = 28.0,
    harden_normals: bool = True,
) -> None:
    mod = obj.modifiers.new(name="Bevel", type="BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(angle_limit_deg)
    mod.harden_normals = harden_normals
    mod.profile = 0.5


def link_object(obj: bpy.types.Object, parent: bpy.types.Object | None = None) -> bpy.types.Object:
    bpy.context.scene.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def create_empty(
    name: str,
    location: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    empty = bpy.data.objects.new(name, None)
    empty.location = location
    empty.rotation_euler = rotation
    return link_object(empty, parent)


def create_box(
    name: str,
    size: Tuple[float, float, float],
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    bevel_segments: int = 3,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat)
    link_object(obj, parent)

    if bevel > 0.0:
        add_bevel_modifier(obj, bevel, bevel_segments)
        shade_smooth_auto(obj)
    return obj


def create_cylinder(
    name: str,
    radius_bottom: float,
    radius_top: float,
    height: float,
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 36,
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    bevel_segments: int = 3,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius_bottom,
        radius2=radius_top,
        depth=height,
    )
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat)
    link_object(obj, parent)

    if bevel > 0.0:
        add_bevel_modifier(obj, bevel, bevel_segments)
        shade_smooth_auto(obj)
    else:
        shade_smooth_by_angle(obj, 0.78)
    return obj


def create_uv_sphere(
    name: str,
    radius: float,
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 36,
    ring_count: int = 24,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(
        bm,
        u_segments=segments,
        v_segments=ring_count,
        radius=radius,
    )
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.data.materials.append(mat)
    link_object(obj, parent)
    shade_smooth_auto(obj)
    return obj


def create_beveled_prism_from_pf2d(
    name: str,
    pts_2d: Sequence[Tuple[float, float]],
    z_bottom: float,
    height: float,
    mat: bpy.types.Material,
    bevel: float = 0.003,
    bevel_segments: int = 3,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Extrude a 2D polygon specified in playfield (px, py) coords into a beveled 3D prism."""
    bm = bmesh.new()
    verts = [bm.verts.new((px, -py, z_bottom)) for px, py in pts_2d]
    bm.verts.ensure_lookup_table()
    face = bm.faces.new(verts)
    bm.normal_update()
    if face.normal.z < 0:
        face.normal_flip()

    extruded = bmesh.ops.extrude_face_region(bm, geom=[face])
    ext_verts = [ele for ele in extruded["geom"] if isinstance(ele, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=ext_verts, vec=(0.0, 0.0, height))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)

    if bevel > 0.0:
        add_bevel_modifier(obj, bevel, bevel_segments)
        shade_smooth_auto(obj)
    else:
        shade_smooth_by_angle(obj, 0.78)
    return obj


def create_smooth_wireform_obj(
    name: str,
    pts_pf: Sequence[Tuple[float, float, float]],
    radius: float,
    mat: bpy.types.Material,
    parent: bpy.types.Object | None = None,
    resolution_u: int = 24,
    bevel_resolution: int = 6,
    use_bezier: bool = True,
    fill_caps: bool = True,
) -> bpy.types.Object:
    """Build a continuous round tubular steel wireform along 3D playfield (px, py, ph) knots."""
    curve = bpy.data.curves.new(f"{name}_Curve", type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = bevel_resolution
    curve.use_fill_caps = fill_caps

    if use_bezier and len(pts_pf) >= 2:
        spline = curve.splines.new("BEZIER")
        spline.bezier_points.add(len(pts_pf) - 1)
        spline.resolution_u = resolution_u
        for i, (px, py, ph) in enumerate(pts_pf):
            bp = spline.bezier_points[i]
            bp.co = pf_to_blender(px, py, ph)
            bp.handle_left_type = "AUTO"
            bp.handle_right_type = "AUTO"
    else:
        spline = curve.splines.new("POLY")
        spline.points.add(len(pts_pf) - 1)
        for i, (px, py, ph) in enumerate(pts_pf):
            bx, by, bz = pf_to_blender(px, py, ph)
            spline.points[i].co = (bx, by, bz, 1.0)

    obj = bpy.data.objects.new(name, curve)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.active_object
    obj.select_set(False)
    shade_smooth_by_angle(obj, 0.78)
    return obj


def create_rail_chain_pf2d(
    name: str,
    pts_2d: Sequence[Tuple[float, float]],
    radius: float,
    height: float,
    mat: bpy.types.Material,
    z_bottom: float = 0.0,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Build a continuous smooth rounded-cap metal rail along a 2D playfield polyline."""
    bm = bmesh.new()

    for i in range(len(pts_2d) - 1):
        ax, ay = pts_2d[i]
        bx, by = pts_2d[i + 1]
        dx = bx - ax
        dy = by - ay
        length = math.hypot(dx, dy)
        if length < 1e-6:
            continue

        mid_x = (ax + bx) * 0.5
        mid_y = -(ay + by) * 0.5
        angle = math.atan2(-dy, dx)

        ret = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=Vector((length, radius * 2.0, height)), verts=ret["verts"])
        bmesh.ops.rotate(
            bm,
            verts=ret["verts"],
            cent=(0.0, 0.0, 0.0),
            matrix=Matrix.Rotation(angle, 3, "Z"),
        )
        bmesh.ops.translate(bm, verts=ret["verts"], vec=(mid_x, mid_y, z_bottom + height * 0.5))

    # Smooth cylindrical joints at every vertex (zero sharp notches!)
    for px, py in pts_2d:
        ret = bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=28,
            radius1=radius,
            radius2=radius,
            depth=height,
        )
        bmesh.ops.translate(bm, verts=ret["verts"], vec=(px, -py, z_bottom + height * 0.5))

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    add_bevel_modifier(obj, min(radius * 0.35, 0.0018), 3, 35.0)
    shade_smooth_auto(obj)
    return obj


def build_top_arch_points(spec: dict, segments: int | None = None) -> list[Tuple[float, float]]:
    arch = spec["topArch"]
    cx = arch["centerX"]
    cy = arch["centerY"]
    rx = arch["rx"]
    ry = arch["ry"]
    segs = segments if segments is not None else arch["segments"]
    pts: list[Tuple[float, float]] = []
    for i in range(segs + 1):
        a = (i / segs) * math.pi
        pts.append((cx + rx * math.cos(a), cy - ry * math.sin(a)))
    return pts


def sample_ramp_centerline(spec: dict, samples_per_segment: int = 12) -> list[dict]:
    """Exact mirror of sampleRampCenterline() in src/config/tableLayout.ts."""
    pts = spec["leftRamp"]["controlPoints"]
    result: list[dict] = []

    for i in range(len(pts) - 1):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[min(len(pts) - 1, i + 2)]

        steps = samples_per_segment + 1 if i == len(pts) - 2 else samples_per_segment
        for s in range(steps):
            t = s / samples_per_segment
            t2 = t * t
            t3 = t2 * t

            def catmull(v0: float, v1: float, v2: float, v3: float) -> float:
                return 0.5 * (
                    2.0 * v1
                    + (-v0 + v2) * t
                    + (2.0 * v0 - 5.0 * v1 + 4.0 * v2 - v3) * t2
                    + (-v0 + 3.0 * v1 - 3.0 * v2 + v3) * t3
                )

            result.append(
                {
                    "x": catmull(p0["x"], p1["x"], p2["x"], p3["x"]),
                    "y": catmull(p0["y"], p1["y"], p2["y"], p3["y"]),
                    "height": max(0.0, catmull(p0["height"], p1["height"], p2["height"], p3["height"])),
                }
            )
    return result


def export_glb(filename: str) -> Path:
    ensure_output_dir()
    out_path = MODELS_OUTPUT_DIR / filename
    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_lights=False,
        export_cameras=False,
    )
    print(f"[blender_export] Wrote {out_path} ({out_path.stat().st_size:,} bytes)")
    return out_path
