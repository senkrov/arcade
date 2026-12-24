"""Generate and export Machine #3 — 1981 Galaga Stylized Upright Arcade Cabinet (.glb):
- Authentic 1981 Galaga upright proportions (0.68m W x 1.72m H x 0.895m total D), aligned cleanly
  beside Space Cadet & Batman pinball tables along the 10-bay arcade hall back wall.
- Sculpted beveled deep-midnight cabinet shell with continuous glossy crimson-red T-molding trim
- Clean UV-mapped artwork nodes for runtime Sharp-YUV `.webp` loading (`public/assets/textures/galaga/`):
    * Marquee_Translite                            -> marquee.webp        (flipY=false)
    * CRT_BezelArt                                 -> bezel.webp          (flipY=false)
    * Cabinet_FrontArt                             -> cabinet_front.webp  (flipY=false)
    * Cabinet_SideArt_Left / Cabinet_SideArt_Right -> cabinet_sides.webp  (flipY=true, dual L/R atlas)
    * ControlPanel_Art                             -> control_panel.webp  (flipY=true)
    * CRT_Screen                                   -> live CanvasTexture  (flipY=true, subtly convex 3:4 tube)
- Angled backlit marquee with brushed-chrome retainer bars & recessed overhead speaker louver grille
- Recessed 17.1-deg tilted 3:4 CRT monitor bay with dark molded CRT shroud & opaque bezel ring (0 alpha sort!)
- Ergonomic 12.7-deg sloped control deck with kinematic `Joystick_Pivot` (chrome shaft + red balltop),
  kinematic `FireButton_Cap` (concave crimson arcade button), and 1P / 2P Start buttons
- Centered physical dual-slot illuminated coin door with glowing amber-red 25c coin reject buttons & chrome chutes

100% path-portable (`Path(__file__).resolve().parent.parent`).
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
# Shared Geometric Constants (mirrored 1:1 in src/arcade/galaga/galagaVisualManifest.ts)
# ---------------------------------------------------------------------------
CAB_OUTER_W = 0.680
WALL_T = 0.030
CAB_INNER_W = CAB_OUTER_W - 2.0 * WALL_T  # 0.620m

Z_BACK = -0.680
Z_FRONT_LOWER = 0.020
Z_CP_FRONT = 0.212
Y_BASE = 0.016
Y_TOP = 1.720

# Monitor Bay / CRT plane: from Top (Z=-0.150, Y=1.450) to Bottom (Z=+0.010, Y=0.930)
BEZEL_TOP_Z, BEZEL_TOP_Y = -0.150, 1.450
BEZEL_BOT_Z, BEZEL_BOT_Y = 0.010, 0.930
BEZEL_CENTER_Y = 0.5 * (BEZEL_TOP_Y + BEZEL_BOT_Y)  # 1.190
BEZEL_CENTER_Z = 0.5 * (BEZEL_TOP_Z + BEZEL_BOT_Z)  # -0.070
BEZEL_DZ = BEZEL_BOT_Z - BEZEL_TOP_Z                # 0.160
BEZEL_DY = BEZEL_TOP_Y - BEZEL_BOT_Y                # 0.520
CRT_TILT_RAD = math.atan2(BEZEL_DZ, BEZEL_DY)       # ~0.2985 rad (~17.1 deg)
BEZEL_W = 0.616
BEZEL_H = 0.540
CRT_W = 0.373333                                     # Exact 224/288 pixel ratio @ 0.480m height
CRT_H = 0.480000
CRT_RECESS = 0.018
CRT_DOME_BULGE = 0.0075

# Control Panel Deck plane: Rear (Z=+0.012, Y=0.930) to Front (Z=+0.212, Y=0.885)
CP_REAR_Z, CP_REAR_Y = 0.012, 0.930
CP_FRONT_Z, CP_FRONT_Y = 0.212, 0.885
CP_DZ = CP_FRONT_Z - CP_REAR_Z  # 0.200
CP_DY = CP_REAR_Y - CP_FRONT_Y  # 0.045
CP_TILT_RAD = math.atan2(CP_DY, CP_DZ)  # ~0.2213 rad (~12.7 deg)

# Iconic 1981 Galaga upright side-wall silhouette in Three.js (Z, Y) coordinates (CCW when viewed from +X)
SIDE_PROFILE_ZY: list[tuple[float, float]] = [
    (Z_BACK, Y_BASE),       # 0: Rear bottom
    (Z_BACK, Y_TOP),        # 1: Rear crown
    (-0.140, Y_TOP),        # 2: Top cap front
    (0.055, 1.668),         # 3: Marquee upper brow
    (-0.004, 1.462),        # 4: Marquee lower lip
    (-0.148, 1.448),        # 5: Upper CRT hood recess
    (0.012, 0.930),         # 6: CRT base / control panel rear
    (0.215, 0.884),         # 7: Control panel front lip
    (0.195, 0.808),         # 8: Control panel front chin
    (Z_FRONT_LOWER, 0.775), # 9: Lower cabinet upper undercut
    (Z_FRONT_LOWER, Y_BASE),# 10: Lower cabinet front base
]


def _screen_plane_three(u_m: float, v_m: float, d_m: float) -> tuple[float, float, float]:
    """Map local CRT/Bezel coordinates (u right, v up-slope, d outward normal) to Three.js world (X,Y,Z)."""
    s = math.sin(CRT_TILT_RAD)
    c = math.cos(CRT_TILT_RAD)
    tx = u_m
    ty = BEZEL_CENTER_Y + v_m * c + d_m * s
    tz = BEZEL_CENTER_Z - v_m * s + d_m * c
    return (tx, ty, tz)


def _cp_plane_three(u_frac: float, v_img: float, normal_lift: float = 0.0) -> tuple[float, float, float]:
    """Map control_panel.webp normalized coords (u_frac in [0..1], v_img in [0=rear..1=front])
    + lift along deck normal to Three.js world (X,Y,Z)."""
    tx = -0.308 + u_frac * 0.616
    base_z = CP_REAR_Z + v_img * CP_DZ
    base_y = CP_REAR_Y - v_img * CP_DY
    # Outward deck normal in Three.js: (0, cos(CP_TILT), sin(CP_TILT))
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
    """Extrude the upright Galaga side-wall silhouette along X centered at `x_center` with crisp edge bevels."""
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
    """Sweep a rounded glossy T-molding bead along the visible front/top/marquee/CRT/deck contour
    (edges 1->2->3->4->5->6->7->8->9->10 of SIDE_PROFILE_ZY)."""
    # Build segments along contour indices 1..10
    pts = [profile_zy[i] for i in range(1, len(profile_zy))]
    for i in range(len(pts) - 1):
        z0, y0 = pts[i]
        z1, y1 = pts[i + 1]
        dz = z1 - z0
        dy = y1 - y0
        seg_len = math.hypot(dz, dy)
        if seg_len < 1e-4:
            continue
        # Outward normal in (Z, Y) for CW-in-(Z,Y) front/top perimeter:
        # From (Z_BACK, Y_TOP) -> (-0.14, Y_TOP): dz > 0, dy = 0 -> outward is (0, +1) = (-dy, +dz)/len!
        nz = -dy / seg_len
        ny = dz / seg_len

        mid_z = 0.5 * (z0 + z1) + nz * (protrude * 0.45)
        mid_y = 0.5 * (y0 + y1) + ny * (protrude * 0.45)

        # In Blender coords: X=X, Y_b=-Z, Z_b=Y. Segment direction in (Y_b, Z_b) is (-dz, dy)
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
    """Build flush side-panel artwork polygon inset slightly inside the wood/T-molding rim.
    Uses `cabinet_sides.webp` dual L/R atlas (flipY=true -> Blender v=0 at TOP, v=1 at BOTTOM):
      - Left side  (`side_sign < 0`): u in [0.005..0.495], back -> 0.005, front -> 0.495
      - Right side (`side_sign > 0`): u in [0.505..0.995], front -> 0.505, back -> 0.995
    """
    # Compute centroid-inset silhouette so art sits cleanly inside the T-molding & bevel margin
    inset_margin = 0.015
    pts_inset: list[tuple[float, float]] = []
    n = len(SIDE_PROFILE_ZY)
    for i in range(n):
        zp, yp = SIDE_PROFILE_ZY[(i - 1) % n]
        zc, yc = SIDE_PROFILE_ZY[i]
        zn, yn = SIDE_PROFILE_ZY[(i + 1) % n]
        # Inward normals of adjacent edges (opposite of outward (-dy, +dz))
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
    # Winding so face normal points strictly outward (`+X` on right side, `-X` on left side)
    face_verts = verts if side_sign > 0 else list(reversed(verts))
    face = bm.faces.new(face_verts)
    bm.normal_update()
    if (face.normal.x > 0) != (side_sign > 0):
        face.normal_flip()

    # Triangulate cleanly for non-convex arcade contour (avoids n-gon triangulation artifacts in glTF!)
    bmesh.ops.triangulate(bm, faces=[face], quad_method="BEAUTY", ngon_method="EAR_CLIP")

    uv_layer = bm.loops.layers.uv.new("UVMap")
    z_min, z_max = Z_BACK, Z_CP_FRONT
    y_min, y_max = Y_BASE, Y_TOP

    for f in bm.faces:
        f.smooth = False
        for loop in f.loops:
            # Blender co -> Three.js (tz = -co.y, ty = co.z)
            tz = -loop.vert.co.y
            ty = loop.vert.co.z
            t_front = max(0.0, min(1.0, (tz - z_min) / (z_max - z_min)))
            v_blender = max(0.0, min(1.0, (y_max - ty) / (y_max - y_min)))
            if side_sign < 0:
                # Left half of dual atlas: back=0.0, front=0.5 (reads L->R looking at left flank!)
                u = 0.008 + t_front * 0.484
            else:
                # Right half of dual atlas: front=0.5, back=1.0 (reads L->R looking at right flank!)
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
    """Create an opaque 4-quad picture-frame bezel ring (`CRT_BezelArt`) surrounding the central 3:4 CRT opening.
    Uses `flipY=false` Blender UVs (`v_blender = 1.0` at TOP -> `v_gltf = 0.0` = top of bezel.webp!).
    """
    hw_out, hh_out = BEZEL_W * 0.5, BEZEL_H * 0.5
    hw_in, hh_in = CRT_W * 0.5, CRT_H * 0.5

    u_in0 = 0.5 - (CRT_W / BEZEL_W) * 0.5
    u_in1 = 0.5 + (CRT_W / BEZEL_W) * 0.5
    # In bezel.webp: v_img = 0 at TOP, v_img = 1 at BOTTOM -> v_blender = 1 - v_img
    v_b_top_in = 0.5 + (CRT_H / BEZEL_H) * 0.5
    v_b_bot_in = 0.5 - (CRT_H / BEZEL_H) * 0.5

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    def add_quad(corners: list[tuple[float, float, float, float]]) -> None:
        # corners: [(u_m, v_m, uv_u, uv_v_blender), ...] CCW facing player (+d_m)
        vs = [bm.verts.new(world_three_to_blender(*_screen_plane_three(um, vm, 0.0))) for um, vm, _, _ in corners]
        f = bm.faces.new(vs)
        f.smooth = False
        for loop, (_, _, uu, vv) in zip(f.loops, corners):
            loop[uv_layer].uv = (uu, vv)

    # Top bar
    add_quad([
        (-hw_out, hh_in, 0.0, v_b_top_in),
        (hw_out, hh_in, 1.0, v_b_top_in),
        (hw_out, hh_out, 1.0, 1.0),
        (-hw_out, hh_out, 0.0, 1.0),
    ])
    # Bottom bar
    add_quad([
        (-hw_out, -hh_out, 0.0, 0.0),
        (hw_out, -hh_out, 1.0, 0.0),
        (hw_out, -hh_in, 1.0, v_b_bot_in),
        (-hw_out, -hh_in, 0.0, v_b_bot_in),
    ])
    # Left wing
    add_quad([
        (-hw_out, -hh_in, 0.0, v_b_bot_in),
        (-hw_in, -hh_in, u_in0, v_b_bot_in),
        (-hw_in, hh_in, u_in0, v_b_top_in),
        (-hw_out, hh_in, 0.0, v_b_top_in),
    ])
    # Right wing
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
    cols: int = 8,
    rows: int = 10,
) -> bpy.types.Object:
    """Create the subtly convex 3:4 CRT glass tube surface (`CRT_Screen`) recessed cleanly behind the bezel.
    Uses `flipY=true` CanvasTexture UVs (`v_blender = 0.0` at TOP -> `v_gltf = 1.0` = Canvas top y=0!).
    """
    hw = CRT_W * 0.5 + 0.003  # 3mm tuck behind dark shroud collar so zero gaps appear at oblique angles
    hh = CRT_H * 0.5 + 0.003

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    grid: list[list[bmesh.types.BMVert]] = []
    for r in range(rows + 1):
        vf = r / rows  # 0 = bottom, 1 = top
        vn = vf * 2.0 - 1.0
        vm = vn * hh
        row_verts: list[bmesh.types.BMVert] = []
        for c in range(cols + 1):
            uf = c / cols  # 0 = left, 1 = right
            un = uf * 2.0 - 1.0
            um = un * hw
            # Subtle realistic spherical CRT glass pillow bulge (0 at edges, +CRT_DOME_BULGE at center)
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
            # Blender v: 0 at top (r=rows -> v_gltf=1.0), 1 at bottom (r=0 -> v_gltf=0.0)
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
    """Create a tilted front-facing quad spanning `bot_zy -> top_zy` in Three.js `(Z, Y)` coordinates.
    - `flip_y_three = False` (`marquee.webp`, `cabinet_front.webp`): top gets `v_blender = 1.0` (`v_gltf = 0.0`).
    - `flip_y_three = True` (`control_panel.webp`): top/rear gets `v_blender = 0.0` (`v_gltf = 1.0`).
    """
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


def build_galaga_cabinet() -> None:
    reset_scene()
    root = create_empty("Galaga_Cabinet_Root")

    # Cohesive Stylized Arcade Materials (converted to vertex colors / shared shader kit at load time)
    mat_body = make_pbr_material("Galaga_BodyWood", (0.020, 0.028, 0.068, 1.0), roughness=0.42, metallic=0.06)
    mat_dark = make_pbr_material("Galaga_ObsidianTrim", (0.012, 0.014, 0.024, 1.0), roughness=0.52, metallic=0.08)
    mat_gunmetal = make_pbr_material("Galaga_CoinDoorMetal", (0.065, 0.075, 0.105, 1.0), roughness=0.38, metallic=0.55)
    mat_tmolding = make_pbr_material("Galaga_TMoldingCrimson", (0.86, 0.09, 0.14, 1.0), roughness=0.22, metallic=0.06)
    mat_chrome = make_pbr_material("Galaga_Chrome", (0.88, 0.91, 0.96, 1.0), roughness=0.20, metallic=0.92)
    mat_red_gloss = make_pbr_material("Galaga_ArcadeRed", (0.92, 0.08, 0.12, 1.0), roughness=0.16, metallic=0.04)
    mat_white_btn = make_pbr_material("Galaga_StartWhite", (0.92, 0.94, 0.98, 1.0), roughness=0.22, metallic=0.04)
    mat_coin_glow = make_pbr_material(
        "Galaga_CoinSlotGlow",
        (1.0, 0.24, 0.08, 1.0),
        roughness=0.22,
        metallic=0.02,
        emissive_color=(1.0, 0.26, 0.08, 1.0),
        emissive_strength=1.55,
    )
    mat_art_placeholder = make_pbr_material("Galaga_ArtPlaceholder", (0.05, 0.08, 0.16, 1.0), roughness=0.36, metallic=0.04)

    # -----------------------------------------------------------------------
    # 1. Sculpted Upright Wood Shell + Crimson T-Molding + Leveling Feet
    # -----------------------------------------------------------------------
    bm_shell = bmesh.new()
    # Left and Right side walls
    for side_sign in (-1.0, 1.0):
        wall_x = side_sign * (CAB_OUTER_W * 0.5 - WALL_T * 0.5)
        _add_extruded_side_wall_to_bm(bm_shell, SIDE_PROFILE_ZY, wall_x, WALL_T, bevel_width=0.0055)

    # Solid core chassis panels connecting Left & Right walls (back, top, bottom plinth, front lower, control deck box)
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
        world_three_to_blender(0.0, 1.690, -0.045),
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
    # Sloped Control Panel Deck structural box + front bolster + underside chin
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
    # Undercut chin panel below control deck
    _add_box_to_bm(
        bm_shell,
        (CAB_INNER_W + 0.004, 0.190, 0.026),
        world_three_to_blender(0.0, 0.794, 0.108),
        rotation=(-0.18, 0.0, 0.0),
        bevel=0.003,
    )
    _finish_bm_mesh("Galaga_CabinetShell", bm_shell, mat_body, root)

    # Continuous Glossy Crimson-Red T-Molding along both side-wall contours
    bm_tmold = bmesh.new()
    for side_sign in (-1.0, 1.0):
        wall_x = side_sign * (CAB_OUTER_W * 0.5 - WALL_T * 0.5)
        _add_tmolding_to_bm(bm_tmold, SIDE_PROFILE_ZY, wall_x, width_x=0.018, protrude=0.0048)
    _finish_bm_mesh("Galaga_TMolding", bm_tmold, mat_tmolding, root)

    # -----------------------------------------------------------------------
    # 2. Dark Obsidian Hardware Trim: Recessed CRT Shroud, Speaker Grille,
    #    Control Panel Wrist Lip, Button Collars, Joystick Dust Washer & Rubber Feet
    # -----------------------------------------------------------------------
    bm_dark = bmesh.new()

    # 4 rubber leveling feet grounding cabinet cleanly at Y = 0.000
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

    # Recessed speaker panel + horizontal louver slats under marquee overhang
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
            (0.420, 0.007, 0.008),
            world_three_to_blender(0.0, 1.444, sz),
            bevel=0.0015,
        )

    # Recessed dark 3D CRT monitor shroud / collar surrounding CRT_Screen (4 walls bridging d=0 to d=-0.032)
    hw_in, hh_in = CRT_W * 0.5, CRT_H * 0.5
    shroud_d = 0.034
    shroud_t = 0.014
    # Top & bottom shroud walls
    for sgn in (-1.0, 1.0):
        pos_t = _screen_plane_three(0.0, sgn * (hh_in + shroud_t * 0.45), -shroud_d * 0.48)
        _add_box_to_bm(
            bm_dark,
            (CRT_W + shroud_t * 2.0, shroud_d, shroud_t),
            world_three_to_blender(*pos_t),
            rotation=(-CRT_TILT_RAD, 0.0, 0.0),
            bevel=0.002,
        )
    # Left & right shroud walls
    for sgn in (-1.0, 1.0):
        pos_t = _screen_plane_three(sgn * (hw_in + shroud_t * 0.45), 0.0, -shroud_d * 0.48)
        _add_box_to_bm(
            bm_dark,
            (shroud_t, shroud_d, CRT_H + shroud_t * 2.0),
            world_three_to_blender(*pos_t),
            rotation=(-CRT_TILT_RAD, 0.0, 0.0),
            bevel=0.002,
        )
    # Deep opaque monitor backing box behind CRT_Screen so zero back-light leaks
    back_pos = _screen_plane_three(0.0, 0.0, -shroud_d - 0.012)
    _add_box_to_bm(
        bm_dark,
        (CAB_INNER_W, 0.022, BEZEL_H),
        world_three_to_blender(*back_pos),
        rotation=(-CRT_TILT_RAD, 0.0, 0.0),
    )

    # Control panel joystick dust washer + Fire/1P/2P button collar rings (aligned 1:1 with control_panel.webp!)
    joy_base = _cp_plane_three(0.2565, 0.515, normal_lift=0.003)
    _add_cyl_to_bm(
        bm_dark,
        0.030,
        0.028,
        0.005,
        world_three_to_blender(*joy_base),
        segments=24,
        rotation=(CP_TILT_RAD, 0.0, 0.0),
        bevel_top=0.0015,
        cap_bottom=False,
    )

    fire_base = _cp_plane_three(0.646, 0.515, normal_lift=0.005)
    _add_cyl_to_bm(
        bm_dark,
        0.0235,
        0.022,
        0.009,
        world_three_to_blender(*fire_base),
        segments=24,
        rotation=(CP_TILT_RAD, 0.0, 0.0),
        bevel_top=0.002,
        cap_bottom=False,
    )

    for u_btn in (0.808, 0.899):
        sb = _cp_plane_three(u_btn, 0.285, normal_lift=0.004)
        _add_cyl_to_bm(
            bm_dark,
            0.0165,
            0.0155,
            0.007,
            world_three_to_blender(*sb),
            segments=20,
            rotation=(CP_TILT_RAD, 0.0, 0.0),
            bevel_top=0.0015,
            cap_bottom=False,
        )

    # Front rounded wrist-rest molding strip on control deck
    _add_box_to_bm(
        bm_dark,
        (CAB_INNER_W, 0.016, 0.022),
        world_three_to_blender(0.0, CP_FRONT_Y - 0.004, CP_FRONT_Z + 0.006),
        bevel=0.005,
        bevel_segments=2,
        smooth=True,
    )
    _finish_bm_mesh("Galaga_DarkTrim", bm_dark, mat_dark, root)

    # Static 1P & 2P White Start Button Caps
    bm_starts = bmesh.new()
    for u_btn in (0.808, 0.899):
        sc = _cp_plane_three(u_btn, 0.285, normal_lift=0.009)
        _add_cyl_to_bm(
            bm_starts,
            0.0125,
            0.0115,
            0.008,
            world_three_to_blender(*sc),
            segments=20,
            rotation=(CP_TILT_RAD, 0.0, 0.0),
            bevel_top=0.0025,
            cap_bottom=False,
        )
    _finish_bm_mesh("Galaga_StartButtons", bm_starts, mat_white_btn, root)

    # -----------------------------------------------------------------------
    # 3. Kinematic Control Deck Hardware (`Joystick_Pivot` & `FireButton_Cap`)
    # -----------------------------------------------------------------------
    joy_pivot_world = _cp_plane_three(0.2565, 0.515, normal_lift=0.005)
    joystick_pivot = create_empty(
        "Joystick_Pivot",
        location=world_three_to_blender(*joy_pivot_world),
        rotation=(CP_TILT_RAD, 0.0, 0.0),
        parent=root,
    )

    bm_joy_shaft = bmesh.new()
    _add_cyl_to_bm(
        bm_joy_shaft,
        0.0046,
        0.0046,
        0.048,
        (0.0, 0.0, 0.024),
        segments=16,
        cap_bottom=False,
        cap_top=False,
    )
    _finish_bm_mesh("Joystick_Shaft", bm_joy_shaft, mat_chrome, joystick_pivot)

    bm_balltop = bmesh.new()
    bmesh.ops.create_uvsphere(bm_balltop, u_segments=20, v_segments=14, radius=0.0185)
    for f in bm_balltop.faces:
        f.smooth = True
    bmesh.ops.transform(bm_balltop, matrix=Matrix.Translation((0.0, 0.0, 0.055)), verts=bm_balltop.verts)
    _finish_bm_mesh("Joystick_Balltop", bm_balltop, mat_red_gloss, joystick_pivot)

    # Kinematic FireButton_Cap (depressed along -Y on firePressed!)
    fire_cap_world = _cp_plane_three(0.646, 0.515, normal_lift=0.0115)
    bm_fire_cap = bmesh.new()
    _add_cyl_to_bm(
        bm_fire_cap,
        0.0175,
        0.0165,
        0.012,
        (0.0, 0.0, 0.0),
        segments=24,
        bevel_top=0.0035,
        cap_bottom=False,
    )
    apply_bm_smooth_by_angle(bm_fire_cap, angle=0.82, keep_flat_faces=True)
    fire_mesh = bpy.data.meshes.new("FireButton_Cap")
    bm_fire_cap.to_mesh(fire_mesh)
    bm_fire_cap.free()
    fire_obj = bpy.data.objects.new("FireButton_Cap", fire_mesh)
    fire_obj.location = world_three_to_blender(*fire_cap_world)
    fire_obj.rotation_euler = (CP_TILT_RAD, 0.0, 0.0)
    fire_obj.data.materials.append(mat_red_gloss)
    link_object(fire_obj, root)

    # -----------------------------------------------------------------------
    # 4. Brushed Chrome Trim (Marquee Retainers + Coin Door Bezels & Lock)
    #    + Dual-Slot Illuminated Coin Door
    # -----------------------------------------------------------------------
    door_cy = 0.425
    door_z = Z_FRONT_LOWER + 0.010

    bm_door_frame = bmesh.new()
    _add_box_to_bm(
        bm_door_frame,
        (0.258, 0.022, 0.296),
        world_three_to_blender(0.0, door_cy, door_z),
        bevel=0.005,
        bevel_segments=2,
    )
    _finish_bm_mesh("Galaga_CoinDoorFrame", bm_door_frame, mat_gunmetal, root)

    bm_door_recess = bmesh.new()
    # Upper & lower recessed plates + coin return pockets
    _add_box_to_bm(
        bm_door_recess,
        (0.224, 0.012, 0.132),
        world_three_to_blender(0.0, door_cy + 0.064, door_z + 0.008),
        bevel=0.003,
    )
    _add_box_to_bm(
        bm_door_recess,
        (0.224, 0.012, 0.112),
        world_three_to_blender(0.0, door_cy - 0.072, door_z + 0.008),
        bevel=0.003,
    )
    for bx in (-0.052, 0.052):
        _add_box_to_bm(
            bm_door_recess,
            (0.030, 0.008, 0.022),
            world_three_to_blender(bx, door_cy - 0.062, door_z + 0.018),
        )
    _finish_bm_mesh("Galaga_CoinDoorRecess", bm_door_recess, mat_dark, root)

    bm_chrome = bmesh.new()
    # Marquee top & bottom brushed-chrome retainer bars
    _add_box_to_bm(
        bm_chrome,
        (CAB_INNER_W + 0.002, 0.014, 0.015),
        world_three_to_blender(0.0, 1.666, 0.054),
        rotation=(0.27, 0.0, 0.0),
        bevel=0.0025,
    )
    _add_box_to_bm(
        bm_chrome,
        (CAB_INNER_W + 0.002, 0.014, 0.015),
        world_three_to_blender(0.0, 1.464, -0.002),
        rotation=(0.27, 0.0, 0.0),
        bevel=0.0025,
    )
    # Coin door divider strip, lock cylinder, reject bezels, and return cup hoods
    _add_box_to_bm(
        bm_chrome,
        (0.222, 0.008, 0.010),
        world_three_to_blender(0.0, door_cy - 0.008, door_z + 0.013),
        bevel=0.002,
    )
    _add_cyl_to_bm(
        bm_chrome,
        0.010,
        0.009,
        0.010,
        world_three_to_blender(0.084, door_cy + 0.098, door_z + 0.014),
        segments=20,
        rotation=(math.pi * 0.5, 0.0, 0.0),
        bevel_top=0.002,
        cap_bottom=False,
    )
    for bx in (-0.052, 0.052):
        _add_box_to_bm(
            bm_chrome,
            (0.046, 0.010, 0.058),
            world_three_to_blender(bx, door_cy + 0.062, door_z + 0.014),
            bevel=0.002,
        )
        _add_box_to_bm(
            bm_chrome,
            (0.044, 0.014, 0.036),
            world_three_to_blender(bx, door_cy - 0.062, door_z + 0.015),
            bevel=0.0025,
        )
    _finish_bm_mesh("Galaga_ChromeAccents", bm_chrome, mat_chrome, root)

    # Dual Illuminated 25c Coin Reject Buttons (converted to shared emissive neon at load time!)
    bm_coin_slots = bmesh.new()
    for bx in (-0.052, 0.052):
        _add_box_to_bm(
            bm_coin_slots,
            (0.034, 0.012, 0.044),
            world_three_to_blender(bx, door_cy + 0.062, door_z + 0.017),
            bevel=0.0025,
        )
    _finish_bm_mesh("Galaga_CoinSlots", bm_coin_slots, mat_coin_glow, root)

    # -----------------------------------------------------------------------
    # 5. UV-Mapped Runtime Artwork & Live CRT Display Surfaces
    # -----------------------------------------------------------------------
    # Angled Backlit Marquee (`marquee.webp`, flipY=false)
    _create_tilted_front_quad(
        "Marquee_Translite",
        CAB_INNER_W - 0.004,
        top_zy=(0.049, 1.660),
        bot_zy=(-0.005, 1.470),
        flip_y_three=False,
        mat=mat_art_placeholder,
        parent=root,
    )

    # Opaque Smoked Bezel Ring (`bezel.webp`, flipY=false)
    _create_bezel_frame_mesh("CRT_BezelArt", mat_art_placeholder, root)

    # Subtly Convex Recessed 3:4 CRT Glass Screen (`CrtScreenSurface` CanvasTexture, flipY=true)
    _create_curved_crt_screen("CRT_Screen", mat_art_placeholder, root, cols=8, rows=10)

    # Sloped Control Panel Deck Overlay (`control_panel.webp`, flipY=true)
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

    # Lower Front Panel Artwork (`cabinet_front.webp`, flipY=false)
    _create_tilted_front_quad(
        "Cabinet_FrontArt",
        CAB_INNER_W - 0.004,
        top_zy=(Z_FRONT_LOWER + 0.0022, 0.770),
        bot_zy=(Z_FRONT_LOWER + 0.0022, Y_BASE + 0.006),
        flip_y_three=False,
        mat=mat_art_placeholder,
        parent=root,
    )

    # Flush Dual-Atlas Side Art Flanks (`cabinet_sides.webp`, flipY=true, upright text on BOTH flanks!)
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

    export_glb("galaga_cabinet.glb")


if __name__ == "__main__":
    build_galaga_cabinet()
