"""Headless Blender Cycles Ambient Occlusion Baker & Playfield Compositor:
- Imports `public/assets/models/playfield_parts.glb` (Space Cadet) and
  `public/assets/models/batman_playfield.glb` (Batman 1991)
- Hides `Pinball_Steel`, `Playfield_ArtDeck` / `Playfield_Base` / `Playfield_Board`,
  dynamic flippers, and flush flat LED caps while keeping all 3D walls, guide islands,
  side cheeks, bumpers, slingshots, ramps, targets, Batcave hood, Museum, and posts
  as Cycles AO occluders
- Creates a clean UV-mapped receiver plane at `z = 0.0005` matching `Playfield_ArtDeck`
  exact dimensions and UVs (`v_tl -> (-hw, +hl)`)
- Bakes 1024x2048 Cycles AO (`device='CPU'`, `samples=48`, `ao_distance=0.14m`),
  applies `ImageFilter.GaussianBlur(radius=1.5)` for zero grain, exports
  `playfield_ao.png`, and multiply-composites (`ao_strength = 0.62`, keeping lit
  insert centers bright) onto both `playfield.png` textures!
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

REPO_ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = REPO_ROOT / "public" / "assets" / "models"
TEXTURES_DIR = REPO_ROOT / "public" / "assets" / "textures"
CACHE_DIR = Path.home() / ".cache" / "arcade"

BAKE_W, BAKE_H = 1024, 2048
AO_DISTANCE = 0.14
AO_SAMPLES = 48
AO_STRENGTH = 0.62


def should_hide_from_ao(obj_name: str) -> bool:
    """Hide playfield deck/board, steel ball, moving flippers/post, clear shooter cover,
    and flat z~0.002m LED lenses (while keeping their physical bezels & all 3D hardware!).
    """
    exact_hide = {
        "Pinball_Steel",
        "Playfield_ArtDeck",
        "Playfield_Base",
        "Playfield_Board",
        "Flipper_Left",
        "Flipper_Right",
        "CenterPost_Blocker",
        "CenterPost_ChromeCap",
        "Axis_ShooterRamp_Deck",
        "GravityWell_CoreLED",
        "BlackHole_LED",
        "ReDeploy_LED",
        "ShootAgain_LED",
        "Mystery_ScoopLED",
        "RolloverWires",
        "Rollover_Wires",
    }
    if obj_name in exact_hide:
        return True

    prefix_hide = (
        "Flipper_Left_",
        "Flipper_Right_",
        "RolloverLED_",
        "CenterRingLED_",
        "InnerRingLED_",
        "StandupLED_",
        "Ramp_LED_",
        "Hyperspace_LED_",
        "WormholeLED_",
        "KickbackLED_",
    )
    return obj_name.startswith(prefix_hide)


def build_space_cadet_insert_mask(spec: dict, w: int, h: int) -> np.ndarray:
    """Build a soft [0..1] protection mask keeping lit Space Cadet insert centers bright."""
    mask_img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(mask_img)

    pf_w, pf_l = spec["width"], spec["length"]
    pf_hw, pf_hl = spec["halfWidth"], spec["halfLength"]

    def to_px(px: float, py: float) -> tuple[float, float]:
        return ((px + pf_hw) / pf_w * w, (py + pf_hl) / pf_l * h)

    def rx_p(r: float) -> float:
        return r / pf_w * w

    def ry_p(r: float) -> float:
        return r / pf_l * h

    # Center rings (16 outer + 9 inner + core)
    cr = spec["centerRings"]
    gwx, gwy = cr["centerX"], cr["centerY"]
    for i in range(cr["outerCount"]):
        ang = (i / cr["outerCount"]) * 2.0 * math.pi - math.pi * 0.5
        cx, cy = to_px(gwx + math.cos(ang) * cr["outerRadius"], gwy + math.sin(ang) * cr["outerRadius"])
        rx, ry = rx_p(0.0085), ry_p(0.0085)
        d.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=255)
    for i in range(cr["innerCount"]):
        ang = (i / cr["innerCount"]) * 2.0 * math.pi - math.pi * 0.5
        cx, cy = to_px(gwx + math.cos(ang) * cr["innerRadius"], gwy + math.sin(ang) * cr["innerRadius"])
        rx, ry = rx_p(0.0080), ry_p(0.0080)
        d.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=255)
    gcx, gcy = to_px(gwx, gwy)
    d.ellipse((gcx - rx_p(0.036), gcy - ry_p(0.036), gcx + rx_p(0.036), gcy + ry_p(0.036)), fill=185)

    # Playfield rollover jewels
    for lane in spec["rolloverLanes"]:
        if lane["layer"] != "playfield":
            continue
        lx, ly = to_px(lane["x"], lane["y"])
        rx, ry = rx_p(lane["radius"] * 0.78), ry_p(lane["radius"] * 0.95)
        d.ellipse((lx - rx, ly - ry, lx + rx, ly + ry), fill=245)

    # Wormholes, Black Hole, Hyperspace LEDs, Kickbacks, Redeploy, Skill Shot gates
    for wh in spec["wormholes"]:
        wx, wy = to_px(wh["x"], wh["y"])
        d.ellipse((wx - rx_p(0.014), wy - ry_p(0.014), wx + rx_p(0.014), wy + ry_p(0.014)), fill=230)

    for hp in spec["kickouts"]["hyperspace"]["ledPositions"]:
        hx, hy = to_px(hp["x"], hp["y"])
        d.ellipse((hx - rx_p(0.010), hy - ry_p(0.010), hx + rx_p(0.010), hy + ry_p(0.010)), fill=240)

    for kb in spec["kickbacks"]:
        kx, ky = to_px(kb["x"], kb["y"])
        d.ellipse((kx - rx_p(0.011), ky - ry_p(0.011), kx + rx_p(0.011), ky + ry_p(0.011)), fill=240)

    rd = spec["redeployLed"]
    rdx, rdy = to_px(rd["x"], rd["y"])
    d.ellipse((rdx - rx_p(0.010), rdy - ry_p(0.010), rdx + rx_p(0.010), rdy + ry_p(0.010)), fill=245)

    div_x = spec["shooterDividerX"] + spec["shooterDividerHalfThick"]
    for gy in spec["skillShot"]["gateYs"]:
        x0, y0 = to_px(div_x + 0.002, gy + 0.010)
        x1, y1 = to_px(pf_hw - 0.003, gy - 0.012)
        d.line([(x0, y0), (x1, y1)], fill=235, width=10)

    mask_blur = mask_img.filter(ImageFilter.GaussianBlur(radius=3.0))
    return np.asarray(mask_blur, dtype=np.float32) / 255.0


def build_batman_insert_mask(spec: dict, w: int, h: int) -> np.ndarray:
    """Build a soft [0..1] protection mask keeping lit Batman insert plaques & labels bright."""
    mask_img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(mask_img)

    pf_w, pf_l = spec["width"], spec["length"]
    pf_hw, pf_hl = spec["halfWidth"], spec["halfLength"]

    def to_px(px: float, py: float) -> tuple[float, float]:
        return ((px + pf_hw) / pf_w * w, (py + pf_hl) / pf_l * h)

    # 6 Batcave Ramp Value plaques
    for rv in spec["inserts"]["rampValues"]:
        rx, ry = to_px(rv["x"], rv["y"])
        d.rounded_rectangle((rx - 38, ry - 21, rx + 38, ry + 21), radius=6, fill=255)

    # 2X / 4X / 6X Bonus Multipliers & Shoot Again
    for m in spec["inserts"]["bonusMultipliers"]:
        mx, my = to_px(m["x"], m["y"])
        d.ellipse((mx - 22, my - 22, mx + 22, my + 22), fill=255)

    sa = spec["inserts"]["shootAgain"]
    sax, say = to_px(sa["x"], sa["y"])
    d.ellipse((sax - 28, say - 28, sax + 28, say + 28), fill=255)

    # B-A-T-M-A-N inserts
    for item in spec["flugelheimMuseum"]["batmanInserts"]:
        ix, iy = to_px(item["x"], item["y"])
        d.ellipse((ix - 20, iy - 20, ix + 20, iy + 20), fill=255)

    # Mystery Scoop & Rollovers
    ms = spec["mysteryScoop"]
    msx, msy = to_px(ms["x"], ms["y"])
    d.ellipse((msx - 30, msy - 30, msx + 30, msy + 30), fill=240)

    for lane in spec["rolloverLanes"]:
        lx, ly = to_px(lane["x"], lane["y"])
        d.rounded_rectangle((lx - 18, ly - 42, lx + 18, ly + 42), radius=8, fill=235)

    mask_blur = mask_img.filter(ImageFilter.GaussianBlur(radius=3.5))
    return np.asarray(mask_blur, dtype=np.float32) / 255.0


def bake_table_ao(
    label: str,
    glb_path: Path,
    spec_path: Path,
    tex_dir: Path,
    base_cache_path: Path,
    is_batman: bool,
) -> None:
    with open(spec_path, "r", encoding="utf-8") as f:
        spec = json.load(f)

    # 1. Reset factory scene & import playfield GLB
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0

    bpy.ops.import_scene.gltf(filepath=str(glb_path))

    # Measure exact Playfield_ArtDeck bounds if present, else use spec width/length
    pf_w = float(spec["width"])
    pf_l = float(spec["length"])
    art_deck = bpy.data.objects.get("Playfield_ArtDeck")
    if art_deck is not None and isinstance(art_deck.data, bpy.types.Mesh) and len(art_deck.data.vertices) >= 4:
        xs = [ (art_deck.matrix_world @ v.co).x for v in art_deck.data.vertices ]
        ys = [ (art_deck.matrix_world @ v.co).y for v in art_deck.data.vertices ]
        measured_w = max(xs) - min(xs)
        measured_l = max(ys) - min(ys)
        if measured_w > 0.2 and measured_l > 0.4:
            pf_w, pf_l = measured_w, measured_l

    hw = pf_w * 0.5
    hl = pf_l * 0.5

    # Clean opaque diffuse occluder material so semi-transparent ramps cast crisp noise-free AO
    occ_mat = bpy.data.materials.new(name="AO_Occluder_Mat")
    occ_mat.use_nodes = True
    occ_bsdf = occ_mat.node_tree.nodes.get("Principled BSDF")
    if occ_bsdf is not None:
        occ_bsdf.inputs["Base Color"].default_value = (0.65, 0.65, 0.65, 1.0)
        occ_bsdf.inputs["Roughness"].default_value = 0.85
        occ_bsdf.inputs["Alpha"].default_value = 1.0

    occluder_count = 0
    for obj in list(bpy.data.objects):
        if should_hide_from_ao(obj.name) or (obj.parent and should_hide_from_ao(obj.parent.name)):
            obj.hide_render = True
            obj.hide_viewport = True
        elif obj.type == "MESH":
            obj.hide_render = False
            obj.hide_viewport = False
            obj.data.materials.clear()
            obj.data.materials.append(occ_mat)
            occluder_count += 1

    # 2. Create UV-mapped receiver plane at z = 0.0005 matching Playfield_ArtDeck UVs!
    #    v_tl -> (-hw, +hl) gets Blender UV (0.0, 0.0) matching create_uv_quad_oriented;
    #    in bake_img.pixels (bottom-to-top V=[0..1]), row 0 is V=0 -> v_tl (Top Arch = top of PNG)!
    bm = bmesh.new()
    v_bl = bm.verts.new((-hw, -hl, 0.0005))
    v_br = bm.verts.new((hw, -hl, 0.0005))
    v_tr = bm.verts.new((hw, hl, 0.0005))
    v_tl = bm.verts.new((-hw, hl, 0.0005))
    face = bm.faces.new((v_bl, v_br, v_tr, v_tl))
    uv_layer = bm.loops.layers.uv.new("UVMap")
    for loop, uv in zip(face.loops, [(0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)]):
        loop[uv_layer].uv = uv
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    rec_mesh = bpy.data.meshes.new("AO_Receiver_Mesh")
    bm.to_mesh(rec_mesh)
    bm.free()
    rec_obj = bpy.data.objects.new("AO_Receiver_Plane", rec_mesh)
    scene.collection.objects.link(rec_obj)

    # 3. Configure Cycles CPU AO Bake (samples=48, white AO world, ao_distance=0.14m, bake_type='AO')
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = AO_SAMPLES
    scene.cycles.use_denoising = False

    world = bpy.data.worlds.new("AO_World")
    world.use_nodes = True
    bg_node = world.node_tree.nodes.get("Background")
    if bg_node is not None:
        bg_node.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
        bg_node.inputs["Strength"].default_value = 1.0
    world.light_settings.distance = AO_DISTANCE
    world.light_settings.ao_factor = 1.0
    scene.world = world

    bake_img = bpy.data.images.new("Playfield_AO_Bake", width=BAKE_W, height=BAKE_H, alpha=False, float_buffer=True)
    bake_img.colorspace_settings.name = "Non-Color"

    rec_mat = bpy.data.materials.new(name="AO_Receiver_Mat")
    rec_mat.use_nodes = True
    nt = rec_mat.node_tree
    tex_node = nt.nodes.new("ShaderNodeTexImage")
    tex_node.image = bake_img
    tex_node.select = True
    nt.nodes.active = tex_node

    rec_obj.data.materials.append(rec_mat)

    for o in bpy.context.selected_objects:
        o.select_set(False)
    rec_obj.select_set(True)
    bpy.context.view_layer.objects.active = rec_obj

    scene.render.bake.margin = 4
    bpy.ops.object.bake(type="AO")

    # Extract linear [0..1] float buffer (row 0 = UV v=0.0 = v_tl = Top Arch!)
    raw_px = np.array(bake_img.pixels[:], dtype=np.float32).reshape((BAKE_H, BAKE_W, 4))
    ao_linear = np.clip(raw_px[:, :, 0], 0.0, 1.0)

    # Convert to 8-bit grayscale, apply GaussianBlur(radius=1.5) for zero Cycles grain, and save playfield_ao.png
    ao_u8 = np.clip(ao_linear * 255.0 + 0.5, 0, 255).astype(np.uint8)
    ao_pil = Image.fromarray(ao_u8, mode="L").filter(ImageFilter.GaussianBlur(radius=1.5))

    ao_out_path = tex_dir / "playfield_ao.png"
    ao_pil.convert("RGB").save(ao_out_path, format="PNG", optimize=True)

    # 4. Multiply-composite (ao_strength = 0.62, keeping lit insert centers bright!) onto playfield.png
    pf_path = tex_dir / "playfield.png"
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if not base_cache_path.exists():
        Image.open(pf_path).convert("RGB").save(base_cache_path, format="PNG")

    base_img = Image.open(base_cache_path).convert("RGB")
    if base_img.size != (BAKE_W, BAKE_H):
        base_img = base_img.resize((BAKE_W, BAKE_H), Image.Resampling.LANCZOS)

    base_arr = np.asarray(base_img, dtype=np.float32)
    ao_smooth = np.asarray(ao_pil, dtype=np.float32) / 255.0
    # Slight gamma curve on AO accentuates tight base contact creases while keeping wide midtones clean
    ao_shaped = np.clip(ao_smooth ** 1.15, 0.0, 1.0)

    insert_mask = (
        build_batman_insert_mask(spec, BAKE_W, BAKE_H)
        if is_batman
        else build_space_cadet_insert_mask(spec, BAKE_W, BAKE_H)
    )
    eff_strength = AO_STRENGTH * (1.0 - 0.82 * insert_mask)
    mult = 1.0 - eff_strength * (1.0 - ao_shaped)

    comp_arr = np.clip(base_arr * mult[:, :, None], 0.0, 255.0).astype(np.uint8)
    comp_img = Image.fromarray(comp_arr, mode="RGB")
    comp_img.save(pf_path, format="PNG", optimize=True)

    print(
        f"[bake_ao:{label}] occluders={occluder_count}, "
        f"ao_range=[{ao_smooth.min():.3f}..{ao_smooth.max():.3f}], "
        f"wrote {ao_out_path.name} ({ao_out_path.stat().st_size:,} B) & "
        f"composited {pf_path.name} ({pf_path.stat().st_size:,} B)"
    )


def main() -> None:
    bake_table_ao(
        label="space_cadet",
        glb_path=MODELS_DIR / "playfield_parts.glb",
        spec_path=REPO_ROOT / "src" / "config" / "tableSpec.json",
        tex_dir=TEXTURES_DIR / "space_cadet",
        base_cache_path=CACHE_DIR / "space_cadet_playfield_base.png",
        is_batman=False,
    )
    bake_table_ao(
        label="batman_1991",
        glb_path=MODELS_DIR / "batman_playfield.glb",
        spec_path=REPO_ROOT / "src" / "tables" / "batman_layout.json",
        tex_dir=TEXTURES_DIR / "batman",
        base_cache_path=CACHE_DIR / "batman_playfield_base.png",
        is_batman=True,
    )


if __name__ == "__main__":
    main()
