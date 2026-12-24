"""Generate and export Machine #4 — Upright Casino-Arcade Video Poker Cabinet (.glb):
- Full-height upright proportions (0.68m W x 1.72m H x 0.895m total D), aligned 1:1 beside
  Space Cadet, Batman & Galaga along the arcade hall back wall.
- Deep royal casino-emerald cabinet shell with continuous gleaming brass-gold T-molding trim
- Clean UV-mapped artwork nodes for runtime Sharp-YUV `.webp` loading (`public/assets/textures/video_poker/`):
    * Marquee_Translite                            -> marquee.webp        (flipY=false)
    * CRT_BezelArt                                 -> bezel.webp          (flipY=false)
    * Cabinet_FrontArt                             -> cabinet_front.webp  (flipY=false)
    * Cabinet_SideArt_Left / Cabinet_SideArt_Right -> cabinet_sides.webp  (flipY=true, dual L/R atlas)
    * ControlPanel_Art                             -> control_panel.webp  (flipY=true)
    * CRT_Screen                                   -> live CanvasTexture  (flipY=true, convex 4:3 landscape tube)
- Recessed 17.1-deg tilted 4:3 landscape CRT monitor bay (0.480m W x 0.360m H) with dark molded shroud
- Ergonomic 12.7-deg sloped casino button bolster with kinematic rectangular backlit arcade buttons:
    * Upper row: `BtnCap_Hold1` .. `BtnCap_Hold5` (aligned beneath the 5 poker card columns)
    * Lower row: `BtnCap_CashOut`, `BtnCap_BetOne`, `BtnCap_MaxBet`, and wide `BtnCap_DealDraw`
- Centered physical dual-slot illuminated 25c coin door with brushed brass/chrome chutes

100% path-portable (`Path(__file__).resolve().parent.parent`).
"""

from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Sequence

import bmesh
import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))

from cabinet import (
    _add_box_to_bm,
    _add_cyl_to_bm,
    _finish_bm_mesh,
    _merge_bm,
)
from common import (
    apply_bm_smooth_by_angle,
    create_empty,
    export_glb,
    link_object,
    make_pbr_material,
    reset_scene,
    world_three_to_blender,
)

# ---------------------------------------------------------------------------
# Shared Geometric Constants (mirrored 1:1 in videoPokerVisualManifest.ts)
# ---------------------------------------------------------------------------
CAB_OUTER_W = 0.680
WALL_T = 0.030
CAB_INNER_W = CAB_OUTER_W - 2.0 * WALL_T  # 0.620m

Z_BACK = -0.680
Z_FRONT_LOWER = 0.020
Z_CP_FRONT = 0.212
Y_BASE = 0.016
Y_TOP = 1.720

# Monitor Bay / 4:3 Landscape CRT plane: Top (Z=-0.150, Y=1.450) to Bottom (Z=+0.010, Y=0.930)
BEZEL_TOP_Z, BEZEL_TOP_Y = -0.150, 1.450
BEZEL_BOT_Z, BEZEL_BOT_Y = 0.010, 0.930
BEZEL_CENTER_Y = 0.5 * (BEZEL_TOP_Y + BEZEL_BOT_Y)  # 1.190
BEZEL_CENTER_Z = 0.5 * (BEZEL_TOP_Z + BEZEL_BOT_Z)  # -0.070
BEZEL_DZ = BEZEL_BOT_Z - BEZEL_TOP_Z                # 0.160
BEZEL_DY = BEZEL_TOP_Y - BEZEL_BOT_Y                # 0.520
CRT_TILT_RAD = math.atan2(BEZEL_DZ, BEZEL_DY)       # ~0.2985 rad (~17.1 deg)
BEZEL_W = 0.616
BEZEL_H = 0.540
CRT_W = 0.480000                                     # Exact 4:3 landscape (320/240) @ 0.480m width
CRT_H = 0.360000
CRT_RECESS = 0.018
CRT_DOME_BULGE = 0.0070

# Control Panel Deck plane: Rear (Z=+0.012, Y=0.930) to Front (Z=+0.212, Y=0.885)
CP_REAR_Z, CP_REAR_Y = 0.012, 0.930
CP_FRONT_Z, CP_FRONT_Y = 0.212, 0.885
CP_DZ = CP_FRONT_Z - CP_REAR_Z  # 0.200
CP_DY = CP_REAR_Y - CP_FRONT_Y  # 0.045
CP_TILT_RAD = math.atan2(CP_DY, CP_DZ)  # ~0.2213 rad (~12.7 deg)

SIDE_PROFILE_ZY: list[tuple[float, float]] = [
    (Z_BACK, Y_BASE),        # 0: Rear bottom
    (Z_BACK, Y_TOP),         # 1: Rear crown
    (-0.130, Y_TOP),         # 2: Top cap front
    (0.060, 1.668),          # 3: Marquee upper brow
    (-0.002, 1.462),         # 4: Marquee lower lip
    (-0.148, 1.448),         # 5: Upper CRT hood recess
    (0.012, 0.930),          # 6: CRT base / control panel rear
    (0.215, 0.884),          # 7: Control panel front lip
    (0.194, 0.806),          # 8: Control panel front chin
    (Z_FRONT_LOWER, 0.775),  # 9: Lower cabinet upper undercut
    (Z_FRONT_LOWER, Y_BASE), # 10: Lower cabinet front base
]

# Shared button layout coordinates (mirrored 1:1 in scripts/build_video_poker_textures.py)
HOLD_BTN_SPECS: list[tuple[str, float, float, float, float]] = [
    ("BtnCap_Hold1", 0.140, 0.340, 0.072, 0.038),
    ("BtnCap_Hold2", 0.320, 0.340, 0.072, 0.038),
    ("BtnCap_Hold3", 0.500, 0.340, 0.072, 0.038),
    ("BtnCap_Hold4", 0.680, 0.340, 0.072, 0.038),
    ("BtnCap_Hold5", 0.860, 0.340, 0.072, 0.038),
]

ACTION_BTN_SPECS: list[tuple[str, float, float, float, float, str]] = [
    ("BtnCap_CashOut", 0.165, 0.725, 0.080, 0.040, "emerald"),
    ("BtnCap_BetOne", 0.385, 0.725, 0.078, 0.040, "amber"),
    ("BtnCap_MaxBet", 0.600, 0.725, 0.080, 0.040, "crimson"),
    ("BtnCap_DealDraw", 0.825, 0.725, 0.094, 0.044, "gold"),
]


def _screen_plane_three(u_m: float, v_m: float, d_m: float) -> tuple[float, float, float]:
    s = math.sin(CRT_TILT_RAD)
    c = math.cos(CRT_TILT_RAD)
    tx = u_m
    ty = BEZEL_CENTER_Y + v_m * c + d_m * s
    tz = BEZEL_CENTER_Z - v_m * s + d_m * c
    return (tx, ty, tz)


def _cp_plane_three(u_frac: float, v_img: float, normal_lift: float = 0.0) -> tuple[float, float, float]:
    tx = -0.308 + u_frac * 0.616
    base_z = CP_REAR_Z + v_img * CP_DZ
    base_y = CP_REAR_Y - v_img * CP_DY
    ny = math.cos(CP_TILT_RAD)
    nz = math.sin(CP_TILT_RAD)
    return (tx, base_y + normal_lift * ny, base_z + normal_lift * nz)


def _add_extruded_side_wall_to_bm(
    dst: bmesh.types.BMesh,
    profile_zy: Sequence[tuple[float, float]],
    x_center: float,
    thickness: float,
    bevel_width: float = 0.0055,
) -> None:
    sub = bmesh.new()
    hx = thickness * 0.5
    v_left = [sub.verts.new(world_three_to_blender(x_center - hx, py, pz)) for pz, py in profile_zy]
    v_right = [sub.verts.new(world_three_to_blender(x_center + hx, py, pz)) for pz, py in profile_zy]
    n = len(profile_zy)

    for i in range(n):
        jn = (i + 1) % n
        f_edge = sub.faces.new((v_left[i], v_left[jn], v_right[jn], v_right[i]))
        f_edge.smooth = False
    f_l = sub.faces.new(list(reversed(v_left)))
    f_l.smooth = False
    f_r = sub.faces.new(v_right)
    f_r.smooth = False
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)

    if bevel_width > 0.0:
        ret = bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=bevel_width,
            offset_type="OFFSET",
            segments=2,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
        for f in ret.get("faces", ()):
            f.smooth = True

    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    _merge_bm(dst, sub)
    sub.free()


def _add_tmolding_to_bm(
    dst: bmesh.types.BMesh,
    profile_zy: Sequence[tuple[float, float]],
    x_center: float,
    width_x: float = 0.017,
    protrude: float = 0.0045,
) -> None:
    pts = [profile_zy[i] for i in range(1, len(profile_zy))]
    for i in range(len(pts) - 1):
        z0, y0 = pts[i]
        z1, y1 = pts[i + 1]
        dz = z1 - z0
        dy = y1 - y0
        seg_len = math.hypot(dz, dy)
        if seg_len < 1e-4:
            continue
        nz = -dy / seg_len
        ny = dz / seg_len
        mid_z = 0.5 * (z0 + z1) + nz * (protrude * 0.45)
        mid_y = 0.5 * (y0 + y1) + ny * (protrude * 0.45)
        ang_x = math.atan2(dy, -dz)
        _add_box_to_bm(
            dst,
            (width_x, seg_len + 0.008, protrude * 1.85),
            world_three_to_blender(x_center, mid_y, mid_z),
            rotation=(ang_x, 0.0, 0.0),
            bevel=0.0032,
            bevel_segments=2,
            smooth=True,
        )


def _create_side_art_silhouette(
    name: str,
    side_sign: float,
    x_plane: float,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    inset_margin = 0.015
    pts_inset: list[tuple[float, float]] = []
    n = len(SIDE_PROFILE_ZY)
    for i in range(n):
        zp, yp = SIDE_PROFILE_ZY[(i - 1) % n]
        zc, yc = SIDE_PROFILE_ZY[i]
        zn, yn = SIDE_PROFILE_ZY[(i + 1) % n]

        e1z, e1y = zc - zp, yc - yp
        l1 = max(1e-6, math.hypot(e1z, e1y))
        n1z, n1y = e1y / l1, -e1z / l1

        e2z, e2y = zn - zc, yn - yc
        l2 = max(1e-6, math.hypot(e2z, e2y))
        n2z, n2y = e2y / l2, -e2z / l2

        bz, by = n1z + n2z, n1y + n2y
        bl = max(1e-6, math.hypot(bz, by))
        bz /= bl
        by /= bl
        dot = max(0.45, bz * n1z + by * n1y)
        shift = min(inset_margin / dot, inset_margin * 2.1)
        pts_inset.append((zc + bz * shift, yc + by * shift))

    bm = bmesh.new()
    verts = [bm.verts.new(world_three_to_blender(x_plane, py, pz)) for pz, py in pts_inset]
    face_verts = verts if side_sign > 0 else list(reversed(verts))
    face = bm.faces.new(face_verts)
    bm.normal_update()
    if (face.normal.x > 0) != (side_sign > 0):
        face.normal_flip()

    bmesh.ops.triangulate(bm, faces=[face], quad_method="BEAUTY", ngon_method="EAR_CLIP")

    uv_layer = bm.loops.layers.uv.new("UVMap")
    z_min, z_max = Z_BACK, Z_CP_FRONT
    y_min, y_max = Y_BASE, Y_TOP

    for f in bm.faces:
        f.smooth = False
        for loop in f.loops:
            tz = -loop.vert.co.y
            ty = loop.vert.co.z
            t_front = max(0.0, min(1.0, (tz - z_min) / (z_max - z_min)))
            v_blender = max(0.0, min(1.0, (y_max - ty) / (y_max - y_min)))
            if side_sign < 0:
                u = 0.008 + t_front * 0.484
            else:
                u = 0.508 + (1.0 - t_front) * 0.484
            loop[uv_layer].uv = (u, v_blender)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def _create_bezel_frame_mesh(
    name: str,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    hw_out, hh_out = BEZEL_W * 0.5, BEZEL_H * 0.5
    hw_in, hh_in = CRT_W * 0.5, CRT_H * 0.5

    u_in0 = 0.5 - (CRT_W / BEZEL_W) * 0.5
    u_in1 = 0.5 + (CRT_W / BEZEL_W) * 0.5
    v_b_top_in = 0.5 + (CRT_H / BEZEL_H) * 0.5
    v_b_bot_in = 0.5 - (CRT_H / BEZEL_H) * 0.5

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    def add_quad(corners: list[tuple[float, float, float, float]]) -> None:
        vs = [bm.verts.new(world_three_to_blender(*_screen_plane_three(um, vm, 0.0))) for um, vm, _, _ in corners]
        f = bm.faces.new(vs)
        f.smooth = False
        for loop, (_, _, uu, vv) in zip(f.loops, corners):
            loop[uv_layer].uv = (uu, vv)

    add_quad([
        (-hw_out, hh_in, 0.0, v_b_top_in),
        (hw_out, hh_in, 1.0, v_b_top_in),
        (hw_out, hh_out, 1.0, 1.0),
        (-hw_out, hh_out, 0.0, 1.0),
    ])
    add_quad([
        (-hw_out, -hh_out, 0.0, 0.0),
        (hw_out, -hh_out, 1.0, 0.0),
        (hw_out, -hh_in, 1.0, v_b_bot_in),
        (-hw_out, -hh_in, 0.0, v_b_bot_in),
    ])
    add_quad([
        (-hw_out, -hh_in, 0.0, v_b_bot_in),
        (-hw_in, -hh_in, u_in0, v_b_bot_in),
        (-hw_in, hh_in, u_in0, v_b_top_in),
        (-hw_out, hh_in, 0.0, v_b_top_in),
    ])
    add_quad([
        (hw_in, -hh_in, u_in1, v_b_bot_in),
        (hw_out, -hh_in, 1.0, v_b_bot_in),
        (hw_out, hh_in, 1.0, v_b_top_in),
        (hw_in, hh_in, u_in1, v_b_top_in),
    ])

    bm.normal_update()
    for f in bm.faces:
        if f.normal.y > 0.0:
            f.normal_flip()

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def _create_curved_crt_screen(
    name: str,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
    cols: int = 10,
    rows: int = 8,
) -> bpy.types.Object:
    hw = CRT_W * 0.5 + 0.003
    hh = CRT_H * 0.5 + 0.003

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    grid: list[list[bmesh.types.BMVert]] = []
    for r in range(rows + 1):
        vf = r / rows
        vn = vf * 2.0 - 1.0
        vm = vn * hh
        row_verts: list[bmesh.types.BMVert] = []
        for c in range(cols + 1):
            uf = c / cols
            un = uf * 2.0 - 1.0
            um = un * hw
            dome = CRT_DOME_BULGE * (1.0 - 0.72 * un * un) * (1.0 - 0.72 * vn * vn)
            d_m = -CRT_RECESS + dome
            row_verts.append(bm.verts.new(world_three_to_blender(*_screen_plane_three(um, vm, d_m))))
        grid.append(row_verts)

    for r in range(rows):
        for c in range(cols):
            v00 = grid[r][c]
            v10 = grid[r][c + 1]
            v11 = grid[r + 1][c + 1]
            v01 = grid[r + 1][c]
            f = bm.faces.new((v00, v10, v11, v01))
            f.smooth = True
            u0, u1 = c / cols, (c + 1) / cols
            vb0, vb1 = 1.0 - (r / rows), 1.0 - ((r + 1) / rows)
            uvs = [(u0, vb0), (u1, vb0), (u1, vb1), (u0, vb1)]
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv

    bm.normal_update()
    for f in bm.faces:
        if f.normal.y > 0.0:
            f.normal_flip()

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def _create_tilted_front_quad(
    name: str,
    width: float,
    top_zy: tuple[float, float],
    bot_zy: tuple[float, float],
    flip_y_three: bool,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    hw = width * 0.5
    bz, by = bot_zy
    tz, ty = top_zy

    bm = bmesh.new()
    v_bl = bm.verts.new(world_three_to_blender(-hw, by, bz))
    v_br = bm.verts.new(world_three_to_blender(hw, by, bz))
    v_tr = bm.verts.new(world_three_to_blender(hw, ty, tz))
    v_tl = bm.verts.new(world_three_to_blender(-hw, ty, tz))
    face = bm.faces.new((v_bl, v_br, v_tr, v_tl))
    face.smooth = False
    bm.normal_update()

    uv_layer = bm.loops.layers.uv.new("UVMap")
    if flip_y_three:
        uvs = [(0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)]
    else:
        uvs = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    for loop, uv in zip(face.loops, uvs):
        loop[uv_layer].uv = uv

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def _create_kinematic_rect_button(
    name: str,
    u_frac: float,
    v_img: float,
    width_m: float,
    depth_m: float,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    """Create a standalone beveled rectangular casino pushbutton cap positioned on the sloped deck."""
    cap_world = _cp_plane_three(u_frac, v_img, normal_lift=0.0110)
    bm = bmesh.new()
    _add_box_to_bm(
        bm,
        (width_m, depth_m, 0.0115),
        (0.0, 0.0, 0.0),
        bevel=0.0028,
        bevel_segments=2,
        smooth=True,
    )
    apply_bm_smooth_by_angle(bm, angle=0.82, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = world_three_to_blender(*cap_world)
    obj.rotation_euler = (CP_TILT_RAD, 0.0, 0.0)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def build_video_poker_cabinet() -> None:
    reset_scene()
    root = create_empty("VideoPoker_Cabinet_Root")

    # Cohesive Casino-Arcade Materials (baked cleanly into shared ArcadeMaterialKit at load time)
    mat_body = make_pbr_material("VP_EmeraldWood", (0.014, 0.088, 0.058, 1.0), roughness=0.40, metallic=0.06)
    mat_dark = make_pbr_material("VP_ObsidianTrim", (0.012, 0.015, 0.022, 1.0), roughness=0.50, metallic=0.08)
    mat_gunmetal = make_pbr_material("VP_CoinDoorMetal", (0.060, 0.072, 0.095, 1.0), roughness=0.36, metallic=0.55)
    mat_brass_tmold = make_pbr_material("VP_BrassTMolding", (0.92, 0.72, 0.16, 1.0), roughness=0.22, metallic=0.14)
    mat_chrome = make_pbr_material("VP_Chrome", (0.90, 0.88, 0.82, 1.0), roughness=0.20, metallic=0.92)
    mat_btn_ivory = make_pbr_material("VP_BtnHoldIvory", (0.98, 0.92, 0.68, 1.0), roughness=0.20, metallic=0.04)
    mat_btn_gold = make_pbr_material("VP_BtnDealGold", (0.98, 0.76, 0.12, 1.0), roughness=0.18, metallic=0.06)
    mat_btn_crimson = make_pbr_material("VP_BtnMaxCrimson", (0.90, 0.12, 0.16, 1.0), roughness=0.18, metallic=0.04)
    mat_btn_amber = make_pbr_material("VP_BtnBetAmber", (0.95, 0.52, 0.10, 1.0), roughness=0.20, metallic=0.04)
    mat_btn_emerald = make_pbr_material("VP_BtnCashEmerald", (0.08, 0.76, 0.48, 1.0), roughness=0.20, metallic=0.04)
    mat_coin_glow = make_pbr_material(
        "VP_CoinSlotGlow",
        (1.0, 0.68, 0.12, 1.0),
        roughness=0.22,
        metallic=0.02,
        emissive_color=(1.0, 0.72, 0.14, 1.0),
        emissive_strength=1.55,
    )
    mat_art_placeholder = make_pbr_material("VP_ArtPlaceholder", (0.04, 0.12, 0.10, 1.0), roughness=0.36, metallic=0.04)

    # -----------------------------------------------------------------------
    # 1. Sculpted Upright Emerald Wood Shell + Brass-Gold T-Molding
    # -----------------------------------------------------------------------
    bm_shell = bmesh.new()
    for side_sign in (-1.0, 1.0):
        wall_x = side_sign * (CAB_OUTER_W * 0.5 - WALL_T * 0.5)
        _add_extruded_side_wall_to_bm(bm_shell, SIDE_PROFILE_ZY, wall_x, WALL_T, bevel_width=0.0055)

    # Rear back panel
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.006, 0.028, Y_TOP - Y_BASE),
        world_three_to_blender(0.0, 0.5 * (Y_BASE + Y_TOP), Z_BACK + 0.014),
        bevel=0.003,
    )
    # Top cap panel
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.006, 0.550, 0.028),
        world_three_to_blender(0.0, Y_TOP - 0.014, -0.405),
        bevel=0.003,
    )
    # Angled top marquee roof slope
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.006, 0.215, 0.024),
        world_three_to_blender(0.0, 1.690, -0.040),
        rotation=(-0.26, 0.0, 0.0),
        bevel=0.003,
    )
    # Lower front cabinet box wall
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.006, 0.028, 0.775 - Y_BASE),
        world_three_to_blender(0.0, 0.5 * (Y_BASE + 0.775), Z_FRONT_LOWER - 0.014),
        bevel=0.003,
    )
    # Base floor plate
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.006, Z_FRONT_LOWER - Z_BACK, 0.028),
        world_three_to_blender(0.0, Y_BASE + 0.014, 0.5 * (Z_BACK + Z_FRONT_LOWER)),
        bevel=0.003,
    )
    # Sloped Control Panel Deck structural box + underside chin
    cp_mid_z = 0.5 * (CP_REAR_Z + CP_FRONT_Z)
    cp_mid_y = 0.5 * (CP_REAR_Y + CP_FRONT_Y)
    cp_len = math.hypot(CP_DZ, CP_DY)
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.004, cp_len + 0.012, 0.068),
        world_three_to_blender(0.0, cp_mid_y - 0.036, cp_mid_z),
        rotation=(CP_TILT_RAD, 0.0, 0.0),
        bevel=0.006,
        bevel_segments=2,
    )
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.004, 0.190, 0.026),
        world_three_to_blender(0.0, 0.794, 0.108),
        rotation=(-0.18, 0.0, 0.0),
        bevel=0.003,
    )
    _finish_bm_mesh("VP_CabinetShell", bm_shell, mat_body, root)

    # Continuous Brass-Gold T-Molding along both side-wall contours
    bm_tmold = bmesh.new()
    for side_sign in (-1.0, 1.0):
        wall_x = side_sign * (CAB_OUTER_W * 0.5 - WALL_T * 0.5)
        _add_tmolding_to_bm(bm_tmold, SIDE_PROFILE_ZY, wall_x, width_x=0.018, protrude=0.0048)
    _finish_bm_mesh("VP_TMolding", bm_tmold, mat_brass_tmold, root)

    # -----------------------------------------------------------------------
    # 2. Dark Obsidian Hardware Trim: Recessed 4:3 CRT Shroud, Speaker Grille,
    #    Rectangular Button Bezels, Wrist Rest & Leveling Feet
    # -----------------------------------------------------------------------
    bm_dark = bmesh.new()

    for fx in (-0.275, 0.275):
        for fz in (Z_BACK + 0.075, Z_FRONT_LOWER - 0.065):
            _add_cyl_to_bm(
                bm_dark,
                0.028,
                0.024,
                Y_BASE,
                world_three_to_blender(fx, Y_BASE * 0.5, fz),
                segments=16,
                bevel_top=0.002,
                cap_bottom=False,
            )

    # Overhead speaker louver panel under marquee
    _add_box_to_bm(
        bm_dark,
        (CAB_INNER_W, 0.155, 0.018),
        world_three_to_blender(0.0, 1.454, -0.076),
        rotation=(0.08, 0.0, 0.0),
        bevel=0.002,
    )
    for slat_i in range(6):
        sz = -0.026 - slat_i * 0.018
        _add_box_to_bm(
            bm_dark,
            (0.440, 0.007, 0.008),
            world_three_to_blender(0.0, 1.444, sz),
            bevel=0.0015,
        )

    # Recessed dark 3D 4:3 CRT monitor shroud collar surrounding CRT_Screen
    hw_in, hh_in = CRT_W * 0.5, CRT_H * 0.5
    shroud_d = 0.034
    shroud_t = 0.014
    for sgn in (-1.0, 1.0):
        pos_t = _screen_plane_three(0.0, sgn * (hh_in + shroud_t * 0.45), -shroud_d * 0.48)
        _add_box_to_bm(
            bm_dark,
            (CRT_W + shroud_t * 2.0, shroud_d, shroud_t),
            world_three_to_blender(*pos_t),
            rotation=(-CRT_TILT_RAD, 0.0, 0.0),
            bevel=0.002,
        )
    for sgn in (-1.0, 1.0):
        pos_t = _screen_plane_three(sgn * (hw_in + shroud_t * 0.45), 0.0, -shroud_d * 0.48)
        _add_box_to_bm(
            bm_dark,
            (shroud_t, shroud_d, CRT_H + shroud_t * 2.0),
            world_three_to_blender(*pos_t),
            rotation=(-CRT_TILT_RAD, 0.0, 0.0),
            bevel=0.002,
        )
    back_pos = _screen_plane_three(0.0, 0.0, -shroud_d - 0.012)
    _add_box_to_bm(
        bm_dark,
        (CAB_INNER_W, 0.022, BEZEL_H),
        world_three_to_blender(*back_pos),
        rotation=(-CRT_TILT_RAD, 0.0, 0.0),
    )

    # Molded dark rectangular bezels under all 9 deck buttons
    for _, u_f, v_f, bw, bd in HOLD_BTN_SPECS:
        bpos = _cp_plane_three(u_f, v_f, normal_lift=0.0045)
        _add_box_to_bm(
            bm_dark,
            (bw + 0.012, bd + 0.012, 0.0075),
            world_three_to_blender(*bpos),
            rotation=(CP_TILT_RAD, 0.0, 0.0),
            bevel=0.002,
        )
    for _, u_f, v_f, bw, bd, _ in ACTION_BTN_SPECS:
        bpos = _cp_plane_three(u_f, v_f, normal_lift=0.0045)
        _add_box_to_bm(
            bm_dark,
            (bw + 0.013, bd + 0.013, 0.0075),
            world_three_to_blender(*bpos),
            rotation=(CP_TILT_RAD, 0.0, 0.0),
            bevel=0.002,
        )

    # Padded front wrist-rest bolster along control deck front lip
    _add_box_to_bm(
        bm_dark,
        (CAB_INNER_W, 0.020, 0.024),
        world_three_to_blender(0.0, CP_FRONT_Y - 0.003, CP_FRONT_Z + 0.006),
        bevel=0.006,
        bevel_segments=2,
        smooth=True,
    )
    _finish_bm_mesh("VP_DarkTrim", bm_dark, mat_dark, root)

    # -----------------------------------------------------------------------
    # 3. Kinematic Rectangular Casino Deck Button Caps (`BtnCap_*`)
    # -----------------------------------------------------------------------
    for btn_name, u_f, v_f, bw, bd in HOLD_BTN_SPECS:
        _create_kinematic_rect_button(btn_name, u_f, v_f, bw, bd, mat_btn_ivory, root)

    mat_by_theme = {
        "emerald": mat_btn_emerald,
        "amber": mat_btn_amber,
        "crimson": mat_btn_crimson,
        "gold": mat_btn_gold,
    }
    for btn_name, u_f, v_f, bw, bd, theme in ACTION_BTN_SPECS:
        _create_kinematic_rect_button(btn_name, u_f, v_f, bw, bd, mat_by_theme[theme], root)

    # -----------------------------------------------------------------------
    # 4. Brushed Chrome/Brass Trim (Marquee Retainers + Dual Coin Door + Voucher Bezel)
    # -----------------------------------------------------------------------
    door_cy = 0.425
    door_z = Z_FRONT_LOWER + 0.010

    bm_door_frame = bmesh.new()
    _add_box_to_bm(
        bm_door_frame,
        (0.268, 0.022, 0.304),
        world_three_to_blender(0.0, door_cy, door_z),
        bevel=0.005,
        bevel_segments=2,
    )
    _finish_bm_mesh("VP_CoinDoorFrame", bm_door_frame, mat_gunmetal, root)

    bm_door_recess = bmesh.new()
    _add_box_to_bm(
        bm_door_recess,
        (0.232, 0.012, 0.136),
        world_three_to_blender(0.0, door_cy + 0.064, door_z + 0.008),
        bevel=0.003,
    )
    _add_box_to_bm(
        bm_door_recess,
        (0.232, 0.012, 0.114),
        world_three_to_blender(0.0, door_cy - 0.072, door_z + 0.008),
        bevel=0.003,
    )
    for bx in (-0.054, 0.054):
        _add_box_to_bm(
            bm_door_recess,
            (0.032, 0.008, 0.022),
            world_three_to_blender(bx, door_cy - 0.062, door_z + 0.018),
        )
    _finish_bm_mesh("VP_CoinDoorRecess", bm_door_recess, mat_dark, root)

    bm_chrome = bmesh.new()
    # Marquee top & bottom retainer bars
    _add_box_to_bm(
        bm_chrome,
        (CAB_INNER_W + 0.002, 0.015, 0.016),
        world_three_to_blender(0.0, 1.666, 0.058),
        rotation=(0.27, 0.0, 0.0),
        bevel=0.0025,
    )
    _add_box_to_bm(
        bm_chrome,
        (CAB_INNER_W + 0.002, 0.015, 0.016),
        world_three_to_blender(0.0, 1.464, -0.001),
        rotation=(0.27, 0.0, 0.0),
        bevel=0.0025,
    )
    # Coin door divider, lock cylinder & dual coin bezels
    _add_box_to_bm(
        bm_chrome,
        (0.230, 0.008, 0.010),
        world_three_to_blender(0.0, door_cy - 0.008, door_z + 0.013),
        bevel=0.002,
    )
    _add_cyl_to_bm(
        bm_chrome,
        0.010,
        0.009,
        0.010,
        world_three_to_blender(0.088, door_cy + 0.098, door_z + 0.014),
        segments=20,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.002,
        cap_bottom=False,
    )
    for bx in (-0.054, 0.054):
        _add_box_to_bm(
            bm_chrome,
            (0.048, 0.010, 0.060),
            world_three_to_blender(bx, door_cy + 0.062, door_z + 0.014),
            bevel=0.002,
        )
        _add_box_to_bm(
            bm_chrome,
            (0.046, 0.014, 0.036),
            world_three_to_blender(bx, door_cy - 0.062, door_z + 0.015),
            bevel=0.0025,
        )
    _finish_bm_mesh("VP_ChromeAccents", bm_chrome, mat_chrome, root)

    # Warm Amber-Gold Illuminated 25c Coin Reject Slots
    bm_coin_slots = bmesh.new()
    for bx in (-0.054, 0.054):
        _add_box_to_bm(
            bm_coin_slots,
            (0.035, 0.012, 0.045),
            world_three_to_blender(bx, door_cy + 0.062, door_z + 0.017),
            bevel=0.0025,
        )
    _finish_bm_mesh("VP_CoinSlots", bm_coin_slots, mat_coin_glow, root)

    # -----------------------------------------------------------------------
    # 5. UV-Mapped Runtime Artwork & Live 4:3 Landscape CRT Surface
    # -----------------------------------------------------------------------
    _create_tilted_front_quad(
        "Marquee_Translite",
        CAB_INNER_W - 0.004,
        top_zy=(0.053, 1.660),
        bot_zy=(-0.004, 1.470),
        flip_y_three=False,
        mat=mat_art_placeholder,
        parent=root,
    )

    _create_bezel_frame_mesh("CRT_BezelArt", mat_art_placeholder, root)

    _create_curved_crt_screen("CRT_Screen", mat_art_placeholder, root, cols=10, rows=8)

    cp_rear_pt = _cp_plane_three(0.5, 0.015, normal_lift=0.0022)
    cp_front_pt = _cp_plane_three(0.5, 0.985, normal_lift=0.0022)
    _create_tilted_front_quad(
        "ControlPanel_Art",
        0.616,
        top_zy=(cp_rear_pt[2], cp_rear_pt[1]),
        bot_zy=(cp_front_pt[2], cp_front_pt[1]),
        flip_y_three=True,
        mat=mat_art_placeholder,
        parent=root,
    )

    _create_tilted_front_quad(
        "Cabinet_FrontArt",
        CAB_INNER_W - 0.004,
        top_zy=(Z_FRONT_LOWER + 0.0022, 0.770),
        bot_zy=(Z_FRONT_LOWER + 0.0022, Y_BASE + 0.006),
        flip_y_three=False,
        mat=mat_art_placeholder,
        parent=root,
    )

    _create_side_art_silhouette(
        "Cabinet_SideArt_Left",
        side_sign=-1.0,
        x_plane=-(CAB_OUTER_W * 0.5 + 0.0022),
        mat=mat_art_placeholder,
        parent=root,
    )
    _create_side_art_silhouette(
        "Cabinet_SideArt_Right",
        side_sign=1.0,
        x_plane=(CAB_OUTER_W * 0.5 + 0.0022),
        mat=mat_art_placeholder,
        parent=root,
    )

    export_glb("video_poker_cabinet.glb")


if __name__ == "__main__":
    build_video_poker_cabinet()
