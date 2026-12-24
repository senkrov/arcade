"""Generate and export Machine #2 — Data East Batman (1991) playfield parts (.glb)
driven 1:1 from `src/tables/batman_layout.json` so every visual mesh matches its
Rapier2D physics collider with exact fidelity and stylized diorama craft:
- Playfield_Board + UV-mapped Playfield_ArtDeck (clean comic-illustrated playfield.png)
- Axis Chemical Factory far-right raised clear acrylic shooter ramp + stanchions + crosshair SkillShot_Sign
- Multi-tiered Gothic Flugelheim Museum + stepped parapet roof & pilasters + UV-mapped Museum_Facade
  + sculpted sinking Museum_DropWall w/ recessed slot + hollow glowing B-A-T-M-A-N insert bezels
- Sculpted 1989 Batmobile / Batcave Hood (contoured canopy, flared fenders, swept rear Bat-wings,
  turbine intake cowl, raised yellow oval Batcave_Emblem w/ 3D Bat crest, gold MILLION PLUS plaque,
  glowing blue recessed Batcave_InnerLED chamber, mechanical Batcave_Diverter, & twin wireform
  return chutes with welded cross-ties & vertical chrome stanchions)
- Chunky Upper-Left Joker Jump Skee-Ball Ramp (purple & acid-green beveled deck, sculpted side rails,
  contoured purple hair-cowl arch, UV-mapped Joker_RampFace aligned 1:1 to 3 recessed dark-rimmed
  3D skee-ball target sockets: JokerLED_leftEye, JokerLED_rightEye, JokerLED_mouth)
- Top 3 rollover lanes w/ chrome wire switches + 3 layered mushroom Turbo Pop Bumpers
  (ribbed chrome BumperRing_*, fiery-orange beveled dome BumperCap_*, black starburst & yellow Bat-cap)
- Chamfered Young Jack & Old Jack standup target banks w/ protective rear brackets + Left Mystery Scoop
- Multi-layer beveled Batman slingshots w/ chrome corner posts, chunky black & Bat-yellow Data East
  flippers, and hollow beveled glowing RampValue / BonusMult / ShootAgain insert bezels
- Mirror-polished steel Pinball_Steel prototype
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Sequence

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))

from batman_cabinet import (
    build_smooth_bat_silhouette,
    create_cylinder_opt,
    create_uv_quad_oriented,
    merge_sibling_meshes,
)
from common import (
    REPO_ROOT,
    STYLE,
    add_bevel_modifier,
    apply_bm_smooth_by_angle,
    create_beveled_prism_from_pf2d,
    create_box,
    create_empty,
    create_uv_sphere,
    export_glb,
    hex_int_to_rgba,
    link_object,
    make_glass_material,
    make_pbr_material,
    pf_to_blender,
    reset_scene,
    shade_smooth_auto,
    shade_smooth_by_angle,
)

BATMAN_SPEC_PATH = REPO_ROOT / "src" / "tables" / "batman_layout.json"

# Curve-smoothed 1989/1991 Bat-Emblem silhouette in normalized [-1..1] local XY
BAT_SILHOUETTE_2D: list[tuple[float, float]] = build_smooth_bat_silhouette(8)


def load_batman_spec() -> dict:
    with open(BATMAN_SPEC_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def catmull_rom(p0: float, p1: float, p2: float, p3: float, t: float) -> float:
    t2 = t * t
    t3 = t2 * t
    return 0.5 * (
        2 * p1
        + (-p0 + p2) * t
        + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
        + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    )


def sample_spline(ctrl: list[dict], samples: int = 14) -> list[tuple[float, float, float]]:
    n = len(ctrl)
    out = []
    for i in range(n - 1):
        p0 = ctrl[max(0, i - 1)]
        p1 = ctrl[i]
        p2 = ctrl[i + 1]
        p3 = ctrl[min(n - 1, i + 2)]
        for s in range(samples):
            t = s / samples
            out.append(
                (
                    catmull_rom(p0["x"], p1["x"], p2["x"], p3["x"], t),
                    catmull_rom(p0["y"], p1["y"], p2["y"], p3["y"], t),
                    max(0.0, catmull_rom(p0["height"], p1["height"], p2["height"], p3["height"], t)),
                )
            )
    last = ctrl[-1]
    out.append((last["x"], last["y"], last["height"]))
    return out


def sample_pts_3d(pts: Sequence[tuple[float, float, float]], samples: int = 8) -> list[tuple[float, float, float]]:
    """Catmull-Rom subdivide a 3D `(px, py, ph)` tuple polyline for kink-free wireform rails."""
    n = len(pts)
    if n < 3 or samples <= 1:
        return list(pts)
    out: list[tuple[float, float, float]] = []
    for i in range(n - 1):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[min(n - 1, i + 2)]
        for s in range(samples):
            t = s / samples
            out.append(
                (
                    catmull_rom(p0[0], p1[0], p2[0], p3[0], t),
                    catmull_rom(p0[1], p1[1], p2[1], p3[1], t),
                    max(0.0, catmull_rom(p0[2], p1[2], p2[2], p3[2], t)),
                )
            )
    out.append(pts[-1])
    return out


def catmull_subdivide_pf2d(
    pts_2d: Sequence[tuple[float, float]],
    samples_per_seg: int = 5,
) -> list[tuple[float, float]]:
    """Interpolate a smooth Catmull-Rom 2D curve passing through every original control point."""
    n = len(pts_2d)
    if n < 3 or samples_per_seg <= 1:
        return list(pts_2d)
    out: list[tuple[float, float]] = []
    for i in range(n - 1):
        p0 = pts_2d[max(0, i - 1)]
        p1 = pts_2d[i]
        p2 = pts_2d[i + 1]
        p3 = pts_2d[min(n - 1, i + 2)]
        for s in range(samples_per_seg):
            t = s / samples_per_seg
            out.append(
                (
                    catmull_rom(p0[0], p1[0], p2[0], p3[0], t),
                    catmull_rom(p0[1], p1[1], p2[1], p3[1], t),
                )
            )
    out.append(pts_2d[-1])
    return out


def fillet_polyline_pf2d(
    pts_2d: Sequence[tuple[float, float]],
    fillet_r: float = 0.012,
    arc_steps: int = 6,
) -> list[tuple[float, float]]:
    """Round interior corners of a 2D polyline with smooth circular arcs."""
    n = len(pts_2d)
    if n < 3:
        return list(pts_2d)
    out: list[tuple[float, float]] = [pts_2d[0]]
    for i in range(1, n - 1):
        pa = pts_2d[i - 1]
        pb = pts_2d[i]
        pc = pts_2d[i + 1]
        v1x, v1y = pa[0] - pb[0], pa[1] - pb[1]
        v2x, v2y = pc[0] - pb[0], pc[1] - pb[1]
        l1 = math.hypot(v1x, v1y)
        l2 = math.hypot(v2x, v2y)
        if l1 < 1e-5 or l2 < 1e-5:
            out.append(pb)
            continue
        u1x, u1y = v1x / l1, v1y / l1
        u2x, u2y = v2x / l2, v2y / l2
        dot = max(-0.999, min(0.999, u1x * u2x + u1y * u2y))
        half_ang = 0.5 * math.acos(dot)
        tan_h = math.tan(half_ang)
        if tan_h < 1e-3:
            out.append(pb)
            continue
        d = min(fillet_r / tan_h, l1 * 0.42, l2 * 0.42)
        eff_r = d * tan_h
        p_in = (pb[0] + u1x * d, pb[1] + u1y * d)
        p_out = (pb[0] + u2x * d, pb[1] + u2y * d)
        bx, by = u1x + u2x, u1y + u2y
        bl = math.hypot(bx, by)
        if bl < 1e-5 or eff_r < 1e-4:
            out.append(pb)
            continue
        bx, by = bx / bl, by / bl
        dist_c = eff_r / max(1e-4, math.sin(half_ang))
        cx, cy = pb[0] + bx * dist_c, pb[1] + by * dist_c
        a0 = math.atan2(p_in[1] - cy, p_in[0] - cx)
        a1 = math.atan2(p_out[1] - cy, p_out[0] - cx)
        da = (a1 - a0 + math.pi) % (2.0 * math.pi) - math.pi
        for s in range(arc_steps + 1):
            a = a0 + da * (s / arc_steps)
            out.append((cx + eff_r * math.cos(a), cy + eff_r * math.sin(a)))
    out.append(pts_2d[-1])
    return out


def create_chamfered_disc(
    name: str,
    radius_bottom: float,
    radius_top: float,
    height: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 28,
    chamfer: float = 0.001,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    cap_bottom: bool = False,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a smooth-shaded top-beveled disc/post without unseen bottom bevel bloat."""
    bm = bmesh.new()
    z0 = -height * 0.5
    z1 = height * 0.5
    ch = min(chamfer, radius_top * 0.38, height * 0.42)

    profile: list[tuple[float, float]] = [(radius_bottom, z0)]
    if ch > 1e-5:
        profile.append((radius_top, z1 - ch))
        profile.append((max(0.0005, radius_top - ch), z1))
    else:
        profile.append((radius_top, z1))

    rings = []
    for pr, pz in profile:
        rings.append(
            [
                bm.verts.new((pr * math.cos(2.0 * math.pi * k / segments), pr * math.sin(2.0 * math.pi * k / segments), pz))
                for k in range(segments)
            ]
        )

    for r_i in range(len(rings) - 1):
        r0, r1 = rings[r_i], rings[r_i + 1]
        for k in range(segments):
            kn = (k + 1) % segments
            f = bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
            f.smooth = True
    ft = bm.faces.new(rings[-1])
    ft.smooth = False
    if cap_bottom:
        fb = bm.faces.new(list(reversed(rings[0])))
        fb.smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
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


def create_rail_strip_pf2d(
    name: str,
    pts_2d: Sequence[tuple[float, float]],
    radius: float,
    height: float,
    mat: bpy.types.Material,
    z_bottom: float = 0.0,
    cap_segs: int = 8,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Build a single continuous extruded rounded-cap chamfered bmesh strip along a 2D playfield polyline."""
    # Filter degenerate consecutive points
    pts: list[tuple[float, float]] = [pts_2d[0]]
    for p in pts_2d[1:]:
        if math.hypot(p[0] - pts[-1][0], p[1] - pts[-1][1]) > 1e-6:
            pts.append(p)

    # Convert to Blender XY (bx = px, by = -py)
    bpts = [(px, -py) for px, py in pts]
    n = len(bpts)

    # Segment unit tangents & left normals in Blender XY
    tangents: list[tuple[float, float]] = []
    normals: list[tuple[float, float]] = []
    for i in range(n - 1):
        dx = bpts[i + 1][0] - bpts[i][0]
        dy = bpts[i + 1][1] - bpts[i][1]
        seg_l = math.hypot(dx, dy) or 1.0
        tx, ty = dx / seg_l, dy / seg_l
        tangents.append((tx, ty))
        normals.append((-ty, tx))

    def miter_offset(i: int, side: float) -> tuple[float, float]:
        n0x, n0y = normals[i - 1][0] * side, normals[i - 1][1] * side
        n1x, n1y = normals[i][0] * side, normals[i][1] * side
        bx, by = n0x + n1x, n0y + n1y
        blen = math.hypot(bx, by)
        if blen < 1e-5:
            return (bpts[i][0] + n1x * radius, bpts[i][1] + n1y * radius)
        bx, by = bx / blen, by / blen
        dot = max(0.35, bx * n1x + by * n1y)
        mlen = min(radius / dot, radius * 1.55)
        return (bpts[i][0] + bx * mlen, bpts[i][1] + by * mlen)

    outline: list[tuple[float, float]] = []

    # Start semicircular cap: from right (-N[0]) around back (-T[0]) to left (+N[0])
    ang_start = math.atan2(-normals[0][1], -normals[0][0])
    for k in range(cap_segs + 1):
        a = ang_start - (k / cap_segs) * math.pi
        outline.append((bpts[0][0] + radius * math.cos(a), bpts[0][1] + radius * math.sin(a)))

    # Interior left side (+1)
    for i in range(1, n - 1):
        outline.append(miter_offset(i, 1.0))

    # End semicircular cap: from left (+N[-1]) around front (+T[-1]) to right (-N[-1])
    ang_end = math.atan2(normals[-1][1], normals[-1][0])
    for k in range(cap_segs + 1):
        a = ang_end - (k / cap_segs) * math.pi
        outline.append((bpts[-1][0] + radius * math.cos(a), bpts[-1][1] + radius * math.sin(a)))

    # Interior right side (-1), reversed
    for i in range(n - 2, 0, -1):
        outline.append(miter_offset(i, -1.0))

    # Ensure CCW winding in Blender XY so outward normals & inward chamfer are consistent
    area2 = 0.0
    m = len(outline)
    for i in range(m):
        x0, y0 = outline[i]
        x1, y1 = outline[(i + 1) % m]
        area2 += x0 * y1 - x1 * y0
    if area2 < 0.0:
        outline.reverse()

    # Compute inward top-chamfer inset ring
    ch = min(radius * 0.28, height * 0.24, 0.0016)
    z_top = z_bottom + height
    z_sh = z_top - ch
    inset_outline: list[tuple[float, float]] = []
    for i in range(m):
        p_prev = outline[(i - 1) % m]
        p_cur = outline[i]
        p_next = outline[(i + 1) % m]
        e0x, e0y = p_cur[0] - p_prev[0], p_cur[1] - p_prev[1]
        l0 = math.hypot(e0x, e0y) or 1.0
        n0x, n0y = -e0y / l0, e0x / l0  # inward normal for CCW polygon
        e1x, e1y = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
        l1 = math.hypot(e1x, e1y) or 1.0
        n1x, n1y = -e1y / l1, e1x / l1
        bx, by = n0x + n1x, n0y + n1y
        blen = math.hypot(bx, by)
        if blen < 1e-5:
            bx, by = n1x, n1y
            scale = ch
        else:
            bx, by = bx / blen, by / blen
            dot = max(0.5, bx * n1x + by * n1y)
            scale = min(ch / dot, ch * 1.4)
        inset_outline.append((p_cur[0] + bx * scale, p_cur[1] + by * scale))

    bm = bmesh.new()
    v_bot = [bm.verts.new((x, y, z_bottom)) for x, y in outline]
    v_sh = [bm.verts.new((x, y, z_sh)) for x, y in outline]
    v_top = [bm.verts.new((x, y, z_top)) for x, y in inset_outline]

    for i in range(m):
        jn = (i + 1) % m
        bm.faces.new((v_bot[i], v_bot[jn], v_sh[jn], v_sh[i])).smooth = True
        bm.faces.new((v_sh[i], v_sh[jn], v_top[jn], v_top[i])).smooth = True
    f_top = bm.faces.new(v_top)
    f_top.smooth = False
    if z_bottom > 0.0005:
        f_bot = bm.faces.new(list(reversed(v_bot)))
        f_bot.smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    apply_bm_smooth_by_angle(bm, angle=0.82, keep_flat_faces=True)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def create_wireform_tube(
    name: str,
    pts_pf: list[tuple[float, float, float]],
    radius: float,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
    bevel_resolution: int = 4,
) -> bpy.types.Object:
    """Create a smooth-shaded cylindrical wireform rail (`bevel_resolution=4` -> 12-sided round tube)."""
    curve = bpy.data.curves.new(f"{name}_Curve", type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = bevel_resolution
    curve.use_fill_caps = True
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
    shade_smooth_by_angle(obj, 0.82)
    return obj


def create_wireform_rungs_and_stanchions(
    prefix: str,
    pts_pf: list[tuple[float, float, float]],
    half_gap: float,
    mat_rung: bpy.types.Material,
    mat_post: bpy.types.Material,
    parent: bpy.types.Object,
    stanchion_collector: list[bpy.types.Object],
    stanchion_fracs: tuple[float, ...] = (0.28, 0.56, 0.80),
) -> bpy.types.Object:
    """Add smooth 16-seg tubular welded cross-rungs/rings + 16-seg grounded chrome stanchions."""
    bm_rungs = bmesh.new()
    rung_segs = 16
    rung_r = 0.0021
    span_len = half_gap * 2.44
    step = max(4, len(pts_pf) // 7)
    for i in range(step // 2 + 1, len(pts_pf) - 2, step):
        px, py, ph = pts_pf[i]
        p_prev = pts_pf[max(0, i - 1)]
        p_next = pts_pf[min(len(pts_pf) - 1, i + 1)]
        tx = p_next[0] - p_prev[0]
        ty = p_next[1] - p_prev[1]
        tlen = math.hypot(tx, ty) or 1.0
        tx, ty = tx / tlen, ty / tlen
        ang = math.atan2(-ty, tx)
        # Smooth 16-segment round tubular cross-rung cradling both left & right rail wires
        ret = bmesh.ops.create_cone(
            bm_rungs,
            cap_ends=True,
            cap_tris=False,
            segments=rung_segs,
            radius1=rung_r,
            radius2=rung_r,
            depth=span_len,
        )
        sub_faces = list({f for v in ret["verts"] for f in v.link_faces})
        for f in sub_faces:
            f.smooth = len(f.verts) == 4
        bmesh.ops.rotate(bm_rungs, verts=ret["verts"], cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi * 0.5, 3, "X"))
        bmesh.ops.rotate(bm_rungs, verts=ret["verts"], cent=(0, 0, 0), matrix=Matrix.Rotation(ang, 3, "Z"))
        bmesh.ops.translate(bm_rungs, verts=ret["verts"], vec=pf_to_blender(px, py, max(0.003, ph + 0.0014)))

    bmesh.ops.recalc_face_normals(bm_rungs, faces=bm_rungs.faces)
    apply_bm_smooth_by_angle(bm_rungs, angle=0.82, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(f"{prefix}_Rungs")
    bm_rungs.to_mesh(mesh)
    bm_rungs.free()
    rung_obj = bpy.data.objects.new(f"{prefix}_Rungs", mesh)
    rung_obj.data.materials.append(mat_rung)
    link_object(rung_obj, parent)

    # Vertical 16-segment smooth round chrome support stanchions with tapered foot collars
    for s_idx, frac in enumerate(stanchion_fracs):
        idx = min(len(pts_pf) - 1, int(frac * (len(pts_pf) - 1)))
        px, py, ph = pts_pf[idx]
        if ph < 0.014:
            continue
        post_h = ph + 0.001
        stanchion_collector.append(
            create_cylinder_opt(
                f"{prefix}_Stanchion_{s_idx}",
                0.0032,
                0.0028,
                post_h,
                pf_to_blender(px, py, post_h * 0.5),
                mat_post,
                segments=16,
                parent=parent,
            )
        )
        stanchion_collector.append(
            create_chamfered_disc(
                f"{prefix}_Foot_{s_idx}",
                0.0068,
                0.0050,
                0.0036,
                pf_to_blender(px, py, 0.0018),
                mat_post,
                segments=16,
                chamfer=0.0007,
                parent=parent,
            )
        )
    return rung_obj


def create_hollow_rect_frame(
    name: str,
    outer_w: float,
    outer_h: float,
    border: float,
    depth: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a hollow beveled rectangular glowing bezel frame (omits unseen buried bottom face)."""
    bm = bmesh.new()
    ox, oy = outer_w * 0.5, outer_h * 0.5
    ix, iy = max(0.001, ox - border), max(0.001, oy - border)
    z0, z1 = -depth * 0.5, depth * 0.5
    ch = min(border * 0.28, depth * 0.35)

    out_b = [bm.verts.new((-ox, -oy, z0)), bm.verts.new((ox, -oy, z0)), bm.verts.new((ox, oy, z0)), bm.verts.new((-ox, oy, z0))]
    in_b = [bm.verts.new((-ix, -iy, z0)), bm.verts.new((ix, -iy, z0)), bm.verts.new((ix, iy, z0)), bm.verts.new((-ix, iy, z0))]
    out_t = [
        bm.verts.new((-ox + ch, -oy + ch, z1)),
        bm.verts.new((ox - ch, -oy + ch, z1)),
        bm.verts.new((ox - ch, oy - ch, z1)),
        bm.verts.new((-ox + ch, oy - ch, z1)),
    ]
    in_t = [
        bm.verts.new((-ix - ch * 0.6, -iy - ch * 0.6, z1)),
        bm.verts.new((ix + ch * 0.6, -iy - ch * 0.6, z1)),
        bm.verts.new((ix + ch * 0.6, iy + ch * 0.6, z1)),
        bm.verts.new((-ix - ch * 0.6, iy + ch * 0.6, z1)),
    ]
    for i in range(4):
        jn = (i + 1) % 4
        bm.faces.new((out_b[i], out_b[jn], out_t[jn], out_t[i])).smooth = False
        bm.faces.new((in_b[jn], in_b[i], in_t[i], in_t[jn])).smooth = False
        bm.faces.new((out_t[i], out_t[jn], in_t[jn], in_t[i])).smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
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


def create_hollow_ring_frame(
    name: str,
    outer_r: float,
    inner_r: float,
    depth: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 28,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    inner_wall: bool = True,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a chamfered hollow circular glowing bezel ring (omits unseen buried bottom face)."""
    bm = bmesh.new()
    z0, z1 = -depth * 0.5, depth * 0.5
    ch = min((outer_r - inner_r) * 0.25, depth * 0.35)
    out_b, in_b, out_t, in_t = [], [], [], []
    for k in range(segments):
        a = (k / segments) * 2.0 * math.pi
        ca, sa = math.cos(a), math.sin(a)
        out_b.append(bm.verts.new((outer_r * ca, outer_r * sa, z0)))
        if inner_wall:
            in_b.append(bm.verts.new((inner_r * ca, inner_r * sa, z0)))
        out_t.append(bm.verts.new(((outer_r - ch) * ca, (outer_r - ch) * sa, z1)))
        in_t.append(bm.verts.new(((inner_r + ch * 0.6) * ca, (inner_r + ch * 0.6) * sa, z1)))
    for k in range(segments):
        kn = (k + 1) % segments
        bm.faces.new((out_b[k], out_b[kn], out_t[kn], out_t[k])).smooth = True
        if inner_wall:
            bm.faces.new((in_b[kn], in_b[k], in_t[k], in_t[kn])).smooth = True
        bm.faces.new((out_t[k], out_t[kn], in_t[kn], in_t[k])).smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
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


def create_ribbed_torus(
    name: str,
    major_r: float,
    minor_r: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    u_segs: int = 44,
    v_segs: int = 10,
    rib_count: int = 11,
    rib_amp: float = 0.00055,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a smooth 44-seg ribbed chrome bumper kicker ring (`u_segs=44, v_segs=10`)."""
    bm = bmesh.new()
    rings = []
    for iu in range(u_segs):
        u = (iu / u_segs) * 2.0 * math.pi
        cu, su = math.cos(u), math.sin(u)
        rib = math.cos(u * rib_count) * rib_amp
        ring = []
        for iv in range(v_segs):
            v = (iv / v_segs) * 2.0 * math.pi
            cv, sv = math.cos(v), math.sin(v)
            local_minor = minor_r + (rib if cv > 0.0 else 0.0)
            rr = major_r + local_minor * cv
            ring.append(bm.verts.new((rr * cu, rr * su, local_minor * sv)))
        rings.append(ring)
    for iu in range(u_segs):
        iun = (iu + 1) % u_segs
        for iv in range(v_segs):
            ivn = (iv + 1) % v_segs
            bm.faces.new((rings[iu][iv], rings[iun][iv], rings[iun][ivn], rings[iu][ivn])).smooth = True
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.data.materials.append(mat)
    link_object(obj, parent)
    shade_smooth_auto(obj)
    return obj


def create_elliptical_disc(
    name: str,
    rx: float,
    ry: float,
    height: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    segments: int = 44,
    chamfer: float = 0.0012,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a glossy raised smooth-beveled elliptical medallion (high-seg oval Bat-Emblem plate)."""
    bm = bmesh.new()
    z0, z1 = -height * 0.5, height * 0.5
    ch = min(chamfer, height * 0.48, min(rx, ry) * 0.18)

    profile: list[tuple[float, float, float]] = [(rx, ry, z0)]
    for step_i in range(4):
        ang = (step_i / 3.0) * (math.pi * 0.5)
        inset = ch * (1.0 - math.cos(ang))
        pz = z1 - ch + ch * math.sin(ang)
        profile.append((rx * 0.985 - inset, ry * 0.985 - inset, pz))

    rings = []
    for prx, pry, pz in profile:
        rings.append(
            [
                bm.verts.new((prx * math.cos(2.0 * math.pi * k / segments), pry * math.sin(2.0 * math.pi * k / segments), pz))
                for k in range(segments)
            ]
        )
    for r_i in range(len(rings) - 1):
        r0, r1 = rings[r_i], rings[r_i + 1]
        for k in range(segments):
            kn = (k + 1) % segments
            bm.faces.new((r0[k], r0[kn], r1[kn], r1[k])).smooth = True
    f_top = bm.faces.new(rings[-1])
    f_top.smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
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


def create_3d_bat_crest(
    name: str,
    rx: float,
    ry: float,
    thickness: float,
    location: tuple[float, float, float],
    mat: bpy.types.Material,
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel_segments: int = 0,
    arc_steps: int = 8,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Extrude the curve-smoothed 1989 Bat-Wing silhouette into a crisp 3D emblem (open buried bottom)."""
    sil = BAT_SILHOUETTE_2D if arc_steps == 8 else build_smooth_bat_silhouette(arc_steps)
    bm = bmesh.new()
    z0, z1 = -thickness * 0.5, thickness * 0.5
    v_bot = [bm.verts.new((px * rx, py * ry, z0)) for px, py in sil]
    v_top = [bm.verts.new((px * rx, py * ry, z1)) for px, py in sil]
    n = len(v_bot)
    for i in range(n):
        jn = (i + 1) % n
        bm.faces.new((v_bot[i], v_bot[jn], v_top[jn], v_top[i])).smooth = True
    top_face = bm.faces.new(v_top)
    top_face.smooth = False
    bm.normal_update()
    if top_face.normal.z < 0:
        top_face.normal_flip()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    tri_res = bmesh.ops.triangulate(bm, faces=[top_face], quad_method="BEAUTY", ngon_method="EAR_CLIP")
    for f in tri_res.get("faces", ()):
        f.smooth = False
    apply_bm_smooth_by_angle(bm, angle=0.55, keep_flat_faces=True)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat)
    link_object(obj, parent)
    if bevel_segments > 0:
        add_bevel_modifier(obj, min(thickness * 0.22, 0.0006), bevel_segments)
        shade_smooth_auto(obj)
    return obj


def build_batman_flipper(
    name: str,
    fdef: dict,
    direction: int,
    mat_body: bpy.types.Material,
    mat_stripe: bpy.types.Material,
    mat_rubber: bpy.types.Material,
    mat_chrome: bpy.types.Material,
    parent: bpy.types.Object,
) -> None:
    """Chunky beveled 32-seg black & Bat-yellow Data East flipper aligned 1:1 with physics pivot."""
    pivot = create_empty(name, location=pf_to_blender(fdef["pivotX"], fdef["pivotY"], 0.0), parent=parent)
    length = fdef["length"]
    br = fdef["baseRadius"]
    tr = fdef["tipRadius"]
    h = 0.025

    def make_hull(scale_r: float) -> list[tuple[float, float]]:
        pts = []
        steps = 16  # 16 base + 16 tip = 32 radial cylinder segments!
        r_b = br * scale_r
        r_t = tr * scale_r
        for i in range(steps + 1):
            a = (math.pi * 0.5 + i / steps * math.pi) if direction == 1 else (-math.pi * 0.5 + i / steps * math.pi)
            pts.append((math.cos(a) * r_b, math.sin(a) * r_b))
        for i in range(steps + 1):
            a = (-math.pi * 0.5 + i / steps * math.pi) if direction == 1 else (math.pi * 0.5 + i / steps * math.pi)
            pts.append((direction * length + math.cos(a) * r_t, math.sin(a) * r_t))
        return pts

    # Bat-yellow chunky beveled rubber outer wrap matching exact physics hull
    create_beveled_prism_from_pf2d(
        f"{name}_Rubber",
        make_hull(1.0),
        0.002,
        h - 0.003,
        mat_rubber,
        bevel=0.0024,
        bevel_segments=3,
        parent=pivot,
    )
    # Stepped sculpted jet-black Data East flipper bat
    create_beveled_prism_from_pf2d(
        f"{name}_Body",
        make_hull(0.76),
        0.001,
        h + 0.0035,
        mat_body,
        bevel=0.0024,
        bevel_segments=3,
        parent=pivot,
    )
    # Recessed bright Bat-yellow racing stripe + 32-seg pivot cap merged cleanly into 1 mesh
    yellow_parts = [
        create_box(
            f"{name}_YellowStripe",
            (length * 0.78, 0.0062, 0.0028),
            (direction * length * 0.45, 0.0, h + 0.0046),
            mat_stripe,
            bevel=0.0009,
            bevel_segments=2,
            parent=pivot,
        ),
        create_chamfered_disc(
            f"{name}_PivotCap",
            br * 0.44,
            br * 0.40,
            0.0036,
            (0.0, 0.0, h + 0.0065),
            mat_stripe,
            segments=32,
            chamfer=0.0009,
            parent=pivot,
        ),
    ]
    merge_sibling_meshes(yellow_parts, f"{name}_YellowTrim", mat_stripe, pivot)

    # Stepped 32-seg chrome pivot hub collar
    create_chamfered_disc(
        f"{name}_PivotCollar",
        br * 0.62,
        br * 0.56,
        h + 0.0055,
        (0.0, 0.0, (h + 0.0055) * 0.5),
        mat_chrome,
        segments=32,
        chamfer=0.0012,
        parent=pivot,
    )


def build_sculpted_batcave_hood(
    bc: dict,
    mat_bat_black: bpy.types.Material,
    mat_bat_gloss: bpy.types.Material,
    mat_bat_yellow: bpy.types.Material,
    mat_gunmetal: bpy.types.Material,
    mat_chrome: bpy.types.Material,
    mat_wire_gold: bpy.types.Material,
    mat_rail: bpy.types.Material,
    root: bpy.types.Object,
    stanchion_collector: list[bpy.types.Object],
) -> None:
    """Build the iconic 1991 Sculpted Black Batmobile / Batcave Center Ramp Hood."""
    hood_x = -0.064

    # Protective dark-steel outer deflector skirt matching physics hoodOuterDeflector 1:1
    raw_flank_pts = [(p["x"], p["y"]) for p in bc["hoodOuterDeflector"]]
    flank_pts = (
        catmull_subdivide_pf2d(raw_flank_pts, samples_per_seg=4)
        if len(raw_flank_pts) >= 4
        else fillet_polyline_pf2d(raw_flank_pts, fillet_r=0.014, arc_steps=6)
    )
    hood_black_parts: list[bpy.types.Object] = [
        create_rail_strip_pf2d("Batcave_OuterFlank", flank_pts, 0.005, 0.036, mat_bat_black, cap_segs=8, parent=root),
    ]

    # 1. Contoured Sculpted Batmobile Canopy Arch (`Batcave_HoodMain`) lofted smoothly along ramp
    raw_stations = [
        # (py, half_w, z_side_bot, z_shoulder, z_apex)
        (-0.068, 0.041, 0.022, 0.062, 0.078),
        (-0.095, 0.042, 0.024, 0.068, 0.086),
        (-0.145, 0.041, 0.032, 0.074, 0.092),
        (-0.195, 0.039, 0.040, 0.078, 0.094),
        (-0.242, 0.036, 0.046, 0.076, 0.088),
        (-0.268, 0.031, 0.048, 0.070, 0.078),
    ]
    stations: list[tuple[float, float, float, float, float]] = []
    n_st = len(raw_stations)
    for i in range(n_st - 1):
        s0 = raw_stations[max(0, i - 1)]
        s1 = raw_stations[i]
        s2 = raw_stations[i + 1]
        s3 = raw_stations[min(n_st - 1, i + 2)]
        for sub_i in range(2):
            t = sub_i / 2.0
            stations.append(tuple(catmull_rom(s0[c], s1[c], s2[c], s3[c], t) for c in range(5)))  # type: ignore[arg-type]
    stations.append(raw_stations[-1])

    bm = bmesh.new()
    rings = []
    shell_t = 0.010
    arch_dome_steps = 10
    inner_dome_steps = 6
    for py, hw, zb, zs, za in stations:
        by = -py
        prof: list[tuple[float, float]] = [(-hw, zb)]
        for k in range(arch_dome_steps + 1):
            ang = math.pi - (k / arch_dome_steps) * math.pi
            lx = hw * 0.96 * math.cos(ang)
            lz = zs + (za - zs) * (math.sin(ang) ** 0.85)
            prof.append((lx, lz))
        prof.append((hw, zb))
        prof.append((hw - shell_t, zb))
        hw_in = max(0.012, hw - shell_t)
        zs_in = zs - shell_t * 0.5
        za_in = za - shell_t * 1.15
        for k in range(inner_dome_steps + 1):
            ang = (k / inner_dome_steps) * math.pi
            lx = hw_in * 0.94 * math.cos(ang)
            lz = zs_in + (za_in - zs_in) * (math.sin(ang) ** 0.9)
            prof.append((lx, lz))
        prof.append((-hw + shell_t, zb))
        rings.append([bm.verts.new((hood_x + lx, by, lz)) for lx, lz in prof])
    n_p = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(n_p):
            jn = (j + 1) % n_p
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j])).smooth = True
    bm.faces.new(list(reversed(rings[0]))).smooth = False
    bm.faces.new(rings[-1]).smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    hood_mesh = bpy.data.meshes.new("Batcave_HoodMain")
    bm.to_mesh(hood_mesh)
    bm.free()
    hood_obj = bpy.data.objects.new("Batcave_HoodMain", hood_mesh)
    hood_obj.data.materials.append(mat_bat_gloss)
    link_object(hood_obj, root)
    add_bevel_modifier(hood_obj, 0.0022, 2, 32.0)
    shade_smooth_auto(hood_obj)

    hood_gloss_parts: list[bpy.types.Object] = [hood_obj]
    hood_gunmetal_parts: list[bpy.types.Object] = []

    # 2. Twin Flared Sculpted Batmobile Side Fenders + Swept Rear Bat-Wing Fins!
    for side_idx, side_s in enumerate((-1.0, 1.0)):
        fx = hood_x + side_s * 0.039
        # Sculpted pontoon side fender hugging the ramp flank cleanly
        hood_black_parts.append(
            create_box(
                f"Batcave_HoodFin_{side_idx}",
                (0.015, 0.194, 0.044),
                pf_to_blender(fx, -0.168, 0.023),
                mat_bat_black,
                bevel=0.0045,
                bevel_segments=3,
                parent=root,
            )
        )
        # Flared front Batmobile wheel-arch eyebrow bolster
        hood_gloss_parts.append(
            create_box(
                f"Batcave_FrontFender_{side_idx}",
                (0.017, 0.068, 0.028),
                pf_to_blender(fx + side_s * 0.003, -0.105, 0.046),
                mat_bat_gloss,
                rotation=(0.14, side_s * 0.14, 0.0),
                bevel=0.0045,
                bevel_segments=3,
                parent=root,
            )
        )
        # Sleek gunmetal side air-intake vent scoop
        hood_gunmetal_parts.append(
            create_box(
                f"Batcave_SideIntake_{side_idx}",
                (0.006, 0.036, 0.012),
                pf_to_blender(fx + side_s * 0.008, -0.142, 0.038),
                mat_gunmetal,
                bevel=0.0015,
                bevel_segments=2,
                parent=root,
            )
        )

        # Iconic Curve-Smoothed Scalloped 1989 Batmobile Rear Bat-Wing Tailfin!
        bm_fin = bmesh.new()
        fin_2d: list[tuple[float, float]] = []

        def add_fin_qbez(
            p0: tuple[float, float],
            ctrl: tuple[float, float],
            p2: tuple[float, float],
            steps: int = 6,
        ) -> None:
            for s_f in range(steps):
                tf = s_f / steps
                mtf = 1.0 - tf
                by_f = mtf * mtf * p0[0] + 2.0 * mtf * tf * ctrl[0] + tf * tf * p2[0]
                bz_f = mtf * mtf * p0[1] + 2.0 * mtf * tf * ctrl[1] + tf * tf * p2[1]
                fin_2d.append((by_f, bz_f))

        add_fin_qbez((0.140, 0.048), (0.192, 0.080), (0.258, 0.100), 8)
        add_fin_qbez((0.258, 0.100), (0.248, 0.084), (0.265, 0.072), 5)
        add_fin_qbez((0.265, 0.072), (0.252, 0.058), (0.254, 0.048), 5)

        fin_x0 = fx + side_s * 0.002
        fin_v0 = [bm_fin.verts.new((fin_x0, by_f, bz_f)) for by_f, bz_f in fin_2d]
        f_face = bm_fin.faces.new(fin_v0)
        bm_fin.normal_update()
        if (side_s > 0 and f_face.normal.x < 0) or (side_s < 0 and f_face.normal.x > 0):
            f_face.normal_flip()
        ext = bmesh.ops.extrude_face_region(bm_fin, geom=[f_face])
        ext_v = [e for e in ext["geom"] if isinstance(e, bmesh.types.BMVert)]
        bmesh.ops.translate(bm_fin, verts=ext_v, vec=(side_s * 0.0065, 0.0, 0.0))
        bmesh.ops.recalc_face_normals(bm_fin, faces=bm_fin.faces)
        fin_mesh = bpy.data.meshes.new(f"Batcave_WingFin_{side_idx}")
        bm_fin.to_mesh(fin_mesh)
        bm_fin.free()
        fin_obj = bpy.data.objects.new(f"Batcave_WingFin_{side_idx}", fin_mesh)
        fin_obj.data.materials.append(mat_bat_gloss)
        link_object(fin_obj, root)
        add_bevel_modifier(fin_obj, 0.0013, 2, 32.0)
        shade_smooth_auto(fin_obj)
        hood_gloss_parts.append(fin_obj)

    # Merge glossy Batmobile canopy + flared fenders + swept rear wing fins (preserves 'Batcave_Hood' shadow cast!)
    merge_sibling_meshes(hood_gloss_parts, "Batcave_HoodMain", mat_bat_gloss, root)

    # 3. Sleek Continuous 32-Seg Smooth Gunmetal Turbine Intake Arch Mouth framing the ramp entry (`y = -0.068`)
    bm_arch = bmesh.new()
    arch_segs = 32
    r_in, r_out = 0.031, 0.042
    d_arch = 0.013
    arch_rings = []
    for k in range(arch_segs + 1):
        a = (k / arch_segs) * math.pi
        ca, sa = math.cos(a), math.sin(a)
        arch_rings.append(
            [
                bm_arch.verts.new((hood_x + r_in * ca, 0.068 - d_arch * 0.5, 0.038 + r_in * sa * 0.92)),
                bm_arch.verts.new((hood_x + r_out * ca, 0.068 - d_arch * 0.5, 0.038 + r_out * sa * 0.92)),
                bm_arch.verts.new((hood_x + r_out * ca, 0.068 + d_arch * 0.5, 0.038 + r_out * sa * 0.92)),
                bm_arch.verts.new((hood_x + r_in * ca, 0.068 + d_arch * 0.5, 0.038 + r_in * sa * 0.92)),
            ]
        )
    for k in range(arch_segs):
        r0, r1 = arch_rings[k], arch_rings[k + 1]
        for ie in range(4):
            jn = (ie + 1) % 4
            bm_arch.faces.new((r0[ie], r0[jn], r1[jn], r1[ie])).smooth = True
    bm_arch.faces.new(list(reversed(arch_rings[0]))).smooth = False
    bm_arch.faces.new(arch_rings[-1]).smooth = False
    bmesh.ops.recalc_face_normals(bm_arch, faces=bm_arch.faces)
    arch_mesh = bpy.data.meshes.new("Batcave_TurbineRim")
    bm_arch.to_mesh(arch_mesh)
    bm_arch.free()
    arch_obj = bpy.data.objects.new("Batcave_TurbineRim", arch_mesh)
    arch_obj.data.materials.append(mat_gunmetal)
    link_object(arch_obj, root)
    add_bevel_modifier(arch_obj, 0.0012, 2, 32.0)
    shade_smooth_auto(arch_obj)
    hood_gunmetal_parts.append(arch_obj)

    # Central 28-seg jet nose cone fairing + 4 corner plaque rivets merged into single chrome hardware mesh
    batcave_chrome_parts: list[bpy.types.Object] = [
        create_chamfered_disc(
            "Batcave_TurbineNose",
            0.011,
            0.005,
            0.020,
            pf_to_blender(hood_x, -0.072, 0.076),
            mat_chrome,
            segments=28,
            chamfer=0.0014,
            rotation=(math.pi * 0.5 - 0.14, 0.0, 0.0),
            parent=root,
        )
    ]

    # 4. Smooth 48-Seg Raised Yellow Oval Bat-Emblem (`Batcave_Emblem`) + Crisp Curve-Smoothed 3D Bat Silhouette!
    emblem_rot = (0.04, 0.0, 0.0)
    hood_black_parts.append(
        create_elliptical_disc(
            "Batcave_EmblemBezel",
            rx=0.0315,
            ry=0.0215,
            height=0.0048,
            location=pf_to_blender(hood_x, -0.162, 0.0950),
            mat=mat_bat_black,
            rotation=emblem_rot,
            segments=48,
            chamfer=0.0014,
            parent=root,
        )
    )
    # Keep `Batcave_Emblem` as its own exact named node (verified by assets.test.ts)
    create_elliptical_disc(
        "Batcave_Emblem",
        rx=0.0285,
        ry=0.0185,
        height=0.0050,
        location=pf_to_blender(hood_x, -0.162, 0.0975),
        mat=mat_bat_yellow,
        rotation=emblem_rot,
        segments=48,
        chamfer=0.0014,
        parent=root,
    )
    hood_black_parts.append(
        create_3d_bat_crest(
            "Batcave_EmblemBat",
            rx=0.0245,
            ry=0.0155,
            thickness=0.0028,
            location=pf_to_blender(hood_x, -0.162, 0.1008),
            mat=mat_bat_black,
            rotation=emblem_rot,
            bevel_segments=0,
            arc_steps=8,
            parent=root,
        )
    )
    # Preserves 'Batcave_Hood' substring for shadow casting on the black hood trim/fenders
    merge_sibling_meshes(hood_black_parts, "Batcave_HoodFins", mat_bat_black, root)

    # 5. Crisp Stepped Gold `MILLION PLUS` Top Plaque (`Batcave_MillionPlusCrest`)
    hood_gunmetal_parts.append(
        create_box(
            "Batcave_MillionPlusHousing",
            (0.056, 0.028, 0.006),
            pf_to_blender(hood_x, -0.236, 0.088),
            mat_gunmetal,
            rotation=(-0.10, 0.0, 0.0),
            bevel=0.0018,
            bevel_segments=2,
            parent=root,
        )
    )
    create_box(
        "Batcave_MillionPlusCrest",
        (0.048, 0.020, 0.0042),
        pf_to_blender(hood_x, -0.236, 0.0915),
        mat_bat_yellow,
        rotation=(-0.10, 0.0, 0.0),
        bevel=0.0012,
        bevel_segments=2,
        parent=root,
    )
    for r_idx, (rx_off, ry_off) in enumerate(((-0.021, -0.007), (0.021, -0.007), (-0.021, 0.007), (0.021, 0.007))):
        batcave_chrome_parts.append(
            create_chamfered_disc(
                f"Batcave_PlaqueRivet_{r_idx}",
                0.0018,
                0.0016,
                0.003,
                pf_to_blender(hood_x + rx_off, -0.236 + ry_off, 0.0935),
                mat_chrome,
                segments=14,
                chamfer=0.0005,
                parent=root,
            )
        )
    merge_sibling_meshes(batcave_chrome_parts, "Batcave_ChromeHardware", mat_chrome, root)

    # 6. Recessed Inner Ramp Bed + Glowing Electric-Blue Inner Cave Chamber (`Batcave_InnerLED`)
    climb_pts = sample_spline(bc["climbControlPoints"], 8)
    bm_bed = bmesh.new()
    bw_inner = bc["trackHalfWidth"] * 0.94
    bed_rings = []
    for px, py, ph in climb_pts:
        bed_rings.append(
            [
                bm_bed.verts.new(pf_to_blender(px - bw_inner, py, ph)),
                bm_bed.verts.new(pf_to_blender(px + bw_inner, py, ph)),
                bm_bed.verts.new(pf_to_blender(px + bw_inner, py, max(0.0, ph - 0.004))),
                bm_bed.verts.new(pf_to_blender(px - bw_inner, py, max(0.0, ph - 0.004))),
            ]
        )
    for i in range(len(bed_rings) - 1):
        r0, r1 = bed_rings[i], bed_rings[i + 1]
        for j in range(4):
            jn = (j + 1) % 4
            bm_bed.faces.new((r0[j], r0[jn], r1[jn], r1[j])).smooth = j != 0
    bm_bed.faces.new(list(reversed(bed_rings[0]))).smooth = False
    bm_bed.faces.new(bed_rings[-1]).smooth = False
    bmesh.ops.recalc_face_normals(bm_bed, faces=bm_bed.faces)
    apply_bm_smooth_by_angle(bm_bed, angle=0.82, keep_flat_faces=True)
    bed_mesh = bpy.data.meshes.new("Batcave_InnerRampBed")
    bm_bed.to_mesh(bed_mesh)
    bm_bed.free()
    bed_obj = bpy.data.objects.new("Batcave_InnerRampBed", bed_mesh)
    bed_obj.data.materials.append(mat_gunmetal)
    link_object(bed_obj, root)
    hood_gunmetal_parts.append(bed_obj)

    merge_sibling_meshes(hood_gunmetal_parts, "Batcave_GunmetalTrim", mat_gunmetal, root)

    mat_cave_led = make_pbr_material(
        "Batcave_InnerLED_Mat",
        (0.20, 0.68, 1.0, 1.0),
        roughness=0.18,
        emissive_color=(0.12, 0.62, 1.0, 1.0),
        emissive_strength=1.45,
    )
    create_box(
        "Batcave_InnerLED",
        (0.044, 0.046, 0.0045),
        pf_to_blender(hood_x, -0.098, 0.017),
        mat_cave_led,
        rotation=(0.34, 0.0, 0.0),
        bevel=0.0012,
        bevel_segments=2,
        parent=root,
    )

    # 7. Crisp Mechanical Batcave_Diverter Gate at Ramp Crest (`28`-seg hub!)
    diverter_pivot = create_empty("Batcave_Diverter", location=pf_to_blender(hood_x, -0.282, 0.072), parent=root)
    create_cylinder_opt("Batcave_DiverterHub", 0.007, 0.0065, 0.026, (0.0, 0.0, 0.0), mat_wire_gold, segments=28, bevel=0.001, bevel_segments=2, parent=diverter_pivot)
    create_box("Batcave_DiverterBlade", (0.0055, 0.052, 0.021), (0.0, -0.022, 0.0), mat_chrome, bevel=0.0015, bevel_segments=2, parent=diverter_pivot)
    create_box("Batcave_DiverterTopRib", (0.009, 0.048, 0.004), (0.0, -0.022, 0.011), mat_gunmetal, bevel=0.001, bevel_segments=2, parent=diverter_pivot)

    # 8. Gleaming Twin Return Wireform Chutes (`12` spline samples/span + `bevel_resolution=4` 12-sided round tubes!)
    left_ret = sample_spline(bc["leftReturnControlPoints"], 12)
    right_ret = sample_spline(bc["rightReturnControlPoints"], 12)
    left_wire_parts = [
        create_wireform_tube("Batcave_ReturnLeft_A", [(x - 0.0115, y, h + 0.0045) for x, y, h in left_ret], 0.0027, mat_wire_gold, root, bevel_resolution=4),
        create_wireform_tube("Batcave_ReturnLeft_B", [(x + 0.0115, y, h + 0.0045) for x, y, h in left_ret], 0.0027, mat_wire_gold, root, bevel_resolution=4),
        create_wireform_rungs_and_stanchions("Batcave_ReturnLeft", left_ret, 0.0115, mat_wire_gold, mat_chrome, root, stanchion_collector),
    ]
    merge_sibling_meshes(left_wire_parts, "Batcave_ReturnLeft", mat_wire_gold, root)

    right_wire_parts = [
        create_wireform_tube("Batcave_ReturnRight_A", [(x - 0.0115, y, h + 0.0045) for x, y, h in right_ret], 0.0027, mat_rail, root, bevel_resolution=4),
        create_wireform_tube("Batcave_ReturnRight_B", [(x + 0.0115, y, h + 0.0045) for x, y, h in right_ret], 0.0027, mat_rail, root, bevel_resolution=4),
        create_wireform_rungs_and_stanchions("Batcave_ReturnRight", right_ret, 0.0115, mat_rail, mat_chrome, root, stanchion_collector),
    ]
    merge_sibling_meshes(right_wire_parts, "Batcave_ReturnRight", mat_rail, root)


def build_joker_skee_ball_ramp(
    jk: dict,
    mat_joker_purple: bpy.types.Material,
    mat_joker_green: bpy.types.Material,
    mat_bat_black: bpy.types.Material,
    mat_chrome: bpy.types.Material,
    mat_art_deck: bpy.types.Material,
    root: bpy.types.Object,
) -> None:
    """Build chunky beveled purple & acid-green Joker Jump Skee-Ball Ramp aligned 1:1 with joker_ramp.png."""
    # Exact ramp span aligned 1:1 with joker_ramp.png eyes (v=0.171) & mouth (v=0.396)!
    jk_len = 0.350
    jk_w = jk["trackHalfWidth"] * 2.0 + 0.014  # 0.078m
    jk_angle = math.atan2(0.068, jk_len)       # 0.1919 rad
    jk_cx = -0.196
    jk_mid_y = -0.261
    jk_face_mid_z = 0.0365

    raw_wall_pts = [(p["x"], p["y"]) for p in jk["playfieldRightWall"]]
    wall_pts = (
        catmull_subdivide_pf2d(raw_wall_pts, samples_per_seg=5)
        if len(raw_wall_pts) >= 4
        else fillet_polyline_pf2d(raw_wall_pts, fillet_r=0.014, arc_steps=6)
    )
    purple_parts: list[bpy.types.Object] = [
        create_rail_strip_pf2d("Joker_PlayfieldWall", wall_pts, 0.005, 0.036, mat_joker_purple, cap_segs=8, parent=root),
        create_box(
            "Joker_RampBody",
            (jk_w, jk_len, 0.011),
            pf_to_blender(jk_cx, jk_mid_y, 0.0298),
            mat_joker_purple,
            rotation=(jk_angle, 0.0, 0.0),
            bevel=0.003,
            bevel_segments=3,
            parent=root,
        ),
    ]

    # UV-mapped crisp comic Joker Face quad (`joker_ramp.png`)
    create_uv_quad_oriented(
        "Joker_RampFace",
        jk_w - 0.006,
        jk_len - 0.006,
        pf_to_blender(jk_cx, jk_mid_y, jk_face_mid_z),
        (jk_angle, 0.0, 0.0),
        mat_art_deck,
        parent=root,
    )

    # Gleaming brushed-chrome entrance apron flap + rear support posts merged cleanly
    chrome_parts: list[bpy.types.Object] = [
        create_box(
            "Joker_EntryFlap",
            (jk_w - 0.008, 0.018, 0.0024),
            pf_to_blender(jk_cx, -0.088, 0.0022),
            mat_chrome,
            rotation=(0.14, 0.0, 0.0),
            bevel=0.0008,
            bevel_segments=2,
            parent=root,
        )
    ]
    green_parts: list[bpy.types.Object] = []

    # Sculpted purple + acid-green top-capped side rails framing Joker's face
    for s_idx, side_s in enumerate((-1.0, 1.0)):
        sx = jk_cx + side_s * (jk["trackHalfWidth"] + 0.0045)
        purple_parts.append(
            create_box(
                f"Joker_SideRail_{s_idx}",
                (0.0085, jk_len + 0.004, 0.023),
                pf_to_blender(sx, jk_mid_y, 0.0445),
                mat_joker_purple,
                rotation=(jk_angle, 0.0, 0.0),
                bevel=0.0022,
                bevel_segments=3,
                parent=root,
            )
        )
        green_parts.append(
            create_box(
                f"Joker_RailCap_{s_idx}",
                (0.0062, jk_len - 0.008, 0.0045),
                pf_to_blender(sx, jk_mid_y, 0.0568),
                mat_joker_green,
                rotation=(jk_angle, 0.0, 0.0),
                bevel=0.0014,
                bevel_segments=3,
                parent=root,
            )
        )
        for p_idx, py_post in enumerate((-0.24, -0.39)):
            y_loc = (-py_post - (-jk_mid_y)) / math.cos(jk_angle)
            z_under = max(0.012, 0.025 + y_loc * math.sin(jk_angle))
            chrome_parts.append(
                create_cylinder_opt(
                    f"Joker_SupportPost_{s_idx}_{p_idx}",
                    0.0036,
                    0.0032,
                    z_under,
                    pf_to_blender(sx, py_post, z_under * 0.5),
                    mat_chrome,
                    segments=18,
                    parent=root,
                )
            )
    merge_sibling_meshes(chrome_parts, "Joker_ChromeHardware", mat_chrome, root)

    # Contoured Continuous 32-Seg Smooth Purple Top Hair-Cowl Arch crowning Joker's ramp (`y = -0.432`)
    bm_cowl = bmesh.new()
    cowl_segs = 32
    c_rx = jk_w * 0.565
    c_ry = 0.029
    c_z_base = 0.050
    c_h = 0.044
    r_in_scale = 0.78
    cowl_rings = []
    for k in range(cowl_segs + 1):
        a = (k / cowl_segs) * math.pi
        ca, sa = math.cos(a), math.sin(a)
        hk = c_h + 0.008 * sa
        cowl_rings.append(
            [
                bm_cowl.verts.new((jk_cx + c_rx * r_in_scale * ca, 0.422 + c_ry * r_in_scale * sa, c_z_base)),
                bm_cowl.verts.new((jk_cx + c_rx * ca, 0.422 + c_ry * sa, c_z_base)),
                bm_cowl.verts.new((jk_cx + c_rx * ca, 0.422 + c_ry * sa, c_z_base + hk)),
                bm_cowl.verts.new((jk_cx + c_rx * r_in_scale * ca, 0.422 + c_ry * r_in_scale * sa, c_z_base + hk)),
            ]
        )
    for k in range(cowl_segs):
        r0, r1 = cowl_rings[k], cowl_rings[k + 1]
        for ie in range(4):
            jn = (ie + 1) % 4
            bm_cowl.faces.new((r0[ie], r0[jn], r1[jn], r1[ie])).smooth = True
    bm_cowl.faces.new(list(reversed(cowl_rings[0]))).smooth = False
    bm_cowl.faces.new(cowl_rings[-1]).smooth = False
    bmesh.ops.recalc_face_normals(bm_cowl, faces=bm_cowl.faces)
    cowl_mesh = bpy.data.meshes.new("Joker_TopCowl")
    bm_cowl.to_mesh(cowl_mesh)
    bm_cowl.free()
    cowl_obj = bpy.data.objects.new("Joker_TopCowl", cowl_mesh)
    cowl_obj.data.materials.append(mat_joker_purple)
    link_object(cowl_obj, root)
    add_bevel_modifier(cowl_obj, 0.0016, 2, 32.0)
    shade_smooth_auto(cowl_obj)
    purple_parts.append(cowl_obj)

    # Preserves `Joker_RampBody` exact name for shadow casting in BatmanAssetLoader
    merge_sibling_meshes(purple_parts, "Joker_RampBody", mat_joker_purple, root)

    # Acid-green comic hair-tuft crown spikes atop the Joker cowl!
    for sp_idx, sp_ang in enumerate((-0.75, -0.35, 0.0, 0.35, 0.75)):
        sx_t = jk_cx + math.sin(sp_ang) * (jk_w * 0.36)
        sy_t = -0.436 - math.cos(sp_ang) * 0.010
        green_parts.append(
            create_chamfered_disc(
                f"Joker_HairSpike_{sp_idx}",
                0.0065,
                0.0018,
                0.015,
                pf_to_blender(sx_t, sy_t, 0.102 - abs(sp_ang) * 0.006),
                mat_joker_green,
                segments=18,
                chamfer=0.0006,
                rotation=(-0.22, sp_ang * 0.55, 0.0),
                parent=root,
            )
        )
    merge_sibling_meshes(green_parts, "Joker_GreenTrim", mat_joker_green, root)

    # 3 Recessed Dark-Rimmed 32-Seg 3D Skee-Ball Target Sockets (Left Eye, Right Eye, Mouth)!
    holes = jk["holes"]
    socket_black_parts: list[bpy.types.Object] = []
    for key, col_rgba in (
        ("leftEye", (1.0, 0.86, 0.12, 1.0)),
        ("rightEye", (1.0, 0.86, 0.12, 1.0)),
        ("mouth", (1.0, 0.20, 0.18, 1.0)),
    ):
        h_def = holes[key]
        r = h_def["radius"]
        y_loc = (-h_def["y"] - (-jk_mid_y)) / math.cos(jk_angle)
        hz = jk_face_mid_z + y_loc * math.sin(jk_angle)
        loc_base = pf_to_blender(h_def["x"], h_def["y"], hz + 0.0018)
        rot_tilt = (jk_angle, 0.0, 0.0)

        socket_black_parts.append(
            create_hollow_ring_frame(
                f"JokerSocketRim_{key}",
                outer_r=r * 1.02,
                inner_r=r * 0.74,
                depth=0.0068,
                location=pf_to_blender(h_def["x"], h_def["y"], hz + 0.0032),
                mat=mat_bat_black,
                segments=32,
                rotation=rot_tilt,
                parent=root,
            )
        )
        # Flat dark inner socket bowl shadow disc (28-gon)
        bm_bowl = bmesh.new()
        bowl_v = [
            bm_bowl.verts.new((r * 0.75 * math.cos(2 * math.pi * k / 28), r * 0.75 * math.sin(2 * math.pi * k / 28), 0.0))
            for k in range(28)
        ]
        bm_bowl.faces.new(bowl_v).smooth = False
        bmesh.ops.recalc_face_normals(bm_bowl, faces=bm_bowl.faces)
        bowl_mesh = bpy.data.meshes.new(f"JokerSocketBowl_{key}")
        bm_bowl.to_mesh(bowl_mesh)
        bm_bowl.free()
        bowl_obj = bpy.data.objects.new(f"JokerSocketBowl_{key}", bowl_mesh)
        bowl_obj.location = pf_to_blender(h_def["x"], h_def["y"], hz + 0.0014)
        bowl_obj.rotation_euler = rot_tilt
        bowl_obj.data.materials.append(mat_bat_black)
        link_object(bowl_obj, root)
        socket_black_parts.append(bowl_obj)

        # Glowing recessed target socket ring (`JokerLED_<key>` — animated dynamically in ArcadeScene!)
        h_mat = make_pbr_material(
            f"JokerLED_Mat_{key}",
            col_rgba,
            roughness=0.18,
            emissive_color=col_rgba,
            emissive_strength=0.9,
        )
        create_hollow_ring_frame(
            f"JokerLED_{key}",
            outer_r=r * 0.77,
            inner_r=r * 0.48,
            depth=0.0042,
            location=loc_base,
            mat=h_mat,
            segments=32,
            rotation=rot_tilt,
            parent=root,
        )
    merge_sibling_meshes(socket_black_parts, "Joker_Sockets", mat_bat_black, root)


def build_flugelheim_museum(
    museum: dict,
    mat_museum_stone: bpy.types.Material,
    mat_museum_trim: bpy.types.Material,
    mat_bat_black: bpy.types.Material,
    mat_chrome: bpy.types.Material,
    mat_art_deck: bpy.types.Material,
    root: bpy.types.Object,
) -> None:
    """Build multi-tiered gothic pale blue-grey art-deco Flugelheim Museum + sinking Drop Wall + B-A-T-M-A-N bezels."""
    # Perimeter vault walls with smooth filleted corners & sculpted stone coping ledges matching physics 1:1
    for w_idx, wall in enumerate(museum["outerWalls"]):
        raw_pts = [(p["x"], p["y"]) for p in wall]
        pts = fillet_polyline_pf2d(raw_pts, fillet_r=0.010, arc_steps=6)
        create_rail_strip_pf2d(f"Museum_Wall_{w_idx}", pts, 0.0052, 0.044, mat_museum_stone, cap_segs=8, parent=root)
        create_rail_strip_pf2d(f"Museum_WallCoping_{w_idx}", pts, 0.0064, 0.006, mat_museum_trim, z_bottom=0.043, cap_segs=8, parent=root)

    # Multi-tiered Gothic Art-Deco Museum Canopy Structure (`Museum_RoofBlock` + pilasters + parapet cornice)
    roof_loc = pf_to_blender(0.172, -0.326, 0.056)
    roof_rot = (0.32, 0.0, -0.22)
    museum_canopy = create_empty("Museum_CanopyRoot", location=roof_loc, rotation=roof_rot, parent=root)

    stone_parts = [
        create_box(
            "Museum_RoofBlock",
            (0.106, 0.088, 0.024),
            (0.0, 0.0, 0.0),
            mat_museum_stone,
            bevel=0.0038,
            bevel_segments=3,
            parent=museum_canopy,
        ),
        create_box(
            "Museum_PedimentCrown",
            (0.058, 0.014, 0.034),
            (0.0, 0.042, 0.011),
            mat_museum_stone,
            bevel=0.0025,
            bevel_segments=3,
            parent=museum_canopy,
        ),
    ]
    trim_parts = [
        create_box(
            "Museum_ParapetTier",
            (0.112, 0.016, 0.030),
            (0.0, 0.040, 0.006),
            mat_museum_trim,
            bevel=0.0028,
            bevel_segments=3,
            parent=museum_canopy,
        ),
        create_box(
            "Museum_LowerCornice",
            (0.112, 0.010, 0.026),
            (0.0, -0.043, 0.003),
            mat_museum_trim,
            bevel=0.0022,
            bevel_segments=3,
            parent=museum_canopy,
        ),
    ]
    for p_idx, sx in enumerate((-0.052, 0.052)):
        trim_parts.append(
            create_box(
                f"Museum_PilasterOuter_{p_idx}",
                (0.012, 0.092, 0.030),
                (sx, 0.0, 0.004),
                mat_museum_trim,
                bevel=0.0022,
                bevel_segments=3,
                parent=museum_canopy,
            )
        )
        stone_parts.append(
            create_box(
                f"Museum_PilasterFlute_{p_idx}",
                (0.006, 0.086, 0.034),
                (sx * 0.96, 0.0, 0.006),
                mat_museum_stone,
                bevel=0.0014,
                bevel_segments=3,
                parent=museum_canopy,
            )
        )
        trim_parts.append(
            create_chamfered_disc(
                f"Museum_Finial_{p_idx}",
                0.0055,
                0.0022,
                0.012,
                (sx, 0.041, 0.024),
                mat_museum_trim,
                segments=20,
                chamfer=0.0006,
                parent=museum_canopy,
            )
        )
    # Preserves `includes('Museum_Roof')` so major shadow casting stays identical in BatmanAssetLoader
    merge_sibling_meshes(stone_parts, "Museum_RoofBlock", mat_museum_stone, museum_canopy)
    merge_sibling_meshes(trim_parts, "Museum_RoofTrim", mat_museum_trim, museum_canopy)

    # Angled UV-Mapped `Museum_Facade` plaque (`flugelheim_facade.png`) flush inside cornice & pilasters!
    create_uv_quad_oriented(
        "Museum_Facade",
        0.092,
        0.076,
        (0.0, 0.0, 0.0128),
        (0.0, 0.0, 0.0),
        mat_art_deck,
        parent=museum_canopy,
    )

    # Physical Sinking Sculpted Museum Drop Wall matching `flugelheimMuseum.dropWall` 1:1!
    dw = museum["dropWall"]
    mat_dropwall = make_pbr_material(
        "Museum_DropWall_Mat",
        (0.96, 0.80, 0.16, 1.0),
        roughness=0.26,
        metallic=0.18,
        emissive_color=(1.0, 0.68, 0.08, 1.0),
        emissive_strength=0.45,
    )
    create_box(
        "Museum_DropSlot",
        (dw["width"] + 0.008, dw["thickness"] + 0.008, 0.004),
        pf_to_blender(dw["x"], dw["y"], 0.0016),
        mat_bat_black,
        rotation=(0.0, 0.0, -dw["angle"]),
        bevel=0.001,
        bevel_segments=2,
        parent=root,
    )
    bm_dw = bmesh.new()
    w_dw, t_dw, h_dw = dw["width"], dw["thickness"], 0.032
    ret_main = bmesh.ops.create_cube(bm_dw, size=1.0)
    bmesh.ops.scale(bm_dw, vec=Vector((w_dw, t_dw, h_dw)), verts=ret_main["verts"])
    ret_top = bmesh.ops.create_cube(bm_dw, size=1.0)
    bmesh.ops.scale(bm_dw, vec=Vector((w_dw + 0.003, t_dw + 0.0025, 0.0055)), verts=ret_top["verts"])
    bmesh.ops.translate(bm_dw, verts=ret_top["verts"], vec=(0.0, 0.0, h_dw * 0.5 - 0.002))
    for rx_p in (-w_dw * 0.34, 0.0, w_dw * 0.34):
        ret_r = bmesh.ops.create_cube(bm_dw, size=1.0)
        bmesh.ops.scale(bm_dw, vec=Vector((0.007, t_dw + 0.0024, h_dw * 0.88)), verts=ret_r["verts"])
        bmesh.ops.translate(bm_dw, verts=ret_r["verts"], vec=(rx_p, 0.0, -0.001))
    bmesh.ops.recalc_face_normals(bm_dw, faces=bm_dw.faces)

    dw_mesh = bpy.data.meshes.new("Museum_DropWall")
    bm_dw.to_mesh(dw_mesh)
    bm_dw.free()
    dw_obj = bpy.data.objects.new("Museum_DropWall", dw_mesh)
    dw_obj.location = pf_to_blender(dw["x"], dw["y"], 0.016)
    dw_obj.rotation_euler = (0.0, 0.0, -dw["angle"])
    dw_obj.data.materials.append(mat_dropwall)
    link_object(dw_obj, root)
    add_bevel_modifier(dw_obj, 0.0016, 2)
    shade_smooth_auto(dw_obj)

    # Vault Interior Lock Chamber LED + Chrome Collar (`Museum_VaultLED`)
    mat_vault_led = make_pbr_material(
        "Museum_VaultLED_Mat",
        (0.22, 0.92, 1.0, 1.0),
        roughness=0.18,
        emissive_color=(0.14, 0.86, 1.0, 1.0),
        emissive_strength=1.15,
    )
    lock = museum["lockSensor"]
    create_hollow_ring_frame(
        "Museum_VaultCollar",
        outer_r=0.023,
        inner_r=0.0175,
        depth=0.0045,
        location=pf_to_blender(lock["x"], lock["y"], 0.0024),
        mat=mat_chrome,
        segments=32,
        parent=root,
    )
    create_chamfered_disc(
        "Museum_VaultLED",
        0.0175,
        0.0165,
        0.0036,
        pf_to_blender(lock["x"], lock["y"], 0.0020),
        mat_vault_led,
        segments=32,
        chamfer=0.0008,
        parent=root,
    )

    # 6 Hollow Beveled Glowing `B-A-T-M-A-N` Insert Frames
    for idx, ins in enumerate(museum["batmanInserts"]):
        b_mat = make_pbr_material(
            f"BatmanInsert_Mat_{idx}",
            (1.0, 0.80, 0.14, 1.0),
            roughness=0.20,
            emissive_color=(1.0, 0.68, 0.06, 1.0),
            emissive_strength=0.95,
        )
        create_hollow_rect_frame(
            f"BatmanInsert_{idx}",
            outer_w=0.0225,
            outer_h=0.0225,
            border=0.0032,
            depth=0.0032,
            location=pf_to_blender(ins["x"], ins["y"], 0.0024),
            mat=b_mat,
            rotation=(0.0, 0.0, -0.38),
            parent=root,
        )


def build_turbo_pop_bumpers(
    bumpers: list[dict],
    mat_bat_black: bpy.types.Material,
    mat_bat_yellow: bpy.types.Material,
    mat_chrome: bpy.types.Material,
    root: bpy.types.Object,
) -> None:
    """Build 3 smooth 44-seg layered mushroom Turbo Pop Bumpers (ribbed chrome ring, fiery-orange dome,
    flared wafer skirt, recessed black starburst collar + glossy yellow oval center Bat-cap!)."""
    black_trim_parts: list[bpy.types.Object] = []
    yellow_crown_parts: list[bpy.types.Object] = []

    for b in bumpers:
        b_id = b["id"]
        bx, by, br = b["x"], b["y"], b["radius"]

        # 1. Smooth 40-seg obsidian base pedestal + flared Turbo bumper wafer skirt
        black_trim_parts.append(
            create_chamfered_disc(
                f"BumperBase_{b_id}",
                br * 0.84,
                br * 0.62,
                0.020,
                pf_to_blender(bx, by, 0.010),
                mat_bat_black,
                segments=40,
                chamfer=0.0018,
                parent=root,
            )
        )
        yellow_crown_parts.append(
            create_chamfered_disc(
                f"BumperSkirt_{b_id}",
                br * 0.96,
                br * 0.78,
                0.0046,
                pf_to_blender(bx, by, 0.0032),
                mat_bat_yellow,
                segments=40,
                chamfer=0.0012,
                parent=root,
            )
        )

        # 2. Smooth 40-Seg Ribbed Chrome Kicker Torus Ring (`BumperRing_<id>`)
        create_ribbed_torus(
            f"BumperRing_{b_id}",
            major_r=br * 0.94,
            minor_r=0.0044,
            location=pf_to_blender(bx, by, 0.018),
            mat=mat_chrome,
            u_segs=40,
            v_segs=8,
            rib_count=10,
            parent=root,
        )

        # 3. Glossy 42-Seg Fiery-Orange Sculpted Mushroom Dome (`BumperCap_<id>` — glows bright on hit!)
        b_mat = make_pbr_material(
            f"BumperCap_Mat_{b_id}",
            hex_int_to_rgba(b["color"]),
            roughness=0.18,
            metallic=0.06,
            emissive_color=hex_int_to_rgba(b["emissive"]),
            emissive_strength=1.05,
        )
        bm_dome = bmesh.new()
        profile = [
            (br * 0.86, 0.0230),
            (br * 1.12, 0.0255),
            (br * 1.13, 0.0310),
            (br * 1.03, 0.0368),
            (br * 0.84, 0.0418),
            (br * 0.54, 0.0456),
            (0.001, 0.0476),
        ]
        segs = 42
        prof_rings = []
        for pr, pz in profile:
            prof_rings.append(
                [
                    bm_dome.verts.new(
                        (pr * math.cos(2 * math.pi * k / segs), pr * math.sin(2 * math.pi * k / segs), pz)
                    )
                    for k in range(segs)
                ]
            )
        for p_i in range(len(prof_rings) - 1):
            r0, r1 = prof_rings[p_i], prof_rings[p_i + 1]
            for k in range(segs):
                kn = (k + 1) % segs
                bm_dome.faces.new((r0[k], r0[kn], r1[kn], r1[k])).smooth = True
        bm_dome.faces.new(prof_rings[-1]).smooth = True
        bmesh.ops.recalc_face_normals(bm_dome, faces=bm_dome.faces)
        apply_bm_smooth_by_angle(bm_dome, angle=0.82, keep_flat_faces=True)
        dome_mesh = bpy.data.meshes.new(f"BumperCap_{b_id}")
        bm_dome.to_mesh(dome_mesh)
        bm_dome.free()
        dome_obj = bpy.data.objects.new(f"BumperCap_{b_id}", dome_mesh)
        dome_obj.location = pf_to_blender(bx, by, 0.0)
        dome_obj.data.materials.append(b_mat)
        link_object(dome_obj, root)

        # 4. Recessed 40-Seg Black Starburst Collar + 6 Beveled Radial Ribs + 40-Seg Yellow Center Bat-Cap!
        black_trim_parts.append(
            create_hollow_ring_frame(
                f"BumperStarburstCollar_{b_id}",
                outer_r=br * 0.66,
                inner_r=br * 0.46,
                depth=0.0038,
                location=pf_to_blender(bx, by, 0.0455),
                mat=mat_bat_black,
                segments=40,
                inner_wall=False,
                parent=root,
            )
        )
        for ray_i in range(6):
            ang = (ray_i / 6.0) * 2.0 * math.pi
            rx_r = bx + math.cos(ang) * (br * 0.78)
            ry_r = by - math.sin(ang) * (br * 0.78)
            black_trim_parts.append(
                create_box(
                    f"BumperRay_{b_id}_{ray_i}",
                    (br * 0.46, 0.0042, 0.0032),
                    pf_to_blender(rx_r, ry_r, 0.0422),
                    mat_bat_black,
                    rotation=(0.0, 0.0, ang),
                    bevel=0.0007,
                    bevel_segments=1,
                    parent=root,
                )
            )

        yellow_crown_parts.append(
            create_elliptical_disc(
                f"BumperCrown_{b_id}",
                rx=br * 0.50,
                ry=br * 0.36,
                height=0.0042,
                location=pf_to_blender(bx, by, 0.0485),
                mat=mat_bat_yellow,
                segments=40,
                chamfer=0.0009,
                parent=root,
            )
        )
        black_trim_parts.append(
            create_3d_bat_crest(
                f"BumperCrownBat_{b_id}",
                rx=br * 0.40,
                ry=br * 0.27,
                thickness=0.0018,
                location=pf_to_blender(bx, by, 0.0510),
                mat=mat_bat_black,
                bevel_segments=0,
                arc_steps=5,
                parent=root,
            )
        )

    merge_sibling_meshes(black_trim_parts, "Bumper_BlackTrim", mat_bat_black, root)
    merge_sibling_meshes(yellow_crown_parts, "Bumper_Crowns", mat_bat_yellow, root)


def build_batman_playfield() -> None:
    reset_scene()
    spec = load_batman_spec()
    rough = STYLE["roughness"]

    pf_w = spec["width"]
    pf_l = spec["length"]
    pf_hw = spec["halfWidth"]
    pf_hl = spec["halfLength"]

    # Rich stylized painted-plastic & metal diorama PBR palette
    mat_board = make_pbr_material("BatPF_Board", (0.015, 0.019, 0.032, 1.0), roughness=0.45, metallic=0.06)
    mat_art_deck = make_pbr_material("BatPF_ArtDeck", (0.06, 0.07, 0.11, 1.0), roughness=0.46, metallic=0.04)
    mat_rail = make_pbr_material("BatPF_Rail", (0.78, 0.82, 0.90, 1.0), roughness=0.22, metallic=0.88)
    mat_wire_gold = make_pbr_material("BatPF_WireGold", (0.90, 0.72, 0.18, 1.0), roughness=0.20, metallic=0.92)
    mat_bat_black = make_pbr_material("BatPF_BatBlack", (0.020, 0.022, 0.032, 1.0), roughness=0.30, metallic=0.22)
    mat_bat_gloss = make_pbr_material("BatPF_BatGloss", (0.016, 0.019, 0.028, 1.0), roughness=0.17, metallic=0.34)
    mat_gunmetal = make_pbr_material("BatPF_Gunmetal", (0.14, 0.16, 0.21, 1.0), roughness=0.28, metallic=0.78)
    mat_bat_yellow = make_pbr_material(
        "BatPF_BatYellow",
        (0.98, 0.78, 0.04, 1.0),
        roughness=0.24,
        metallic=0.10,
        emissive_color=(0.98, 0.76, 0.04, 1.0),
        emissive_strength=0.42,
    )
    mat_flipper_rubber = make_pbr_material("BatPF_FlipperRubber", (0.96, 0.76, 0.04, 1.0), roughness=0.46, metallic=0.04)
    mat_museum_stone = make_pbr_material("BatPF_MuseumStone", (0.56, 0.69, 0.77, 1.0), roughness=0.44, metallic=0.08)
    mat_museum_trim = make_pbr_material("BatPF_MuseumTrim", (0.36, 0.47, 0.56, 1.0), roughness=0.38, metallic=0.14)
    mat_joker_purple = make_pbr_material("BatPF_JokerPurple", (0.34, 0.11, 0.62, 1.0), roughness=0.28, metallic=0.14)
    mat_joker_green = make_pbr_material(
        "BatPF_JokerGreen",
        (0.32, 0.92, 0.14, 1.0),
        roughness=0.24,
        metallic=0.08,
        emissive_color=(0.24, 0.85, 0.08, 1.0),
        emissive_strength=0.38,
    )
    mat_clear_ramp = make_glass_material("BatPF_ClearRamp_Mat", tint=(0.86, 0.94, 1.0, 1.0), alpha=0.30, roughness=0.12)
    mat_chrome = make_pbr_material("BatPF_Chrome", (0.90, 0.93, 0.98, 1.0), roughness=0.18, metallic=0.94)
    mat_steel_ball = make_pbr_material("BatPF_SteelBall", (0.94, 0.96, 1.0, 1.0), roughness=rough["steel_ball"], metallic=0.98)

    root = create_empty("Batman_Playfield_Root")

    # 1. Playfield Board + Full Planar UV-Mapped Playfield_ArtDeck (`playfield.png`)
    create_box("Playfield_Board", (pf_w, pf_l, 0.018), pf_to_blender(0.0, 0.0, -0.009), mat_board, parent=root)
    create_uv_quad_oriented("Playfield_ArtDeck", pf_w, pf_l, pf_to_blender(0.0, 0.0, 0.0008), (0.0, 0.0, 0.0), mat_art_deck, parent=root)

    # 2. Continuous Smooth 72-Segment Top Arch w/ Baked Top Chamfer (1 mesh!) + Smooth Playfield Guide Strips
    arch = spec["topArch"]
    arch_segs = max(72, arch["segments"])
    bm_top = bmesh.new()
    top_rings = []
    half_t = 0.0052
    top_h = 0.036
    top_ch = 0.0018
    for i in range(arch_segs + 1):
        theta = math.pi + (i / arch_segs) * math.pi
        ct, st = math.cos(theta), math.sin(theta)
        cx_i = arch["centerX"] + ct * arch["rx"]
        cy_i = arch["centerY"] + st * arch["ry"]
        nx = ct / arch["rx"]
        ny = st / arch["ry"]
        nlen = math.hypot(nx, ny) or 1.0
        nx, ny = nx / nlen, ny / nlen
        ix, iy = cx_i - nx * half_t, cy_i - ny * half_t
        ox, oy = cx_i + nx * half_t, cy_i + ny * half_t
        ix_in, iy_in = cx_i - nx * (half_t - top_ch), cy_i - ny * (half_t - top_ch)
        ox_in, oy_in = cx_i + nx * (half_t - top_ch), cy_i + ny * (half_t - top_ch)
        top_rings.append(
            [
                bm_top.verts.new(pf_to_blender(ix, iy, 0.0)),
                bm_top.verts.new(pf_to_blender(ix, iy, top_h - top_ch)),
                bm_top.verts.new(pf_to_blender(ix_in, iy_in, top_h)),
                bm_top.verts.new(pf_to_blender(ox_in, oy_in, top_h)),
                bm_top.verts.new(pf_to_blender(ox, oy, top_h - top_ch)),
                bm_top.verts.new(pf_to_blender(ox, oy, 0.0)),
            ]
        )
    for i in range(arch_segs):
        r0, r1 = top_rings[i], top_rings[i + 1]
        for ie in range(5):  # 5 visible faces (inner, inner-chamfer, top, outer-chamfer, outer); skip hidden z=0 bottom
            f = bm_top.faces.new((r0[ie], r0[ie + 1], r1[ie + 1], r1[ie]))
            f.smooth = ie != 2
    bm_top.faces.new(list(reversed(top_rings[0]))).smooth = False
    bm_top.faces.new(top_rings[-1]).smooth = False
    bmesh.ops.recalc_face_normals(bm_top, faces=bm_top.faces)
    apply_bm_smooth_by_angle(bm_top, angle=0.82, keep_flat_faces=True)
    top_mesh = bpy.data.meshes.new("TopArch_Rail")
    bm_top.to_mesh(top_mesh)
    bm_top.free()
    top_obj = bpy.data.objects.new("TopArch_Rail", top_mesh)
    top_obj.data.materials.append(mat_rail)
    link_object(top_obj, root)

    guides = spec["inlaneGuides"]
    chrome_rails = [
        create_rail_strip_pf2d(
            "Shooter_Divider",
            [(spec["shooterDividerX"], spec["shooterDividerTopY"]), (spec["shooterDividerX"], pf_hl)],
            spec["shooterDividerHalfThick"],
            0.033,
            mat_chrome,
            cap_segs=8,
            parent=root,
        ),
        create_rail_strip_pf2d(
            "Inlane_Left",
            fillet_polyline_pf2d([(p["x"], p["y"]) for p in guides["leftDivider"]], fillet_r=0.012, arc_steps=6),
            guides["railRadius"],
            0.027,
            mat_chrome,
            cap_segs=8,
            parent=root,
        ),
        create_rail_strip_pf2d(
            "Inlane_Right",
            fillet_polyline_pf2d([(p["x"], p["y"]) for p in guides["rightDivider"]], fillet_r=0.012, arc_steps=6),
            guides["railRadius"],
            0.027,
            mat_chrome,
            cap_segs=8,
            parent=root,
        ),
    ]
    merge_sibling_meshes(chrome_rails, "Playfield_ChromeRails", mat_chrome, root)

    create_rail_strip_pf2d(
        "Shooter_Gate",
        [(p["x"], p["y"]) for p in spec["shooterGate"]],
        0.0028,
        0.028,
        mat_wire_gold,
        z_bottom=0.003,
        cap_segs=8,
        parent=root,
    )

    apron_guides = [
        create_rail_strip_pf2d(
            "Apron_Left",
            fillet_polyline_pf2d([(p["x"], p["y"]) for p in guides["leftApron"]], fillet_r=0.014, arc_steps=6),
            0.0055,
            0.028,
            mat_bat_black,
            cap_segs=8,
            parent=root,
        ),
        create_rail_strip_pf2d(
            "Apron_Right",
            fillet_polyline_pf2d([(p["x"], p["y"]) for p in guides["rightApron"]], fillet_r=0.014, arc_steps=6),
            0.0055,
            0.028,
            mat_bat_black,
            cap_segs=8,
            parent=root,
        ),
    ]
    # Preserves `includes('Apron')` for receiveShadow in BatmanAssetLoader
    merge_sibling_meshes(apron_guides, "Apron_Guides", mat_bat_black, root)

    # Side cheeks matching Rapier hulls 1:1, grouped by identical color material
    cheek_by_color: dict[int, tuple[bpy.types.Material, list[bpy.types.Object]]] = {}
    for cheek in spec["sideCheeks"]:
        c_hex = cheek["color"]
        if c_hex not in cheek_by_color:
            cheek_by_color[c_hex] = (
                make_pbr_material(f"Cheek_Mat_{c_hex:06x}", hex_int_to_rgba(c_hex), roughness=0.34, metallic=0.14),
                [],
            )
        c_mat, c_list = cheek_by_color[c_hex]
        pts_2d = [(v["x"], v["y"]) for v in cheek["vertices"]]
        c_list.append(
            create_beveled_prism_from_pf2d(
                f"SideCheek_{cheek['id']}",
                pts_2d,
                0.001,
                0.029,
                c_mat,
                bevel=0.003,
                bevel_segments=2,
                parent=root,
            )
        )
    for c_hex, (c_mat, c_list) in cheek_by_color.items():
        if len(c_list) > 1:
            merge_sibling_meshes(c_list, f"SideCheeks_{c_hex:06x}", c_mat, root)

    # Smooth 28-seg rubberized posts (grouped by color) + 24-seg stepped polished chrome top cap nuts (merged)
    posts_by_color: dict[int, tuple[bpy.types.Material, list[bpy.types.Object]]] = {}
    post_caps: list[bpy.types.Object] = []
    for idx, p in enumerate(spec["posts"]):
        p_hex = p["color"]
        if p_hex not in posts_by_color:
            posts_by_color[p_hex] = (
                make_pbr_material(f"Post_Mat_{p_hex:06x}", hex_int_to_rgba(p_hex), roughness=0.42, metallic=0.06),
                [],
            )
        p_mat, p_list = posts_by_color[p_hex]
        pr = p["radius"]
        p_list.append(
            create_chamfered_disc(
                f"Post_{idx}",
                pr * 1.04,
                pr * 0.94,
                0.029,
                pf_to_blender(p["x"], p["y"], 0.0145),
                p_mat,
                segments=28,
                chamfer=0.0020,
                parent=root,
            )
        )
        post_caps.append(
            create_chamfered_disc(
                f"PostCap_{idx}",
                pr * 0.64,
                pr * 0.54,
                0.0075,
                pf_to_blender(p["x"], p["y"], 0.0305),
                mat_chrome,
                segments=24,
                chamfer=0.0012,
                parent=root,
            )
        )
    for p_hex, (p_mat, p_list) in posts_by_color.items():
        if len(p_list) > 1:
            merge_sibling_meshes(p_list, f"Posts_{p_hex:06x}", p_mat, root)
    merge_sibling_meshes(post_caps, "Post_ChromeCaps", mat_chrome, root)

    # 3. Refined Axis Chemical Factory Far-Right Raised Clear Shooter Ramp + Crosshair `SkillShot_Sign`
    axis = spec["axisChemicalRamp"]
    sx_lane = spec["shooterLaneCenterX"]
    axis_ctrl_pts = [
        (sx_lane, axis["startY"], 0.002),
        (sx_lane, 0.0, axis["maxHeight"] * 0.52),
        (sx_lane, axis["peakY"], axis["maxHeight"]),
    ]
    axis_pts = sample_pts_3d(axis_ctrl_pts, samples=8)
    axis_rails = [
        create_wireform_tube("Axis_RailLeft", [(x - 0.020, y, h + 0.009) for x, y, h in axis_pts], 0.0028, mat_wire_gold, root, bevel_resolution=4),
        create_wireform_tube("Axis_RailRight", [(x + 0.020, y, h + 0.009) for x, y, h in axis_pts], 0.0028, mat_wire_gold, root, bevel_resolution=4),
    ]
    merge_sibling_meshes(axis_rails, "Axis_Rails", mat_wire_gold, root)

    # Clear translucent acrylic ramp deck (`Axis_ShooterRamp_Deck` — exact node name for BatmanAssetLoader!)
    ramp_len = axis["startY"] - axis["peakY"]
    ramp_angle = math.atan2(axis["maxHeight"], ramp_len)
    ramp_mid_y = (axis["startY"] + axis["peakY"]) * 0.5
    create_box(
        "Axis_ShooterRamp_Deck",
        (0.044, ramp_len, 0.0032),
        pf_to_blender(sx_lane, ramp_mid_y, axis["maxHeight"] * 0.5),
        mat_clear_ramp,
        rotation=(ramp_angle, 0.0, 0.0),
        parent=root,
    )
    axis_curbs = [
        create_box(
            f"Axis_AcrylicCurb_{s_idx}",
            (0.003, ramp_len, 0.015),
            pf_to_blender(sx_lane + sx_off, ramp_mid_y, axis["maxHeight"] * 0.5 + 0.007),
            mat_clear_ramp,
            rotation=(ramp_angle, 0.0, 0.0),
            parent=root,
        )
        for s_idx, sx_off in enumerate((-0.021, 0.021))
    ]
    merge_sibling_meshes(axis_curbs, "Axis_AcrylicCurbs", mat_clear_ramp, root)

    stanchion_collector: list[bpy.types.Object] = []
    for st_idx, st_y in enumerate((-0.05, -0.22, -0.33)):
        frac = (axis["startY"] - st_y) / ramp_len
        sh = max(0.008, axis["maxHeight"] * frac)
        stanchion_collector.append(
            create_cylinder_opt(
                f"Axis_Stanchion_{st_idx}",
                0.003,
                0.0026,
                sh,
                pf_to_blender(sx_lane, st_y, sh * 0.5),
                mat_chrome,
                segments=16,
                parent=root,
            )
        )

    # Sculpted Axis Chemical industrial gantry & crosshair target `SkillShot_Sign`
    sign_loc = pf_to_blender(0.242, -0.405, 0.052)
    skill_frame_parts = [
        create_cylinder_opt("SkillShot_Pylon", 0.004, 0.0034, 0.050, pf_to_blender(0.242, -0.405, 0.025), mat_gunmetal, segments=20, parent=root),
        create_hollow_ring_frame("SkillShot_Bezel", 0.026, 0.021, 0.007, sign_loc, mat_gunmetal, segments=32, rotation=(0.24, 0.0, 0.0), parent=root),
    ]
    merge_sibling_meshes(skill_frame_parts, "SkillShot_Frame", mat_gunmetal, root)

    mat_skill_led = make_pbr_material(
        "SkillShot_LED_Mat",
        (1.0, 0.85, 0.14, 1.0),
        roughness=0.18,
        emissive_color=(1.0, 0.82, 0.10, 1.0),
        emissive_strength=1.15,
    )
    create_chamfered_disc(
        "SkillShot_Sign",
        0.0215,
        0.0210,
        0.0052,
        sign_loc,
        mat_skill_led,
        segments=32,
        chamfer=0.001,
        rotation=(0.24, 0.0, 0.0),
        cap_bottom=True,
        parent=root,
    )
    skill_reticle_parts = [
        create_box("SkillShot_CrossH", (0.044, 0.0028, 0.0024), pf_to_blender(0.242, -0.405, 0.0558), mat_bat_black, rotation=(0.24, 0.0, 0.0), parent=root),
        create_box("SkillShot_CrossV", (0.0028, 0.044, 0.0024), pf_to_blender(0.242, -0.405, 0.0558), mat_bat_black, rotation=(0.24, 0.0, 0.0), parent=root),
        create_hollow_ring_frame("SkillShot_ReticleRing", 0.0125, 0.0102, 0.0024, pf_to_blender(0.242, -0.405, 0.0558), mat_bat_black, segments=28, rotation=(0.24, 0.0, 0.0), parent=root),
    ]
    merge_sibling_meshes(skill_reticle_parts, "SkillShot_Reticle", mat_bat_black, root)

    # 4. Rounded Top 3 Rollover Lane Dividers, Wire Switches & 3 Layered Turbo Pop Bumpers
    top_div_yellow: list[bpy.types.Object] = []
    top_div_black: list[bpy.types.Object] = []
    for idx, d in enumerate(spec["topLaneDividers"]):
        top_div_yellow.append(
            create_rail_strip_pf2d(
                f"TopDivider_{idx}",
                [(d["x"], d["yTop"]), (d["x"], d["yBottom"])],
                d["radius"],
                0.028,
                mat_bat_yellow,
                cap_segs=8,
                parent=root,
            )
        )
        top_div_black.append(
            create_rail_strip_pf2d(
                f"TopDividerBase_{idx}",
                [(d["x"], d["yTop"]), (d["x"], d["yBottom"])],
                d["radius"] * 1.15,
                0.005,
                mat_bat_black,
                cap_segs=8,
                parent=root,
            )
        )
    merge_sibling_meshes(top_div_yellow, "TopDividers", mat_bat_yellow, root)

    rollover_wires: list[bpy.types.Object] = []
    for lane in spec["rolloverLanes"]:
        l_id = lane["id"]
        lx_r, ly_r = lane["x"], lane["y"]
        l_mat = make_pbr_material(
            f"RolloverLED_Mat_{l_id}",
            hex_int_to_rgba(lane["color"]),
            roughness=0.18,
            emissive_color=hex_int_to_rgba(lane["emissive"]),
            emissive_strength=0.95,
        )
        top_div_black.append(
            create_hollow_ring_frame(f"RolloverBezel_{l_id}", 0.0135, 0.0110, 0.0028, pf_to_blender(lx_r, ly_r, 0.0016), mat_bat_black, segments=24, inner_wall=False, parent=root)
        )
        create_chamfered_disc(f"RolloverLED_{l_id}", 0.0112, 0.0102, 0.0038, pf_to_blender(lx_r, ly_r, 0.0022), l_mat, segments=24, chamfer=0.0009, parent=root)
        wire_arch_pts = sample_pts_3d(
            [
                (lx_r, ly_r - 0.012, 0.0012),
                (lx_r, ly_r - 0.005, 0.0056),
                (lx_r, ly_r + 0.005, 0.0056),
                (lx_r, ly_r + 0.012, 0.0012),
            ],
            samples=2,
        )
        rollover_wires.append(
            create_wireform_tube(f"RolloverWire_{l_id}", wire_arch_pts, 0.0013, mat_chrome, root, bevel_resolution=2)
        )
    merge_sibling_meshes(top_div_black, "Rollover_BlackBases", mat_bat_black, root)
    merge_sibling_meshes(rollover_wires, "Rollover_Wires", mat_chrome, root)

    build_turbo_pop_bumpers(spec["turboBumpers"], mat_bat_black, mat_bat_yellow, mat_chrome, root)

    # 5. Multi-Tiered Gothic Flugelheim Museum + Sinking Drop Wall + Hollow B-A-T-M-A-N Bezels
    build_flugelheim_museum(spec["flugelheimMuseum"], mat_museum_stone, mat_museum_trim, mat_bat_black, mat_chrome, mat_art_deck, root)

    # 6. Sculpted Black Batmobile / Batcave Hood + Diverter + Twin Wireform Return Chutes
    build_sculpted_batcave_hood(
        spec["batcaveRamp"],
        mat_bat_black,
        mat_bat_gloss,
        mat_bat_yellow,
        mat_gunmetal,
        mat_chrome,
        mat_wire_gold,
        mat_rail,
        root,
        stanchion_collector,
    )
    if stanchion_collector:
        merge_sibling_meshes(stanchion_collector, "Wireform_Stanchions", mat_chrome, root)

    # 7. Chunky Upper-Left Joker Jump Skee-Ball Ramp + UV Face + 3 Recessed Target Sockets
    build_joker_skee_ball_ramp(
        spec["jokerRamp"],
        mat_joker_purple,
        mat_joker_green,
        mat_bat_black,
        mat_chrome,
        mat_art_deck,
        root,
    )

    # 8. Sculpted Left Mystery Scoop + Chamfered Young Jack & Old Jack Standup Target Banks w/ Brackets
    scoop = spec["mysteryScoop"]
    mat_mystery_led = make_pbr_material(
        "Mystery_LED_Mat",
        (0.22, 0.96, 0.66, 1.0),
        roughness=0.18,
        emissive_color=(0.12, 0.95, 0.56, 1.0),
        emissive_strength=1.0,
    )
    create_hollow_ring_frame(
        "Mystery_ScoopRing",
        outer_r=scoop["radius"] * 1.24,
        inner_r=scoop["radius"] * 0.94,
        depth=0.011,
        location=pf_to_blender(scoop["x"], scoop["y"], 0.0055),
        mat=mat_chrome,
        segments=32,
        parent=root,
    )
    standup_gunmetal_parts: list[bpy.types.Object] = [
        create_box(
            "Mystery_ScoopHood",
            (0.016, scoop["radius"] * 2.1, 0.018),
            pf_to_blender(scoop["x"] - scoop["radius"] * 0.85, scoop["y"], 0.010),
            mat_gunmetal,
            bevel=0.003,
            bevel_segments=2,
            parent=root,
        )
    ]
    create_chamfered_disc(
        "Mystery_ScoopLED",
        scoop["radius"] * 0.90,
        scoop["radius"] * 0.86,
        0.0036,
        pf_to_blender(scoop["x"], scoop["y"], 0.0022),
        mat_mystery_led,
        segments=32,
        chamfer=0.0008,
        parent=root,
    )

    standup_black_parts: list[bpy.types.Object] = []
    for bank in spec["standupBanks"]:
        for t in bank["targets"]:
            t_id = t["id"]
            t_col = hex_int_to_rgba(t["color"])
            t_emi = hex_int_to_rgba(t["emissive"])
            t_mat = make_pbr_material(f"Standup_Mat_{t_id}", t_col, roughness=0.24, metallic=0.08, emissive_color=t_emi, emissive_strength=0.48)
            l_mat = make_pbr_material(f"StandupLED_Mat_{t_id}", t_col, roughness=0.18, emissive_color=t_emi, emissive_strength=0.92)
            # Chunky chamfered standup target paddle
            create_box(
                f"StandupTarget_{t_id}",
                (t["width"], t["thickness"], 0.032),
                pf_to_blender(t["x"], t["y"], 0.016),
                t_mat,
                rotation=(0.0, 0.0, -t["angle"]),
                bevel=0.0024,
                bevel_segments=2,
                parent=root,
            )
            back_x = -0.0075 if t["x"] < 0 else 0.0075
            standup_gunmetal_parts.append(
                create_box(
                    f"StandupBracket_{t_id}",
                    (t["width"] * 0.86, 0.0045, 0.024),
                    pf_to_blender(t["x"] + back_x, t["y"], 0.012),
                    mat_gunmetal,
                    rotation=(0.0, 0.0, -t["angle"]),
                    bevel=0.0008,
                    bevel_segments=2,
                    parent=root,
                )
            )
            standup_black_parts.append(
                create_box(
                    f"StandupShoe_{t_id}",
                    (t["width"] + 0.005, t["thickness"] + 0.007, 0.004),
                    pf_to_blender(t["x"], t["y"], 0.002),
                    mat_bat_black,
                    rotation=(0.0, 0.0, -t["angle"]),
                    parent=root,
                )
            )
            inward_x = 0.024 if t["x"] < 0 else -0.024
            standup_black_parts.append(
                create_hollow_ring_frame(f"StandupLEDBezel_{t_id}", 0.0115, 0.0092, 0.0026, pf_to_blender(t["x"] + inward_x, t["y"], 0.0015), mat_bat_black, segments=24, inner_wall=False, parent=root)
            )
            create_chamfered_disc(f"StandupLED_{t_id}", 0.0094, 0.0085, 0.0036, pf_to_blender(t["x"] + inward_x, t["y"], 0.0022), l_mat, segments=24, chamfer=0.0008, parent=root)
    merge_sibling_meshes(standup_gunmetal_parts, "Standup_Brackets", mat_gunmetal, root)
    merge_sibling_meshes(standup_black_parts, "Standup_BlackBases", mat_bat_black, root)

    # 9. Multi-Layer Beveled Batman Slingshots w/ Chrome Corner Posts + Yellow-Striped Flippers
    sling_rubbers: list[bpy.types.Object] = []
    sling_bodies: list[bpy.types.Object] = []
    sling_posts: list[bpy.types.Object] = []
    for s in spec["slingshots"]:
        s_id = s["id"]
        verts = [(v["x"], v["y"]) for v in s["vertices"]]
        cx_s = sum(v[0] for v in verts) / 3.0
        cy_s = sum(v[1] for v in verts) / 3.0

        def offset_poly(scale: float) -> list[tuple[float, float]]:
            return [(cx_s + (vx - cx_s) * scale, cy_s + (vy - cy_s) * scale) for vx, vy in verts]

        sling_rubbers.append(
            create_beveled_prism_from_pf2d(f"SlingshotRubber_{s_id}", offset_poly(1.10), 0.0025, 0.021, mat_flipper_rubber, bevel=0.0035, bevel_segments=2, parent=root)
        )
        sling_bodies.append(
            create_beveled_prism_from_pf2d(f"SlingshotBody_{s_id}", offset_poly(1.00), 0.021, 0.0085, mat_bat_black, bevel=0.0026, bevel_segments=2, parent=root)
        )
        # Glowing beveled golden-yellow top energy cap (`SlingshotCap_<id>` — flashes dynamically on kick!)
        s_mat = make_pbr_material(
            f"SlingshotCap_Mat_{s_id}",
            (0.99, 0.80, 0.08, 1.0),
            roughness=0.22,
            metallic=0.08,
            emissive_color=(1.0, 0.72, 0.05, 1.0),
            emissive_strength=0.60,
        )
        create_beveled_prism_from_pf2d(f"SlingshotCap_{s_id}", offset_poly(0.74), 0.0285, 0.0048, s_mat, bevel=0.0018, bevel_segments=2, parent=root)
        sling_bodies.append(
            create_3d_bat_crest(
                f"SlingshotBat_{s_id}",
                rx=0.012,
                ry=0.008,
                thickness=0.0018,
                location=pf_to_blender(cx_s, cy_s, 0.0342),
                mat=mat_bat_black,
                rotation=(0.0, 0.0, 0.35 if s["side"] == "left" else -0.35),
                bevel_segments=0,
                arc_steps=6,
                parent=root,
            )
        )
        for p_idx, (vx, vy) in enumerate(verts):
            sling_posts.append(
                create_chamfered_disc(
                    f"SlingshotPost_{s_id}_{p_idx}",
                    0.0054,
                    0.0048,
                    0.038,
                    pf_to_blender(vx, vy, 0.019),
                    mat_chrome,
                    segments=24,
                    chamfer=0.0012,
                    parent=root,
                )
            )
    # Preserves `includes('Slingshot')` for shadow casting in BatmanAssetLoader
    merge_sibling_meshes(sling_rubbers, "Slingshot_Rubbers", mat_flipper_rubber, root)
    merge_sibling_meshes(sling_bodies, "Slingshot_Bodies", mat_bat_black, root)
    merge_sibling_meshes(sling_posts, "Slingshot_Posts", mat_chrome, root)

    build_batman_flipper("Flipper_Left", spec["flippers"]["left"], 1, mat_bat_gloss, mat_bat_yellow, mat_flipper_rubber, mat_chrome, root)
    build_batman_flipper("Flipper_Right", spec["flippers"]["right"], -1, mat_bat_gloss, mat_bat_yellow, mat_flipper_rubber, mat_chrome, root)

    # 10. Hollow Beveled Glowing Playfield Insert Bezels (Shoot Again, 2X/4X/6X, & 6 Batcave Ramp Values)
    sa = spec["inserts"]["shootAgain"]
    mat_sa = make_pbr_material(
        "ShootAgain_LED_Mat",
        (1.0, 0.24, 0.12, 1.0),
        roughness=0.18,
        emissive_color=(1.0, 0.20, 0.08, 1.0),
        emissive_strength=0.95,
    )
    create_hollow_ring_frame(
        "ShootAgain_LED",
        outer_r=0.0185,
        inner_r=0.0142,
        depth=0.0032,
        location=pf_to_blender(sa["x"], sa["y"], 0.0024),
        mat=mat_sa,
        segments=32,
        parent=root,
    )

    for m in spec["inserts"]["bonusMultipliers"]:
        m_mat = make_pbr_material(
            f"BonusMultLED_Mat_{m['mult']}",
            (1.0, 0.82, 0.12, 1.0),
            roughness=0.18,
            emissive_color=(1.0, 0.74, 0.06, 1.0),
            emissive_strength=0.88,
        )
        create_hollow_ring_frame(
            f"BonusMultLED_{m['mult']}",
            outer_r=0.0152,
            inner_r=0.0115,
            depth=0.0030,
            location=pf_to_blender(m["x"], m["y"], 0.0023),
            mat=m_mat,
            segments=28,
            parent=root,
        )

    for idx, rv in enumerate(spec["inserts"]["rampValues"]):
        rv_mat = make_pbr_material(
            f"RampValueLED_Mat_{idx}",
            (1.0, 0.64, 0.12, 1.0),
            roughness=0.18,
            emissive_color=(1.0, 0.54, 0.05, 1.0),
            emissive_strength=0.88,
        )
        create_hollow_rect_frame(
            f"RampValueLED_{idx}",
            outer_w=0.0455,
            outer_h=0.0265,
            border=0.0034,
            depth=0.0030,
            location=pf_to_blender(rv["x"], rv["y"], 0.0023),
            mat=rv_mat,
            parent=root,
        )

    # 11. Mirror-Polished Steel Pinball Prototype (`36x24` smooth sphere)
    create_uv_sphere("Pinball_Steel", spec["ballRadius"], (0.0, 0.0, spec["ballRadius"]), mat_steel_ball, segments=36, ring_count=24, parent=root)

    export_glb("batman_playfield.glb")


if __name__ == "__main__":
    build_batman_playfield()
