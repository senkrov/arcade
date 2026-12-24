"""Generate and export Machine #2 — Data East Batman (1991) stylized 3D cabinet (.glb):
- Jet-black beveled wooden cabinet matching Machine #1's chunky stylized proportions
- Clean UV-mapped artwork quads for runtime texture swapping (/public/assets/textures/batman/):
    * Batman_SideArt_Left / Batman_SideArt_Right  -> cabinet_sides.png
    * Batman_FrontArt                             -> cabinet_front.png
    * Batman_ApronArt                             -> apron.png
    * Backbox_Translite                           -> backglass_translite.png
- Pure Full-Bleed 1991 Data East Backbox silhouette (zero side monitor wings or DMD cutout):
    * Generous full-bleed backlit Backbox_Translite upper showcase
    * Sleek black physical speaker louver strip (Backbox_SpeakerGrille) flanked by dual sculpted yellow/black Bat-oval badges
- Black powder-coated legs, yellow side flipper buttons, dark coin door
- Recessed glass-windowed 3-ball skeuomorphic tray (BallTray_Root) beside shooter lane
- Animated Analog Plunger assembly (Plunger_Rod + 3D helical Plunger_Spring)
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))

from cabinet import (
    _add_box_to_bm,
    _add_cyl_to_bm,
    _add_extruded_poly_xz_to_bm,
    _create_opt_box,
    _finish_bm_mesh,
    _merge_bm,
    create_uv_screen_quad,
)
from common import (
    REPO_ROOT,
    STYLE,
    add_bevel_modifier,
    apply_bm_smooth_by_angle,
    create_box,
    create_empty,
    create_uv_sphere,
    export_glb,
    link_object,
    make_glass_material,
    make_pbr_material,
    pf_to_blender,
    reset_scene,
    shade_smooth_auto,
    shade_smooth_by_angle,
    world_three_to_blender,
)


def build_smooth_bat_silhouette(arc_steps: int = 8) -> list[tuple[float, float]]:
    """Sample a crisp, curve-smoothed 1989/1991 Bat-Emblem silhouette in normalized [-1..1] XY (CW).
    Preserves razor-sharp ear/wing/tail cusps while sampling smooth quadratic Bezier curves along
    the outer elliptical wings, scalloped under-wing arches, shoulder swoops, and head crown.
    """
    pts: list[tuple[float, float]] = []

    def qbez(
        p0: tuple[float, float],
        ctrl: tuple[float, float],
        p2: tuple[float, float],
        steps: int,
    ) -> None:
        for s in range(steps):
            t = s / steps
            mt = 1.0 - t
            x = mt * mt * p0[0] + 2.0 * mt * t * ctrl[0] + t * t * p2[0]
            y = mt * mt * p0[1] + 2.0 * mt * t * ctrl[1] + t * t * p2[1]
            if not pts or math.hypot(x - pts[-1][0], y - pts[-1][1]) > 1e-6:
                pts.append((x, y))

    ear_steps = max(2, arc_steps // 2)
    crown_steps = max(4, arc_steps // 2)

    # Head crown (left ear inner base -> center crown -> right ear inner base)
    qbez((-0.075, 0.36), (0.0, 0.45), (0.075, 0.36), crown_steps)
    # Right pointed bat ear
    qbez((0.075, 0.36), (0.11, 0.50), (0.138, 0.64), ear_steps)
    qbez((0.138, 0.64), (0.168, 0.46), (0.195, 0.29), ear_steps)
    # Right shoulder concave swoop to upper wing cusp
    qbez((0.195, 0.29), (0.39, 0.25), (0.645, 0.585), arc_steps)
    # Right outer convex elliptical wing sweep
    qbez((0.645, 0.585), (0.975, 0.17), (0.765, -0.285), arc_steps + 2)
    # Right outer scalloped under-wing arch #1
    qbez((0.765, -0.285), (0.575, -0.025), (0.42, -0.43), arc_steps)
    # Right inner scalloped under-wing arch #2 to sharp central tail point
    qbez((0.42, -0.43), (0.205, -0.105), (0.0, -0.69), arc_steps)
    # Left inner scalloped under-wing arch #2 from tail point
    qbez((0.0, -0.69), (-0.205, -0.105), (-0.42, -0.43), arc_steps)
    # Left outer scalloped under-wing arch #1
    qbez((-0.42, -0.43), (-0.575, -0.025), (-0.765, -0.285), arc_steps)
    # Left outer convex elliptical wing sweep
    qbez((-0.765, -0.285), (-0.975, 0.17), (-0.645, 0.585), arc_steps + 2)
    # Left shoulder concave swoop to left ear outer base
    qbez((-0.645, 0.585), (-0.39, 0.25), (-0.195, 0.29), arc_steps)
    # Left pointed bat ear
    qbez((-0.195, 0.29), (-0.168, 0.46), (-0.138, 0.64), ear_steps)
    qbez((-0.138, 0.64), (-0.11, 0.50), (-0.075, 0.36), ear_steps)

    return pts


BAT_OVAL_SILHOUETTE_XZ: list[tuple[float, float]] = build_smooth_bat_silhouette(6)


def _add_elliptical_disc_xz_to_bm(
    dst: bmesh.types.BMesh,
    cx: float,
    y_front: float,
    cz: float,
    rx: float,
    rz: float,
    depth: float,
    segments: int = 36,
) -> None:
    """Add a front-facing (-Y) smooth-beveled elliptical oval medallion centered at (cx, y_front, cz)."""
    sub = bmesh.new()
    ch = min(depth * 0.48, min(rx, rz) * 0.16)
    profile = [(rx, rz, y_front + depth)]
    for step_i in range(4):
        ang = (step_i / 3.0) * (math.pi * 0.5)
        inset = ch * (1.0 - math.cos(ang))
        py = y_front + ch * (1.0 - math.sin(ang))
        profile.append((rx * 0.985 - inset, rz * 0.985 - inset, py))

    rings = []
    for prx, prz, py in profile:
        rings.append(
            [
                sub.verts.new(
                    (
                        cx + prx * math.cos((k / segments) * 2.0 * math.pi),
                        py,
                        cz + prz * math.sin((k / segments) * 2.0 * math.pi),
                    )
                )
                for k in range(segments)
            ]
        )
    for r_i in range(len(rings) - 1):
        r0, r1 = rings[r_i], rings[r_i + 1]
        for k in range(segments):
            kn = (k + 1) % segments
            f_side = sub.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
            f_side.smooth = True
    f_cap = sub.faces.new(list(reversed(rings[-1])))
    f_cap.smooth = False
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    _merge_bm(dst, sub)
    sub.free()


def create_cylinder_opt(
    name: str,
    radius_bottom: float,
    radius_top: float,
    height: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 24,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    bevel_segments: int = 2,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Smooth-shaded cylinder with angle-split flat caps or rounded multi-segment bevel."""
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


def create_helical_spring_opt(
    name: str,
    coil_radius: float,
    wire_radius: float,
    length: float,
    turns: int,
    mat: bpy.types.Material,
    location: tuple[float, float, float],
    parent: bpy.types.Object,
    bevel_resolution: int = 3,
) -> bpy.types.Object:
    """Create a smooth round 3D helical spring (`bevel_resolution=3`) extending along +Y."""
    curve_data = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve_data.dimensions = "3D"
    curve_data.bevel_depth = wire_radius
    curve_data.bevel_resolution = bevel_resolution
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

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    mesh_obj = bpy.context.active_object
    mesh_obj.select_set(False)
    shade_smooth_by_angle(mesh_obj, 0.78)
    return mesh_obj


def merge_sibling_meshes(
    objs: list[bpy.types.Object],
    name: str,
    mat: bpy.types.Material,
    parent: bpy.types.Object | None,
) -> bpy.types.Object:
    """Bake modifiers and combine static sibling objects sharing a parent & material into 1 mesh."""
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bm_merged = bmesh.new()

    for obj in objs:
        eval_obj = obj.evaluated_get(depsgraph)
        tmp_mesh = bpy.data.meshes.new_from_object(eval_obj)
        tmp_mesh.transform(obj.matrix_basis)
        bm_merged.from_mesh(tmp_mesh)
        bpy.data.meshes.remove(tmp_mesh)

        old_mesh = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if old_mesh is not None and old_mesh.users == 0:
            bpy.data.meshes.remove(old_mesh)

    apply_bm_smooth_by_angle(bm_merged, angle=0.82, keep_flat_faces=True)
    out_mesh = bpy.data.meshes.new(name)
    bm_merged.to_mesh(out_mesh)
    bm_merged.free()

    out_obj = bpy.data.objects.new(name, out_mesh)
    out_obj.data.materials.append(mat)
    link_object(out_obj, parent)
    return out_obj


BATMAN_SPEC_PATH = REPO_ROOT / "src" / "tables" / "batman_layout.json"


def load_batman_spec() -> dict:
    with open(BATMAN_SPEC_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def create_uv_quad_oriented(
    name: str,
    width: float,
    height: float,
    location: tuple[float, float, float],
    rotation: tuple[float, float, float],
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    """Create a planar UV-mapped quad in local XY facing +Z (UV [0..1] upright when flipY=true)."""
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


def build_batman_cabinet() -> None:
    reset_scene()
    spec = load_batman_spec()
    cab = STYLE["cabinet"]
    rough = STYLE["roughness"]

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

    # Iconic 1991 Data East Batman palette (jet black satin cabinet + bat-yellow + gunmetal chrome)
    mat_black = make_pbr_material("BatCab_Black", (0.018, 0.020, 0.028, 1.0), roughness=0.38, metallic=0.12)
    mat_obsidian = make_pbr_material("BatCab_Obsidian", (0.008, 0.009, 0.014, 1.0), roughness=0.58, metallic=0.10)
    mat_gunmetal = make_pbr_material("BatCab_Gunmetal", (0.12, 0.14, 0.18, 1.0), roughness=0.32, metallic=0.78)
    mat_chrome = make_pbr_material("BatCab_Chrome", (0.82, 0.86, 0.92, 1.0), roughness=rough["chrome"], metallic=0.92)
    mat_yellow = make_pbr_material(
        "BatCab_BatYellow",
        (0.98, 0.78, 0.04, 1.0),
        roughness=0.28,
        metallic=0.1,
        emissive_color=(0.98, 0.78, 0.04, 1.0),
        emissive_strength=0.45,
    )
    mat_tray_bed = make_pbr_material("BatCab_TrayBed", (0.016, 0.018, 0.026, 1.0), roughness=0.65, metallic=0.22)
    mat_rubber = make_pbr_material("BatCab_Rubber", (0.08, 0.08, 0.1, 1.0), roughness=rough["rubber"], metallic=0.05)
    mat_glass = make_glass_material("Cabinet_Glass_Mat", alpha=0.06, roughness=0.18)
    mat_tray_glass = make_glass_material("BallTray_Glass_Mat", alpha=0.12, roughness=0.14)
    mat_art_placeholder = make_pbr_material("BatCab_ArtPlaceholder", (0.05, 0.06, 0.09, 1.0), roughness=0.36, metallic=0.06)

    root = create_empty("Batman_Cabinet_Root")

    # 1. Hollow-Top Jet-Black Cabinet Box + UV-Mapped Side & Front Art Panels + Coin Door
    box_loc = world_three_to_blender(0.0, pf_h - cab_depth * 0.5 - 0.022, cab_center_z_three)
    create_box(
        "Cabinet_LowerBox",
        (cab_outer_w, cab_outer_l, cab_depth),
        box_loc,
        mat_black,
        rotation=(tilt_rad, 0.0, 0.0),
        bevel=STYLE["bevel_cabinet"],
        bevel_segments=3,
        parent=root,
    )

    # UV-mapped Left & Right Cabinet Side Artwork Panels (cabinet_sides.png)
    side_art_w = cab_outer_l - 0.05
    side_art_h = cab_depth - 0.025
    create_uv_quad_oriented(
        "Batman_SideArt_Right",
        side_art_w,
        side_art_h,
        world_three_to_blender(cab_outer_w * 0.5 + 0.003, pf_h - cab_depth * 0.5 - 0.022, cab_center_z_three),
        (math.pi * 0.5, tilt_rad, math.pi * 0.5),
        mat_art_placeholder,
        parent=root,
    )
    create_uv_quad_oriented(
        "Batman_SideArt_Left",
        side_art_w,
        side_art_h,
        world_three_to_blender(-(cab_outer_w * 0.5 + 0.003), pf_h - cab_depth * 0.5 - 0.022, cab_center_z_three),
        (math.pi * 0.5, -tilt_rad, -math.pi * 0.5),
        mat_art_placeholder,
        parent=root,
    )

    # UV-mapped Front Cabinet Artwork Panel (cabinet_front.png: Joker left, Batman right)
    front_z = cab_center_z_three + cab_outer_l * 0.5 + 0.005
    coin_y = pf_h - 0.185
    create_uv_screen_quad(
        "Batman_FrontArt",
        cab_outer_w - 0.02,
        cab_depth - 0.02,
        world_three_to_blender(0.0, coin_y, front_z - 0.002),
        mat_art_placeholder,
        parent=root,
    )

    # Black Data East Coin Door (centered cleanly between Joker left & Batman right portraits)
    coin_gunmetal_parts = [
        create_box(
            "Cabinet_CoinDoorFrame",
            (0.22, 0.024, 0.20),
            world_three_to_blender(0.0, coin_y + 0.006, front_z + 0.006),
            mat_gunmetal,
            bevel=0.005,
            bevel_segments=2,
            parent=root,
        ),
    ]
    create_box(
        "Cabinet_CoinDoorInset",
        (0.185, 0.016, 0.165),
        world_three_to_blender(0.0, coin_y + 0.006, front_z + 0.014),
        mat_black,
        bevel=0.003,
        bevel_segments=2,
        parent=root,
    )
    coin_yellow_parts = []
    for idx, bx in enumerate((-0.044, 0.044)):
        coin_yellow_parts.append(
            create_box(
                f"Cabinet_CoinSlot_{idx}",
                (0.032, 0.012, 0.044),
                world_three_to_blender(bx, coin_y + 0.036, front_z + 0.02),
                mat_yellow,
                bevel=0.0025,
                bevel_segments=2,
                parent=root,
            )
        )
        coin_gunmetal_parts.append(
            create_box(
                f"Cabinet_CoinReturn_{idx}",
                (0.038, 0.012, 0.028),
                world_three_to_blender(bx, coin_y - 0.032, front_z + 0.019),
                mat_gunmetal,
                bevel=0.0025,
                bevel_segments=2,
                parent=root,
            )
        )
    merge_sibling_meshes(coin_gunmetal_parts, "Cabinet_CoinDoorFrame", mat_gunmetal, root)

    # Classic Yellow Side Flipper Buttons
    for side_name, sx in (("Left", -cab_outer_w * 0.5 - 0.007), ("Right", cab_outer_w * 0.5 + 0.007)):
        coin_yellow_parts.append(
            create_cylinder_opt(
                f"Cabinet_FlipperButton_{side_name}",
                0.016,
                0.015,
                0.016,
                world_three_to_blender(sx, pf_h - 0.085, pf_hl - 0.11),
                mat_yellow,
                segments=24,
                rotation=(0.0, math.pi * 0.5, 0.0),
                bevel=0.003,
                bevel_segments=2,
                parent=root,
            )
        )
    merge_sibling_meshes(coin_yellow_parts, "Cabinet_YellowHardware", mat_yellow, root)

    # 2. 4 Black Powder-Coated Tapered Legs + Rubber Leveler Feet
    leg_positions = [
        ("RL", -cab_outer_w * 0.465, -cab_outer_l * 0.43, 0.77),
        ("RR", cab_outer_w * 0.465, -cab_outer_l * 0.43, 0.77),
        ("FL", -cab_outer_w * 0.465, cab_outer_l * 0.455, 0.70),
        ("FR", cab_outer_w * 0.465, cab_outer_l * 0.455, 0.70),
    ]
    bm_legs = bmesh.new()
    bm_feet = bmesh.new()
    for _tag, lx, lz, leg_h in leg_positions:
        _add_cyl_to_bm(
            bm_legs,
            0.019,
            0.029,
            leg_h,
            world_three_to_blender(lx, leg_h * 0.5 + 0.018, lz),
            segments=24,
            bevel_top=0.0,
            bevel_bottom=0.0025,
            cap_bottom=True,
            cap_top=False,
        )
        _add_box_to_bm(
            bm_legs,
            (0.062, 0.062, 0.09),
            world_three_to_blender(lx, leg_h + 0.02, lz),
            bevel=0.004,
            bevel_segments=2,
        )
        _add_cyl_to_bm(
            bm_feet,
            0.032,
            0.025,
            0.02,
            world_three_to_blender(lx, 0.01, lz),
            segments=24,
            bevel_top=0.003,
            cap_bottom=False,
        )
    _finish_bm_mesh("Cabinet_Legs", bm_legs, mat_gunmetal, root)
    _finish_bm_mesh("Cabinet_Feet", bm_feet, mat_black, root)

    # 3. Pure Full-Bleed 1991 Data East Backbox:
    #    Generous Backlit Backbox_Translite + Sleek Physical Backbox_SpeakerGrille w/ Dual Bat-Oval Badges
    bb_w = cab_outer_w + 0.056   # 0.680m
    bb_h = 0.615
    bb_d = 0.195
    bb_tilt = 0.14               # Gently angled downward for Play View readability

    backbox_root = create_empty(
        "Backbox_Root",
        location=world_three_to_blender(0.0, 1.335, -0.57),
        rotation=(bb_tilt, 0.0, 0.0),
        parent=root,
    )

    create_box(
        "Backbox_Shell",
        (bb_w, bb_d, bb_h),
        (0.0, 0.0, 0.0),
        mat_black,
        bevel=0.014,
        bevel_segments=3,
        parent=backbox_root,
    )

    front_face_y = -bb_d * 0.5
    translite_w = bb_w - 0.052   # 0.628m full-bleed upper showcase
    translite_h = bb_h - 0.095   # 0.520m tall backlit translite
    translite_z = bb_h * 0.5 - translite_h * 0.5 - 0.0225  # +0.025m
    divider_z = translite_z - translite_h * 0.5 - 0.0055   # -0.2405m
    grille_h = 0.052
    grille_w = bb_w - 0.044      # 0.636m
    grille_z = -bb_h * 0.5 + grille_h * 0.5 + 0.011        # -0.2705m

    # Gunmetal outer bezel + retaining divider bar framing translite & speaker grille
    bm_bb_gunmetal = bmesh.new()
    _add_box_to_bm(bm_bb_gunmetal, (bb_w - 0.022, 0.022, bb_h - 0.022), (0.0, front_face_y - 0.002, 0.0), bevel=0.005)
    _add_box_to_bm(bm_bb_gunmetal, (bb_w - 0.030, 0.022, 0.0085), (0.0, front_face_y - 0.010, divider_z), bevel=0.002)
    _add_box_to_bm(bm_bb_gunmetal, (bb_w - 0.022, 0.020, 0.011), (0.0, front_face_y - 0.009, bb_h * 0.5 - 0.011), bevel=0.0022)
    _finish_bm_mesh("Backbox_Bezels", bm_bb_gunmetal, mat_gunmetal, backbox_root)

    # Full-Bleed Upper Backlit 1991 Translite Quad (backglass_translite.png)
    create_uv_screen_quad(
        "Backbox_Translite",
        translite_w,
        translite_h,
        (0.0, front_face_y - 0.014, translite_z),
        mat_art_placeholder,
        parent=backbox_root,
    )

    # Sleek Black Data East Physical Speaker Louver Strip (`Backbox_SpeakerGrille`)
    bm_grille = bmesh.new()
    # Recessed grille border rails + badge mounting pods on left & right flanks
    _add_box_to_bm(bm_grille, (grille_w, 0.014, 0.0055), (0.0, front_face_y - 0.015, grille_z + grille_h * 0.5 - 0.0028), bevel=0.0012)
    _add_box_to_bm(bm_grille, (grille_w, 0.014, 0.0055), (0.0, front_face_y - 0.015, grille_z - grille_h * 0.5 + 0.0028), bevel=0.0012)
    for side in (-1, 1):
        _add_box_to_bm(bm_grille, (0.012, 0.014, grille_h), (side * (grille_w * 0.5 - 0.006), front_face_y - 0.015, grille_z), bevel=0.0015)
        _add_box_to_bm(bm_grille, (0.094, 0.012, grille_h - 0.008), (side * 0.244, front_face_y - 0.0165, grille_z), bevel=0.003)
    # 5 crisp molded Data East horizontal louver slats across center acoustic aperture
    center_louver_w = 0.376
    for rib_z in (-0.0156, -0.0078, 0.0, 0.0078, 0.0156):
        _add_box_to_bm(
            bm_grille,
            (center_louver_w, 0.0065, 0.0038),
            (0.0, front_face_y - 0.0185, grille_z + rib_z),
            rotation=(0.24, 0.0, 0.0),
            bevel=0.0008,
        )
    _finish_bm_mesh("Backbox_SpeakerGrille", bm_grille, mat_black, backbox_root)

    # Backbox neck + deep acoustic cloth backing + sculpted 3D Black Bat silhouettes on dual ovals
    bm_bb_obsidian = bmesh.new()
    _add_box_to_bm(bm_bb_obsidian, (cab_outer_w * 0.88, 0.17, 0.26), (0.0, 0.015, -bb_h * 0.5), bevel=0.008)
    _add_box_to_bm(bm_bb_obsidian, (grille_w - 0.012, 0.008, grille_h - 0.008), (0.0, front_face_y - 0.013, grille_z), bevel=0.002)

    bm_speaker_yellow = bmesh.new()
    for sx in (-0.244, 0.244):
        # Outer dark rim behind oval + true sculpted 36-seg yellow Bat-oval medallion
        _add_elliptical_disc_xz_to_bm(bm_bb_obsidian, sx, front_face_y - 0.0205, grille_z, rx=0.036, rz=0.0195, depth=0.004, segments=36)
        _add_elliptical_disc_xz_to_bm(bm_speaker_yellow, sx, front_face_y - 0.0232, grille_z, rx=0.0335, rz=0.0175, depth=0.0035, segments=36)
        # Crisp curve-smoothed 1989 Bat-Wing crest inside each yellow oval
        bat_pts = [(sx + px * 0.0295, grille_z + pz * 0.0145) for px, pz in BAT_OVAL_SILHOUETTE_XZ]
        _add_extruded_poly_xz_to_bm(bm_bb_obsidian, list(reversed(bat_pts)), front_face_y - 0.0252, 0.0026, smooth_sides=True)

    _finish_bm_mesh("Backbox_SpeakerTrim", bm_bb_obsidian, mat_obsidian, backbox_root)
    _finish_bm_mesh("Speaker_BatLogos", bm_speaker_yellow, mat_yellow, backbox_root)

    # 4. Playfield-Aligned Frame (Black Armor Rails, Lockdown Bar, Data East Apron, 3-Ball Tray, Plunger, Glass)
    pf_frame = create_empty(
        "Cabinet_Playfield_Frame",
        location=world_three_to_blender(0.0, pf_h, 0.0),
        rotation=(tilt_rad, 0.0, 0.0),
        parent=root,
    )

    rail_h = 0.096
    pf_black_trim = []
    pf_side_rails = []
    for side_name, sx in (("Left", -pf_hw - 0.017), ("Right", pf_hw + 0.017)):
        pf_black_trim.append(
            create_box(
                f"Cabinet_SideWallUpper_{side_name}",
                (0.032, cab_outer_l - 0.01, 0.065),
                pf_to_blender(sx, 0.006, -0.005),
                mat_black,
                bevel=0.003,
                bevel_segments=2,
                parent=pf_frame,
            )
        )
        pf_side_rails.append(
            create_box(
                f"Cabinet_SideRail_{side_name}",
                (0.028, pf_l + 0.08, rail_h),
                pf_to_blender(sx, 0.01, rail_h * 0.44),
                mat_gunmetal,
                bevel=0.0045,
                bevel_segments=3,
                parent=pf_frame,
            )
        )
    pf_black_trim.append(
        create_box(
            "Cabinet_RearTrim",
            (cab_outer_w, 0.045, rail_h),
            pf_to_blender(0.0, -pf_hl - 0.025, rail_h * 0.42),
            mat_black,
            bevel=0.005,
            bevel_segments=2,
            parent=pf_frame,
        )
    )
    merge_sibling_meshes(pf_black_trim, "Cabinet_UpperTrim", mat_black, pf_frame)
    merge_sibling_meshes(pf_side_rails, "Cabinet_SideRails", mat_gunmetal, pf_frame)

    create_box(
        "Cabinet_LockdownBar",
        (cab_outer_w + 0.01, 0.064, 0.04),
        pf_to_blender(0.0, pf_hl + 0.036, 0.044),
        mat_gunmetal,
        bevel=0.009,
        bevel_segments=3,
        parent=pf_frame,
    )

    # Classic Data East Apron Left Wing + UV-mapped Apron Artwork (apron.png)
    create_box(
        "Cabinet_ApronLeft",
        (0.20, 0.125, 0.028),
        pf_to_blender(-0.18, 0.492, 0.014),
        mat_black,
        bevel=0.004,
        bevel_segments=2,
        parent=pf_frame,
    )
    create_uv_quad_oriented(
        "Batman_ApronArt",
        0.20,
        0.118,
        pf_to_blender(-0.18, 0.492, 0.0295),
        (0.0, 0.0, 0.0),
        mat_art_placeholder,
        parent=pf_frame,
    )

    # Recessed Skeuomorphic 3-Ball Physical Apron Tray beside Shooter Lane
    tray_x = 0.132
    tray_y = 0.478
    tray_len = 0.118
    tray_w = 0.046
    tray_h = 0.038
    tray_wall = 0.0045

    tray_root = create_empty(
        "BallTray_Root",
        location=pf_to_blender(tray_x, tray_y, 0.022),
        parent=pf_frame,
    )
    create_box(
        "BallTray_Bed",
        (tray_len, tray_w, 0.005),
        (0.0, 0.0, -tray_h * 0.5 + 0.0025),
        mat_tray_bed,
        bevel=0.0012,
        bevel_segments=2,
        parent=tray_root,
    )
    tray_walls = [
        create_box("BallTray_WallBack", (tray_len + tray_wall * 2, tray_wall, tray_h), (0.0, tray_w * 0.5, 0.0), mat_black, bevel=0.0015, bevel_segments=2, parent=tray_root),
        create_box("BallTray_WallFront", (tray_len + tray_wall * 2, tray_wall, tray_h), (0.0, -tray_w * 0.5, 0.0), mat_black, bevel=0.0015, bevel_segments=2, parent=tray_root),
        create_box("BallTray_WallLeft", (tray_wall, tray_w + tray_wall * 2, tray_h), (-tray_len * 0.5, 0.0, 0.0), mat_black, bevel=0.0015, bevel_segments=2, parent=tray_root),
    ]
    merge_sibling_meshes(tray_walls, "BallTray_Walls", mat_black, tray_root)

    tray_yellow = [
        create_box("BallTray_FeedLip", (tray_wall, tray_w, tray_h * 0.42), (tray_len * 0.5, 0.0, -tray_h * 0.28), mat_yellow, bevel=0.0012, bevel_segments=2, parent=tray_root),
    ]
    for rim_name, ry in (("Top", tray_w * 0.5), ("Bottom", -tray_w * 0.5)):
        tray_yellow.append(
            create_box(f"BallTray_Rim_{rim_name}", (tray_len + 0.014, 0.007, 0.005), (0.0, ry, tray_h * 0.5 + 0.002), mat_yellow, bevel=0.0015, bevel_segments=2, parent=tray_root)
        )
    for rim_name, rx in (("Left", -tray_len * 0.5 - 0.002), ("Right", tray_len * 0.5 + 0.002)):
        tray_yellow.append(
            create_box(f"BallTray_Rim_{rim_name}", (0.007, tray_w + 0.008, 0.005), (rx, 0.0, tray_h * 0.5 + 0.002), mat_yellow, bevel=0.0015, bevel_segments=2, parent=tray_root)
        )
    merge_sibling_meshes(tray_yellow, "BallTray_YellowTrim", mat_yellow, tray_root)
    create_box("BallTray_Glass", (tray_len - 0.002, tray_w - 0.002, 0.002), (0.0, 0.0, tray_h * 0.5 + 0.002), mat_tray_glass, parent=tray_root)

    # Analog Plunger Assembly (origin matches BATMAN_TABLE.plunger exact coordinates!)
    pl = spec["plunger"]
    ball_r = spec["ballRadius"]

    create_cylinder_opt(
        "Plunger_Escutcheon",
        0.025,
        0.022,
        0.014,
        pf_to_blender(pl["x"], pf_hl + 0.068, ball_r),
        mat_chrome,
        segments=28,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel=0.003,
        bevel_segments=2,
        parent=pf_frame,
    )

    plunger_rod = create_empty("Plunger_Rod", location=pf_to_blender(pl["x"], pl["restY"], ball_r), parent=pf_frame)
    create_cylinder_opt("Plunger_RubberTip", 0.0115, 0.0105, 0.014, (0.0, -0.003, 0.0), mat_rubber, segments=24, rotation=(math.pi * 0.5, 0.0, 0.0), bevel=0.002, bevel_segments=2, parent=plunger_rod)
    shaft_len = 0.215
    create_cylinder_opt("Plunger_Shaft", 0.0046, 0.0046, shaft_len, (0.0, -(shaft_len * 0.5 + 0.006), 0.0), mat_chrome, segments=24, rotation=(math.pi * 0.5, 0.0, 0.0), parent=plunger_rod)
    create_uv_sphere("Plunger_Knob", 0.02, (0.0, -(shaft_len + 0.012), 0.0), mat_black, segments=28, ring_count=18, parent=plunger_rod)
    create_cylinder_opt("Plunger_KnobRing", 0.015, 0.015, 0.004, (0.0, -(shaft_len + 0.028), 0.0), mat_yellow, segments=24, rotation=(math.pi * 0.5, 0.0, 0.0), bevel=0.0008, bevel_segments=2, parent=plunger_rod)

    spring_anchor_y = pf_hl - 0.008
    spring_len = spring_anchor_y - pl["restY"] - 0.008
    create_helical_spring_opt(
        "Plunger_Spring",
        coil_radius=0.0095,
        wire_radius=0.0017,
        length=max(0.06, spring_len),
        turns=9,
        mat=mat_chrome,
        location=pf_to_blender(pl["x"], spring_anchor_y, ball_r),
        parent=pf_frame,
    )

    # Full Playfield Top Glass Cover
    create_box(
        "Cabinet_Glass",
        (pf_w + 0.008, pf_l + 0.016, 0.004),
        pf_to_blender(0.0, 0.0, 0.098),
        mat_glass,
        parent=pf_frame,
    )

    export_glb("batman_cabinet.glb")


if __name__ == "__main__":
    build_batman_cabinet()
