"""Generate and export Machine #1 (Space Cadet) full stylized diorama pinball cabinet (.glb):
- Deep royal-navy beveled cabinet body with UV-mapped Space Cadet exterior artwork:
    * Cabinet_SideArt_Left / Cabinet_SideArt_Right  -> cabinet_sides.png (flipY=true)
    * Cabinet_FrontArt                              -> cabinet_front.png (flipY=false)
    * Cabinet_ApronArt                              -> apron.png (flipY=true)
    * Backbox_Translite                             -> backglass_translite.png (flipY=false)
- Pure full-bleed arcade backbox silhouette (zero side monitor wings or duplicate digital screens):
    * Generous full-bleed backlit Backbox_Translite centerpiece
    * Sleek thin physical molded Backbox_SpeakerGrille strip with horizontal louver ribs & centered chrome/gold Space Cadet wing badge
- Centered detailed front coin door with illuminated coral coin slots & chrome return chutes
- Brushed-chrome side armor rails, curved lockdown bar, chrome bezel flipper buttons & tapered legs
- Lower apron with UV-mapped left plaque & recessed glass-windowed 3-ball tray (BallTray_Root)
- Animated Analog Plunger assembly (Plunger_Rod + 3D helical Plunger_Spring)
"""

from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Sequence

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import (
    STYLE,
    apply_bm_smooth_by_angle,
    create_box,
    create_empty,
    create_uv_sphere,
    export_glb,
    link_object,
    load_table_spec,
    make_glass_material,
    make_pbr_material,
    pf_to_blender,
    reset_scene,
    shade_smooth_auto,
    shade_smooth_by_angle,
    world_three_to_blender,
)


def _merge_bm(dst: bmesh.types.BMesh, src: bmesh.types.BMesh) -> None:
    vmap = {v: dst.verts.new(v.co) for v in src.verts}
    for f in src.faces:
        nf = dst.faces.new([vmap[v] for v in f.verts])
        nf.smooth = f.smooth


def _add_box_to_bm(
    dst: bmesh.types.BMesh,
    size: tuple[float, float, float],
    location: tuple[float, float, float],
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    bevel_segments: int = 1,
    smooth: bool = False,
) -> None:
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    bmesh.ops.scale(sub, vec=Vector(size), verts=sub.verts)
    for f in sub.faces:
        f.smooth = smooth
    if bevel > 0.0:
        ret = bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=bevel,
            offset_type="OFFSET",
            segments=bevel_segments,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
        for f in ret.get("faces", ()):
            f.smooth = smooth or bevel_segments > 1
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    xform = Matrix.Translation(Vector(location)) @ Euler(rotation, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
    _merge_bm(dst, sub)
    sub.free()


def _add_cyl_to_bm(
    dst: bmesh.types.BMesh,
    radius_bottom: float,
    radius_top: float,
    height: float,
    location: tuple[float, float, float],
    segments: int = 24,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel_top: float = 0.0,
    bevel_bottom: float = 0.0,
    cap_bottom: bool = True,
    cap_top: bool = True,
    smooth_sides: bool = True,
) -> None:
    sub = bmesh.new()
    bt = min(bevel_top, height * 0.42, radius_top * 0.8) if bevel_top > 0.0 else 0.0
    bb = min(bevel_bottom, height * 0.42, radius_bottom * 0.8) if bevel_bottom > 0.0 else 0.0

    profile: list[tuple[float, float]] = []
    if bb > 0.0:
        for step_i in range(4):
            ang_b = (step_i / 3.0) * (math.pi * 0.5)
            profile.append(
                (
                    max(1e-5, radius_bottom - bb + bb * math.sin(ang_b)),
                    -height * 0.5 + bb * (1.0 - math.cos(ang_b)),
                )
            )
    else:
        profile.append((radius_bottom, -height * 0.5))

    if bt > 0.0:
        for step_i in range(4):
            ang_t = (step_i / 3.0) * (math.pi * 0.5)
            profile.append(
                (
                    max(1e-5, radius_top - bt + bt * math.cos(ang_t)),
                    height * 0.5 - bt + bt * math.sin(ang_t),
                )
            )
    else:
        profile.append((radius_top, height * 0.5))

    rings = []
    for r, z in profile:
        rings.append(
            [
                sub.verts.new(
                    (
                        r * math.cos(2.0 * math.pi * k / segments),
                        r * math.sin(2.0 * math.pi * k / segments),
                        z,
                    )
                )
                for k in range(segments)
            ]
        )

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(segments):
            kn = (k + 1) % segments
            f = sub.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
            f.smooth = smooth_sides

    if cap_bottom:
        fb = sub.faces.new(list(reversed(rings[0])))
        fb.smooth = False
    if cap_top:
        ft = sub.faces.new(rings[-1])
        ft.smooth = False

    xform = Matrix.Translation(Vector(location)) @ Euler(rotation, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
    _merge_bm(dst, sub)
    sub.free()


def _add_extruded_poly_xz_to_bm(
    dst: bmesh.types.BMesh,
    pts_xz: Sequence[tuple[float, float]],
    y_front: float,
    depth: float,
    smooth_sides: bool = False,
) -> None:
    """Extrude a 2D front-facing polygon in local (X, Z) from y_front to y_front + depth."""
    sub = bmesh.new()
    v_front = [sub.verts.new((px, y_front, pz)) for px, pz in pts_xz]
    v_back = [sub.verts.new((px, y_front + depth, pz)) for px, pz in pts_xz]
    n = len(pts_xz)
    for i in range(n):
        jn = (i + 1) % n
        f_side = sub.faces.new((v_front[i], v_front[jn], v_back[jn], v_back[i]))
        f_side.smooth = smooth_sides
    f_cap = sub.faces.new(v_front)
    f_cap.smooth = False
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    _merge_bm(dst, sub)
    sub.free()


def _finish_bm_mesh(
    name: str,
    bm: bmesh.types.BMesh,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
    smooth_angle: float = 0.82,
) -> bpy.types.Object:
    apply_bm_smooth_by_angle(bm, angle=smooth_angle, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def _create_opt_box(
    name: str,
    size: tuple[float, float, float],
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    bevel_segments: int = 2,
    smooth: bool = False,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    bm = bmesh.new()
    _add_box_to_bm(bm, size, (0.0, 0.0, 0.0), (0.0, 0.0, 0.0), bevel, bevel_segments, smooth)
    apply_bm_smooth_by_angle(bm, angle=0.82, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def _create_opt_cyl(
    name: str,
    radius_bottom: float,
    radius_top: float,
    height: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 24,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel_top: float = 0.0,
    bevel_bottom: float = 0.0,
    cap_bottom: bool = True,
    cap_top: bool = True,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    bm = bmesh.new()
    _add_cyl_to_bm(
        bm,
        radius_bottom,
        radius_top,
        height,
        (0.0, 0.0, 0.0),
        segments=segments,
        bevel_top=bevel_top,
        bevel_bottom=bevel_bottom,
        cap_bottom=cap_bottom,
        cap_top=cap_top,
    )
    apply_bm_smooth_by_angle(bm, angle=0.82, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def create_uv_screen_quad(
    name: str,
    width: float,
    height: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    """Create a front-facing (-Y in Blender -> +Z in Three.js) UV-mapped screen quad [0..1].
    Upright when loaded in Three.js with flipY=false (glTF flips Blender V: v_gltf = 1 - v_blender).
    """
    hw = width * 0.5
    hh = height * 0.5

    bm = bmesh.new()
    v_bl = bm.verts.new((-hw, 0.0, -hh))
    v_br = bm.verts.new((hw, 0.0, -hh))
    v_tr = bm.verts.new((hw, 0.0, hh))
    v_tl = bm.verts.new((-hw, 0.0, hh))
    face = bm.faces.new((v_bl, v_br, v_tr, v_tl))

    uv_layer = bm.loops.layers.uv.new("UVMap")
    uvs = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    for loop, uv in zip(face.loops, uvs):
        loop[uv_layer].uv = uv

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def create_uv_quad_oriented(
    name: str,
    width: float,
    height: float,
    location: tuple[float, float, float],
    rotation: tuple[float, float, float],
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    """Create a planar UV-mapped quad in local XY facing +Z.
    Uses Blender UVs [(0,1), (1,1), (1,0), (0,0)] for (v_bl, v_br, v_tr, v_tl) so after glTF
    V-flip v_tl gets v_gltf=1.0 -> TOP of image when loaded in Three.js with flipY=true!
    """
    hw = width * 0.5
    hh = height * 0.5

    bm = bmesh.new()
    v_tl = bm.verts.new((-hw, hh, 0.0))
    v_tr = bm.verts.new((hw, hh, 0.0))
    v_br = bm.verts.new((hw, -hh, 0.0))
    v_bl = bm.verts.new((-hw, -hh, 0.0))
    face = bm.faces.new((v_bl, v_br, v_tr, v_tl))

    uv_layer = bm.loops.layers.uv.new("UVMap")
    uvs = [(0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)]
    for loop, uv in zip(face.loops, uvs):
        loop[uv_layer].uv = uv

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def create_helical_spring(
    name: str,
    coil_radius: float,
    wire_radius: float,
    length: float,
    turns: int,
    mat: bpy.types.Material,
    location: tuple[float, float, float],
    parent: bpy.types.Object,
) -> bpy.types.Object:
    """Create a genuine 3D helical steel spring extending along +Y in Blender (-Z in Three.js)
    from local y = 0 to y = +length so scaling Y in Blender (= Z in Three.js) compresses cleanly.
    """
    curve_data = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve_data.dimensions = "3D"
    curve_data.bevel_depth = wire_radius
    curve_data.bevel_resolution = 3
    curve_data.use_fill_caps = True

    spline = curve_data.splines.new(type="POLY")
    steps_per_turn = 12
    total_pts = turns * steps_per_turn + 1
    spline.points.add(total_pts - 1)

    for i in range(total_pts):
        t = i / (total_pts - 1)
        angle = t * turns * 2.0 * math.pi
        x = math.cos(angle) * coil_radius
        z = math.sin(angle) * coil_radius
        y = t * length
        spline.points[i].co = (x, y, z, 1.0)

    obj = bpy.data.objects.new(name, curve_data)
    obj.location = location
    obj.data.materials.append(mat)
    link_object(obj, parent)

    # Convert to smooth mesh so glTF exports clean geometry
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.active_object
    obj.select_set(False)
    shade_smooth_by_angle(obj, 0.78)
    return obj


def build_cabinet() -> None:
    reset_scene()
    spec = load_table_spec()
    colors = STYLE["colors"]
    rough = STYLE["roughness"]
    cab = STYLE["cabinet"]

    pf_w = spec["width"]
    pf_l = spec["length"]
    pf_hw = spec["halfWidth"]
    pf_hl = spec["halfLength"]
    pf_h = spec["playfieldHeightY"]
    tilt_rad = math.radians(spec["tiltDeg"])

    cab_outer_w = pf_w + cab["wall_thickness"] * 2.0
    cab_outer_l = pf_l + cab["front_overhang"] + cab["rear_overhang"]
    cab_center_z_three = (cab["front_overhang"] - cab["rear_overhang"]) * 0.5
    cab_depth = cab["box_depth"]

    # Cohesive Space Cadet Stylized Diorama PBR Materials (satin/matte, crisp metallic sheen, zero haze)
    mat_body = make_pbr_material("Cab_Body", (0.018, 0.036, 0.115, 1.0), roughness=0.40, metallic=0.08)
    mat_coral = make_pbr_material("Cab_StripeCoral", colors["cabinet_stripe_coral"], roughness=0.34, metallic=0.06)
    mat_coral_glow = make_pbr_material(
        "Cab_CoinGlow",
        colors["cabinet_stripe_coral"],
        roughness=0.26,
        metallic=0.05,
        emissive_color=(0.98, 0.22, 0.25, 1.0),
        emissive_strength=0.48,
    )
    mat_gold = make_pbr_material("Cab_GoldMetal", (0.95, 0.68, 0.14, 1.0), roughness=0.26, metallic=0.82)
    mat_cyan_trim = make_pbr_material("Cab_CyanAccent", (0.14, 0.72, 0.96, 1.0), roughness=0.30, metallic=0.14)
    mat_dark = make_pbr_material("Cab_DarkTrim", colors["cabinet_trim_dark"], roughness=0.52, metallic=0.26)
    mat_gunmetal = make_pbr_material("Cab_Gunmetal", (0.11, 0.14, 0.21, 1.0), roughness=0.34, metallic=0.76)
    mat_chrome = make_pbr_material("Cab_Chrome", colors["chrome_metal"], roughness=0.22, metallic=0.94)
    mat_apron = make_pbr_material("Cab_Apron", (0.022, 0.040, 0.108, 1.0), roughness=0.42, metallic=0.12)
    mat_tray_bed = make_pbr_material("Cab_TrayBed", colors["tray_bed"], roughness=0.68, metallic=0.18)
    mat_knob = make_pbr_material("Cab_PlungerKnob", colors["plunger_knob"], roughness=0.20, metallic=0.08)
    mat_rubber = make_pbr_material("Cab_Rubber", colors["flipper_rubber"], roughness=rough["rubber"], metallic=0.02)
    mat_glass = make_glass_material("Cabinet_Glass_Mat", alpha=0.04, roughness=0.04)
    mat_tray_glass = make_glass_material("BallTray_Glass_Mat", alpha=0.09, roughness=0.05)
    mat_art_placeholder = make_pbr_material("Cab_ArtPlaceholder", (0.03, 0.05, 0.14, 1.0), roughness=0.38, metallic=0.06)

    root = create_empty("Cabinet_Root")

    # -----------------------------------------------------------------------
    # 1. Main Beveled Wooden Cabinet Box + Flush UV Side & Front Art + Centered Coin Door
    # -----------------------------------------------------------------------
    box_loc = world_three_to_blender(0.0, pf_h - cab_depth * 0.5 - 0.022, cab_center_z_three)
    box_anchor = create_empty(
        "Cabinet_BoxAnchor",
        location=box_loc,
        rotation=(tilt_rad, 0.0, 0.0),
        parent=root,
    )

    create_box(
        "Cabinet_LowerBox",
        (cab_outer_w, cab_outer_l, cab_depth),
        (0.0, 0.0, 0.0),
        mat_body,
        bevel=STYLE["bevel_cabinet"],
        bevel_segments=3,
        parent=box_anchor,
    )

    # Flush UV-mapped Left & Right Side Artwork Panels (cabinet_sides.png, flipY=true)
    side_art_w = cab_outer_l - 0.042
    side_art_h = cab_depth - 0.022
    create_uv_quad_oriented(
        "Cabinet_SideArt_Right",
        side_art_w,
        side_art_h,
        (cab_outer_w * 0.5 + 0.0022, 0.0, 0.0),
        (math.pi * 0.5, 0.0, math.pi * 0.5),
        mat_art_placeholder,
        parent=box_anchor,
    )
    create_uv_quad_oriented(
        "Cabinet_SideArt_Left",
        side_art_w,
        side_art_h,
        (-(cab_outer_w * 0.5 + 0.0022), 0.0, 0.0),
        (math.pi * 0.5, 0.0, -math.pi * 0.5),
        mat_art_placeholder,
        parent=box_anchor,
    )

    # Flush UV-mapped Front Cabinet Artwork Panel (cabinet_front.png, flipY=false)
    front_local_y = -cab_outer_l * 0.5 - 0.0022
    create_uv_screen_quad(
        "Cabinet_FrontArt",
        cab_outer_w - 0.022,
        cab_depth - 0.022,
        (0.0, front_local_y, 0.0),
        mat_art_placeholder,
        parent=box_anchor,
    )

    # Centered Real-World Arcade Coin Door (aligned dead-center inside Cabinet_FrontArt frame!)
    door_y = front_local_y - 0.009
    _create_opt_box(
        "Cabinet_CoinDoorFrame",
        (0.224, 0.020, 0.204),
        (0.0, door_y, 0.0),
        mat_gunmetal,
        bevel=0.0045,
        bevel_segments=2,
        parent=box_anchor,
    )

    bm_door_dark = bmesh.new()
    _add_box_to_bm(bm_door_dark, (0.192, 0.014, 0.172), (0.0, door_y - 0.006, 0.0), bevel=0.003)
    for bx in (-0.046, 0.046):
        _add_box_to_bm(bm_door_dark, (0.028, 0.006, 0.018), (bx, door_y - 0.019, -0.040), bevel=0.0)
    _finish_bm_mesh("Cabinet_CoinDoorDark", bm_door_dark, mat_dark, box_anchor)

    bm_door_chrome = bmesh.new()
    _add_box_to_bm(bm_door_chrome, (0.184, 0.006, 0.008), (0.0, door_y - 0.013, 0.002), bevel=0.0015)
    _add_cyl_to_bm(
        bm_door_chrome,
        0.009,
        0.008,
        0.008,
        (0.072, door_y - 0.014, 0.062),
        segments=24,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.0015,
        cap_bottom=False,
    )
    for bx in (-0.046, 0.046):
        _add_box_to_bm(bm_door_chrome, (0.042, 0.008, 0.052), (bx, door_y - 0.013, 0.036), bevel=0.002)
        _add_box_to_bm(bm_door_chrome, (0.040, 0.012, 0.032), (bx, door_y - 0.014, -0.038), bevel=0.0025)
    _finish_bm_mesh("Cabinet_CoinDoorChrome", bm_door_chrome, mat_chrome, box_anchor)

    bm_coin_slots = bmesh.new()
    for bx in (-0.046, 0.046):
        _add_box_to_bm(bm_coin_slots, (0.032, 0.010, 0.042), (bx, door_y - 0.016, 0.036), bevel=0.0025)
    _finish_bm_mesh("Cabinet_CoinSlots", bm_coin_slots, mat_coral_glow, box_anchor)

    # Physical Side Flipper Buttons with Brushed Chrome Bezel Collars
    bm_flip_bezels = bmesh.new()
    bm_flip_buttons = bmesh.new()
    for side_sign in (-1.0, 1.0):
        bx = side_sign * (cab_outer_w * 0.5 + 0.004)
        by = pf_h - 0.088
        bz = pf_hl - 0.105
        _add_cyl_to_bm(
            bm_flip_bezels,
            0.021,
            0.019,
            0.009,
            world_three_to_blender(bx, by, bz),
            segments=24,
            rotation=(0.0, math.pi * 0.5, 0.0),
            bevel_top=0.002 if side_sign > 0 else 0.0,
            bevel_bottom=0.002 if side_sign < 0 else 0.0,
            cap_bottom=side_sign < 0,
            cap_top=side_sign > 0,
        )
        _add_cyl_to_bm(
            bm_flip_buttons,
            0.0145,
            0.0135,
            0.015,
            world_three_to_blender(bx + side_sign * 0.005, by, bz),
            segments=24,
            rotation=(0.0, math.pi * 0.5, 0.0),
            bevel_top=0.003 if side_sign > 0 else 0.0,
            bevel_bottom=0.003 if side_sign < 0 else 0.0,
            cap_bottom=side_sign < 0,
            cap_top=side_sign > 0,
        )
    _finish_bm_mesh("Cabinet_FlipperBezels", bm_flip_bezels, mat_chrome, root)
    _finish_bm_mesh("Cabinet_FlipperButtons", bm_flip_buttons, mat_coral, root)

    # -----------------------------------------------------------------------
    # 2. 4 Tapered Brushed-Chrome Cabinet Legs + Corner Plates + Bolts + Rubber Feet
    # -----------------------------------------------------------------------
    leg_positions = [
        ("RL", -cab_outer_w * 0.465, -cab_outer_l * 0.43, 0.77),
        ("RR", cab_outer_w * 0.465, -cab_outer_l * 0.43, 0.77),
        ("FL", -cab_outer_w * 0.465, cab_outer_l * 0.455, 0.70),
        ("FR", cab_outer_w * 0.465, cab_outer_l * 0.455, 0.70),
    ]
    bm_legs = bmesh.new()
    bm_nuts = bmesh.new()
    bm_feet = bmesh.new()
    for _tag, lx, lz, leg_h in leg_positions:
        _add_cyl_to_bm(
            bm_legs,
            0.019,
            0.029,
            leg_h,
            world_three_to_blender(lx, leg_h * 0.5 + 0.020, lz),
            segments=24,
            bevel_top=0.0,
            bevel_bottom=0.0025,
            cap_bottom=True,
            cap_top=False,
        )
        _add_box_to_bm(
            bm_legs,
            (0.064, 0.064, 0.096),
            world_three_to_blender(lx, leg_h + 0.022, lz),
            bevel=0.0045,
        )
        _add_cyl_to_bm(
            bm_nuts,
            0.014,
            0.014,
            0.014,
            world_three_to_blender(lx, 0.022, lz),
            segments=6,
            cap_bottom=False,
            cap_top=False,
            smooth_sides=False,
        )
        _add_cyl_to_bm(
            bm_feet,
            0.032,
            0.026,
            0.018,
            world_three_to_blender(lx, 0.009, lz),
            segments=24,
            bevel_top=0.003,
            cap_bottom=False,
        )
    _finish_bm_mesh("Cabinet_Legs", bm_legs, mat_chrome, root)
    _finish_bm_mesh("Cabinet_FootNuts", bm_nuts, mat_gold, root)
    _finish_bm_mesh("Cabinet_Feet", bm_feet, mat_dark, root)

    # -----------------------------------------------------------------------
    # 3. Pure Full-Bleed Space Cadet Arcade Backbox:
    #    Generous Backlit Backbox_Translite + Sleek Physical Molded Backbox_SpeakerGrille
    # -----------------------------------------------------------------------
    bb_w = cab_outer_w + 0.056   # 0.680m commanding arcade silhouette
    bb_h = 0.60                  # Full arcade backbox height
    bb_d = 0.195
    bb_tilt = 0.14               # Gently angled downward toward Play View camera

    backbox_root = create_empty(
        "Backbox_Root",
        location=world_three_to_blender(0.0, 1.325, -0.57),
        rotation=(bb_tilt, 0.0, 0.0),
        parent=root,
    )

    # Outer stylized beveled deep-navy backbox shell
    create_box(
        "Backbox_Shell",
        (bb_w, bb_d, bb_h),
        (0.0, 0.0, 0.0),
        mat_body,
        bevel=0.014,
        bevel_segments=3,
        parent=backbox_root,
    )

    front_face_y = -bb_d * 0.5
    translite_w = bb_w - 0.056   # 0.624m full-bleed illuminated centerpiece
    translite_h = bb_h - 0.095   # 0.505m tall upper poster showcase
    translite_z = bb_h * 0.5 - translite_h * 0.5 - 0.022  # +0.0255m
    divider_z = translite_z - translite_h * 0.5 - 0.0055  # -0.2325m
    grille_h = 0.052
    grille_w = bb_w - 0.044      # 0.636m
    grille_z = -bb_h * 0.5 + grille_h * 0.5 + 0.011       # -0.263m

    # Side retro-sci-fi coral trim chevrons on backbox cheeks
    bm_bb_coral = bmesh.new()
    for side in (-1, 1):
        _add_box_to_bm(
            bm_bb_coral,
            (0.007, bb_d - 0.046, bb_h - 0.09),
            (side * (bb_w * 0.5 + 0.002), 0.0, 0.0),
            bevel=0.0022,
        )
    # Center star-core ruby jewel on speaker wing badge
    _add_cyl_to_bm(
        bm_bb_coral,
        0.0072,
        0.0060,
        0.004,
        (0.0, front_face_y - 0.0245, grille_z),
        segments=28,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.0012,
        cap_bottom=False,
    )
    _finish_bm_mesh("Backbox_SideTrimCoral", bm_bb_coral, mat_coral, backbox_root)

    # Dark backbox trim: neck + inner bezel framing upper translite & lower speaker strip
    bm_bb_dark = bmesh.new()
    _add_box_to_bm(bm_bb_dark, (cab_outer_w * 0.88, 0.17, 0.25), (0.0, 0.015, -bb_h * 0.50), bevel=0.008)
    _add_box_to_bm(bm_bb_dark, (bb_w - 0.022, 0.022, bb_h - 0.022), (0.0, front_face_y - 0.002, 0.0), bevel=0.0055)
    # Deep acoustic backing behind speaker louver grille
    _add_box_to_bm(bm_bb_dark, (grille_w - 0.012, 0.008, grille_h - 0.008), (0.0, front_face_y - 0.014, grille_z), bevel=0.002)
    _finish_bm_mesh("Backbox_DarkTrim", bm_bb_dark, mat_dark, backbox_root)

    # Sleek physical molded Speaker Grille Strip (`Backbox_SpeakerGrille`) with subtle horizontal louver ribs
    bm_grille = bmesh.new()
    # Outer grille frame border (top, bottom, left, right) + center badge escutcheon block
    _add_box_to_bm(bm_grille, (grille_w, 0.014, 0.0055), (0.0, front_face_y - 0.015, grille_z + grille_h * 0.5 - 0.0028), bevel=0.0012)
    _add_box_to_bm(bm_grille, (grille_w, 0.014, 0.0055), (0.0, front_face_y - 0.015, grille_z - grille_h * 0.5 + 0.0028), bevel=0.0012)
    for side in (-1, 1):
        _add_box_to_bm(bm_grille, (0.012, 0.014, grille_h), (side * (grille_w * 0.5 - 0.006), front_face_y - 0.015, grille_z), bevel=0.0015)
        # 5 subtle horizontal angled louver ribs per side flanking the centered wing badge
        louver_span = grille_w * 0.5 - 0.072
        louver_cx = side * (0.056 + louver_span * 0.5)
        for rib_z in (-0.0156, -0.0078, 0.0, 0.0078, 0.0156):
            _add_box_to_bm(
                bm_grille,
                (louver_span, 0.0065, 0.0038),
                (louver_cx, front_face_y - 0.0185, grille_z + rib_z),
                rotation=(0.24, 0.0, 0.0),
                bevel=0.0008,
            )
    # Center badge escutcheon plate
    _add_box_to_bm(bm_grille, (0.104, 0.012, grille_h - 0.010), (0.0, front_face_y - 0.017, grille_z), bevel=0.0035)
    _finish_bm_mesh("Backbox_SpeakerGrille", bm_grille, mat_gunmetal, backbox_root)

    # Gold backbox accents: cheek chevrons, top pinstripe & sculpted Space Cadet Wing Badge on SpeakerGrille
    bm_bb_gold = bmesh.new()
    for side in (-1, 1):
        _add_box_to_bm(
            bm_bb_gold,
            (0.008, bb_d - 0.088, bb_h - 0.15),
            (side * (bb_w * 0.5 + 0.003), 0.0, 0.0),
            bevel=0.002,
        )
        # Sculpted 3-tier Space Cadet delta wing feathers flanking center badge disc
        wing_poly = [
            (side * 0.010, grille_z + 0.007),
            (side * 0.044, grille_z + 0.013),
            (side * 0.039, grille_z + 0.005),
            (side * 0.035, grille_z + 0.003),
            (side * 0.038, grille_z - 0.002),
            (side * 0.031, grille_z - 0.005),
            (side * 0.033, grille_z - 0.009),
            (side * 0.010, grille_z - 0.008),
        ]
        if side < 0:
            wing_poly = list(reversed(wing_poly))
        _add_extruded_poly_xz_to_bm(bm_bb_gold, wing_poly, front_face_y - 0.0235, 0.0035)
    _add_box_to_bm(bm_bb_gold, (bb_w - 0.036, 0.016, 0.005), (0.0, front_face_y - 0.012, bb_h * 0.5 - 0.019), bevel=0.0012)
    _add_cyl_to_bm(
        bm_bb_gold,
        0.0135,
        0.0120,
        0.0045,
        (0.0, front_face_y - 0.0225, grille_z),
        segments=28,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.0012,
        cap_bottom=False,
    )
    _finish_bm_mesh("Backbox_GoldTrim", bm_bb_gold, mat_gold, backbox_root)

    # Chrome backbox hardware: top retaining lip, translite side/divider molding & center badge ring
    bm_bb_chrome = bmesh.new()
    _add_box_to_bm(bm_bb_chrome, (bb_w - 0.020, 0.020, 0.012), (0.0, front_face_y - 0.009, bb_h * 0.5 - 0.011), bevel=0.0025)
    _add_box_to_bm(bm_bb_chrome, (bb_w - 0.030, 0.022, 0.009), (0.0, front_face_y - 0.010, divider_z), bevel=0.0022)
    for side in (-1, 1):
        _add_box_to_bm(
            bm_bb_chrome,
            (0.008, 0.016, translite_h + 0.006),
            (side * (translite_w * 0.5 + 0.005), front_face_y - 0.011, translite_z),
            bevel=0.0018,
        )
    _add_cyl_to_bm(
        bm_bb_chrome,
        0.016,
        0.015,
        0.0035,
        (0.0, front_face_y - 0.021, grille_z),
        segments=28,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.001,
        cap_bottom=False,
    )
    _finish_bm_mesh("Backbox_ChromeTrim", bm_bb_chrome, mat_chrome, backbox_root)

    # Generous Full-Bleed Upper Backlit Space Cadet Translite Quad (backglass_translite.png, flipY=false)
    create_uv_screen_quad(
        "Backbox_Translite",
        translite_w,
        translite_h,
        (0.0, front_face_y - 0.015, translite_z),
        mat_art_placeholder,
        parent=backbox_root,
    )

    # -----------------------------------------------------------------------
    # 4. Playfield-Aligned Cabinet Frame (Rails, Lockdown Bar, Apron, Ball Tray, Plunger, Glass)
    # -----------------------------------------------------------------------
    pf_frame = create_empty(
        "Cabinet_Playfield_Frame",
        location=world_three_to_blender(0.0, pf_h, 0.0),
        rotation=(tilt_rad, 0.0, 0.0),
        parent=root,
    )

    # Flush deep-navy upper cheek walls below chrome side rails
    rail_h = 0.096
    bm_side_upper = bmesh.new()
    for sx in (-pf_hw - 0.017, pf_hw + 0.017):
        _add_box_to_bm(bm_side_upper, (0.032, cab_outer_l - 0.01, 0.065), pf_to_blender(sx, 0.006, -0.005), bevel=0.003)
    _finish_bm_mesh("Cabinet_SideWallUpper", bm_side_upper, mat_body, pf_frame)

    # Brushed chrome side armor rails + smooth curved front lockdown bar + plunger escutcheon
    pl = spec["plunger"]
    ball_r = spec["ballRadius"]
    bm_pf_chrome = bmesh.new()
    for sx in (-pf_hw - 0.017, pf_hw + 0.017):
        _add_box_to_bm(bm_pf_chrome, (0.028, pf_l + 0.08, rail_h), pf_to_blender(sx, 0.01, rail_h * 0.44), bevel=0.0045, bevel_segments=3)
    _add_box_to_bm(
        bm_pf_chrome,
        (cab_outer_w + 0.012, 0.064, 0.040),
        pf_to_blender(0.0, pf_hl + 0.036, 0.044),
        bevel=0.009,
        bevel_segments=3,
    )
    _add_cyl_to_bm(
        bm_pf_chrome,
        0.025,
        0.022,
        0.014,
        pf_to_blender(pl["x"], pf_hl + 0.068, ball_r),
        segments=28,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.003,
        cap_bottom=False,
    )
    _finish_bm_mesh("Cabinet_SideRails", bm_pf_chrome, mat_chrome, pf_frame)

    # Rear top cap trim rail under backbox
    _create_opt_box(
        "Cabinet_RearTrim",
        (cab_outer_w, 0.045, rail_h),
        pf_to_blender(0.0, -pf_hl - 0.025, rail_h * 0.42),
        mat_dark,
        bevel=0.005,
        parent=pf_frame,
    )

    # Warm-gold center badge on lockdown bar
    _create_opt_box(
        "Cabinet_LockdownTrim",
        (cab_outer_w * 0.46, 0.014, 0.004),
        pf_to_blender(0.0, pf_hl + 0.036, 0.065),
        mat_gold,
        bevel=0.0014,
        parent=pf_frame,
    )

    # Front Lower Left Apron Wing + UV-Mapped Space Cadet Apron Artwork (apron.png, flipY=true)
    _create_opt_box(
        "Cabinet_ApronLeft",
        (0.138, 0.068, 0.024),
        pf_to_blender(-0.207, 0.514, 0.012),
        mat_apron,
        bevel=0.0035,
        parent=pf_frame,
    )
    create_uv_quad_oriented(
        "Cabinet_ApronArt",
        0.132,
        0.064,
        pf_to_blender(-0.207, 0.514, 0.0252),
        (0.0, 0.0, 0.0),
        mat_art_placeholder,
        parent=pf_frame,
    )

    # Skeuomorphic Remaining 3-Ball Tray built cleanly below rightApron beside the shooter lane
    tray_x = 0.168
    tray_y = 0.516
    tray_len = 0.104
    tray_w = 0.038
    tray_h = 0.032
    tray_wall = 0.0042

    tray_root = create_empty(
        "BallTray_Root",
        location=pf_to_blender(tray_x, tray_y, 0.019),
        parent=pf_frame,
    )
    create_box(
        "BallTray_Bed",
        (tray_len, tray_w, 0.005),
        (0.0, 0.0, -tray_h * 0.5 + 0.0025),
        mat_tray_bed,
        parent=tray_root,
    )
    bm_tray_walls = bmesh.new()
    _add_box_to_bm(bm_tray_walls, (tray_len + tray_wall * 2, tray_wall, tray_h), (0.0, tray_w * 0.5, 0.0), bevel=0.0015)
    _add_box_to_bm(bm_tray_walls, (tray_len + tray_wall * 2, tray_wall, tray_h), (0.0, -tray_w * 0.5, 0.0), bevel=0.0015)
    _add_box_to_bm(bm_tray_walls, (tray_wall, tray_w + tray_wall * 2, tray_h), (-tray_len * 0.5, 0.0, 0.0), bevel=0.0015)
    _finish_bm_mesh("BallTray_Walls", bm_tray_walls, mat_apron, tray_root)

    _create_opt_box(
        "BallTray_FeedLip",
        (tray_wall, tray_w, tray_h * 0.42),
        (tray_len * 0.5, 0.0, -tray_h * 0.28),
        mat_gold,
        bevel=0.0012,
        parent=tray_root,
    )
    bm_tray_rim_chrome = bmesh.new()
    for ry in (tray_w * 0.5, -tray_w * 0.5):
        _add_box_to_bm(bm_tray_rim_chrome, (tray_len + 0.014, 0.007, 0.005), (0.0, ry, tray_h * 0.5 + 0.002), bevel=0.0015)
    _finish_bm_mesh("BallTray_RimChrome", bm_tray_rim_chrome, mat_chrome, tray_root)

    bm_tray_rim_cyan = bmesh.new()
    for rx in (-tray_len * 0.5 - 0.002, tray_len * 0.5 + 0.002):
        _add_box_to_bm(bm_tray_rim_cyan, (0.007, tray_w + 0.008, 0.005), (rx, 0.0, tray_h * 0.5 + 0.002), bevel=0.0015)
    _finish_bm_mesh("BallTray_RimCyan", bm_tray_rim_cyan, mat_cyan_trim, tray_root)

    create_box(
        "BallTray_Glass",
        (tray_len - 0.002, tray_w - 0.002, 0.002),
        (0.0, 0.0, tray_h * 0.5 + 0.002),
        mat_tray_glass,
        parent=tray_root,
    )

    # Analog Plunger Assembly (origin matches TABLE.plunger exact coordinates!)
    plunger_rod = create_empty(
        "Plunger_Rod",
        location=pf_to_blender(pl["x"], pl["restY"], ball_r),
        parent=pf_frame,
    )
    _create_opt_cyl(
        "Plunger_RubberTip",
        0.0115,
        0.0105,
        0.014,
        (0.0, -0.003, 0.0),
        mat_rubber,
        segments=24,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.001,
        bevel_bottom=0.002,
        parent=plunger_rod,
    )
    shaft_len = 0.215
    _create_opt_cyl(
        "Plunger_Shaft",
        0.0046,
        0.0046,
        shaft_len,
        (0.0, -(shaft_len * 0.5 + 0.006), 0.0),
        mat_chrome,
        segments=24,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        cap_bottom=False,
        cap_top=False,
        parent=plunger_rod,
    )
    create_uv_sphere(
        "Plunger_Knob",
        0.02,
        (0.0, -(shaft_len + 0.012), 0.0),
        mat_knob,
        segments=28,
        ring_count=18,
        parent=plunger_rod,
    )
    _create_opt_cyl(
        "Plunger_KnobCollar",
        0.0135,
        0.0135,
        0.004,
        (0.0, -(shaft_len + 0.028), 0.0),
        mat_gold,
        segments=24,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.001,
        cap_bottom=False,
        parent=plunger_rod,
    )

    spring_anchor_y = pf_hl - 0.008
    spring_len = spring_anchor_y - pl["restY"] - 0.008
    create_helical_spring(
        "Plunger_Spring",
        coil_radius=0.0095,
        wire_radius=0.0017,
        length=max(0.06, spring_len),
        turns=9,
        mat=mat_chrome,
        location=pf_to_blender(pl["x"], spring_anchor_y, ball_r),
        parent=pf_frame,
    )

    # Full Playfield Top Glass Cover (ultra-clear)
    create_box(
        "Cabinet_Glass",
        (pf_w + 0.008, pf_l + 0.016, 0.004),
        pf_to_blender(0.0, 0.0, 0.098),
        mat_glass,
        parent=pf_frame,
    )

    export_glb("cabinet.glb")


if __name__ == "__main__":
    build_cabinet()
