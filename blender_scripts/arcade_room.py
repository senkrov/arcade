"""Generate and export the atmospheric Single-Row 3D Arcade Hall (.glb) built around
BAY_SPACING = 1.65m across a 14m architectural gallery:
- Active Bay 0 at x = -0.825 (Space Cadet) and Active Bay 1 at x = +0.825 (Batman 1991),
  with seamless 1.65m bay rhythm extending across 8 bays (-5.775 .. +5.775)
- Deep satin slate-obsidian floor (Room_FloorSlab), brushed brass/gunmetal floor grid (Room_FloorGrid),
  and plush dark woven front aisle runner strip (Room_AisleRunner)
- Sleek beveled cabinet bay pads (Room_MachineMat_0, Room_MachineMat_1, 1.12m x 1.88m) with
  subtle glowing focus outlines (Room_MachineMatBorder_0, Room_MachineMatBorder_1)
- Rich architectural back wall (Room_BackWall) with dark wainscot & acoustic slat paneling,
  vertical pilasters BETWEEN every 1.65m bay (-6.60, -4.95, -3.30, -1.65, 0.0, +1.65, +3.30, +4.95, +6.60),
  overhead ceiling acoustic baffle fins, recessed neon light coves (Room_NeonStripMain,
  Room_NeonStripBay_0, Room_NeonStripBay_1), and overhead recessed spotlight cans per bay.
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
    create_box,
    create_empty,
    export_glb,
    link_object,
    make_pbr_material,
    reset_scene,
    world_three_to_blender,
)

BAY_SPACING = 1.65
ACTIVE_BAYS = (-0.825, 0.825)
GALLERY_BAYS = (-7.425, -5.775, -4.125, -2.475, -0.825, 0.825, 2.475, 4.125, 5.775, 7.425)
PILASTER_XS = (-8.25, -6.60, -4.95, -3.30, -1.65, 0.0, 1.65, 3.30, 4.95, 6.60, 8.25)


def _merge_bm(dst: bmesh.types.BMesh, src: bmesh.types.BMesh) -> None:
    vmap = {v: dst.verts.new(v.co) for v in src.verts}
    for f in src.faces:
        nf = dst.faces.new([vmap[v] for v in f.verts])
        nf.smooth = f.smooth


def create_merged_beveled_boxes(
    name: str,
    specs: Sequence[Tuple[Tuple[float, float, float], Tuple[float, float, float], float]],
    mat: bpy.types.Material,
    parent: bpy.types.Object,
    bevel_segments: int = 2,
    omit_back_wall_face: bool = False,
) -> bpy.types.Object:
    """Create a single mesh merging smooth-beveled boxes: (size, loc, bevel)."""
    bm = bmesh.new()
    for size, loc, bevel in specs:
        sub = bmesh.new()
        bmesh.ops.create_cube(sub, size=1.0)
        bmesh.ops.scale(sub, vec=Vector(size), verts=sub.verts)
        for f in sub.faces:
            f.smooth = False
        if omit_back_wall_face:
            # In Blender Z-up, back wall is at +Y (Three.js -Z); omit unseen wall-buried rear face & edges
            back_faces = [f for f in sub.faces if f.normal.y > 0.8]
            if back_faces:
                bmesh.ops.delete(sub, geom=back_faces, context="FACES_ONLY")
        if bevel > 0.0:
            bevel_edges = [e for e in sub.edges if len(e.link_faces) == 2]
            if bevel_edges:
                ret = bmesh.ops.bevel(
                    sub,
                    geom=bevel_edges,
                    offset=bevel,
                    offset_type="OFFSET",
                    segments=bevel_segments,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
                for f in ret.get("faces", ()):
                    f.smooth = bevel_segments > 1
        bmesh.ops.translate(sub, verts=sub.verts, vec=Vector(loc))
        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        _merge_bm(bm, sub)
        sub.free()

    apply_bm_smooth_by_angle(bm, angle=0.82, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def create_rounded_floor_pads(
    name: str,
    specs: Sequence[Tuple[Tuple[float, float, float], Tuple[float, float, float], float, float]],
    mat: bpy.types.Material,
    parent: bpy.types.Object,
    corner_segs: int = 8,
    top_bevel_segs: int = 2,
) -> bpy.types.Object:
    """Create smooth rounded-corner, top-beveled floor mats/borders (omits hidden bottom floor face)."""
    bm = bmesh.new()
    for (w, length, h), loc, corner_r, top_bevel in specs:
        sub = bmesh.new()
        hw, hl, hh = w * 0.5, length * 0.5, h * 0.5
        cr = min(corner_r, hw * 0.45, hl * 0.45)
        tb = min(top_bevel, hh * 0.75, cr * 0.45)

        # CCW unit-style perimeter in Blender XY: (cx, cy, start_angle)
        corners = (
            (hw - cr, hl - cr, 0.0),
            (-hw + cr, hl - cr, math.pi * 0.5),
            (-hw + cr, -hl + cr, math.pi),
            (hw - cr, -hl + cr, math.pi * 1.5),
        )
        base_xy: list[Tuple[float, float, float, float]] = []
        for cx_c, cy_c, a0 in corners:
            for s in range(corner_segs + 1):
                a = a0 + (s / corner_segs) * (math.pi * 0.5)
                ca, sa = math.cos(a), math.sin(a)
                px, py = cx_c + cr * ca, cy_c + cr * sa
                if not base_xy or math.hypot(px - base_xy[-1][0], py - base_xy[-1][1]) > 1e-6:
                    base_xy.append((px, py, ca, sa))

        profile: list[Tuple[float, float]] = [(0.0, -hh)]
        for step_i in range(top_bevel_segs + 1):
            ang_t = (step_i / max(1, top_bevel_segs)) * (math.pi * 0.5)
            inset = tb * (1.0 - math.cos(ang_t))
            pz = hh - tb + tb * math.sin(ang_t)
            profile.append((inset, pz))

        rings = []
        for inset, pz in profile:
            rings.append(
                [sub.verts.new((px - nx * inset, py - ny * inset, pz)) for px, py, nx, ny in base_xy]
            )

        n_ring = len(base_xy)
        for i in range(len(rings) - 1):
            r0, r1 = rings[i], rings[i + 1]
            for k in range(n_ring):
                kn = (k + 1) % n_ring
                f = sub.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
                f.smooth = True

        top_face = sub.faces.new(rings[-1])
        top_face.smooth = False
        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        bmesh.ops.translate(sub, verts=sub.verts, vec=Vector(loc))
        _merge_bm(bm, sub)
        sub.free()

    apply_bm_smooth_by_angle(bm, angle=0.82, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def create_merged_cylinders(
    name: str,
    specs: Sequence[Tuple[float, float, float, Tuple[float, float, float], Tuple[float, float, float], bool, bool]],
    mat: bpy.types.Material,
    parent: bpy.types.Object,
    segments: int = 24,
) -> bpy.types.Object:
    """Merge multiple smooth-shaded cylinders: (r_bot, r_top, height, loc, rot, cap_bot, cap_top)."""
    bm = bmesh.new()
    for r_bot, r_top, height, loc, rot, cap_bot, cap_top in specs:
        sub = bmesh.new()
        r0_v = [
            sub.verts.new((r_bot * math.cos(2.0 * math.pi * k / segments), r_bot * math.sin(2.0 * math.pi * k / segments), -height * 0.5))
            for k in range(segments)
        ]
        r1_v = [
            sub.verts.new((r_top * math.cos(2.0 * math.pi * k / segments), r_top * math.sin(2.0 * math.pi * k / segments), height * 0.5))
            for k in range(segments)
        ]
        for k in range(segments):
            kn = (k + 1) % segments
            f = sub.faces.new((r0_v[k], r0_v[kn], r1_v[kn], r1_v[k]))
            f.smooth = True
        if cap_bot:
            fb = sub.faces.new(list(reversed(r0_v)))
            fb.smooth = False
        if cap_top:
            ft = sub.faces.new(r1_v)
            ft.smooth = False
        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        xform = Matrix.Translation(Vector(loc)) @ Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
        _merge_bm(bm, sub)
        sub.free()

    apply_bm_smooth_by_angle(bm, angle=0.82, keep_flat_faces=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def create_floor_grid(
    name: str,
    x_lines: Sequence[float],
    z_lines: Sequence[float],
    x_span: Tuple[float, float],
    z_span: Tuple[float, float],
    half_w: float,
    y_height: float,
    mat: bpy.types.Material,
    parent: bpy.types.Object,
) -> bpy.types.Object:
    """Create a single flat top-facing quad mesh for subtle architectural floor tile/brass seams."""
    bm = bmesh.new()
    x_min, x_max = x_span
    z_min, z_max = z_span
    # Three.js (x, y_height, z) -> Blender (x, -z, y_height)
    by_min, by_max = -z_max, -z_min

    for x in x_lines:
        v0 = bm.verts.new((x - half_w, by_min, y_height))
        v1 = bm.verts.new((x + half_w, by_min, y_height))
        v2 = bm.verts.new((x + half_w, by_max, y_height))
        v3 = bm.verts.new((x - half_w, by_max, y_height))
        bm.faces.new((v0, v1, v2, v3))

    for z in z_lines:
        by = -z
        v0 = bm.verts.new((x_min, by - half_w, y_height))
        v1 = bm.verts.new((x_max, by - half_w, y_height))
        v2 = bm.verts.new((x_max, by + half_w, y_height))
        v3 = bm.verts.new((x_min, by + half_w, y_height))
        bm.faces.new((v0, v1, v2, v3))

    bm.normal_update()
    for f in bm.faces:
        if f.normal.z < 0.0:
            f.normal_flip()
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_object(obj, parent)
    return obj


def build_arcade_room() -> None:
    reset_scene()
    colors = STYLE["colors"]
    emissive = STYLE["emissive_strength"]

    # Rich Atmospheric Single-Row Arcade Hall Palette
    mat_floor = make_pbr_material("Room_Floor", (0.016, 0.020, 0.036, 1.0), roughness=0.76, metallic=0.08)
    mat_floor_brass = make_pbr_material("Room_FloorBrassGrid", (0.16, 0.13, 0.08, 1.0), roughness=0.46, metallic=0.62)
    mat_runner = make_pbr_material("Room_AisleRunnerMat", (0.024, 0.028, 0.052, 1.0), roughness=0.92, metallic=0.02)
    mat_runner_weave = make_pbr_material("Room_AisleRunnerTrimMat", (0.28, 0.21, 0.09, 1.0), roughness=0.48, metallic=0.58)

    mat_pad = make_pbr_material("Room_CabinetMat", (0.036, 0.046, 0.082, 1.0), roughness=0.86, metallic=0.04)
    mat_pad_gallery = make_pbr_material("Room_GalleryPadMat", (0.022, 0.028, 0.050, 1.0), roughness=0.88, metallic=0.04)
    mat_mat_trim_m1 = make_pbr_material(
        "Room_MatTrim_M1",
        colors["cabinet_stripe_coral"],
        roughness=0.42,
        metallic=0.08,
        emissive_color=colors["cabinet_stripe_coral"],
        emissive_strength=0.36,
    )
    mat_mat_trim_m2 = make_pbr_material(
        "Room_MatTrim_M2",
        (0.96, 0.78, 0.08, 1.0),
        roughness=0.42,
        metallic=0.08,
        emissive_color=(0.96, 0.78, 0.08, 1.0),
        emissive_strength=0.36,
    )

    mat_wall = make_pbr_material("Room_Wall", (0.024, 0.030, 0.054, 1.0), roughness=0.86, metallic=0.04)
    mat_wainscot = make_pbr_material("Room_WainscotMat", (0.015, 0.019, 0.035, 1.0), roughness=0.72, metallic=0.08)
    mat_slat = make_pbr_material("Room_AcousticSlatMat", (0.038, 0.028, 0.024, 1.0), roughness=0.68, metallic=0.06)
    mat_pilaster = make_pbr_material("Room_PilasterMat", (0.020, 0.025, 0.046, 1.0), roughness=0.62, metallic=0.14)
    mat_brass_trim = make_pbr_material("Room_BrassTrim", (0.44, 0.33, 0.14, 1.0), roughness=0.38, metallic=0.72)
    mat_gunmetal = make_pbr_material("Room_Gunmetal", (0.065, 0.078, 0.115, 1.0), roughness=0.44, metallic=0.64)

    mat_neon_cyan = make_pbr_material(
        "Room_NeonCove",
        colors["room_neon"],
        roughness=0.22,
        metallic=0.05,
        emissive_color=colors["room_neon"],
        emissive_strength=emissive["room_neon"],
    )
    mat_neon_gold = make_pbr_material(
        "Room_NeonWarm",
        (1.0, 0.76, 0.12, 1.0),
        roughness=0.22,
        metallic=0.05,
        emissive_color=(1.0, 0.76, 0.12, 1.0),
        emissive_strength=1.28,
    )
    mat_neon_gallery = make_pbr_material(
        "Room_NeonGallery",
        (0.18, 0.56, 0.88, 1.0),
        roughness=0.28,
        metallic=0.05,
        emissive_color=(0.18, 0.56, 0.88, 1.0),
        emissive_strength=0.68,
    )
    mat_spot_glow = make_pbr_material(
        "Room_SpotlightGlow",
        (1.0, 0.91, 0.74, 1.0),
        roughness=0.18,
        metallic=0.04,
        emissive_color=(1.0, 0.88, 0.64, 1.0),
        emissive_strength=1.45,
    )

    root = create_empty("Arcade_Room_Root")

    # -----------------------------------------------------------------------
    # 1. Satin Slate-Obsidian Floor + Brushed Brass/Gunmetal Bay Grid + Woven Aisle Runner
    # -----------------------------------------------------------------------
    gallery_w = 17.70
    create_box(
        "Room_FloorSlab",
        (18.7, 11.2, 0.06),
        world_three_to_blender(0.0, -0.03, 1.8),
        mat_floor,
        parent=root,
    )

    # Architectural floor grid locked to exact 1.65m bay boundaries
    create_floor_grid(
        "Room_FloorGrid",
        x_lines=PILASTER_XS,
        z_lines=(-1.12, 1.08, 2.42, 3.80, 5.20),
        x_span=(-8.65, 8.65),
        z_span=(-1.46, 5.80),
        half_w=0.0055,
        y_height=0.0012,
        mat=mat_floor_brass,
        parent=root,
    )

    # Plush dark woven front aisle runner along the player walkway in front of the row
    runner_z = 1.75
    runner_d = 1.18
    create_merged_beveled_boxes(
        "Room_AisleRunner",
        [((gallery_w - 0.6, runner_d, 0.0045), world_three_to_blender(0.0, 0.0022, runner_z), 0.002)],
        mat_runner,
        parent=root,
    )
    create_merged_beveled_boxes(
        "Room_AisleRunnerTrim",
        [
            ((gallery_w - 0.56, 0.018, 0.0052), world_three_to_blender(0.0, 0.0026, runner_z - runner_d * 0.5), 0.0015),
            ((gallery_w - 0.56, 0.018, 0.0052), world_three_to_blender(0.0, 0.0026, runner_z + runner_d * 0.5), 0.0015),
        ],
        mat_runner_weave,
        parent=root,
    )

    # -----------------------------------------------------------------------
    # 2. Sleek Uniform Beveled Cabinet Bay Pads (1.12m x 1.88m across all 10 gallery bays)
    #    + Template Focus Outlines (extracted & cloned dynamically per active bay at load time)
    # -----------------------------------------------------------------------
    pad_w = 1.12
    pad_l = 1.88
    pad_z = 0.04

    for idx, (bx, trim_mat) in enumerate(zip(ACTIVE_BAYS, (mat_mat_trim_m1, mat_mat_trim_m2))):
        create_rounded_floor_pads(
            f"Room_MachineMat_{idx}",
            [((pad_w, pad_l, 0.008), world_three_to_blender(bx, 0.004, pad_z), 0.028, 0.0038)],
            mat_pad,
            parent=root,
            corner_segs=8,
            top_bevel_segs=2,
        )
        create_rounded_floor_pads(
            f"Room_MachineMatBorder_{idx}",
            [((pad_w + 0.04, pad_l + 0.04, 0.005), world_three_to_blender(bx, 0.0025, pad_z), 0.048, 0.0022)],
            trim_mat,
            parent=root,
            corner_segs=8,
            top_bevel_segs=2,
        )

    # Uniform beveled pads across all flanking 1.65m bays so odd & even counts (1..10 bays) match 1:1
    flanking_pad_specs = [
        ((pad_w, pad_l, 0.008), world_three_to_blender(bx, 0.004, pad_z), 0.028, 0.0038)
        for bx in GALLERY_BAYS
        if bx not in ACTIVE_BAYS
    ]
    create_rounded_floor_pads("Room_GalleryMats", flanking_pad_specs, mat_pad, parent=root, corner_segs=6, top_bevel_segs=2)

    # -----------------------------------------------------------------------
    # 3. Rich 14m Architectural Back Wall, Wainscot, Acoustic Slats & 1.65m Pilasters
    # -----------------------------------------------------------------------
    wall_h = 4.6
    back_z = -1.48
    side_x = gallery_w * 0.5  # 7.20m (14.4m clear gallery width)

    create_box(
        "Room_BackWall",
        (gallery_w + 0.32, 0.16, wall_h),
        world_three_to_blender(0.0, wall_h * 0.5, back_z),
        mat_wall,
        parent=root,
    )
    create_box(
        "Room_LeftWall",
        (0.16, 9.6, wall_h),
        world_three_to_blender(-side_x, wall_h * 0.5, 3.2),
        mat_wall,
        parent=root,
    )
    create_box(
        "Room_RightWall",
        (0.16, 9.6, wall_h),
        world_three_to_blender(side_x, wall_h * 0.5, 3.2),
        mat_wall,
        parent=root,
    )

    # Baseboards + wainscot dado rail along back & return walls
    create_merged_beveled_boxes(
        "Room_Baseboards",
        [
            ((gallery_w, 0.05, 0.15), world_three_to_blender(0.0, 0.075, back_z + 0.095), 0.005),
            ((gallery_w, 0.045, 0.048), world_three_to_blender(0.0, 1.04, back_z + 0.098), 0.004),
            ((0.05, 9.4, 0.15), world_three_to_blender(-side_x + 0.095, 0.075, 3.2), 0.005),
            ((0.05, 9.4, 0.15), world_three_to_blender(side_x - 0.095, 0.075, 3.2), 0.005),
        ],
        mat_wainscot,
        parent=root,
        bevel_segments=2,
    )

    # Recessed dark wainscot dado panels + upper vertical acoustic wood/charcoal slats inside each 1.65m bay
    wainscot_specs = []
    slat_specs = []
    for bx in GALLERY_BAYS:
        wainscot_specs.append(
            ((1.36, 0.028, 0.76), world_three_to_blender(bx, 0.56, back_z + 0.092), 0.006)
        )
        # 11 rhythmic vertical acoustic slats per 1.65m bay (y in [1.12..2.04])
        for s_idx in range(-5, 6):
            sx = bx + s_idx * 0.122
            slat_specs.append(
                ((0.042, 0.032, 0.90), world_three_to_blender(sx, 1.57, back_z + 0.094), 0.003)
            )
    create_merged_beveled_boxes("Room_WainscotPanels", wainscot_specs, mat_wainscot, parent=root, bevel_segments=2, omit_back_wall_face=True)
    create_merged_beveled_boxes("Room_AcousticSlats", slat_specs, mat_slat, parent=root, bevel_segments=1, omit_back_wall_face=True)

    # Vertical Architectural Pilasters placed strictly BETWEEN bays at 1.65m intervals!
    pilaster_specs = []
    pilaster_trim_specs = []
    for px in PILASTER_XS:
        pilaster_specs.append(
            ((0.17, 0.13, wall_h), world_three_to_blender(px, wall_h * 0.5, back_z + 0.11), 0.010)
        )
        pilaster_specs.append(
            ((0.09, 0.035, wall_h - 0.40), world_three_to_blender(px, wall_h * 0.5, back_z + 0.18), 0.005)
        )
        pilaster_trim_specs.append(
            ((0.195, 0.155, 0.055), world_three_to_blender(px, 0.18, back_z + 0.115), 0.004)
        )
        pilaster_trim_specs.append(
            ((0.195, 0.155, 0.042), world_three_to_blender(px, 2.26, back_z + 0.115), 0.004)
        )
    create_merged_beveled_boxes("Room_Pilasters", pilaster_specs, mat_pilaster, parent=root, bevel_segments=2, omit_back_wall_face=True)
    create_merged_beveled_boxes("Room_PilasterTrim", pilaster_trim_specs, mat_brass_trim, parent=root, bevel_segments=1, omit_back_wall_face=True)

    # -----------------------------------------------------------------------
    # 4. Recessed Architectural Light Coves, Overhead Ceiling Baffles & Spotlight Cans
    # -----------------------------------------------------------------------
    create_merged_beveled_boxes(
        "Room_CoveHeader",
        [
            ((16.9, 0.16, 0.09), world_three_to_blender(0.0, 2.27, back_z + 0.12), 0.008),
            ((16.9, 0.22, 0.14), world_three_to_blender(0.0, 3.92, back_z + 0.14), 0.010),
        ],
        mat_gunmetal,
        parent=root,
        bevel_segments=3,
        omit_back_wall_face=True,
    )

    create_merged_beveled_boxes(
        "Room_NeonStripMain",
        [((16.6, 0.030, 0.028), world_three_to_blender(0.0, 2.20, back_z + 0.14), 0.006)],
        mat_neon_cyan,
        parent=root,
        bevel_segments=3,
        omit_back_wall_face=True,
    )

    # Active Bay Companion Neon Coves at exact bay centers (-0.825 & +0.825)
    # Extracted & cloned dynamically per active bay at runtime by UnifiedMachineLoader!
    create_merged_beveled_boxes(
        "Room_NeonStripBay_0",
        [((1.26, 0.026, 0.022), world_three_to_blender(ACTIVE_BAYS[0], 2.09, back_z + 0.125), 0.0055)],
        mat_neon_cyan,
        parent=root,
        bevel_segments=3,
        omit_back_wall_face=True,
    )
    create_merged_beveled_boxes(
        "Room_NeonStripBay_1",
        [((1.26, 0.026, 0.022), world_three_to_blender(ACTIVE_BAYS[1], 2.09, back_z + 0.125), 0.0055)],
        mat_neon_gold,
        parent=root,
        bevel_segments=3,
        omit_back_wall_face=True,
    )

    # Subtle ambient cove strips in flanking gallery bays
    gallery_neon_specs = [
        ((1.18, 0.022, 0.018), world_three_to_blender(bx, 2.09, back_z + 0.12), 0.0045)
        for bx in (-5.775, -4.125, -2.475, 2.475, 4.125, 5.775)
    ]
    create_merged_beveled_boxes("Room_NeonStripGallery", gallery_neon_specs, mat_neon_gallery, parent=root, bevel_segments=2, omit_back_wall_face=True)

    # Overhead Architectural Ceiling Acoustic Baffle Fins + Suspended Spotlight Track
    baffle_specs = []
    for k in range(-10, 11):
        bx_baffle = k * (BAY_SPACING * 0.5)
        baffle_specs.append(
            ((0.045, 4.2, 0.24), world_three_to_blender(bx_baffle, 4.18, 0.65), 0.006)
        )
    # Cross-beams tying ceiling baffles + spotlight gantry bar at y = 3.68, z = -0.02
    baffle_specs.append(((16.9, 0.11, 0.075), world_three_to_blender(0.0, 3.72, -0.04), 0.006))
    baffle_specs.append(((16.9, 0.09, 0.075), world_three_to_blender(0.0, 4.32, 1.85), 0.006))
    create_merged_beveled_boxes("Room_CeilingBaffles", baffle_specs, mat_gunmetal, parent=root, bevel_segments=1)

    # Overhead Recessed / Gimbal Spotlight Cans centered directly over every 1.65m bay!
    can_specs = []
    lens_specs = []
    for bx in GALLERY_BAYS:
        # Slight forward pitch aimed down at each pinball playfield
        pitch = (-0.16, 0.0, 0.0)
        can_specs.append(
            (0.068, 0.056, 0.15, world_three_to_blender(bx, 3.62, -0.04), pitch, False, True)
        )
        lens_specs.append(
            (0.054, 0.054, 0.012, world_three_to_blender(bx, 3.55, -0.028), pitch, True, False)
        )
    create_merged_cylinders("Room_SpotlightCans", can_specs, mat_pilaster, parent=root, segments=24)
    create_merged_cylinders("Room_SpotlightLenses", lens_specs, mat_spot_glow, parent=root, segments=24)

    export_glb("arcade_room.glb")


if __name__ == "__main__":
    build_arcade_room()
