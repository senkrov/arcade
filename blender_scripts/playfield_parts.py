"""Generate and export Machine #1 (Authentic 3D Pinball: Space Cadet) playfield parts (.glb)
in playfield-local coordinates, aligned 1:1 with src/config/tableSpec.json:
- Playfield substrate + planar UV-mapped Playfield_ArtDeck (512x1024 illustrated art)
- 16 royal-blue CenterRingLED_0..15 + 9 orange InnerRingLED_0..8 + GravityWell_CoreLED
- Smooth 36-seg Playfield_TopArch with crimson #DE1918 Space Cadet rail trim, outer walls,
  copper-trimmed shooter lane divider, one-way wire gate, escape chute arch,
  inlane/bonus/outlane dividers (incl. leftBonusDivider), apron rails, 7 brushed-steel & crimson
  guide islands, top lane dividers, 5 side cheeks (incl. medal_bumper_island) & 13 rebound posts
- 7 Pop Bumpers: 4 Attack Bumpers (white/crimson-starburst/royal-blue core) on main deck
  + 3 Launch Bumpers (compact white/blue satellite domes) on elevated Launch Deck
- 4 Slingshots & Upper Rebounders with bold crimson #DE1918 Space Cadet rail trim & glowing caps
- 9 bright neon-yellow #F0EE43 Drop Targets in dark-steel housings (DropTarget_<id>)
- 13 Standup Spot Targets + inward-facing playfield LEDs (StandupTarget_<id>, StandupLED_<id>)
- 18 Rollover Lane LEDs (curved Fuel Bargraph bars, emerald Space Warp hexagon, top/launch/lower jewels)
- 2 iconic white Flag Spinners (SpinnerFrame_<id>, SpinnerFlag_<id>)
- Elevated purple chevron Launch Ramp (Ramp_Left_Deck, Ramp_Left_Stripes, Rails, Ramp_LED_0..2)
- Elevated purple Launch Mini-Deck (LaunchDeck_Platform with cutout hole, walls, mini dividers,
  support pillars & dark recessed LaunchDeck_DropHole funnel)
- 3 Wormholes (WormholeLED_wormhole_1..3 + chunky angled metal hood on wormhole_3),
  Hyperspace Chute Hood & 4 glowing bars (Hyperspace_Hood, Hyperspace_LED_0..3),
  Black Hole (BlackHole_LED), 2 Kickbacks (KickbackLED_kickback_left/right + plungers & gates)
- Retractable CenterPost_Blocker & emerald-green ReDeploy_LED
- Iconic red-rimmed silver-white Flipper_Left & Flipper_Right + Pinball_Steel (r=0.0125)
"""

from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Sequence, Tuple

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import (
    STYLE,
    apply_bm_smooth_by_angle,
    build_top_arch_points,
    create_beveled_prism_from_pf2d,
    create_empty,
    create_uv_sphere,
    export_glb,
    hex_int_to_rgba,
    link_object,
    load_table_spec,
    make_pbr_material,
    pf_to_blender,
    reset_scene,
    sample_ramp_centerline,
    shade_smooth_auto,
    shade_smooth_by_angle,
)


# ---------------------------------------------------------------------------
# High-Curve Smooth BMesh Primitives (batched via StaticBatcher at 0 extra draw calls)
# ---------------------------------------------------------------------------
def _merge_bm(dst: bmesh.types.BMesh, src: bmesh.types.BMesh) -> None:
    vmap = {v: dst.verts.new(v.co) for v in src.verts}
    for f in src.faces:
        nf = dst.faces.new([vmap[v] for v in f.verts])
        nf.smooth = f.smooth


def _finish_bm_mesh(
    name: str,
    bm: bmesh.types.BMesh,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
    location: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    smooth_angle: float = 0.78,
) -> bpy.types.Object:
    apply_bm_smooth_by_angle(bm, angle=smooth_angle, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = location
    obj.rotation_euler = rotation
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def _add_box_to_bm(
    dst: bmesh.types.BMesh,
    size: Tuple[float, float, float],
    location: Tuple[float, float, float],
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    bevel_segments: int = 1,
    smooth: bool = False,
) -> None:
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    bmesh.ops.scale(sub, vec=Vector(size), verts=sub.verts)
    if bevel > 0.0:
        bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=bevel,
            offset_type="OFFSET",
            segments=bevel_segments,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    for f in sub.faces:
        f.smooth = smooth
    xform = Matrix.Translation(Vector(location)) @ Euler(rotation, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
    _merge_bm(dst, sub)
    sub.free()


def _create_jewel_bar(
    name: str,
    width: float,
    length: float,
    height: float,
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    taper: float = 0.80,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a crisp 10-triangle beveled-top jewel insert bar (no hidden bottom face)."""
    bm = bmesh.new()
    hw0, hl0 = width * 0.5, length * 0.5
    hw1, hl1 = hw0 * taper, hl0 * taper
    hh = height * 0.5
    b0 = bm.verts.new((-hw0, -hl0, -hh))
    b1 = bm.verts.new((hw0, -hl0, -hh))
    b2 = bm.verts.new((hw0, hl0, -hh))
    b3 = bm.verts.new((-hw0, hl0, -hh))
    t0 = bm.verts.new((-hw1, -hl1, hh))
    t1 = bm.verts.new((hw1, -hl1, hh))
    t2 = bm.verts.new((hw1, hl1, hh))
    t3 = bm.verts.new((-hw1, hl1, hh))
    for verts, sm in (
        ((b0, b1, t1, t0), True),
        ((b1, b2, t2, t1), True),
        ((b2, b3, t3, t2), True),
        ((b3, b0, t0, t3), True),
        ((t0, t1, t2, t3), False),
    ):
        bm.faces.new(verts).smooth = sm
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return _finish_bm_mesh(name, bm, mat, parent, location=location, rotation=rotation)


def _create_opt_box(
    name: str,
    size: Tuple[float, float, float],
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    bevel_segments: int = 2,
    smooth: bool = True,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    bm = bmesh.new()
    _add_box_to_bm(bm, size, (0.0, 0.0, 0.0), (0.0, 0.0, 0.0), bevel, bevel_segments, smooth)
    return _finish_bm_mesh(name, bm, mat, parent, location=location, rotation=rotation)


def _add_cyl_to_bm(
    dst: bmesh.types.BMesh,
    radius_bottom: float,
    radius_top: float,
    height: float,
    location: Tuple[float, float, float],
    segments: int = 32,
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel_top: float = 0.0,
    bevel_bottom: float = 0.0,
    cap_bottom: bool = True,
    cap_top: bool = True,
    smooth_sides: bool = True,
) -> None:
    sub = bmesh.new()
    bt = min(bevel_top, height * 0.42, radius_top * 0.8) if bevel_top > 0.0 else 0.0
    bb = min(bevel_bottom, height * 0.42, radius_bottom * 0.8) if bevel_bottom > 0.0 else 0.0

    profile: list[Tuple[float, float]] = []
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


def _create_opt_cyl(
    name: str,
    radius_bottom: float,
    radius_top: float,
    height: float,
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 32,
    rotation: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel_top: float = 0.0,
    bevel_bottom: float = 0.0,
    cap_bottom: bool = True,
    cap_top: bool = True,
    smooth_sides: bool = True,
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
        smooth_sides=smooth_sides,
    )
    return _finish_bm_mesh(name, bm, mat, parent, location=location, rotation=rotation)


def _create_vortex_ring(
    name: str,
    r_outer: float,
    r_inner: float,
    height: float,
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    segments: int = 32,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a smooth glowing beveled circular ring (annulus) for Wormholes & Black Hole."""
    bm = bmesh.new()
    hh = height * 0.5
    cham = min((r_outer - r_inner) * 0.25, height * 0.32)
    r_mid_out = r_outer - cham
    r_mid_in = r_inner + cham

    # 4 rings in cross-section: outer-bot, outer-top, inner-top, inner-bot
    profile = [
        (r_outer, -hh),
        (r_mid_out, hh),
        (r_mid_in, hh),
        (r_inner, -hh),
    ]
    rings = []
    for pr, pz in profile:
        rings.append(
            [
                bm.verts.new((pr * math.cos(2.0 * math.pi * k / segments), pr * math.sin(2.0 * math.pi * k / segments), pz))
                for k in range(segments)
            ]
        )

    for i in range(3):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(segments):
            kn = (k + 1) % segments
            f = bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
            f.smooth = i != 1

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return _finish_bm_mesh(name, bm, mat, parent, location=location)


def _catmull_subdivide_pf2d(
    pts_2d: Sequence[Tuple[float, float]],
    samples_per_seg: int = 5,
) -> list[Tuple[float, float]]:
    """Interpolate a smooth Catmull-Rom 2D curve passing through every original control point."""
    n = len(pts_2d)
    if n < 3 or samples_per_seg <= 1:
        return list(pts_2d)
    out: list[Tuple[float, float]] = []
    for i in range(n - 1):
        p0 = pts_2d[max(0, i - 1)]
        p1 = pts_2d[i]
        p2 = pts_2d[i + 1]
        p3 = pts_2d[min(n - 1, i + 2)]
        for s in range(samples_per_seg):
            t = s / samples_per_seg
            t2 = t * t
            t3 = t2 * t
            x = 0.5 * (
                2.0 * p1[0]
                + (-p0[0] + p2[0]) * t
                + (2.0 * p0[0] - 5.0 * p1[0] + 4.0 * p2[0] - p3[0]) * t2
                + (-p0[0] + 3.0 * p1[0] - 3.0 * p2[0] + p3[0]) * t3
            )
            y = 0.5 * (
                2.0 * p1[1]
                + (-p0[1] + p2[1]) * t
                + (2.0 * p0[1] - 5.0 * p1[1] + 4.0 * p2[1] - p3[1]) * t2
                + (-p0[1] + 3.0 * p1[1] - 3.0 * p2[1] + p3[1]) * t3
            )
            out.append((x, y))
    out.append(pts_2d[-1])
    return out


def _fillet_polyline_pf2d(
    pts_2d: Sequence[Tuple[float, float]],
    fillet_r: float = 0.012,
    arc_steps: int = 6,
) -> list[Tuple[float, float]]:
    """Round interior corners of a 2D polyline with smooth circular arcs."""
    n = len(pts_2d)
    if n < 3:
        return list(pts_2d)
    out: list[Tuple[float, float]] = [pts_2d[0]]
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


def _add_wireform_tube_to_bm(
    dst: bmesh.types.BMesh,
    pts_pf: Sequence[Tuple[float, float, float]],
    radius: float,
    resolution_u: int = 16,
    bevel_resolution: int = 6,
    use_bezier: bool = True,
) -> None:
    """Evaluate a smooth round 3D wireform tube (`bevel_resolution >= 6`) and merge into `dst`."""
    curve = bpy.data.curves.new("TmpWireCurve", type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = bevel_resolution
    curve.use_fill_caps = True

    if use_bezier and len(pts_pf) >= 2:
        sp = curve.splines.new("BEZIER")
        sp.bezier_points.add(len(pts_pf) - 1)
        sp.resolution_u = resolution_u
        for i, (px, py, ph) in enumerate(pts_pf):
            bp = sp.bezier_points[i]
            bp.co = pf_to_blender(px, py, ph)
            bp.handle_left_type = "AUTO"
            bp.handle_right_type = "AUTO"
    else:
        sp = curve.splines.new("POLY")
        sp.points.add(len(pts_pf) - 1)
        for i, (px, py, ph) in enumerate(pts_pf):
            bx, by, bz = pf_to_blender(px, py, ph)
            sp.points[i].co = (bx, by, bz, 1.0)

    tmp_obj = bpy.data.objects.new("TmpWireObj", curve)
    bpy.context.scene.collection.objects.link(tmp_obj)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    eval_mesh = bpy.data.meshes.new_from_object(tmp_obj.evaluated_get(dg))

    sub = bmesh.new()
    sub.from_mesh(eval_mesh)
    for f in sub.faces:
        f.smooth = True
    _merge_bm(dst, sub)
    sub.free()

    bpy.data.meshes.remove(eval_mesh)
    bpy.data.objects.remove(tmp_obj, do_unlink=True)
    bpy.data.curves.remove(curve)


def _add_prism_pf2d_to_bm(
    dst: bmesh.types.BMesh,
    pts_2d: Sequence[Tuple[float, float]],
    z_bottom: float,
    height: float,
    bevel: float = 0.002,
    bevel_segments: int = 1,
    smooth: bool = False,
) -> None:
    sub = bmesh.new()
    verts = [sub.verts.new((px, -py, z_bottom)) for px, py in pts_2d]
    face = sub.faces.new(verts)
    sub.normal_update()
    if face.normal.z < 0.0:
        face.normal_flip()

    extruded = bmesh.ops.extrude_face_region(sub, geom=[face])
    ext_verts = [ele for ele in extruded["geom"] if isinstance(ele, bmesh.types.BMVert)]
    bmesh.ops.translate(sub, verts=ext_verts, vec=(0.0, 0.0, height))
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)

    if bevel > 0.0:
        sharp_edges = [
            e
            for e in sub.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(28.0)
        ]
        if sharp_edges:
            bmesh.ops.bevel(
                sub,
                geom=sharp_edges,
                offset=bevel,
                offset_type="OFFSET",
                segments=bevel_segments,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
            bmesh.ops.recalc_face_normals(sub, faces=sub.faces)

    for f in sub.faces:
        f.smooth = smooth
    _merge_bm(dst, sub)
    sub.free()


def _create_centered_prism_local(
    name: str,
    local_pts_2d: Sequence[Tuple[float, float]],
    height: float,
    location: Tuple[float, float, float],
    mat: bpy.types.Material,
    bevel: float = 0.001,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create a beveled 3D prism centered vertically at local z=0 and positioned at `location`."""
    bm = bmesh.new()
    _add_prism_pf2d_to_bm(bm, local_pts_2d, z_bottom=-height * 0.5, height=height, bevel=bevel, bevel_segments=1)
    return _finish_bm_mesh(name, bm, mat, parent, location=location)


def _add_continuous_rail_pf2d_to_bm(
    dst: bmesh.types.BMesh,
    pts_2d: Sequence[Tuple[float, float]],
    radius: float,
    height: float,
    z_bottom: float = 0.0,
    cap_segs: int = 3,
    cap_bottom: bool = False,
) -> None:
    """Single continuous chamfered-top strip with rounded semicircular endcaps along a 2D polyline."""
    bpts: list[Tuple[float, float]] = []
    for px, py in pts_2d:
        bx, by = px, -py
        if not bpts or math.hypot(bx - bpts[-1][0], by - bpts[-1][1]) > 1e-6:
            bpts.append((bx, by))
    if len(bpts) < 2:
        return

    seg_t: list[Tuple[float, float]] = []
    seg_l: list[Tuple[float, float]] = []
    for i in range(len(bpts) - 1):
        dx = bpts[i + 1][0] - bpts[i][0]
        dy = bpts[i + 1][1] - bpts[i][1]
        length = math.hypot(dx, dy)
        tx, ty = dx / length, dy / length
        seg_t.append((tx, ty))
        seg_l.append((-ty, tx))

    miter_n: list[Tuple[float, float]] = []
    miter_s: list[float] = []
    n_pts = len(bpts)
    for i in range(n_pts):
        if i == 0:
            miter_n.append(seg_l[0])
            miter_s.append(1.0)
        elif i == n_pts - 1:
            miter_n.append(seg_l[-1])
            miter_s.append(1.0)
        else:
            lx = seg_l[i - 1][0] + seg_l[i][0]
            ly = seg_l[i - 1][1] + seg_l[i][1]
            mlen = math.hypot(lx, ly)
            if mlen < 1e-5:
                miter_n.append(seg_l[i - 1])
                miter_s.append(1.0)
            else:
                nx, ny = lx / mlen, ly / mlen
                cos_half = max(0.55, nx * seg_l[i - 1][0] + ny * seg_l[i - 1][1])
                miter_n.append((nx, ny))
                miter_s.append(min(1.8, 1.0 / cos_half))

    c = min(radius * 0.35, height * 0.30, 0.0016)
    z0 = z_bottom
    z1 = z_bottom + height

    rings: list[list[bmesh.types.BMVert]] = []
    for (bx, by), (nx, ny), ms in zip(bpts, miter_n, miter_s):
        ro = radius * ms
        ri = (radius - c) * ms
        rings.append(
            [
                dst.verts.new((bx - nx * ro, by - ny * ro, z0)),
                dst.verts.new((bx - nx * ro, by - ny * ro, z1 - c)),
                dst.verts.new((bx - nx * ri, by - ny * ri, z1)),
                dst.verts.new((bx + nx * ri, by + ny * ri, z1)),
                dst.verts.new((bx + nx * ro, by + ny * ro, z1 - c)),
                dst.verts.new((bx + nx * ro, by + ny * ro, z0)),
            ]
        )

    for i in range(n_pts - 1):
        r0, r1 = rings[i], rings[i + 1]
        for a, b, is_smooth in (
            (0, 1, True),
            (1, 2, True),
            (2, 3, False),
            (3, 4, True),
            (4, 5, True),
        ):
            f = dst.faces.new((r0[a], r1[a], r1[b], r0[b]))
            f.smooth = is_smooth
        if cap_bottom:
            fb = dst.faces.new((r0[5], r1[5], r1[0], r0[0]))
            fb.smooth = False

    # Start semicircular cap
    sx, sy = bpts[0]
    tx0, ty0 = seg_t[0]
    lx0, ly0 = seg_l[0]
    start_spokes: list[Tuple[bmesh.types.BMVert, bmesh.types.BMVert, bmesh.types.BMVert]] = [
        (rings[0][5], rings[0][4], rings[0][3])
    ]
    for s in range(1, cap_segs):
        ang = (s / cap_segs) * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        dx = ca * lx0 - sa * tx0
        dy = ca * ly0 - sa * ty0
        start_spokes.append(
            (
                dst.verts.new((sx + dx * radius, sy + dy * radius, z0)),
                dst.verts.new((sx + dx * radius, sy + dy * radius, z1 - c)),
                dst.verts.new((sx + dx * (radius - c), sy + dy * (radius - c), z1)),
            )
        )
    start_spokes.append((rings[0][0], rings[0][1], rings[0][2]))
    s_top_ctr = dst.verts.new((sx, sy, z1))
    s_bot_ctr = dst.verts.new((sx, sy, z0)) if cap_bottom else None
    for s in range(cap_segs):
        b0, u0, t0 = start_spokes[s]
        b1, u1, t1 = start_spokes[s + 1]
        dst.faces.new((b0, b1, u1, u0)).smooth = True
        dst.faces.new((u0, u1, t1, t0)).smooth = True
        dst.faces.new((t0, t1, s_top_ctr)).smooth = False
        if s_bot_ctr is not None:
            dst.faces.new((b1, b0, s_bot_ctr)).smooth = False

    # End semicircular cap
    ex, ey = bpts[-1]
    tx1, ty1 = seg_t[-1]
    lx1, ly1 = seg_l[-1]
    end_spokes: list[Tuple[bmesh.types.BMVert, bmesh.types.BMVert, bmesh.types.BMVert]] = [
        (rings[-1][0], rings[-1][1], rings[-1][2])
    ]
    for s in range(1, cap_segs):
        ang = (s / cap_segs) * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        dx = -ca * lx1 + sa * tx1
        dy = -ca * ly1 + sa * ty1
        end_spokes.append(
            (
                dst.verts.new((ex + dx * radius, ey + dy * radius, z0)),
                dst.verts.new((ex + dx * radius, ey + dy * radius, z1 - c)),
                dst.verts.new((ex + dx * (radius - c), ey + dy * (radius - c), z1)),
            )
        )
    end_spokes.append((rings[-1][5], rings[-1][4], rings[-1][3]))
    e_top_ctr = dst.verts.new((ex, ey, z1))
    e_bot_ctr = dst.verts.new((ex, ey, z0)) if cap_bottom else None
    for s in range(cap_segs):
        b0, u0, t0 = end_spokes[s]
        b1, u1, t1 = end_spokes[s + 1]
        dst.faces.new((b0, b1, u1, u0)).smooth = True
        dst.faces.new((u0, u1, t1, t0)).smooth = True
        dst.faces.new((t0, t1, e_top_ctr)).smooth = False
        if e_bot_ctr is not None:
            dst.faces.new((b1, b0, e_bot_ctr)).smooth = False


def create_uv_art_deck(
    name: str,
    half_w: float,
    half_l: float,
    z_height: float,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    """Planar top-facing quad with upright [0..1]x[0..1] UVs matching AssetLoader flipY=true."""
    bm = bmesh.new()
    v_bl = bm.verts.new((-half_w, -half_l, z_height))
    v_br = bm.verts.new((half_w, -half_l, z_height))
    v_tr = bm.verts.new((half_w, half_l, z_height))
    v_tl = bm.verts.new((-half_w, half_l, z_height))
    face = bm.faces.new((v_bl, v_br, v_tr, v_tl))

    uv_layer = bm.loops.layers.uv.new("UVMap")
    uvs = [(0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)]
    for loop, uv in zip(face.loops, uvs):
        loop[uv_layer].uv = uv

    return _finish_bm_mesh(name, bm, mat, parent)


# ---------------------------------------------------------------------------
# Component Builders
# ---------------------------------------------------------------------------
def build_flipper(
    name: str,
    side_dir: int,
    f_def: dict,
    mat_body: bpy.types.Material,
    mat_rubber: bpy.types.Material,
    mat_chrome: bpy.types.Material,
    parent: bpy.types.Object,
) -> None:
    """Authentic Space Cadet red-outlined silver/white tapered flipper bat (32-seg smooth rounded arcs)."""
    pivot = create_empty(
        name,
        location=pf_to_blender(f_def["pivotX"], f_def["pivotY"], 0.0),
        parent=parent,
    )

    length = f_def["length"]
    base_r = f_def["baseRadius"]
    tip_r = f_def["tipRadius"]
    height = 0.023

    def make_hull_pts(scale_r: float) -> list[tuple[float, float]]:
        pts: list[tuple[float, float]] = []
        steps = 16  # 16 base + 16 tip = 32 radial cylinder segments!
        br = base_r * scale_r
        tr = tip_r * scale_r
        for i in range(steps + 1):
            t = i / steps
            a = math.pi * 0.5 + t * math.pi if side_dir == 1 else -math.pi * 0.5 + t * math.pi
            pts.append((math.cos(a) * br, math.sin(a) * br))
        for i in range(steps + 1):
            t = i / steps
            a = -math.pi * 0.5 + t * math.pi if side_dir == 1 else math.pi * 0.5 + t * math.pi
            pts.append((side_dir * length + math.cos(a) * tr, math.sin(a) * tr))
        return pts

    # Iconic bright Space Cadet crimson #DE1918 rubber bumper trim (exact physics hull!)
    create_beveled_prism_from_pf2d(
        f"{name}_Rubber",
        make_hull_pts(1.0),
        z_bottom=0.0018,
        height=height - 0.002,
        mat=mat_rubber,
        bevel=0.0024,
        bevel_segments=3,
        parent=pivot,
    )

    # Crisp silver-white tapered Space Cadet inner bat plate
    create_beveled_prism_from_pf2d(
        f"{name}_Body",
        make_hull_pts(0.70),
        z_bottom=0.001,
        height=height + 0.0038,
        mat=mat_body,
        bevel=0.0024,
        bevel_segments=3,
        parent=pivot,
    )

    # Sleek 32-seg chrome pivot collar + center spine accent
    bm_hw = bmesh.new()
    _add_cyl_to_bm(
        bm_hw,
        base_r * 0.44,
        base_r * 0.38,
        height + 0.0062,
        (0.0, 0.0, (height + 0.0062) * 0.5),
        segments=32,
        bevel_top=0.0014,
        cap_bottom=False,
    )
    _add_box_to_bm(
        bm_hw,
        (length * 0.62, 0.0036, 0.0022),
        (side_dir * length * 0.47, 0.0, height + 0.0046),
        bevel=0.0007,
        bevel_segments=2,
        smooth=True,
    )
    _finish_bm_mesh(f"{name}_ChromeHardware", bm_hw, mat_chrome, pivot)


def build_elevated_ramp_and_launch_deck(
    spec: dict,
    mat_ramp_deck: bpy.types.Material,
    mat_ramp_stripe: bpy.types.Material,
    mat_ramp_rail: bpy.types.Material,
    mat_launch_deck: bpy.types.Material,
    mat_launch_wall: bpy.types.Material,
    mat_crimson: bpy.types.Material,
    mat_dark: bpy.types.Material,
    mat_chrome: bpy.types.Material,
    parent: bpy.types.Object,
) -> None:
    """Build sweeping purple chevron Launch Ramp, 3 yellow approach Ramp_LED_0..2,
    and elevated purple LaunchDeck_Platform with cutout LaunchDeck_DropHole, curved walls,
    mini launch-lane dividers, and dark support pillars.
    """
    ramp_pts = sample_ramp_centerline(spec, samples_per_segment=12)
    half_w = spec["leftRamp"]["trackHalfWidth"]
    deck_thick = 0.0042
    wall_h = 0.022
    wall_t = 0.0038
    wall_c = 0.0009

    def add_ribbon_to_bm(bm: bmesh.types.BMesh, cross_section_fn) -> None:
        sub = bmesh.new()
        rings = []
        for i, p in enumerate(ramp_pts):
            prev_p = ramp_pts[max(0, i - 1)]
            next_p = ramp_pts[min(len(ramp_pts) - 1, i + 1)]
            tx = next_p["x"] - prev_p["x"]
            ty = next_p["y"] - prev_p["y"]
            tlen = math.hypot(tx, ty) or 1.0
            nx = -ty / tlen
            ny = tx / tlen

            ring_verts = []
            for lateral, z_off in cross_section_fn(i):
                px = p["x"] + nx * lateral
                py = p["y"] + ny * lateral
                pz = p["height"] + z_off
                ring_verts.append(sub.verts.new(pf_to_blender(px, py, pz)))
            rings.append(ring_verts)

        n_profile = len(rings[0])
        for i in range(len(rings) - 1):
            r0 = rings[i]
            r1 = rings[i + 1]
            for j in range(n_profile):
                jn = (j + 1) % n_profile
                f = sub.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
                f.smooth = True

        sub.faces.new(list(reversed(rings[0]))).smooth = False
        sub.faces.new(rings[-1]).smooth = False
        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        _merge_bm(bm, sub)
        sub.free()

    def build_ribbon(name: str, cross_section_fn, mat: bpy.types.Material) -> bpy.types.Object:
        bm = bmesh.new()
        add_ribbon_to_bm(bm, cross_section_fn)
        return _finish_bm_mesh(name, bm, mat, parent, smooth_angle=0.78)

    # 1. Sweeping curved purple Launch Ramp surface (`Ramp_Left_Deck`)
    # Tiny +0.0004 z-lift ensures zero Z-fighting where ramp merges onto LaunchDeck_Platform
    build_ribbon(
        "Ramp_Left_Deck",
        lambda _i: [
            (-half_w, 0.0004),
            (half_w, 0.0004),
            (half_w, -deck_thick + 0.0004),
            (-half_w, -deck_thick + 0.0004),
        ],
        mat_ramp_deck,
    )

    # 2. Iconic Space Cadet diagonal lavender chevron stripes right across the ramp deck! (`Ramp_Left_Stripes`)
    bm_chevrons = bmesh.new()
    for i in range(2, len(ramp_pts) - 3, 5):
        p0 = ramp_pts[i]
        p1 = ramp_pts[min(len(ramp_pts) - 1, i + 1)]
        prev_p = ramp_pts[max(0, i - 1)]
        tx = p1["x"] - prev_p["x"]
        ty = p1["y"] - prev_p["y"]
        tz = p1["height"] - prev_p["height"]
        tlen = math.hypot(tx, ty) or 1.0
        utx, uty = tx / tlen, ty / tlen
        nx, ny = -uty, utx
        slope_z = tz / tlen

        stripe_w = 0.0085
        tip_adv = 0.0105  # V-chevron point forward along travel direction
        lat = half_w * 0.94
        z_lift = 0.0016

        def chev_pt(along: float, lateral: float) -> Vector:
            px = p0["x"] + utx * along + nx * lateral
            py = p0["y"] + uty * along + ny * lateral
            pz = max(0.001, p0["height"] + slope_z * along + z_lift)
            return Vector(pf_to_blender(px, py, pz))

        # Left wing & right wing of chevron V
        v_lb = bm_chevrons.verts.new(chev_pt(-stripe_w * 0.5, -lat))
        v_lf = bm_chevrons.verts.new(chev_pt(stripe_w * 0.5, -lat))
        v_cb = bm_chevrons.verts.new(chev_pt(tip_adv - stripe_w * 0.5, 0.0))
        v_cf = bm_chevrons.verts.new(chev_pt(tip_adv + stripe_w * 0.5, 0.0))
        v_rb = bm_chevrons.verts.new(chev_pt(-stripe_w * 0.5, lat))
        v_rf = bm_chevrons.verts.new(chev_pt(stripe_w * 0.5, lat))

        # Create thin 3D extruded chevron caps
        f_l = bm_chevrons.faces.new((v_lb, v_cb, v_cf, v_lf))
        f_r = bm_chevrons.faces.new((v_cb, v_rb, v_rf, v_cf))
        f_l.smooth = False
        f_r.smooth = False
    bmesh.ops.recalc_face_normals(bm_chevrons, faces=bm_chevrons.faces)
    _finish_bm_mesh("Ramp_Left_Stripes", bm_chevrons, mat_ramp_stripe, parent)

    # 3. Smooth raised beveled purple ramp guard rails (`Ramp_Left_RailLeft`, `Ramp_Left_RailRight`)
    build_ribbon(
        "Ramp_Left_RailLeft",
        lambda _i: [
            (half_w, -deck_thick),
            (half_w + wall_t, -deck_thick),
            (half_w + wall_t, wall_h - wall_c),
            (half_w + wall_t - wall_c, wall_h),
            (half_w + wall_c, wall_h),
            (half_w, wall_h - wall_c),
        ],
        mat_ramp_rail,
    )
    build_ribbon(
        "Ramp_Left_RailRight",
        lambda _i: [
            (-half_w - wall_t, -deck_thick),
            (-half_w, -deck_thick),
            (-half_w, wall_h - wall_c),
            (-half_w - wall_c, wall_h),
            (-half_w - wall_t + wall_c, wall_h),
            (-half_w - wall_t, wall_h - wall_c),
        ],
        mat_ramp_rail,
    )

    # Sleek beveled chrome ramp rail top trim + smooth cylindrical stanchions under the elevated ramp curve
    bm_ramp_hw = bmesh.new()
    hw_c = 0.0007
    add_ribbon_to_bm(
        bm_ramp_hw,
        lambda _i: [
            (half_w - 0.0005, wall_h),
            (half_w + wall_t + 0.0006, wall_h),
            (half_w + wall_t + 0.0006, wall_h + 0.0028 - hw_c),
            (half_w + wall_t + 0.0006 - hw_c, wall_h + 0.0028),
            (half_w - 0.0005 + hw_c, wall_h + 0.0028),
            (half_w - 0.0005, wall_h + 0.0028 - hw_c),
        ],
    )
    add_ribbon_to_bm(
        bm_ramp_hw,
        lambda _i: [
            (-half_w - wall_t - 0.0006, wall_h),
            (-half_w + 0.0005, wall_h),
            (-half_w + 0.0005, wall_h + 0.0028 - hw_c),
            (-half_w + 0.0005 - hw_c, wall_h + 0.0028),
            (-half_w - wall_t - 0.0006 + hw_c, wall_h + 0.0028),
            (-half_w - wall_t - 0.0006, wall_h + 0.0028 - hw_c),
        ],
    )
    for frac in (0.34, 0.58):
        pt = ramp_pts[min(len(ramp_pts) - 1, int(frac * (len(ramp_pts) - 1)))]
        h = pt["height"]
        if h > 0.015:
            _add_cyl_to_bm(
                bm_ramp_hw,
                0.0042,
                0.0036,
                h,
                pf_to_blender(pt["x"], pt["y"], h * 0.5 - 0.002),
                segments=24,
                cap_bottom=False,
                cap_top=False,
            )
    _finish_bm_mesh("Ramp_Left_ChromeHardware", bm_ramp_hw, mat_chrome, parent, smooth_angle=0.78)

    # 4. 3 Bright Yellow Triangular Reflex/Approach Chevrons leading into Launch Ramp mouth (`Ramp_LED_0..2`)
    chevrons = [(-0.104, 0.094), (-0.100, 0.069), (-0.093, 0.044)]
    bm_ramp_bezels = bmesh.new()
    angle = -0.22
    ca, sa = math.cos(angle), math.sin(angle)
    raw_bezel = [(0.0, -0.0135), (-0.0115, 0.0095), (0.0115, 0.0095)]
    raw_led = [(0.0, -0.0108), (-0.0092, 0.0072), (0.0092, 0.0072)]
    for c_idx, (cx, cy) in enumerate(chevrons):
        mat_led = make_pbr_material(
            f"Ramp_LED_Mat_{c_idx}",
            (1.0, 0.90, 0.24, 1.0),
            roughness=0.22,
            metallic=0.04,
            emissive_color=(1.0, 0.78, 0.08, 1.0),
            emissive_strength=0.72,
        )
        pts_b = [(cx + rx * ca - ry * sa, cy + rx * sa + ry * ca) for rx, ry in raw_bezel]
        _add_prism_pf2d_to_bm(bm_ramp_bezels, pts_b, z_bottom=0.0008, height=0.0020, bevel=0.0005)
        pts_l = [(rx * ca - ry * sa, rx * sa + ry * ca) for rx, ry in raw_led]
        _create_centered_prism_local(
            f"Ramp_LED_{c_idx}",
            pts_l,
            height=0.0034,
            location=pf_to_blender(cx, cy, 0.0026),
            mat=mat_led,
            bevel=0.0007,
            parent=parent,
        )
    _finish_bm_mesh("Ramp_LEDBezels", bm_ramp_bezels, mat_dark, parent)

    # 4b. Red Circular "Mission Active" Lamp (`MissionActive_LED`) at Launch Ramp entrance
    ma = spec["missionActiveLed"]
    mat_ma = make_pbr_material(
        "MissionActiveLEDMat",
        (0.96, 0.08, 0.14, 1.0),
        roughness=0.18,
        metallic=0.05,
        emissive_color=(1.0, 0.10, 0.18, 1.0),
        emissive_strength=0.82,
    )
    _create_opt_cyl(
        "MissionActive_LED",
        0.0088,
        0.0072,
        0.0038,
        pf_to_blender(ma["x"], ma["y"], 0.0024),
        mat_ma,
        segments=24,
        bevel_top=0.0009,
        cap_bottom=False,
        parent=parent,
    )
    bm_ma_bezel = bmesh.new()
    _add_cyl_to_bm(
        bm_ma_bezel,
        0.0108,
        0.0100,
        0.0020,
        pf_to_blender(ma["x"], ma["y"], 0.0010),
        segments=24,
        cap_bottom=False,
    )
    _finish_bm_mesh("MissionActive_LEDBezel", bm_ma_bezel, mat_dark, parent)

    # 5. Elevated Purple Launch Mini-Deck (`LaunchDeck_Platform`) with real 32-seg circular cutout!
    ld = spec["launchDeck"]
    launch_h = ld["height"]  # 0.044
    outline = [(p["x"], p["y"]) for p in ld["outline"]]
    dh = ld["dropHole"]
    dh_x, dh_y = dh["x"], dh["y"]  # (-0.21, 0.238)
    hole_r = 0.0148
    hole_segs = 32
    half_hole = hole_segs // 2
    deck_t = 0.0052

    bm_ld = bmesh.new()
    outer_v = [bm_ld.verts.new((px, -py, 0.0)) for px, py in outline]
    # Hole ring vertices: k=0 is rightmost (+x), k=half_hole is leftmost (-x)
    hole_v = [
        bm_ld.verts.new((dh_x + hole_r * math.cos(2.0 * math.pi * k / hole_segs), -(dh_y + hole_r * math.sin(2.0 * math.pi * k / hole_segs)), 0.0))
        for k in range(hole_segs)
    ]

    # Lower horseshoe face wrapping around bottom of Drop Hole
    lower_loop = [outer_v[2], outer_v[3], outer_v[4], outer_v[5]] + hole_v[0 : half_hole + 1]
    # Upper main platform face wrapping around top of Drop Hole
    upper_loop = [outer_v[5], outer_v[6], outer_v[7], outer_v[8], outer_v[0], outer_v[1], outer_v[2]] + hole_v[half_hole:] + [hole_v[0]]
    f_low = bm_ld.faces.new(lower_loop)
    f_up = bm_ld.faces.new(upper_loop)
    bm_ld.normal_update()
    for f in (f_low, f_up):
        if f.normal.z < 0.0:
            f.normal_flip()

    # Extrude region downward by -deck_t (preserves clean circular cutout & zero internal seam wall!)
    ext = bmesh.ops.extrude_face_region(bm_ld, geom=[f_low, f_up])
    ext_verts = [e for e in ext["geom"] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm_ld, verts=ext_verts, vec=(0.0, 0.0, -deck_t))
    bmesh.ops.recalc_face_normals(bm_ld, faces=bm_ld.faces)
    # Triangulate top/bottom ngons cleanly so glTF rendering is 100% artifact-free
    ngons = [f for f in bm_ld.faces if len(f.verts) > 4]
    if ngons:
        bmesh.ops.triangulate(bm_ld, faces=ngons)
    for f in bm_ld.faces:
        f.smooth = abs(f.normal.z) < 0.5

    _finish_bm_mesh(
        "LaunchDeck_Platform",
        bm_ld,
        mat_launch_deck,
        parent,
        location=(0.0, 0.0, launch_h),
    )

    # 6. Dark Recessed Circular Funnel (`LaunchDeck_DropHole`) at exact dropHole coords!
    bm_dh = bmesh.new()
    _add_cyl_to_bm(
        bm_dh,
        hole_r * 0.88,
        hole_r * 1.0,
        0.028,
        (0.0, 0.0, -0.0135),
        segments=32,
        cap_bottom=True,
        cap_top=False,
    )
    # Smooth 32-seg dark bevel collar lip around the drop hole opening
    rim_profile = [(hole_r + 0.0028, 0.0), (hole_r + 0.0022, 0.0022), (hole_r, 0.0022), (hole_r, -0.001)]
    rim_rings = [
        [
            bm_dh.verts.new((pr * math.cos(2.0 * math.pi * k / 32), pr * math.sin(2.0 * math.pi * k / 32), pz))
            for k in range(32)
        ]
        for pr, pz in rim_profile
    ]
    for ri in range(3):
        r0, r1 = rim_rings[ri], rim_rings[ri + 1]
        for k in range(32):
            kn = (k + 1) % 32
            bm_dh.faces.new((r0[k], r0[kn], r1[kn], r1[k])).smooth = ri != 1
    bmesh.ops.recalc_face_normals(bm_dh, faces=bm_dh.faces)
    _finish_bm_mesh(
        "LaunchDeck_DropHole",
        bm_dh,
        mat_dark,
        parent,
        location=pf_to_blender(dh_x, dh_y, launch_h),
    )

    # 7. Smooth Curved Raised Purple Perimeter Walls around Launch Deck (open at top entry from Launch Ramp!)
    bm_ld_walls = bmesh.new()
    _add_continuous_rail_pf2d_to_bm(
        bm_ld_walls,
        _fillet_polyline_pf2d(outline, fillet_r=0.014, arc_steps=6),
        radius=0.0036,
        height=0.020,
        z_bottom=launch_h - 0.002,
        cap_segs=8,
    )
    _finish_bm_mesh("LaunchDeck_Walls", bm_ld_walls, mat_launch_wall, parent, smooth_angle=0.78)

    # 8. 2 Mini Launch-Lane Dividers (`launchDeck.laneDividers`) in vivid Space Cadet crimson!
    bm_ld_divs = bmesh.new()
    for div in ld["laneDividers"]:
        _add_continuous_rail_pf2d_to_bm(
            bm_ld_divs,
            [(div["x"], div["yTop"]), (div["x"], div["yBottom"])],
            radius=div["radius"],
            height=0.017,
            z_bottom=launch_h,
            cap_segs=8,
        )
    _finish_bm_mesh("LaunchDeck_LaneDividers", bm_ld_divs, mat_crimson, parent)

    # 9. Sleek Dark Support Pillars underneath Launch Deck
    bm_ld_supports = bmesh.new()
    pillar_coords = [
        (-0.268, 0.010),
        (-0.268, 0.130),
        (-0.234, 0.246),
        (-0.186, 0.246),
        (-0.150, 0.164),
        (-0.150, 0.044),
    ]
    pillar_h = launch_h - deck_t + 0.001
    for px_p, py_p in pillar_coords:
        _add_cyl_to_bm(
            bm_ld_supports,
            0.0046,
            0.0040,
            pillar_h,
            pf_to_blender(px_p, py_p, pillar_h * 0.5),
            segments=20,
            cap_bottom=False,
            cap_top=False,
        )
    _finish_bm_mesh("LaunchDeck_Supports", bm_ld_supports, mat_dark, parent)


def build_hyperspace_assembly(
    spec: dict,
    mat_gunmetal: bpy.types.Material,
    mat_crimson: bpy.types.Material,
    mat_dark: bpy.types.Material,
    parent: bpy.types.Object,
) -> None:
    """Build iconic curved Space Cadet Hyperspace Chute Hood (`Hyperspace_Hood`),
    crimson edge trim, kickout pocket, and 4 glowing royal-blue bars (`Hyperspace_LED_0..3`).
    """
    hs = spec["kickouts"]["hyperspace"]
    islands_by_id = {g["id"]: g for g in spec["guideIslands"]}
    inner_pts = _catmull_subdivide_pf2d([(p["x"], p["y"]) for p in islands_by_id["hyperspace_inner_wall"]["points"]], 5)
    outer_pts = _catmull_subdivide_pf2d([(p["x"], p["y"]) for p in islands_by_id["hyperspace_outer_guide"]["points"]], 5)

    # Interpolate smooth paired stations along the Hyperspace corridor
    def sample_poly(pts: list[Tuple[float, float]], n: int) -> list[Tuple[float, float]]:
        out = []
        for k in range(n):
            u = k / (n - 1) * (len(pts) - 1)
            i = min(len(pts) - 2, int(u))
            f = u - i
            out.append((pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f))
        return out

    n_st = 21
    in_s = sample_poly(inner_pts, n_st)
    out_s = sample_poly(outer_pts, n_st)

    # Hyperspace_Hood: curved dark-steel tunnel side rails + arched ribs between the 4 LED windows + top cap
    bm_hood = bmesh.new()
    arch_z_base = 0.030
    arch_z_top = 0.039
    rib_thick = 0.0045

    # Side roof rails hugging inner & outer guide walls (forming open-window tunnel frame!)
    _add_continuous_rail_pf2d_to_bm(bm_hood, in_s, radius=0.0055, height=0.0085, z_bottom=arch_z_base, cap_segs=6)
    _add_continuous_rail_pf2d_to_bm(bm_hood, out_s, radius=0.0055, height=0.0085, z_bottom=arch_z_base, cap_segs=6)

    # Smooth curved roof cap over the top Hyperspace Kickout bay (top 25% of stations)
    for k in range(5):
        ix0, iy0 = in_s[k]
        ox0, oy0 = out_s[k]
        ix1, iy1 = in_s[k + 1]
        ox1, oy1 = out_s[k + 1]
        mx0, my0 = (ix0 + ox0) * 0.5, (iy0 + oy0) * 0.5
        mx1, my1 = (ix1 + ox1) * 0.5, (iy1 + oy1) * 0.5

        pts_band = [
            (ix0, -iy0, arch_z_base + 0.004),
            (mx0, -my0, arch_z_top + 0.005),
            (ox0, -oy0, arch_z_base + 0.004),
            (ox1, -oy1, arch_z_base + 0.004),
            (mx1, -my1, arch_z_top + 0.005),
            (ix1, -iy1, arch_z_base + 0.004),
        ]
        v_top = [bm_hood.verts.new(p) for p in pts_band]
        v_bot = [bm_hood.verts.new((p[0], p[1], p[2] - 0.0042)) for p in pts_band]
        bm_hood.faces.new((v_top[0], v_top[1], v_top[4], v_top[5])).smooth = True
        bm_hood.faces.new((v_top[1], v_top[2], v_top[3], v_top[4])).smooth = True
        bm_hood.faces.new((v_bot[5], v_bot[4], v_bot[1], v_bot[0])).smooth = True
        bm_hood.faces.new((v_bot[4], v_bot[3], v_bot[2], v_bot[1])).smooth = True
        bm_hood.faces.new((v_bot[0], v_bot[1], v_top[1], v_top[0])).smooth = False
        bm_hood.faces.new((v_bot[1], v_bot[2], v_top[2], v_top[1])).smooth = False
        bm_hood.faces.new((v_bot[4], v_bot[5], v_top[5], v_top[4])).smooth = False
        bm_hood.faces.new((v_bot[3], v_bot[4], v_top[4], v_top[3])).smooth = False

    # 5 arched dark-steel tunnel cross-ribs framing the 4 glowing Hyperspace LED windows!
    for frac in (0.25, 0.50, 0.625, 0.875, 1.0):
        st_idx = min(n_st - 1, int(round(frac * (n_st - 1))))
        ix, iy = in_s[st_idx]
        ox, oy = out_s[st_idx]
        dx, dy = ox - ix, oy - iy
        span = math.hypot(dx, dy)
        ang = math.atan2(-dy, dx)
        mx, my = (ix + ox) * 0.5, (iy + oy) * 0.5
        _add_box_to_bm(
            bm_hood,
            (span + 0.006, 0.011, rib_thick),
            pf_to_blender(mx, my, arch_z_top),
            rotation=(0.0, 0.0, ang),
            bevel=0.0012,
            bevel_segments=2,
            smooth=True,
        )

    bmesh.ops.recalc_face_normals(bm_hood, faces=bm_hood.faces)
    _finish_bm_mesh("Hyperspace_Hood", bm_hood, mat_gunmetal, parent, smooth_angle=0.78)

    # Crimson Space Cadet trim strips crowning both sides of the Hyperspace Hood!
    bm_hs_trim = bmesh.new()
    _add_continuous_rail_pf2d_to_bm(bm_hs_trim, in_s, radius=0.0028, height=0.0036, z_bottom=arch_z_base + 0.0085, cap_segs=6)
    _add_continuous_rail_pf2d_to_bm(bm_hs_trim, out_s, radius=0.0028, height=0.0036, z_bottom=arch_z_base + 0.0085, cap_segs=6)
    _finish_bm_mesh("Hyperspace_HoodTrim", bm_hs_trim, mat_crimson, parent, smooth_angle=0.78)

    # Dark recessed kickout pocket at top of Hyperspace Chute + bezels for 4 LED bars
    bm_hs_dark = bmesh.new()
    _add_cyl_to_bm(
        bm_hs_dark,
        hs["captureRadius"] * 0.92,
        hs["captureRadius"] * 0.92,
        0.0022,
        pf_to_blender(hs["x"], hs["y"], 0.0011),
        segments=28,
        cap_bottom=False,
    )

    led_pts = hs["ledPositions"]
    for i, pos in enumerate(led_pts):
        p_prev = led_pts[max(0, i - 1)]
        p_next = led_pts[min(len(led_pts) - 1, i + 1)]
        tx = p_next["x"] - p_prev["x"]
        ty = p_next["y"] - p_prev["y"]
        # Rotate bar perpendicular to chute flow direction
        bar_ang = math.atan2(-ty, tx) + math.pi * 0.5

        _add_box_to_bm(
            bm_hs_dark,
            (0.036, 0.015, 0.0022),
            pf_to_blender(pos["x"], pos["y"], 0.0011),
            rotation=(0.0, 0.0, bar_ang),
        )
        mat_hs_led = make_pbr_material(
            f"HyperspaceLEDMat_{i}",
            (0.18, 0.62, 1.0, 1.0),
            roughness=0.20,
            metallic=0.06,
            emissive_color=(0.08, 0.52, 1.0, 1.0),
            emissive_strength=0.82,
        )
        _create_jewel_bar(
            f"Hyperspace_LED_{i}",
            0.031,
            0.0105,
            0.0040,
            pf_to_blender(pos["x"], pos["y"], 0.0028),
            mat_hs_led,
            rotation=(0.0, 0.0, bar_ang),
            parent=parent,
        )

    # 5-Second Hyperspace Reflex Shot Lamp (`Hyperspace_ReflexLED`) at chute entrance
    ref_pos = hs["reflexLedPos"]
    _add_cyl_to_bm(
        bm_hs_dark,
        0.0098,
        0.0092,
        0.0020,
        pf_to_blender(ref_pos["x"], ref_pos["y"], 0.0010),
        segments=24,
        cap_bottom=False,
    )
    mat_hs_ref = make_pbr_material(
        "HyperspaceReflexLEDMat",
        (1.0, 0.88, 0.28, 1.0),
        roughness=0.18,
        metallic=0.05,
        emissive_color=(1.0, 0.84, 0.22, 1.0),
        emissive_strength=0.82,
    )
    _create_opt_cyl(
        "Hyperspace_ReflexLED",
        0.0080,
        0.0066,
        0.0036,
        pf_to_blender(ref_pos["x"], ref_pos["y"], 0.0024),
        mat_hs_ref,
        segments=24,
        bevel_top=0.0008,
        cap_bottom=False,
        parent=parent,
    )

    # 3 Hyperspace Approach Chevron Chase Lights (`Hyperspace_ChaseLED_0..2`)
    chase_pts = hs["chaseLedPositions"]
    hs_chev_ang = 0.34  # point up-right toward Hyperspace chute mouth
    hca, hsa = math.cos(hs_chev_ang), math.sin(hs_chev_ang)
    hs_raw_b = [(0.0, -0.0110), (-0.0092, 0.0078), (0.0092, 0.0078)]
    hs_raw_l = [(0.0, -0.0088), (-0.0074, 0.0058), (0.0074, 0.0058)]
    for c_idx, c_pos in enumerate(chase_pts):
        cx, cy = c_pos["x"], c_pos["y"]
        mat_hc = make_pbr_material(
            f"HyperspaceChaseLEDMat_{c_idx}",
            (0.14, 0.82, 1.0, 1.0),
            roughness=0.20,
            metallic=0.05,
            emissive_color=(0.10, 0.84, 1.0, 1.0),
            emissive_strength=0.80,
        )
        pts_b = [(cx + rx * hca - ry * hsa, cy + rx * hsa + ry * hca) for rx, ry in hs_raw_b]
        _add_prism_pf2d_to_bm(bm_hs_dark, pts_b, z_bottom=0.0008, height=0.0018, bevel=0.0004)
        pts_l = [(rx * hca - ry * hsa, rx * hsa + ry * hca) for rx, ry in hs_raw_l]
        _create_centered_prism_local(
            f"Hyperspace_ChaseLED_{c_idx}",
            pts_l,
            height=0.0032,
            location=pf_to_blender(cx, cy, 0.0024),
            mat=mat_hc,
            bevel=0.0006,
            parent=parent,
        )

    _finish_bm_mesh("Hyperspace_LEDBezels", bm_hs_dark, mat_dark, parent)


# ---------------------------------------------------------------------------
# Main Playfield Builder
# ---------------------------------------------------------------------------
def build_playfield_parts() -> None:
    reset_scene()
    spec = load_table_spec()
    colors = STYLE["colors"]
    rough = STYLE["roughness"]

    pf_w = spec["width"]
    pf_l = spec["length"]
    pf_hw = spec["halfWidth"]
    pf_hl = spec["halfLength"]
    launch_h = spec["launchDeck"]["height"]

    # Iconic Space Cadet Stylized Diorama PBR Materials (deep rich saturation for crisp contrast!)
    mat_deck = make_pbr_material("PF_Deck", colors["playfield_deck"], roughness=0.46, metallic=0.04)
    mat_art_deck = make_pbr_material("PF_ArtDeck", colors["playfield_deck"], roughness=0.46, metallic=0.02)
    mat_rail = make_pbr_material("PF_RailMetal", (0.58, 0.65, 0.78, 1.0), roughness=0.26, metallic=0.84)
    mat_chrome = make_pbr_material("PF_Chrome", colors["chrome_metal"], roughness=0.20, metallic=0.94)
    mat_gunmetal = make_pbr_material("PF_Gunmetal", (0.045, 0.055, 0.095, 1.0), roughness=0.38, metallic=0.68)
    mat_copper = make_pbr_material("PF_Copper", (0.48, 0.22, 0.09, 1.0), roughness=0.34, metallic=0.76)
    mat_dark = make_pbr_material("PF_Dark", (0.016, 0.020, 0.038, 1.0), roughness=0.52, metallic=0.24)
    mat_obsidian = make_pbr_material("PF_Obsidian", (0.004, 0.006, 0.012, 1.0), roughness=0.74, metallic=0.08)
    mat_navy_satin = make_pbr_material("PF_NavySatin", (0.012, 0.022, 0.072, 1.0), roughness=0.38, metallic=0.10)
    # Iconic Space Cadet Crimson #DE1918 (deep rich sRGB->linear red)
    mat_crimson = make_pbr_material("PF_SpaceCadetCrimson", hex_int_to_rgba(0xDE1918), roughness=0.32, metallic=0.08)
    mat_white = make_pbr_material("PF_CeramicWhite", (0.92, 0.94, 0.98, 1.0), roughness=0.28, metallic=0.06)
    mat_silver_bat = make_pbr_material("PF_FlipperSilver", (0.86, 0.90, 0.96, 1.0), roughness=0.24, metallic=0.38)
    mat_flipper_rubber = make_pbr_material("PF_FlipperRubber", hex_int_to_rgba(0xDE1918), roughness=rough["rubber"], metallic=0.02)
    # Elevated Purple Launch Ramp & Launch Mini-Deck (deep vivid Space Cadet purple contrast!)
    mat_ramp_deck = make_pbr_material(
        "PF_RampDeck",
        hex_int_to_rgba(0x4E2B96),
        roughness=0.26,
        metallic=0.10,
        emissive_color=hex_int_to_rgba(0x28105C),
        emissive_strength=0.14,
        alpha=0.80,
    )
    mat_ramp_stripe = make_pbr_material(
        "PF_RampStripe",
        hex_int_to_rgba(0x9E7CE0),
        roughness=0.28,
        metallic=0.10,
        emissive_color=hex_int_to_rgba(0x52329A),
        emissive_strength=0.14,
    )
    mat_ramp_rail = make_pbr_material("PF_RampRail", hex_int_to_rgba(0x261448), roughness=0.34, metallic=0.20)
    mat_launch_deck = make_pbr_material("PF_LaunchDeck", hex_int_to_rgba(0x6D46B8), roughness=0.36, metallic=0.06)
    mat_launch_wall = make_pbr_material("PF_LaunchWall", hex_int_to_rgba(0x28164C), roughness=0.38, metallic=0.18)
    mat_steel_ball = make_pbr_material("PF_SteelBall", colors["steel_ball"], roughness=rough["steel_ball"], metallic=0.98)

    root = create_empty("Playfield_Parts_Root")

    # -----------------------------------------------------------------------
    # 1. Playfield Substrate + Planar UV-Mapped Art Deck (`Playfield_ArtDeck`)
    # -----------------------------------------------------------------------
    _create_opt_box(
        "Playfield_Board",
        (pf_w + 0.012, pf_l + 0.02, 0.022),
        pf_to_blender(0.0, 0.0, -0.011),
        mat_deck,
        bevel=0.003,
        bevel_segments=1,
        parent=root,
    )
    create_uv_art_deck("Playfield_ArtDeck", pf_hw, pf_hl, 0.0006, mat_art_deck, parent=root)

    # -----------------------------------------------------------------------
    # 2. Concentric Center Medallion LED Rings (16 Outer Blue + 9 Inner Orange)
    #    + GravityWell_CoreLED at exact centerRings.centerX, centerY!
    # -----------------------------------------------------------------------
    cr = spec["centerRings"]
    gwx, gwy = cr["centerX"], cr["centerY"]  # (-0.025, 0.165)
    bm_center_bezels = bmesh.new()

    # 16 Outer Royal-Blue Progress LEDs (`CenterRingLED_0..15`)
    outer_n = cr["outerCount"]
    outer_r = cr["outerRadius"]
    for i in range(outer_n):
        ang = (i / outer_n) * 2.0 * math.pi - math.pi * 0.5
        lx = gwx + math.cos(ang) * outer_r
        ly = gwy + math.sin(ang) * outer_r
        mat_outer_led = make_pbr_material(
            f"CenterRingLEDMat_{i}",
            (0.025, 0.14, 0.92, 1.0),
            roughness=0.20,
            metallic=0.05,
            emissive_color=(0.04, 0.22, 1.0, 1.0),
            emissive_strength=0.52,
        )
        _create_opt_cyl(
            f"CenterRingLED_{i}",
            0.0076,
            0.0056,
            0.0036,
            pf_to_blender(lx, ly, 0.0022),
            mat_outer_led,
            segments=24,
            cap_bottom=False,
            parent=root,
        )
        _add_cyl_to_bm(
            bm_center_bezels,
            0.0090,
            0.0084,
            0.0018,
            pf_to_blender(lx, ly, 0.0009),
            segments=24,
            cap_bottom=False,
            cap_top=False,
        )

    # 9 Inner Orange-Amber Rank LEDs (`InnerRingLED_0..8`)
    inner_n = cr["innerCount"]
    inner_r = cr["innerRadius"]
    for i in range(inner_n):
        ang = (i / inner_n) * 2.0 * math.pi - math.pi * 0.5
        lx = gwx + math.cos(ang) * inner_r
        ly = gwy + math.sin(ang) * inner_r
        mat_inner_led = make_pbr_material(
            f"InnerRingLEDMat_{i}",
            (0.92, 0.24, 0.015, 1.0),
            roughness=0.20,
            metallic=0.05,
            emissive_color=(1.0, 0.30, 0.015, 1.0),
            emissive_strength=0.56,
        )
        _create_opt_cyl(
            f"InnerRingLED_{i}",
            0.0072,
            0.0054,
            0.0036,
            pf_to_blender(lx, ly, 0.0022),
            mat_inner_led,
            segments=24,
            cap_bottom=False,
            parent=root,
        )
        _add_cyl_to_bm(
            bm_center_bezels,
            0.0086,
            0.0080,
            0.0018,
            pf_to_blender(lx, ly, 0.0009),
            segments=24,
            cap_bottom=False,
            cap_top=False,
        )

    # Gravity Well Core LED (`GravityWell_CoreLED`) at (gravityWell.x, 0.0028, gravityWell.y)
    gw_spec = spec["kickouts"]["gravityWell"]
    mat_gw_core = make_pbr_material(
        "GravityWellCoreLEDMat",
        (0.86, 0.04, 0.06, 1.0),
        roughness=0.18,
        metallic=0.06,
        emissive_color=(0.98, 0.06, 0.08, 1.0),
        emissive_strength=0.72,
    )
    _create_opt_cyl(
        "GravityWell_CoreLED",
        0.0112,
        0.0092,
        0.0044,
        pf_to_blender(gw_spec["x"], gw_spec["y"], 0.0028),
        mat_gw_core,
        segments=32,
        bevel_top=0.0012,
        cap_bottom=False,
        parent=root,
    )
    _add_cyl_to_bm(
        bm_center_bezels,
        0.0136,
        0.0126,
        0.0024,
        pf_to_blender(gw_spec["x"], gw_spec["y"], 0.0012),
        segments=32,
        cap_bottom=False,
    )
    _finish_bm_mesh("CenterRingBezels", bm_center_bezels, mat_dark, root)

    # -----------------------------------------------------------------------
    # 3. Structural Guides: 72-Seg Smooth TopArch (+ crimson trim), Outer Walls,
    #    Shooter Chute Wireforms, Inlane/Bonus/Apron Guides, Guide Islands, Side Cheeks, 32-Seg Posts
    # -----------------------------------------------------------------------
    arch_pts_72 = build_top_arch_points(spec)  # Full 72-segment smooth arch!
    bm_top_arch = bmesh.new()
    _add_continuous_rail_pf2d_to_bm(bm_top_arch, arch_pts_72, 0.0055, 0.032, z_bottom=0.0, cap_segs=8)
    _finish_bm_mesh("Playfield_TopArch", bm_top_arch, mat_rail, root, smooth_angle=0.78)

    bm_outer_walls = bmesh.new()
    _add_continuous_rail_pf2d_to_bm(bm_outer_walls, [(-pf_hw, spec["topArch"]["centerY"]), (-pf_hw, pf_hl)], 0.0052, 0.032, cap_segs=6)
    _add_continuous_rail_pf2d_to_bm(bm_outer_walls, [(pf_hw, spec["topArch"]["centerY"]), (pf_hw, pf_hl)], 0.0052, 0.032, cap_segs=6)
    _finish_bm_mesh("Playfield_OuterWalls", bm_outer_walls, mat_rail, root, smooth_angle=0.78)

    ig = spec["inlaneGuides"]
    gate_pts = [(p["x"], p["y"]) for p in spec["shooterGate"]]
    bm_chrome_rails = bmesh.new()
    # Shooter lane divider + smooth round tubular wireform one-way gate (`bevel_resolution = 6`)
    _add_continuous_rail_pf2d_to_bm(
        bm_chrome_rails,
        [(spec["shooterDividerX"], pf_hl), (spec["shooterDividerX"], spec["shooterDividerTopY"])],
        spec["shooterDividerHalfThick"],
        0.031,
        cap_segs=6,
    )
    if len(gate_pts) >= 2:
        gx0, gy0 = gate_pts[0]
        gx1, gy1 = gate_pts[-1]
        gmx, gmy = (gx0 + gx1) * 0.5, (gy0 + gy1) * 0.5
        # Tubular steel wireform gate arch (`bevel_resolution=6`) + top hinge rod
        _add_wireform_tube_to_bm(
            bm_chrome_rails,
            [(gx0, gy0, 0.030), (gx1, gy1, 0.030)],
            radius=0.0022,
            resolution_u=8,
            bevel_resolution=6,
            use_bezier=False,
        )
        _add_wireform_tube_to_bm(
            bm_chrome_rails,
            [(gx0, gy0, 0.029), (gmx, gmy, 0.007), (gx1, gy1, 0.029)],
            radius=0.0018,
            resolution_u=14,
            bevel_resolution=6,
            use_bezier=True,
        )
    # Left divider, Left Bonus Lane divider, and Right divider with smooth filleted elbows!
    _add_continuous_rail_pf2d_to_bm(
        bm_chrome_rails,
        _fillet_polyline_pf2d([(p["x"], p["y"]) for p in ig["leftDivider"]], fillet_r=0.012, arc_steps=6),
        ig["railRadius"],
        0.025,
        cap_segs=8,
    )
    _add_continuous_rail_pf2d_to_bm(
        bm_chrome_rails,
        [(p["x"], p["y"]) for p in ig["leftBonusDivider"]],
        ig["railRadius"],
        0.025,
        cap_segs=8,
    )
    _add_continuous_rail_pf2d_to_bm(
        bm_chrome_rails,
        _fillet_polyline_pf2d([(p["x"], p["y"]) for p in ig["rightDivider"]], fillet_r=0.012, arc_steps=6),
        ig["railRadius"],
        0.025,
        cap_segs=8,
    )
    # Escape Chute smooth tubular chrome wireform bridge arch over shooter lane around y = 0.22
    esc_y = spec["skillShot"]["escapeCatchY"]
    _add_wireform_tube_to_bm(
        bm_chrome_rails,
        [(0.233, esc_y, 0.028), (0.254, esc_y, 0.0355), (0.275, esc_y, 0.028)],
        radius=0.0026,
        resolution_u=14,
        bevel_resolution=6,
        use_bezier=True,
    )
    _finish_bm_mesh("Playfield_ChromeRails", bm_chrome_rails, mat_chrome, root, smooth_angle=0.78)

    # Subtle copper-bronze raised chute side liners along Deployment/Shooter Chute
    bm_copper_trim = bmesh.new()
    _add_box_to_bm(bm_copper_trim, (0.003, 0.88, 0.004), pf_to_blender(0.2355, 0.095, 0.002), bevel=0.0005, bevel_segments=2, smooth=True)
    _add_box_to_bm(bm_copper_trim, (0.003, 0.88, 0.004), pf_to_blender(0.2745, 0.095, 0.002), bevel=0.0005, bevel_segments=2, smooth=True)
    _finish_bm_mesh("ShooterLane_CopperTrim", bm_copper_trim, mat_copper, root)

    # Iconic Space Cadet Crimson #DE1918 trim crowning TopArch, Apron Guides & Guide Islands!
    bm_crimson_trim = bmesh.new()
    _add_continuous_rail_pf2d_to_bm(bm_crimson_trim, arch_pts_72, 0.0034, 0.0048, z_bottom=0.0315, cap_segs=8)
    _add_continuous_rail_pf2d_to_bm(
        bm_crimson_trim,
        _fillet_polyline_pf2d([(p["x"], p["y"]) for p in ig["leftApron"]], fillet_r=0.014, arc_steps=6),
        0.0056,
        0.026,
        cap_segs=6,
    )
    _add_continuous_rail_pf2d_to_bm(
        bm_crimson_trim,
        _fillet_polyline_pf2d([(p["x"], p["y"]) for p in ig["rightApron"]], fillet_r=0.014, arc_steps=6),
        0.0056,
        0.026,
        cap_segs=6,
    )
    _add_continuous_rail_pf2d_to_bm(
        bm_crimson_trim,
        [(spec["shooterDividerX"], pf_hl), (spec["shooterDividerX"], spec["shooterDividerTopY"])],
        0.0028,
        0.0042,
        z_bottom=0.0305,
        cap_segs=6,
    )

    # 7 Interior Guide Islands: smooth Catmull-Rom curved steel walls + bold #DE1918 crimson top rail trim!
    bm_guide_islands = bmesh.new()
    for island in spec["guideIslands"]:
        raw_pts = [(p["x"], p["y"]) for p in island["points"]]
        if len(raw_pts) >= 4:
            pts = _catmull_subdivide_pf2d(raw_pts, samples_per_seg=5)
        elif len(raw_pts) == 3:
            pts = _fillet_polyline_pf2d(raw_pts, fillet_r=0.010, arc_steps=6)
        else:
            pts = raw_pts
        under_ramp = island["id"] in ("left_orbit_inner_wall", "under_ramp_guide")
        wall_h_gi = 0.0215 if under_ramp else 0.028
        trim_h_gi = 0.0034 if under_ramp else 0.0046
        _add_continuous_rail_pf2d_to_bm(bm_guide_islands, pts, island["radius"], wall_h_gi, cap_segs=8)
        _add_continuous_rail_pf2d_to_bm(
            bm_crimson_trim,
            pts,
            island["radius"] * 0.78,
            trim_h_gi,
            z_bottom=wall_h_gi - 0.0005,
            cap_segs=6,
        )
    _finish_bm_mesh("Playfield_CrimsonRails", bm_crimson_trim, mat_crimson, root, smooth_angle=0.78)
    _finish_bm_mesh("Playfield_GuideIslands", bm_guide_islands, mat_rail, root, smooth_angle=0.78)

    # 5 Side Cheeks & Interior Bounce Islands (incl. medal_bumper_island) with #DE1918 crimson perimeter trim!
    bm_cheek_bodies = bmesh.new()
    bm_cheek_caps = bmesh.new()
    for cheek in spec["sideCheeks"]:
        pts = [(v["x"], v["y"]) for v in cheek["vertices"]]
        _add_prism_pf2d_to_bm(bm_cheek_bodies, pts, z_bottom=0.0, height=0.026, bevel=0.0018, bevel_segments=2, smooth=True)
        # Bold crimson trim rail tracing the perimeter cleanly
        _add_continuous_rail_pf2d_to_bm(bm_cheek_caps, pts + [pts[0]], 0.0028, 0.0036, z_bottom=0.0255, cap_segs=6)
    _finish_bm_mesh("Playfield_SideCheeks", bm_cheek_bodies, mat_gunmetal, root, smooth_angle=0.78)
    _finish_bm_mesh("Playfield_SideCheekCaps", bm_cheek_caps, mat_crimson, root, smooth_angle=0.78)

    # 4 Top Re-Entry Lane Dividers (clean ceramic-white body with crimson Space Cadet top tips)
    bm_top_divs = bmesh.new()
    bm_top_div_tips = bmesh.new()
    for div in spec["topLaneDividers"]:
        _add_continuous_rail_pf2d_to_bm(bm_top_divs, [(div["x"], div["yTop"]), (div["x"], div["yBottom"])], div["radius"], 0.023, cap_segs=8)
        _add_continuous_rail_pf2d_to_bm(bm_top_div_tips, [(div["x"], div["yTop"]), (div["x"], div["yBottom"])], div["radius"] * 0.72, 0.0038, z_bottom=0.0225, cap_segs=6)
    _finish_bm_mesh("Playfield_TopLaneDividers", bm_top_divs, mat_white, root, smooth_angle=0.78)
    _finish_bm_mesh("Playfield_TopLaneDividerTips", bm_top_div_tips, mat_crimson, root, smooth_angle=0.78)

    # 13 Smooth 32-Seg Rubberized Crimson & Brushed-Steel Rebound Posts (Post_Bodies + Post_Caps)
    bm_post_bodies = bmesh.new()
    bm_post_caps = bmesh.new()
    for post in spec["posts"]:
        r = post["radius"]
        px_p, py_p = post["x"], post["y"]
        # Keep (-0.134, -0.096) post tucked cleanly underneath the elevated left ramp underside!
        under_ramp_post = abs(px_p - (-0.134)) < 0.01 and abs(py_p - (-0.096)) < 0.01
        body_h = 0.0195 if under_ramp_post else 0.024
        cap_z = 0.0220 if under_ramp_post else 0.0268
        # Steel base collar + crimson rubberized bumper sleeve + steel finial cap
        _add_cyl_to_bm(
            bm_post_caps,
            r * 0.94,
            r * 0.84,
            0.0034,
            pf_to_blender(px_p, py_p, 0.0017),
            segments=32,
            cap_bottom=False,
            cap_top=False,
        )
        _add_cyl_to_bm(
            bm_post_bodies,
            r * 1.05,
            r * 0.96,
            body_h,
            pf_to_blender(px_p, py_p, 0.0028 + body_h * 0.5),
            segments=32,
            bevel_top=0.0014,
            cap_bottom=False,
        )
        _add_cyl_to_bm(
            bm_post_caps,
            r * 0.66,
            r * 0.48,
            0.0052,
            pf_to_blender(px_p, py_p, cap_z),
            segments=32,
            bevel_top=0.0012,
            cap_bottom=False,
        )
    _finish_bm_mesh("Post_Bodies", bm_post_bodies, mat_crimson, root)
    _finish_bm_mesh("Post_Caps", bm_post_caps, mat_chrome, root)

    # -----------------------------------------------------------------------
    # 4. 7 Smooth 44-Segment Pop Bumpers (4 Attack Bumpers + 3 Elevated Launch Bumpers)
    # -----------------------------------------------------------------------
    bm_bump_bases = bmesh.new()
    bm_bump_skirts_white = bmesh.new()
    bm_bump_skirts_navy = bmesh.new()
    bm_bump_collars = bmesh.new()
    bm_bump_crimson_rays = bmesh.new()
    bm_bump_blue_rays = bmesh.new()

    bumper_radial_segs = 44  # 40-48 radial segments for true circular silhouettes in Play View!
    for b in spec["bumpers"]:
        b_id = b["id"]
        r = b["radius"]
        is_launch = b["layer"] == "launch_deck"
        base_z = launch_h if is_launch else 0.0
        h_sc = 0.60 if is_launch else 1.0  # Compact satellite height on elevated Launch Deck!

        bx, by, bz = pf_to_blender(b["x"], b["y"], base_z)
        b_root = create_empty(f"Bumper_{b_id}", location=(bx, by, bz), parent=root)

        # Static batched 44-seg pedestal, skirt, wide white mushroom collar & starburst rays
        _add_cyl_to_bm(
            bm_bump_bases,
            r * 0.92,
            r * 0.74,
            0.0065 * h_sc,
            (bx, by, bz + 0.0032 * h_sc),
            segments=bumper_radial_segs,
            cap_bottom=False,
        )
        if is_launch:
            _add_cyl_to_bm(
                bm_bump_skirts_navy,
                r * 0.72,
                r * 0.58,
                0.018 * h_sc,
                (bx, by, bz + 0.012 * h_sc),
                segments=40,
                cap_bottom=False,
                cap_top=False,
            )
        else:
            _add_cyl_to_bm(
                bm_bump_skirts_white,
                r * 0.74,
                r * 0.60,
                0.020 * h_sc,
                (bx, by, bz + 0.013 * h_sc),
                segments=40,
                cap_bottom=False,
                cap_top=False,
            )

        collar_z = bz + 0.028 * h_sc
        _add_cyl_to_bm(
            bm_bump_collars,
            r * 1.08,
            r * 0.96,
            0.012 * h_sc,
            (bx, by, collar_z),
            segments=bumper_radial_segs,
            bevel_top=0.0022 * h_sc,
            bevel_bottom=0.0012 * h_sc,
            cap_bottom=False,
        )

        # Iconic 6-point radial starburst accents (Crimson on Attack Bumpers, Navy-Blue on Launch Bumpers!)
        ray_target = bm_bump_blue_rays if is_launch else bm_bump_crimson_rays
        for ray_idx in range(6):
            ang = (ray_idx / 6.0) * 2.0 * math.pi
            rx = bx + math.cos(ang) * (r * 0.72)
            ry = by + math.sin(ang) * (r * 0.72)
            _add_box_to_bm(
                ray_target,
                (r * 0.44, r * 0.24, 0.0038 * h_sc),
                (rx, ry, bz + 0.0352 * h_sc),
                rotation=(0.0, 0.0, ang),
                bevel=0.0006 * h_sc,
                bevel_segments=2,
                smooth=True,
            )

        # Polished 44-seg smooth chrome kicker ring (`BumperRing_<id>`)
        bm_torus = bmesh.new()
        major_r = r * 0.88
        minor_r = 0.0038 if is_launch else 0.0046
        u_segs, v_segs = bumper_radial_segs, 8
        rings = []
        for iu in range(u_segs):
            u = (iu / u_segs) * 2.0 * math.pi
            cu, su = math.cos(u), math.sin(u)
            ring = []
            for iv in range(v_segs):
                v = (iv / v_segs) * 2.0 * math.pi
                cv, sv = math.cos(v), math.sin(v)
                rr = major_r + minor_r * cv
                ring.append(bm_torus.verts.new((rr * cu, rr * su, minor_r * sv)))
            rings.append(ring)
        for iu in range(u_segs):
            iun = (iu + 1) % u_segs
            for iv in range(v_segs):
                ivn = (iv + 1) % v_segs
                bm_torus.faces.new((rings[iu][iv], rings[iun][iv], rings[iun][ivn], rings[iu][ivn])).smooth = True
        bmesh.ops.recalc_face_normals(bm_torus, faces=bm_torus.faces)
        ring_obj = _finish_bm_mesh(f"BumperRing_{b_id}", bm_torus, mat_chrome, b_root, location=(0.0, 0.0, 0.016 * h_sc))
        shade_smooth_auto(ring_obj)

        # Smooth 44-seg glowing royal-blue / electric-blue central dome cap (`BumperCap_<id>`)
        if is_launch:
            cap_col = (0.04, 0.24, 0.96, 1.0)
            cap_em = (0.06, 0.36, 1.0, 1.0)
        else:
            cap_col = (0.025, 0.14, 0.90, 1.0)
            cap_em = (0.05, 0.24, 1.0, 1.0)
        cap_mat = make_pbr_material(
            f"BumperCapMat_{b_id}",
            cap_col,
            roughness=0.22,
            metallic=0.06,
            emissive_color=cap_em,
            emissive_strength=0.56,
        )
        bm_dome = bmesh.new()
        profile = [
            (r * 0.59, 0.0340 * h_sc),
            (r * 0.57, 0.0378 * h_sc),
            (r * 0.51, 0.0414 * h_sc),
            (r * 0.41, 0.0446 * h_sc),
            (r * 0.27, 0.0470 * h_sc),
            (r * 0.12, 0.0484 * h_sc),
        ]
        segs = bumper_radial_segs
        prof_rings = [
            [
                bm_dome.verts.new((pr * math.cos(2 * math.pi * k / segs), pr * math.sin(2 * math.pi * k / segs), pz))
                for k in range(segs)
            ]
            for pr, pz in profile
        ]
        for p_i in range(len(prof_rings) - 1):
            r0, r1 = prof_rings[p_i], prof_rings[p_i + 1]
            for k in range(segs):
                kn = (k + 1) % segs
                bm_dome.faces.new((r0[k], r0[kn], r1[kn], r1[k])).smooth = True
        top_apex = bm_dome.verts.new((0.0, 0.0, 0.0490 * h_sc))
        for k in range(segs):
            kn = (k + 1) % segs
            bm_dome.faces.new((prof_rings[-1][k], prof_rings[-1][kn], top_apex)).smooth = True
        bmesh.ops.recalc_face_normals(bm_dome, faces=bm_dome.faces)
        dome_obj = _finish_bm_mesh(f"BumperCap_{b_id}", bm_dome, cap_mat, b_root)
        shade_smooth_auto(dome_obj)

    _finish_bm_mesh("BumperChromeBases", bm_bump_bases, mat_chrome, root)
    _finish_bm_mesh("BumperSkirtsWhite", bm_bump_skirts_white, mat_white, root)
    _finish_bm_mesh("BumperSkirtsNavy", bm_bump_skirts_navy, mat_navy_satin, root)
    _finish_bm_mesh("BumperCollars", bm_bump_collars, mat_white, root)
    _finish_bm_mesh("BumperStarburstCrimson", bm_bump_crimson_rays, mat_crimson, root)
    _finish_bm_mesh("BumperLaunchNotches", bm_bump_blue_rays, mat_navy_satin, root)

    # -----------------------------------------------------------------------
    # 5. 4 Slingshots & Upper Rebounders (Crimson #DE1918 Space Cadet trim + Glowing Caps)
    # -----------------------------------------------------------------------
    bm_sling_crimson = bmesh.new()
    bm_sling_dark = bmesh.new()
    bm_sling_posts = bmesh.new()

    for s in spec["slingshots"]:
        s_id = s["id"]
        is_upper = s_id.startswith("rebounder")
        verts = [(v["x"], v["y"]) for v in s["vertices"]]
        cx_s = sum(v[0] for v in verts) / 3.0
        cy_s = sum(v[1] for v in verts) / 3.0

        def offset_poly(scale: float) -> list[tuple[float, float]]:
            return [(cx_s + (vx - cx_s) * scale, cy_s + (vy - cy_s) * scale) for vx, vy in verts]

        if is_upper:
            # Slender upper rebounder bars: crimson rail body + glowing amber-gold top cap!
            _add_prism_pf2d_to_bm(bm_sling_crimson, offset_poly(1.06), z_bottom=0.002, height=0.023, bevel=0.0014, bevel_segments=2, smooth=True)
            cap_mat = make_pbr_material(
                f"SlingshotCapMat_{s_id}",
                (1.0, 0.72, 0.14, 1.0),
                roughness=0.22,
                metallic=0.06,
                emissive_color=hex_int_to_rgba(s["emissive"]),
                emissive_strength=0.62,
            )
            create_beveled_prism_from_pf2d(
                f"SlingshotCap_{s_id}",
                offset_poly(0.88),
                z_bottom=0.0245,
                height=0.0042,
                mat=cap_mat,
                bevel=0.0010,
                bevel_segments=2,
                parent=root,
            )
            for vx, vy in (verts[0], verts[2]):
                _add_cyl_to_bm(bm_sling_posts, 0.0046, 0.0042, 0.031, pf_to_blender(vx, vy, 0.0155), segments=32, bevel_top=0.0010, cap_bottom=False)
        else:
            # Lower slingshots: bold crimson #DE1918 perimeter frame + deep midnight interior
            # + electric-blue 3D lightning-bolt plasma cap (`SlingshotCap_<id>`)!
            _add_prism_pf2d_to_bm(bm_sling_crimson, offset_poly(1.10), z_bottom=0.002, height=0.022, bevel=0.0024, bevel_segments=2, smooth=True)
            _add_prism_pf2d_to_bm(bm_sling_dark, offset_poly(0.90), z_bottom=0.022, height=0.0052, bevel=0.0014, bevel_segments=2, smooth=True)
            cap_mat = make_pbr_material(
                f"SlingshotCapMat_{s_id}",
                (0.05, 0.54, 1.0, 1.0),
                roughness=0.18,
                metallic=0.06,
                emissive_color=(0.06, 0.58, 1.0, 1.0),
                emissive_strength=0.62,
            )
            # Build 3D glowing electric-blue tri-spoke lightning core inside the dark triangle!
            bm_bolt = bmesh.new()
            _add_cyl_to_bm(bm_bolt, 0.0085, 0.0068, 0.0044, pf_to_blender(cx_s, cy_s, 0.0290), segments=24, bevel_top=0.0008, cap_bottom=False)
            for vx, vy in verts:
                tx = cx_s + (vx - cx_s) * 0.78
                ty = cy_s + (vy - cy_s) * 0.78
                _add_continuous_rail_pf2d_to_bm(bm_bolt, [(cx_s, cy_s), (tx, ty)], radius=0.0026, height=0.0038, z_bottom=0.0268, cap_segs=6)
            _finish_bm_mesh(f"SlingshotCap_{s_id}", bm_bolt, cap_mat, root)
            for vx, vy in verts:
                _add_cyl_to_bm(bm_sling_posts, 0.0050, 0.0044, 0.032, pf_to_blender(vx, vy, 0.016), segments=32, bevel_top=0.0010, cap_bottom=False)

    _finish_bm_mesh("SlingshotCrimsonFrames", bm_sling_crimson, mat_crimson, root)
    _finish_bm_mesh("SlingshotDarkInlays", bm_sling_dark, mat_navy_satin, root)
    _finish_bm_mesh("SlingshotPosts", bm_sling_posts, mat_chrome, root)

    # -----------------------------------------------------------------------
    # 6. 9 Bright Neon-Yellow #F0EE43 Drop Targets (`DropTarget_<id>`) at y=0.011
    # -----------------------------------------------------------------------
    bm_drop_housings = bmesh.new()
    for bank in spec["dropTargetBanks"]:
        for t in bank["targets"]:
            t_id = t["id"]
            t_mat = make_pbr_material(
                f"DropTargetMat_{t_id}",
                (0.94, 0.86, 0.03, 1.0),
                roughness=0.24,
                metallic=0.04,
                emissive_color=(1.0, 0.88, 0.02, 1.0),
                emissive_strength=0.48,
            )
            h = 0.022  # Centered at z=0.011 -> sits cleanly on playfield [0.0..0.022]!
            _create_opt_box(
                f"DropTarget_{t_id}",
                (t["width"], t["thickness"], h),
                pf_to_blender(t["x"], t["y"], 0.011),
                t_mat,
                rotation=(0.0, 0.0, -t["angle"]),
                bevel=0.0018,
                bevel_segments=2,
                parent=root,
            )
            _add_box_to_bm(
                bm_drop_housings,
                (t["width"] + 0.006, t["thickness"] + 0.006, 0.0036),
                pf_to_blender(t["x"], t["y"], 0.0018),
                rotation=(0.0, 0.0, -t["angle"]),
            )
    _finish_bm_mesh("DropTargetHousings", bm_drop_housings, mat_gunmetal, root)

    # -----------------------------------------------------------------------
    # 7. 13 Standup Spot Targets (`StandupTarget_<id>` at y=0.010) + Inward LEDs (`StandupLED_<id>`)
    # -----------------------------------------------------------------------
    bm_standup_mounts = bmesh.new()
    bm_standup_bezels = bmesh.new()

    def standup_led_offset(t: dict) -> Tuple[float, float]:
        bank = t["bank"]
        if bank == "hazard_left":
            return (0.019, -0.003)
        if bank == "hazard_right":
            return (-0.019, 0.004)
        if bank == "mission_spot":
            return (0.019, 0.0)
        if bank == "wormhole":
            return (-0.015, 0.015)
        # fuel_spot targets wrap around top-left bumper_attack_4 (-0.198, -0.418) -> offset toward bumper!
        dx = -0.198 - t["x"]
        dy = -0.418 - t["y"]
        d = math.hypot(dx, dy) or 1.0
        return (dx / d * 0.018, dy / d * 0.018)

    for t in spec["standupTargets"]:
        t_id = t["id"]
        t_mat = make_pbr_material(
            f"StandupTargetMat_{t_id}",
            hex_int_to_rgba(t["color"]),
            roughness=0.26,
            metallic=0.06,
            emissive_color=hex_int_to_rgba(t["emissive"]),
            emissive_strength=0.40,
        )
        _create_opt_box(
            f"StandupTarget_{t_id}",
            (t["width"], t["thickness"], 0.020),
            pf_to_blender(t["x"], t["y"], 0.010),
            t_mat,
            rotation=(0.0, 0.0, -t["angle"]),
            bevel=0.0018,
            bevel_segments=2,
            parent=root,
        )
        _add_box_to_bm(
            bm_standup_mounts,
            (t["width"] + 0.005, t["thickness"] + 0.005, 0.0038),
            pf_to_blender(t["x"], t["y"], 0.0019),
            rotation=(0.0, 0.0, -t["angle"]),
        )

        ox, oy = standup_led_offset(t)
        lx, ly = t["x"] + ox, t["y"] + oy
        led_mat = make_pbr_material(
            f"StandupLEDMat_{t_id}",
            hex_int_to_rgba(t["color"]),
            roughness=0.20,
            metallic=0.04,
            emissive_color=hex_int_to_rgba(t["emissive"]),
            emissive_strength=0.62,
        )
        _add_cyl_to_bm(bm_standup_bezels, 0.0090, 0.0084, 0.0018, pf_to_blender(lx, ly, 0.0009), segments=24, cap_bottom=False, cap_top=False)
        _create_opt_cyl(
            f"StandupLED_{t_id}",
            0.0076,
            0.0058,
            0.0038,
            pf_to_blender(lx, ly, 0.0022),
            led_mat,
            segments=24,
            cap_bottom=False,
            parent=root,
        )
    _finish_bm_mesh("StandupMounts", bm_standup_mounts, mat_chrome, root)
    _finish_bm_mesh("StandupLEDBezels", bm_standup_bezels, mat_dark, root)

    # -----------------------------------------------------------------------
    # 8. 18 Rollover Lane LEDs (`RolloverLED_<id>`)
    #    - Fuel LEDs: chunky horizontal curved neon bargraph bars
    #    - Space Warp: glowing emerald-green hexagon
    #    - Top / Launch (on elevated deck!) / Inlane / Bonus / Outlane: crisp beveled lane jewels
    # -----------------------------------------------------------------------
    bm_rollover_bezels = bmesh.new()
    bm_rollover_wires = bmesh.new()
    fuel_lanes = [l for l in spec["rolloverLanes"] if l["group"] == "fuel"]

    for lane in spec["rolloverLanes"]:
        l_id = lane["id"]
        grp = lane["group"]
        is_ld = lane["layer"] == "launch_deck"
        base_z = launch_h if is_ld else 0.0
        z_led = base_z + 0.002
        lx, ly = lane["x"], lane["y"]

        led_mat = make_pbr_material(
            f"RolloverLEDMat_{l_id}",
            hex_int_to_rgba(lane["color"]),
            roughness=0.20,
            metallic=0.04,
            emissive_color=hex_int_to_rgba(lane["emissive"]),
            emissive_strength=0.68,
        )

        if grp == "fuel":
            idx = fuel_lanes.index(lane)
            p_prev = fuel_lanes[max(0, idx - 1)]
            p_next = fuel_lanes[min(len(fuel_lanes) - 1, idx + 1)]
            tx = p_next["x"] - p_prev["x"]
            ty = p_next["y"] - p_prev["y"]
            bar_ang = math.atan2(-ty, tx) + math.pi * 0.5
            _create_jewel_bar(
                f"RolloverLED_{l_id}",
                0.024,
                0.011,
                0.0038,
                pf_to_blender(lx, ly, z_led),
                led_mat,
                rotation=(0.0, 0.0, bar_ang),
                parent=root,
            )
            _add_box_to_bm(bm_rollover_bezels, (0.028, 0.0145, 0.0020), pf_to_blender(lx, ly, base_z + 0.0010), rotation=(0.0, 0.0, bar_ang))
        elif grp == "warp":
            r = lane["radius"]
            _create_opt_cyl(
                f"RolloverLED_{l_id}",
                r * 0.88,
                r * 0.72,
                0.0040,
                pf_to_blender(lx, ly, z_led),
                led_mat,
                segments=6,
                cap_bottom=False,
                smooth_sides=False,
                parent=root,
            )
            _add_cyl_to_bm(bm_rollover_bezels, r * 1.02, r * 0.96, 0.0020, pf_to_blender(lx, ly, base_z + 0.0010), segments=6, cap_bottom=False, cap_top=False, smooth_sides=False)
        else:
            # Crisp beveled vertical pill lane jewel + smooth tubular chrome rollover wire switch (`bevel_resolution = 6`)
            jw = 0.0095 if is_ld else 0.0110
            jl = 0.019 if is_ld else 0.023
            _create_jewel_bar(
                f"RolloverLED_{l_id}",
                jw,
                jl,
                0.0038,
                pf_to_blender(lx, ly, z_led),
                led_mat,
                parent=root,
            )
            _add_box_to_bm(bm_rollover_bezels, (jw + 0.0035, jl + 0.0035, 0.0020), pf_to_blender(lx, ly, base_z + 0.0010))
            half_span = jl * 0.44
            _add_wireform_tube_to_bm(
                bm_rollover_wires,
                [(lx, ly - half_span, base_z + 0.0012), (lx, ly, base_z + 0.0062), (lx, ly + half_span, base_z + 0.0012)],
                radius=0.0011,
                resolution_u=10,
                bevel_resolution=6,
                use_bezier=True,
            )

    _finish_bm_mesh("RolloverBezels", bm_rollover_bezels, mat_dark, root)
    _finish_bm_mesh("RolloverWires", bm_rollover_wires, mat_chrome, root, smooth_angle=0.78)

    # -----------------------------------------------------------------------
    # 9. 2 White Flag Spinners (`SpinnerFrame_<id>`, `SpinnerFlag_<id>`)
    # -----------------------------------------------------------------------
    for sp in spec["spinners"]:
        sp_id = sp["id"]
        w = sp["width"]
        post_h = 0.042
        frame = create_empty(
            f"SpinnerFrame_{sp_id}",
            location=pf_to_blender(sp["x"], sp["y"], 0.0),
            rotation=(0.0, 0.0, -sp["angle"]),
            parent=root,
        )
        bm_sp_hw = bmesh.new()
        for side in (-1, 1):
            _add_cyl_to_bm(bm_sp_hw, 0.0026, 0.0022, post_h, (side * w * 0.52, 0.0, post_h * 0.5), segments=20, bevel_top=0.0006, cap_bottom=False)
        _add_cyl_to_bm(bm_sp_hw, 0.0020, 0.0020, w * 1.08, (0.0, 0.0, post_h - 0.004), segments=20, rotation=(0.0, math.pi * 0.5, 0.0), cap_bottom=False, cap_top=False)
        _finish_bm_mesh(f"SpinnerHardware_{sp_id}", bm_sp_hw, mat_chrome, frame)

        flag_pivot = create_empty(f"SpinnerFlag_{sp_id}", location=(0.0, 0.0, post_h - 0.004), parent=frame)
        flag_mat = make_pbr_material(
            f"SpinnerFlagMat_{sp_id}",
            (0.97, 0.98, 1.0, 1.0),
            roughness=0.22,
            metallic=0.06,
            emissive_color=(0.82, 0.88, 1.0, 1.0),
            emissive_strength=0.24,
        )
        # Crisp iconic white beveled Space Cadet flag plate
        _create_opt_box(
            f"SpinnerBlade_{sp_id}",
            (w * 0.78, 0.0040, 0.029),
            (0.0, 0.0, -0.015),
            flag_mat,
            bevel=0.0012,
            bevel_segments=2,
            parent=flag_pivot,
        )
        _create_opt_box(
            f"SpinnerTopStripe_{sp_id}",
            (w * 0.72, 0.0046, 0.0042),
            (0.0, 0.0, -0.0055),
            mat_crimson,
            bevel=0.0006,
            bevel_segments=2,
            parent=flag_pivot,
        )

    # -----------------------------------------------------------------------
    # 10. 3 Wormholes + Exit Arrow Lamps + Wormhole 3 Metal Hood + Black Hole
    #     + 2 Kickbacks + Purple Path Chase Triangles + Out-Lane Extra Ball Lamps
    #     + 6 Deployment Arch Lamps + Drop-Bank Ladder Lamps
    #     + CenterPost_Blocker + ReDeploy_LED + ReplayLeft_LED + ReplayRight_LED
    # -----------------------------------------------------------------------
    bm_pockets = bmesh.new()
    bm_wh_arrow_bezels = bmesh.new()
    wh2_alcove = spec["wormhole2Alcove"]
    wh_arrow_raw_b = [(0.0, -0.0115), (-0.0095, 0.0080), (0.0095, 0.0080)]
    wh_arrow_raw_l = [(0.0, -0.0092), (-0.0076, 0.0062), (0.0076, 0.0062)]

    for w in spec["wormholes"]:
        w_id = w["id"]
        wr = w["radius"]
        w_mat = make_pbr_material(
            f"WormholeLEDMat_{w_id}",
            hex_int_to_rgba(w["color"]),
            roughness=0.18,
            metallic=0.08,
            emissive_color=hex_int_to_rgba(w["emissive"]),
            emissive_strength=0.78,
        )
        _create_vortex_ring(
            f"WormholeLED_{w_id}",
            r_outer=wr * 0.96,
            r_inner=wr * 0.56,
            height=0.0040,
            location=pf_to_blender(w["x"], w["y"], 0.0025),
            mat=w_mat,
            segments=32,
            parent=root,
        )
        _add_cyl_to_bm(bm_pockets, wr * 0.62, wr * 0.62, 0.0020, pf_to_blender(w["x"], w["y"], 0.0010), segments=32, cap_bottom=False)

        # Triangular Exit Arrow Lamp in front of each Wormhole (`WormholeArrow_<id>`)
        arr_p = w["arrowPos"]
        ej_dir = wh2_alcove["ejectDir"] if w_id == "wormhole_2" else w["ejectDir"]
        # Raw triangle tip is at (0, -1) in playfield 2D -> rotate so (0, -1) aligns with (ej_dir.x, ej_dir.y)
        arr_ang = math.atan2(ej_dir["x"], -ej_dir["y"])
        aca, asa = math.cos(arr_ang), math.sin(arr_ang)
        pts_ab = [(arr_p["x"] + rx * aca - ry * asa, arr_p["y"] + rx * asa + ry * aca) for rx, ry in wh_arrow_raw_b]
        _add_prism_pf2d_to_bm(bm_wh_arrow_bezels, pts_ab, z_bottom=0.0008, height=0.0018, bevel=0.0004)
        pts_al = [(rx * aca - ry * asa, rx * asa + ry * aca) for rx, ry in wh_arrow_raw_l]
        mat_arr = make_pbr_material(
            f"WormholeArrowMat_{w_id}",
            hex_int_to_rgba(w["color"]),
            roughness=0.18,
            metallic=0.05,
            emissive_color=hex_int_to_rgba(w["emissive"]),
            emissive_strength=0.80,
        )
        _create_centered_prism_local(
            f"WormholeArrow_{w_id}",
            pts_al,
            height=0.0032,
            location=pf_to_blender(arr_p["x"], arr_p["y"], 0.0024),
            mat=mat_arr,
            bevel=0.0006,
            parent=root,
        )

        # Iconic chunky angled dark-metal scoop hood over wormhole_3 (mid-right!)
        if w_id == "wormhole_3":
            ej = w["ejectDir"]
            # Face open mouth along ejectDir (-0.72, +0.69) in playfield coords -> Blender (-0.72, -0.69)
            hood_ang = math.atan2(-ej["y"], ej["x"])
            bm_w3 = bmesh.new()
            # Top roof + rear wall + left/right cheeks forming a chunky metal kicker scoop!
            _add_box_to_bm(bm_w3, (0.032, 0.030, 0.005), (-0.004, 0.0, 0.024), bevel=0.0012, bevel_segments=2, smooth=True)
            _add_box_to_bm(bm_w3, (0.006, 0.030, 0.025), (-0.017, 0.0, 0.0125), bevel=0.0010, bevel_segments=2, smooth=True)
            _add_box_to_bm(bm_w3, (0.032, 0.005, 0.025), (-0.004, 0.013, 0.0125), bevel=0.0010, bevel_segments=2, smooth=True)
            _add_box_to_bm(bm_w3, (0.032, 0.005, 0.025), (-0.004, -0.013, 0.0125), bevel=0.0010, bevel_segments=2, smooth=True)
            _finish_bm_mesh(
                "Wormhole3_Hood",
                bm_w3,
                mat_gunmetal,
                root,
                location=pf_to_blender(w["x"], w["y"], 0.0),
                rotation=(0.0, 0.0, hood_ang),
            )
    _finish_bm_mesh("WormholeArrowBezels", bm_wh_arrow_bezels, mat_dark, root)

    # Black Hole (`BlackHole_LED`) underneath Launch Ramp
    bh = spec["kickouts"]["blackHole"]
    bh_mat = make_pbr_material(
        "BlackHoleLEDMat",
        (0.58, 0.16, 1.0, 1.0),
        roughness=0.18,
        metallic=0.08,
        emissive_color=(0.68, 0.14, 1.0, 1.0),
        emissive_strength=0.88,
    )
    _create_vortex_ring(
        "BlackHole_LED",
        r_outer=bh["captureRadius"] * 0.98,
        r_inner=bh["captureRadius"] * 0.56,
        height=0.0042,
        location=pf_to_blender(bh["x"], bh["y"], 0.0025),
        mat=bh_mat,
        segments=32,
        parent=root,
    )
    _add_cyl_to_bm(bm_pockets, bh["captureRadius"] * 0.62, bh["captureRadius"] * 0.62, 0.0020, pf_to_blender(bh["x"], bh["y"], 0.0010), segments=32, cap_bottom=False)
    _finish_bm_mesh("VortexPockets", bm_pockets, mat_obsidian, root)

    # 2 Kickbacks (`KickbackLED_kickback_left`, `KickbackLED_kickback_right`) + Plungers & Wire Gates
    bm_kb_bezels = bmesh.new()
    bm_kb_chrome = bmesh.new()
    bm_kb_tips = bmesh.new()
    kb_tri_bezel = [(0.0, 0.013), (-0.011, -0.009), (0.011, -0.009)]
    kb_tri_led = [(0.0, 0.0105), (-0.0088, -0.0072), (0.0088, -0.0072)]
    for kb in spec["kickbacks"]:
        kb_id = kb["id"]
        kx, ky = kb["x"], kb["y"]
        kb_mat = make_pbr_material(
            f"KickbackLEDMat_{kb_id}",
            (1.0, 0.90, 0.18, 1.0),
            roughness=0.20,
            metallic=0.04,
            emissive_color=(1.0, 0.78, 0.06, 1.0),
            emissive_strength=0.76,
        )
        _add_prism_pf2d_to_bm(bm_kb_bezels, [(kx + vx, ky + vy) for vx, vy in kb_tri_bezel], z_bottom=0.0008, height=0.0020, bevel=0.0005)
        _create_centered_prism_local(
            f"KickbackLED_{kb_id}",
            kb_tri_led,
            height=0.0034,
            location=pf_to_blender(kx, ky, 0.0025),
            mat=kb_mat,
            bevel=0.0007,
            parent=root,
        )
        # Visible 24-seg chrome kickback plunger solenoid + crimson rubber striker tip at bottom of outlane!
        _add_cyl_to_bm(bm_kb_chrome, 0.0036, 0.0036, 0.036, pf_to_blender(kx, ky + 0.034, 0.011), segments=24, rotation=(math.pi * 0.5, 0.0, 0.0))
        _add_cyl_to_bm(bm_kb_tips, 0.0072, 0.0066, 0.008, pf_to_blender(kx, ky + 0.015, 0.011), segments=24, rotation=(math.pi * 0.5, 0.0, 0.0), bevel_top=0.0012)
        # Smooth round tubular chrome wire gate across outlane (`bevel_resolution = 6`)
        gs, ge = kb["gateStart"], kb["gateEnd"]
        _add_wireform_tube_to_bm(
            bm_kb_chrome,
            [(gs["x"], gs["y"], 0.022), (ge["x"], ge["y"], 0.022)],
            radius=0.0014,
            resolution_u=8,
            bevel_resolution=6,
            use_bezier=False,
        )
    _finish_bm_mesh("KickbackLEDBezels", bm_kb_bezels, mat_dark, root)
    _finish_bm_mesh("KickbackPlungersChrome", bm_kb_chrome, mat_chrome, root, smooth_angle=0.78)
    _finish_bm_mesh("KickbackPlungerTips", bm_kb_tips, mat_crimson, root)

    # Retractable 32-Seg Green Saving Center Post (`CenterPost_Blocker` at (centerPost.x, 0.011, centerPost.y))
    cp = spec["centerPost"]
    mat_cp_green = make_pbr_material(
        "CenterPostMat",
        hex_int_to_rgba(0x18E85C),
        roughness=0.22,
        metallic=0.10,
        emissive_color=(0.08, 0.94, 0.34, 1.0),
        emissive_strength=0.55,
    )
    cp_obj = _create_opt_cyl(
        "CenterPost_Blocker",
        cp["radius"],
        cp["radius"] * 0.94,
        0.022,
        pf_to_blender(cp["x"], cp["y"], 0.011),
        mat_cp_green,
        segments=32,
        bevel_top=0.0020,
        cap_bottom=False,
        parent=root,
    )
    # Bright 32-seg chrome finial cap attached to CenterPost_Blocker so it retracts together!
    _create_opt_cyl(
        "CenterPost_ChromeCap",
        cp["radius"] * 0.58,
        cp["radius"] * 0.48,
        0.0038,
        (0.0, 0.0, 0.0124),
        mat_chrome,
        segments=32,
        bevel_top=0.0009,
        cap_bottom=False,
        parent=cp_obj,
    )

    # Emerald-Green Re-Deploy LED (`ReDeploy_LED`) + Left & Right Apron Replay Lamps (`ReplayLeft_LED`, `ReplayRight_LED`)
    rd = spec["redeployLed"]
    mat_rd = make_pbr_material(
        "ReDeployLEDMat",
        (0.14, 0.92, 0.34, 1.0),
        roughness=0.18,
        metallic=0.04,
        emissive_color=(0.08, 0.88, 0.24, 1.0),
        emissive_strength=0.78,
    )
    _create_opt_cyl(
        "ReDeploy_LED",
        0.0102,
        0.0086,
        0.0040,
        pf_to_blender(rd["x"], rd["y"], 0.0025),
        mat_rd,
        segments=32,
        bevel_top=0.0010,
        cap_bottom=False,
        parent=root,
    )
    bm_lower_bezels = bmesh.new()
    _add_cyl_to_bm(bm_lower_bezels, cp["radius"] + 0.0028, cp["radius"] + 0.0022, 0.0022, pf_to_blender(cp["x"], cp["y"], 0.0011), segments=32, cap_bottom=False)
    _add_cyl_to_bm(bm_lower_bezels, 0.0124, 0.0116, 0.0022, pf_to_blender(rd["x"], rd["y"], 0.0011), segments=32, cap_bottom=False)

    for side_key, node_name in (("left", "ReplayLeft_LED"), ("right", "ReplayRight_LED")):
        rp = spec["replayLeds"][side_key]
        mat_rp = make_pbr_material(
            f"{node_name}Mat",
            (0.10, 0.94, 0.42, 1.0),
            roughness=0.18,
            metallic=0.04,
            emissive_color=(0.08, 0.92, 0.38, 1.0),
            emissive_strength=0.80,
        )
        _create_opt_cyl(
            node_name,
            0.0094,
            0.0078,
            0.0038,
            pf_to_blender(rp["x"], rp["y"], 0.0024),
            mat_rp,
            segments=28,
            bevel_top=0.0009,
            cap_bottom=False,
            parent=root,
        )
        _add_cyl_to_bm(bm_lower_bezels, 0.0116, 0.0108, 0.0020, pf_to_blender(rp["x"], rp["y"], 0.0010), segments=28, cap_bottom=False)

    # 2 Out-Lane Yellow Circular Extra Ball Lamps (`ExtraBall_left`, `ExtraBall_right`)
    for side_key, node_name in (("left", "ExtraBall_left"), ("right", "ExtraBall_right")):
        eb = spec["extraBallLeds"][side_key]
        mat_eb = make_pbr_material(
            f"{node_name}Mat",
            (1.0, 0.88, 0.14, 1.0),
            roughness=0.18,
            metallic=0.04,
            emissive_color=(1.0, 0.82, 0.08, 1.0),
            emissive_strength=0.82,
        )
        _create_opt_cyl(
            node_name,
            0.0086,
            0.0070,
            0.0036,
            pf_to_blender(eb["x"], eb["y"], 0.0022),
            mat_eb,
            segments=24,
            bevel_top=0.0008,
            cap_bottom=False,
            parent=root,
        )
        _add_cyl_to_bm(bm_lower_bezels, 0.0104, 0.0098, 0.0018, pf_to_blender(eb["x"], eb["y"], 0.0009), segments=24, cap_bottom=False)

    # 6 Purple Out-Lane Kicker Path Chase Triangles (`KickbackPath_left_0..2`, `KickbackPath_right_0..2`)
    kp_tri_b = [(0.0, -0.0095), (-0.0080, 0.0068), (0.0080, 0.0068)]
    kp_tri_l = [(0.0, -0.0076), (-0.0064, 0.0052), (0.0064, 0.0052)]
    for side_key in ("left", "right"):
        for idx, pt in enumerate(spec["kickbackPathLeds"][side_key]):
            kx_p, ky_p = pt["x"], pt["y"]
            mat_kp = make_pbr_material(
                f"KickbackPathMat_{side_key}_{idx}",
                (0.68, 0.24, 1.0, 1.0),
                roughness=0.20,
                metallic=0.05,
                emissive_color=(0.74, 0.28, 1.0, 1.0),
                emissive_strength=0.80,
            )
            _add_prism_pf2d_to_bm(bm_lower_bezels, [(kx_p + vx, ky_p + vy) for vx, vy in kp_tri_b], z_bottom=0.0008, height=0.0016, bevel=0.0003)
            _create_centered_prism_local(
                f"KickbackPath_{side_key}_{idx}",
                kp_tri_l,
                height=0.0030,
                location=pf_to_blender(kx_p, ky_p, 0.0022),
                mat=mat_kp,
                bevel=0.0005,
                parent=root,
            )

    # 6 Yellow Deployment Arch Lights along the right plunger chute (`DeployArch_LED_0..5`)
    dep_x = spec["plunger"]["x"]
    for idx, dep_y in enumerate(spec["skillShot"]["gateYs"]):
        mat_dep = make_pbr_material(
            f"DeployArchLEDMat_{idx}",
            (1.0, 0.88, 0.14, 1.0),
            roughness=0.20,
            metallic=0.04,
            emissive_color=(1.0, 0.80, 0.06, 1.0),
            emissive_strength=0.82,
        )
        _add_box_to_bm(bm_lower_bezels, (0.028, 0.0115, 0.0016), pf_to_blender(dep_x, dep_y, 0.0008))
        _create_jewel_bar(
            f"DeployArch_LED_{idx}",
            0.024,
            0.0085,
            0.0028,
            pf_to_blender(dep_x, dep_y, 0.0018),
            mat_dep,
            parent=root,
        )

    # 3 Drop-Target Bank Ladder Lamps (4 Multiplier + 4 Booster + 3 Medal)
    ladder_specs = (
        ("multiplier", "MultLadder_LED", (1.0, 0.78, 0.12, 1.0), (1.0, 0.70, 0.06, 1.0), 0.0064),
        ("booster", "BoosterLadder_LED", (0.14, 0.82, 1.0, 1.0), (0.08, 0.76, 1.0, 1.0), 0.0064),
        ("medal", "MedalLadder_LED", (1.0, 0.86, 0.20, 1.0), (1.0, 0.78, 0.10, 1.0), 0.0070),
    )
    for bank_key, prefix, col_rgba, em_rgba, rad in ladder_specs:
        for idx, pt in enumerate(spec["bankLadderLeds"][bank_key]):
            lx_b, ly_b = pt["x"], pt["y"]
            mat_ld_led = make_pbr_material(
                f"{prefix}Mat_{idx}",
                col_rgba,
                roughness=0.20,
                metallic=0.05,
                emissive_color=em_rgba,
                emissive_strength=0.78,
            )
            _add_cyl_to_bm(bm_lower_bezels, rad + 0.0018, rad + 0.0012, 0.0018, pf_to_blender(lx_b, ly_b, 0.0009), segments=20, cap_bottom=False)
            _create_opt_cyl(
                f"{prefix}_{idx}",
                rad,
                rad * 0.80,
                0.0034,
                pf_to_blender(lx_b, ly_b, 0.0022),
                mat_ld_led,
                segments=20,
                bevel_top=0.0006,
                cap_bottom=False,
                parent=root,
            )

    _finish_bm_mesh("CenterDrainBezels", bm_lower_bezels, mat_dark, root)

    # -----------------------------------------------------------------------
    # 11. Hyperspace Chute Hood & 4 Glowing Blue Bars (`Hyperspace_Hood`, `Hyperspace_LED_0..3`)
    # -----------------------------------------------------------------------
    build_hyperspace_assembly(spec, mat_gunmetal, mat_crimson, mat_dark, parent=root)

    # -----------------------------------------------------------------------
    # 12. Elevated Purple Chevron Launch Ramp + Elevated Purple Launch Mini-Deck + Drop Hole
    # -----------------------------------------------------------------------
    build_elevated_ramp_and_launch_deck(
        spec,
        mat_ramp_deck,
        mat_ramp_stripe,
        mat_ramp_rail,
        mat_launch_deck,
        mat_launch_wall,
        mat_crimson,
        mat_dark,
        mat_chrome,
        parent=root,
    )

    # -----------------------------------------------------------------------
    # 13. Iconic Space Cadet Red-Outlined Silver-White Flippers
    # -----------------------------------------------------------------------
    build_flipper("Flipper_Left", 1, spec["flippers"]["left"], mat_silver_bat, mat_flipper_rubber, mat_chrome, parent=root)
    build_flipper("Flipper_Right", -1, spec["flippers"]["right"], mat_silver_bat, mat_flipper_rubber, mat_chrome, parent=root)

    # -----------------------------------------------------------------------
    # 14. Mirror-Polished Steel Pinball Prototype (`Pinball_Steel`, 36x24 smooth sphere)
    # -----------------------------------------------------------------------
    create_uv_sphere(
        "Pinball_Steel",
        spec["ballRadius"],
        (0.0, 0.0, 0.0),
        mat_steel_ball,
        segments=36,
        ring_count=24,
        parent=root,
    )

    export_glb("playfield_parts.glb")


if __name__ == "__main__":
    build_playfield_parts()
