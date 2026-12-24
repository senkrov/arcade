"""Generate high-craft 2048x4096 3D Pinball: Space Cadet playfield artwork
(Retro-Futuristic Orbital Command Deck) aligned 1:1 with src/config/tableSpec.json,
rendered at 2x supersampling (4096x8192) and downsampled with LANCZOS to Sharp-YUV WebP:
- Deep metallic midnight-indigo & gunmetal-slate segmented hull deck plates with
  beveled plate seams, micro-rivets, Rec.709 dark-socket black-point anchoring, and reactor vignette
- Clean technical orbital trajectory lanes & glowing cyan/gold chevron guides
  sweeping smoothly into the Left Launch Ramp, Right Orbit, and Hyperspace Chute
- Bold high-contrast golden diamond/star bullseye target on the center 75K Skill Shot gate
  plus crisp geometric warp starburst iconography on the Space Warp hexagon (zero micro-text)
- Rich concentric Gravity Well Reactor in the center with precision-machined
  metallic bezel rings, turbine/star-chart radial ticks, compass lugs, and warm amber/cyan core depth
- Recessed dark-bezel light wells at every rollover, wormhole, kickback, standup,
  and mission insert position so 3D LEDs sit inside machined sockets
- Clean, sleek lower flipper deck housing (dark brushed titanium/violet starship
  nosecone bridge with crisp gold/crimson pinstripes)
"""

from __future__ import annotations

import json
import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

REPO_ROOT = Path(__file__).resolve().parent.parent
SPEC_PATH = REPO_ROOT / "src" / "config" / "tableSpec.json"
OUT_PATH = REPO_ROOT / "public" / "assets" / "textures" / "space_cadet" / "playfield.webp"
PREVIEW_OUT_PATH = (
    REPO_ROOT / "public" / "assets" / "textures" / "space_cadet" / "playfield_preview.webp"
)
LEGACY_PNG_PATH = REPO_ROOT / "public" / "assets" / "textures" / "space_cadet" / "playfield.png"
BASE_CACHE_PATH = Path.home() / ".cache" / "arcade" / "space_cadet_playfield_base.webp"

PREVIEW_W, PREVIEW_H = 512, 1024
PREVIEW_MAX_BYTES = 58_000

SCALE = 2
FINAL_W, FINAL_H = 2048, 4096
W, H = FINAL_W * SCALE, FINAL_H * SCALE
# Normalized pixel multiplier relative to 2048x4096 reference strokes
S = W / 2048.0

# Cohesive Orbital Command Deck Palette
NAVY_VOID = (6, 10, 26)
SLATE_DARK = (14, 22, 48)
GUNMETAL_MID = (32, 46, 86)
STEEL_SPECULAR = (108, 148, 214)
CYAN_ORBIT = (42, 214, 255)
CYAN_BRIGHT = (156, 246, 255)
GOLD_COMMAND = (252, 194, 46)
GOLD_BRIGHT = (255, 232, 132)
AMBER_REACTOR = (255, 138, 28)
CRIMSON_CADET = (222, 28, 36)
EMERALD_WARP = (48, 232, 134)
VIOLET_BRIDGE = (56, 36, 108)


def ipx(v: float) -> int:
    return max(1, int(round(v * S)))


def fpx(v: float) -> float:
    return v * S


def sample_catmull_2d(
    pts: list[tuple[float, float]], samples_per_seg: int = 18
) -> list[tuple[float, float]]:
    """Evaluate a smooth 2D Catmull-Rom spline through control points."""
    if len(pts) < 2:
        return list(pts)
    n = len(pts)
    out: list[tuple[float, float]] = []
    for i in range(n - 1):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[min(n - 1, i + 2)]
        steps = samples_per_seg + 1 if i == n - 2 else samples_per_seg
        for s in range(steps):
            t = s / samples_per_seg
            t2 = t * t
            t3 = t2 * t
            cx = 0.5 * (
                2.0 * p1[0]
                + (-p0[0] + p2[0]) * t
                + (2.0 * p0[0] - 5.0 * p1[0] + 4.0 * p2[0] - p3[0]) * t2
                + (-p0[0] + 3.0 * p1[0] - 3.0 * p2[0] + p3[0]) * t3
            )
            cy = 0.5 * (
                2.0 * p1[1]
                + (-p0[1] + p2[1]) * t
                + (2.0 * p0[1] - 5.0 * p1[1] + 4.0 * p2[1] - p3[1]) * t2
                + (-p0[1] + 3.0 * p1[1] - 3.0 * p2[1] + p3[1]) * t3
            )
            out.append((cx, cy))
    return out


def standup_led_offset(t: dict) -> tuple[float, float]:
    """Exact mirror of standup_led_offset() in blender_scripts/playfield_parts.py."""
    bank = t["bank"]
    if bank == "hazard_left":
        return (0.019, -0.003)
    if bank == "hazard_right":
        return (-0.019, 0.004)
    if bank == "mission_spot":
        return (0.019, 0.0)
    if bank == "wormhole":
        return (-0.015, 0.015)
    dx = -0.198 - t["x"]
    dy = -0.418 - t["y"]
    d = math.hypot(dx, dy) or 1.0
    return (dx / d * 0.018, dy / d * 0.018)


def anchor_rec709_black_point(img_rgb: Image.Image) -> Image.Image:
    """Anchor dark recessed sockets along Rec.709 luminance so black wells have zero grey haze."""
    arr = np.asarray(img_rgb, dtype=np.float32)
    lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
    # Smooth toe curve below Y=26 pulls recessed sockets to deep obsidian while keeping midtones untouched
    toe = np.clip(lum / 26.0, 0.0, 1.0)
    scale = 0.52 + 0.48 * (toe * toe * (3.0 - 2.0 * toe))
    # Slight mid-to-high crispness S-lift
    arr = arr * scale[:, :, None]
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")


def main() -> None:
    with open(SPEC_PATH, "r", encoding="utf-8") as f:
        spec = json.load(f)

    pf_w = spec["width"]        # 0.56
    pf_l = spec["length"]       # 1.10
    pf_hw = spec["halfWidth"]   # 0.28
    pf_hl = spec["halfLength"]  # 0.55

    def to_px(px: float, py: float) -> tuple[float, float]:
        return ((px + pf_hw) / pf_w * W, (py + pf_hl) / pf_l * H)

    def rx_px(r: float) -> float:
        return r / pf_w * W

    def ry_px(r: float) -> float:
        return r / pf_l * H

    rng = random.Random(2026)
    gw = spec["centerRings"]
    gwx, gwy = gw["centerX"], gw["centerY"]  # (-0.025, 0.165)

    # -----------------------------------------------------------------------
    # 1. Deep Metallic Midnight-Indigo & Gunmetal-Slate Hull Base + Reactor Vignette
    # -----------------------------------------------------------------------
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * pf_w - pf_hw
    ny = (yy / H) * pf_l - pf_hl

    # Radial hull depth centered around the Gravity Well Reactor
    d_reactor = np.sqrt(((nx - gwx) / 0.29) ** 2 + ((ny - gwy) / 0.46) ** 2)
    lift_reactor = np.clip(1.0 - d_reactor * 0.68, 0.0, 1.0) ** 1.35

    r_ch = 9.0 + 18.0 * lift_reactor
    g_ch = 15.0 + 28.0 * lift_reactor
    b_ch = 36.0 + 55.0 * lift_reactor

    # Subtle anisotropic brushed-titanium vertical micro-sheen (smooth harmonic bands, zero grain!)
    brush = (
        0.50 * np.sin(xx * (2.0 * math.pi / fpx(19.0)))
        + 0.30 * np.sin(xx * (2.0 * math.pi / fpx(43.0)) + 0.8)
        + 0.20 * np.cos(yy * (2.0 * math.pi / fpx(310.0)))
    )
    r_ch += brush * 1.4
    g_ch += brush * 2.0
    b_ch += brush * 3.2

    # Subtle gunmetal-slate plate tone variation across deck bulkheads
    upper_dome_mask = np.clip((-ny - 0.10) / 0.14, 0.0, 1.0)
    r_ch += upper_dome_mask * 4.0
    g_ch += upper_dome_mask * 8.0
    b_ch += upper_dome_mask * 20.0

    # Soft sapphire-cyan nebula glow behind the 3 Attack Bumpers
    neb_attack = np.exp(-(((nx + 0.024) / 0.15) ** 2 + ((ny + 0.22) / 0.14) ** 2))
    r_ch += neb_attack * 10.0
    g_ch += neb_attack * 34.0
    b_ch += neb_attack * 58.0

    # Warm amber/cyan radial reactor under-glow around centerRings
    aura_gw = np.exp(-(((nx - gwx) / 0.135) ** 2 + ((ny - gwy) / 0.135) ** 2))
    r_ch += aura_gw * 18.0
    g_ch += aura_gw * 38.0
    b_ch += aura_gw * 56.0

    # Subtle plasma-crimson & gold warm glow near Hyperspace Chute mouth
    aura_hs = np.exp(-(((nx - 0.165) / 0.085) ** 2 + ((ny + 0.18) / 0.14) ** 2))
    r_ch += aura_hs * 28.0
    g_ch += aura_hs * 12.0
    b_ch += aura_hs * 24.0

    # Soft perimeter hull vignette along outer cabinet walls
    edge_dist = np.minimum(
        np.minimum((nx + pf_hw) / 0.045, (pf_hw - nx) / 0.045),
        np.minimum((ny + pf_hl) / 0.045, (pf_hl - ny) / 0.045),
    )
    vig = 0.66 + 0.34 * np.clip(edge_dist, 0.0, 1.0)
    r_ch *= vig
    g_ch *= vig
    b_ch *= vig

    # Clean dark armored spandrel outside topArch
    arch = spec["topArch"]
    arch_r = np.sqrt(((nx - arch["centerX"]) / arch["rx"]) ** 2 + ((ny - arch["centerY"]) / arch["ry"]) ** 2)
    outside_arch = (ny < arch["centerY"]) & (arch_r > 1.0)
    r_ch = np.where(outside_arch, r_ch * 0.44, r_ch)
    g_ch = np.where(outside_arch, g_ch * 0.44, g_ch)
    b_ch = np.where(outside_arch, b_ch * 0.48, b_ch)

    base_rgb = np.stack(
        [np.clip(r_ch, 0, 255), np.clip(g_ch, 0, 255), np.clip(b_ch, 0, 255)],
        axis=-1,
    ).astype(np.uint8)
    img = Image.fromarray(base_rgb, mode="RGB").convert("RGBA")

    # -----------------------------------------------------------------------
    # 2. Segmented Starship Hull Deck Plates, Beveled Seams, Micro-Rivets & Starfield
    # -----------------------------------------------------------------------
    hull_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hull_layer)

    # Subtle recessed gunmetal armor plate inlays giving architectural structure
    plate_polys = [
        # Port mid-deck instrumentation bay
        [(-0.272, -0.155), (-0.132, -0.155), (-0.106, -0.045), (-0.132, 0.205), (-0.272, 0.205)],
        # Starboard booster & escape instrumentation bay
        [(0.072, -0.055), (0.224, -0.055), (0.224, 0.205), (0.095, 0.205), (0.072, 0.085)],
        # Upper central sensor deck plate
        [(-0.128, -0.352), (0.082, -0.352), (0.112, -0.125), (-0.025, -0.078), (-0.148, -0.125)],
    ]
    for poly in plate_polys:
        p_px = [to_px(x, y) for x, y in poly]
        hd.polygon(p_px, fill=(22, 35, 72, 72))

    def draw_bevel_seam(pts_pf: list[tuple[float, float]], groove_w: int = 8, hl_w: int = 3) -> None:
        pts_p = [to_px(x, y) for x, y in pts_pf]
        pts_hl = [(x + fpx(2.5), y + fpx(3.0)) for x, y in pts_p]
        hd.line(pts_hl, fill=(92, 138, 212, 98), width=ipx(hl_w), joint="curve")
        hd.line(pts_p, fill=(4, 7, 18, 228), width=ipx(groove_w), joint="curve")

    # Symmetrical Starship Hull Plate Seams
    hull_seams = [
        # Upper dome bulkhead arc
        [
            (arch["centerX"] + (arch["rx"] - 0.046) * math.cos((k / 36.0) * math.pi),
             arch["centerY"] - (arch["ry"] - 0.046) * math.sin((k / 36.0) * math.pi))
            for k in range(3, 34)
        ],
        # Port bulkhead seam
        [(-0.274, -0.155), (-0.134, -0.155), (-0.106, -0.045), (-0.132, 0.205), (-0.274, 0.205)],
        # Starboard bulkhead seam
        [(0.226, -0.055), (0.074, -0.055), (0.074, 0.085), (0.096, 0.205), (0.226, 0.205)],
        # Central reactor octagonal bulkhead frame
        [
            (gwx + math.cos(a) * 0.124, gwy + math.sin(a) * 0.124)
            for a in [k * (math.pi / 4.0) + math.pi / 8.0 for k in range(9)]
        ],
        # Cross-deck structural ribs tying reactor octagon to port/starboard bulkheads
        [(-0.274, 0.048), (-0.140, 0.048)],
        [(0.090, 0.165), (0.226, 0.165)],
        [(-0.140, 0.165), (-0.274, 0.165)],
        [(-0.025, -0.078), (-0.025, 0.042)],
        # Lower inlane chassis seams
        [(-0.274, 0.218), (-0.144, 0.218), (-0.094, 0.340)],
        [(0.226, 0.218), (0.128, 0.218), (0.078, 0.340)],
    ]
    for seam in hull_seams:
        draw_bevel_seam(seam)

    # Precision star-chart astrolabe rings faintly etched into the command deck around reactor
    gcx_p, gcy_p = to_px(gwx, gwy)
    for r_etch, alpha_e in ((0.152, 62), (0.205, 45), (0.268, 32)):
        erx, ery = rx_px(r_etch), ry_px(r_etch)
        hd.ellipse((gcx_p - erx, gcy_p - ery, gcx_p + erx, gcy_p + ery), outline=(74, 152, 232, alpha_e), width=ipx(3))

    # Micro-rivets along hull plate corners & reactor octagon vertices
    rivet_coords = [
        (-0.260, -0.145), (-0.140, -0.145), (-0.116, -0.045), (-0.140, 0.195), (-0.260, 0.195),
        (0.214, -0.045), (0.084, -0.045), (0.084, 0.080), (0.104, 0.195), (0.214, 0.195),
        (-0.120, -0.342), (0.074, -0.342), (0.102, -0.130), (-0.138, -0.130),
        (-0.260, 0.228), (-0.150, 0.228), (0.136, 0.228), (0.214, 0.228),
    ]
    for k in range(8):
        ang = k * (math.pi / 4.0) + math.pi / 8.0
        rivet_coords.append((gwx + math.cos(ang) * 0.115, gwy + math.sin(ang) * 0.115))

    rv_r = fpx(5.0)
    for rvx, rvy in rivet_coords:
        px_r, py_r = to_px(rvx, rvy)
        hd.ellipse((px_r - rv_r, py_r - rv_r, px_r + rv_r, py_r + rv_r), fill=(5, 9, 22, 235), outline=(64, 98, 158, 155), width=ipx(2))
        hd.ellipse((px_r - fpx(2.5), py_r - fpx(2.5), px_r + fpx(0.5), py_r + fpx(0.5)), fill=(156, 198, 255, 190))

    # Crisp cosmic starfield pinpricks in upper sensor dome & open cosmos pockets
    for _ in range(210):
        sx_pf = rng.uniform(-0.268, 0.220)
        sy_pf = rng.uniform(-0.525, 0.340)
        if math.hypot(sx_pf - gwx, sy_pf - gwy) < 0.115:
            continue
        sx_p, sy_p = to_px(sx_pf, sy_pf)
        sr = fpx(rng.choice([1.2, 1.6, 2.1, 2.6]))
        alpha_s = rng.randint(65, 180)
        col_s = rng.choice([(188, 226, 255, alpha_s), (255, 236, 196, alpha_s), (138, 196, 255, alpha_s)])
        hd.ellipse((sx_p - sr, sy_p - sr, sx_p + sr, sy_p + sr), fill=col_s)

    img = Image.alpha_composite(img, hull_layer)

    # -----------------------------------------------------------------------
    # 3. Starboard Deployment / Shooter Chute + 5 Machined Skill Shot Gates (75K Bullseye Star!)
    # -----------------------------------------------------------------------
    shooter_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    shd = ImageDraw.Draw(shooter_layer)

    div_x = spec["shooterDividerX"] + spec["shooterDividerHalfThick"]  # 0.234
    x_l, y_t = to_px(div_x, -0.360)
    x_r, y_b = to_px(pf_hw, pf_hl)

    # Upper curved launch re-entry chute hugging topArch
    arch_poly = []
    for k in range(30):
        a = (k / 29.0) * (math.pi * 0.34)
        arch_poly.append(to_px(arch["centerX"] + (arch["rx"] - 0.003) * math.cos(a), arch["centerY"] - (arch["ry"] - 0.003) * math.sin(a)))
    for k in range(29, -1, -1):
        a = (k / 29.0) * (math.pi * 0.34)
        arch_poly.append(to_px(arch["centerX"] + (arch["rx"] - 0.044) * math.cos(a), arch["centerY"] - (arch["ry"] - 0.044) * math.sin(a)))
    shd.polygon(arch_poly, fill=(38, 28, 30, 235), outline=(182, 128, 64, 210))

    # Brushed titanium-bronze concave launch rail trough
    chan_w = max(1, int(x_r - x_l))
    for i in range(chan_w):
        u = i / max(1, chan_w - 1)
        cyl_shade = 0.36 + 0.64 * math.sin(u * math.pi)
        spec_band = math.exp(-(((u - 0.42) / 0.14) ** 2)) * 0.28
        cr = int(min(255, 86 * cyl_shade + 110 * spec_band))
        cg = int(min(255, 62 * cyl_shade + 96 * spec_band))
        cb = int(min(255, 58 * cyl_shade + 88 * spec_band))
        shd.line([(x_l + i, y_t), (x_l + i, y_b)], fill=(cr, cg, cb, 255), width=3)

    # Recessed center guide groove & precision launch calibration ruler ticks
    mid_sx, _ = to_px(spec["shooterLaneCenterX"], 0.0)
    shd.rectangle((mid_sx - fpx(12), y_t + fpx(24), mid_sx + fpx(12), y_b - fpx(18)), fill=(10, 14, 28, 188))
    for k, gy_tick in enumerate(np.linspace(-0.33, 0.49, 34)):
        _, py_t = to_px(div_x, float(gy_tick))
        tw = fpx(26 if k % 3 == 0 else 15)
        col_t = (*GOLD_COMMAND, 175) if k % 3 == 0 else (*CYAN_ORBIT, 115)
        shd.line([(mid_sx - tw, py_t), (mid_sx + tw, py_t)], fill=col_t, width=ipx(3))

    # 5 Beveled Golden-Amber Skill Shot Gate Inlays at exact skillShot.gateYs!
    # Center gate (tier_idx == 2, 75,000 pts) carries an unmistakable Golden Star/Diamond Bullseye Medallion!
    for tier_idx, gy in enumerate(spec["skillShot"]["gateYs"]):
        bx0, by0 = to_px(div_x + 0.003, gy + 0.010)
        bx1, by1 = to_px(pf_hw - 0.004, gy - 0.012)
        # Dark recessed bezel pocket
        shd.polygon(
            [
                (bx0 - fpx(2), by0 + fpx(9)),
                (bx1 + fpx(2), by1 + fpx(9)),
                (bx1 + fpx(2), by1 - fpx(11)),
                (bx0 - fpx(2), by0 - fpx(11)),
            ],
            fill=(5, 7, 16, 252),
        )
        bar_fill = (
            (255, 228, 72, 255)
            if tier_idx == 2
            else ((248, 196, 46, 250) if tier_idx in (1, 3) else (228, 162, 34, 244))
        )
        shd.polygon(
            [
                (bx0, by0 + fpx(6)),
                (bx1, by1 + fpx(6)),
                (bx1, by1 - fpx(8)),
                (bx0, by0 - fpx(8)),
            ],
            fill=bar_fill,
            outline=(255, 248, 192, 245),
        )
        # Progressive inward chevrons on 30K flanking gates (tier 1 points up, tier 3 points down toward center 75K!)
        if tier_idx in (1, 3):
            dir_s = -1.0 if tier_idx == 1 else 1.0
            _, cy_g = to_px(spec["shooterLaneCenterX"], gy + (0.028 if tier_idx == 1 else -0.028))
            ch_pts = [
                (mid_sx, cy_g + dir_s * fpx(14)),
                (mid_sx + fpx(22), cy_g - dir_s * fpx(10)),
                (mid_sx, cy_g - dir_s * fpx(2)),
                (mid_sx - fpx(22), cy_g - dir_s * fpx(10)),
            ]
            shd.polygon(ch_pts, fill=(*CYAN_BRIGHT, 238), outline=(5, 8, 20, 252))
            shd.line(ch_pts + [ch_pts[0]], fill=(5, 8, 20, 252), width=ipx(4), joint="curve")
        elif tier_idx == 2:
            # Standout Center 75K Golden Star / Diamond Bullseye Target Icon!
            _, cy_bull = to_px(spec["shooterLaneCenterX"], gy - 0.001)
            r_oct = fpx(36.0)
            oct_pts = [
                (mid_sx + math.cos(k * math.pi / 4.0) * r_oct, cy_bull + math.sin(k * math.pi / 4.0) * r_oct)
                for k in range(8)
            ]
            shd.polygon(oct_pts, fill=(6, 9, 22, 254))
            shd.line(oct_pts + [oct_pts[0]], fill=(*GOLD_COMMAND, 255), width=ipx(5), joint="curve")
            r_crim = fpx(26.0)
            shd.ellipse(
                (mid_sx - r_crim, cy_bull - r_crim, mid_sx + r_crim, cy_bull + r_crim),
                fill=(*CRIMSON_CADET, 252),
                outline=(5, 8, 18, 255),
                width=ipx(4),
            )
            # Bold 4-point Golden Star Bullseye Crest
            star_pts = []
            for k in range(8):
                ang = k * math.pi / 4.0
                rs = fpx(25.0) if k % 2 == 0 else fpx(9.5)
                star_pts.append((mid_sx + math.cos(ang) * rs, cy_bull + math.sin(ang) * rs))
            shd.polygon(star_pts, fill=(*GOLD_BRIGHT, 255))
            shd.line(star_pts + [star_pts[0]], fill=(6, 8, 18, 255), width=ipx(3), joint="curve")
            r_pip = fpx(5.5)
            shd.ellipse(
                (mid_sx - r_pip, cy_bull - r_pip, mid_sx + r_pip, cy_bull + r_pip),
                fill=(255, 252, 232, 255),
                outline=(*CRIMSON_CADET, 255),
                width=ipx(2),
            )

    shd.line([(x_l, y_t), (x_l, y_b)], fill=(6, 10, 22, 255), width=ipx(8))
    shd.line([(x_l + fpx(5), y_t), (x_l + fpx(5), y_b)], fill=(*GOLD_COMMAND, 190), width=ipx(3))
    shd.line([(x_r - fpx(3), y_t), (x_r - fpx(3), y_b)], fill=(6, 10, 22, 255), width=ipx(6))
    img = Image.alpha_composite(img, shooter_layer)

    # -----------------------------------------------------------------------
    # 4. Technical Orbital Trajectory Lanes & Glowing Cyan/Gold Chevron Guides
    # -----------------------------------------------------------------------
    traj_glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    traj_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    tgd = ImageDraw.Draw(traj_glow)
    td = ImageDraw.Draw(traj_layer)

    def draw_precision_chevron(
        draw: ImageDraw.ImageDraw,
        cx_pf: float,
        cy_pf: float,
        angle_rad: float,
        size_pf: float,
        fill_col: tuple[int, int, int, int],
        rim_col: tuple[int, int, int, int],
        glow_draw: ImageDraw.ImageDraw | None = None,
        glow_col: tuple[int, int, int, int] | None = None,
    ) -> None:
        ca, sa = math.cos(angle_rad), math.sin(angle_rad)
        raw = [
            (size_pf * 1.05, 0.0),
            (-size_pf * 0.68, -size_pf * 0.78),
            (-size_pf * 0.22, 0.0),
            (-size_pf * 0.68, size_pf * 0.78),
        ]
        pts = [to_px(cx_pf + lx * ca - ly * sa, cy_pf + lx * sa + ly * ca) for lx, ly in raw]
        # Dark recessed socket outline
        sh_pts = [
            to_px(cx_pf + lx * 1.26 * ca - ly * 1.26 * sa, cy_pf + lx * 1.26 * sa + ly * 1.26 * ca)
            for lx, ly in raw
        ]
        draw.polygon(sh_pts, fill=(4, 7, 20, 245))
        if glow_draw is not None and glow_col is not None:
            glow_draw.polygon(pts, fill=glow_col)
        draw.polygon(pts, fill=fill_col)
        draw.line(pts + [pts[0]], fill=rim_col, width=ipx(4), joint="curve")

    def draw_orbital_track(
        ctrl_pts: list[tuple[float, float]],
        bed_w_ref: int,
        bed_col: tuple[int, int, int, int],
        rail_col: tuple[int, int, int, int],
        accent_col: tuple[int, int, int, int],
        tick_step: int = 5,
    ) -> list[tuple[float, float]]:
        bed_w = ipx(bed_w_ref)
        sampled = sample_catmull_2d(ctrl_pts, samples_per_seg=18)
        px_pts = [to_px(x, y) for x, y in sampled]
        # Soft outer glow + recessed dark channel bed
        tgd.line(px_pts, fill=(rail_col[0], rail_col[1], rail_col[2], 70), width=bed_w + ipx(18), joint="curve")
        td.line(px_pts, fill=(4, 8, 20, 238), width=bed_w + ipx(8), joint="curve")
        td.line(px_pts, fill=bed_col, width=bed_w, joint="curve")

        # Offset left & right precision trajectory rails + telemetry ticks
        left_rail, right_rail = [], []
        half_off = bed_w * 0.46
        for i in range(len(px_pts)):
            p_prev = px_pts[max(0, i - 1)]
            p_next = px_pts[min(len(px_pts) - 1, i + 1)]
            dx = p_next[0] - p_prev[0]
            dy = p_next[1] - p_prev[1]
            dlen = math.hypot(dx, dy) or 1.0
            nx_i, ny_i = -dy / dlen, dx / dlen
            cx_i, cy_i = px_pts[i]
            left_rail.append((cx_i + nx_i * half_off, cy_i + ny_i * half_off))
            right_rail.append((cx_i - nx_i * half_off, cy_i - ny_i * half_off))
            if i % tick_step == 0 and 2 <= i <= len(px_pts) - 3:
                td.line(
                    [
                        (cx_i + nx_i * (half_off - fpx(10)), cy_i + ny_i * (half_off - fpx(10))),
                        (cx_i + nx_i * (half_off + fpx(7)), cy_i + ny_i * (half_off + fpx(7))),
                    ],
                    fill=accent_col,
                    width=ipx(3),
                )
                td.line(
                    [
                        (cx_i - nx_i * (half_off - fpx(10)), cy_i - ny_i * (half_off - fpx(10))),
                        (cx_i - nx_i * (half_off + fpx(7)), cy_i - ny_i * (half_off + fpx(7))),
                    ],
                    fill=accent_col,
                    width=ipx(3),
                )

        td.line(left_rail, fill=rail_col, width=ipx(4), joint="curve")
        td.line(right_rail, fill=rail_col, width=ipx(4), joint="curve")
        td.line(px_pts, fill=(accent_col[0], accent_col[1], accent_col[2], 95), width=ipx(3), joint="curve")
        return sampled

    # A. Left Launch Ramp Trajectory sweeping smoothly into (-0.088, 0.028) and up the ramp!
    ramp_track_ctrl = [
        (-0.102, 0.088),
        (-0.098, 0.064),
        (-0.088, 0.028),
        (-0.116, -0.034),
        (-0.162, -0.078),
    ]
    draw_orbital_track(
        ramp_track_ctrl,
        bed_w_ref=76,
        bed_col=(24, 20, 62, 215),
        rail_col=(*GOLD_COMMAND, 225),
        accent_col=(*CYAN_ORBIT, 185),
    )

    # B. Right Orbit & Hyperspace Chute Trajectory sweeping smoothly up into Hyperspace Kickout!
    hs_track_ctrl = [
        (0.068, 0.056),
        (0.118, -0.008),
        (0.158, -0.076),
        (0.178, -0.138),
        (0.184, -0.205),
        (0.166, -0.282),
        (0.118, -0.360),
    ]
    hs_sampled = draw_orbital_track(
        hs_track_ctrl,
        bed_w_ref=104,
        bed_col=(18, 28, 68, 220),
        rail_col=(*CYAN_ORBIT, 230),
        accent_col=(*CRIMSON_CADET, 205),
    )
    # Glowing cyan & gold progressive approach chevrons sweeping into Hyperspace Chute
    for idx_f, is_gold in ((8, False), (18, True), (28, False), (38, True), (48, False)):
        if idx_f + 2 < len(hs_sampled):
            x0, y0 = hs_sampled[idx_f]
            x1, y1 = hs_sampled[idx_f + 2]
            ang_c = math.atan2(y1 - y0, x1 - x0)
            draw_precision_chevron(
                td,
                x0,
                y0,
                ang_c,
                0.0145,
                (*GOLD_BRIGHT, 242) if is_gold else (*CYAN_BRIGHT, 242),
                (*GOLD_COMMAND, 255) if is_gold else (*CYAN_ORBIT, 255),
                glow_draw=tgd,
                glow_col=(255, 198, 52, 130) if is_gold else (42, 214, 255, 130),
            )

    # C. Port Orbit & Space Warp Trajectory sweeping cleanly past spinner_left_orbit & space_warp!
    port_orbit_ctrl = [
        (-0.238, -0.140),
        (-0.244, -0.192),
        (-0.228, -0.248),
        (-0.184, -0.286),
        (-0.148, -0.312),
    ]
    port_sampled = draw_orbital_track(
        port_orbit_ctrl,
        bed_w_ref=78,
        bed_col=(12, 34, 52, 210),
        rail_col=(*EMERALD_WARP, 215),
        accent_col=(*CYAN_ORBIT, 180),
    )
    for idx_f in (6, 16, 26):
        if idx_f + 2 < len(port_sampled):
            x0, y0 = port_sampled[idx_f]
            x1, y1 = port_sampled[idx_f + 2]
            draw_precision_chevron(
                td,
                x0,
                y0,
                math.atan2(y1 - y0, x1 - x0),
                0.012,
                (*EMERALD_WARP, 228),
                (*CYAN_BRIGHT, 245),
                glow_draw=tgd,
                glow_col=(48, 232, 134, 115),
            )

    # D. Curved Fuel Bargraph Instrument Housing (under fuel_lane_1..6)
    fuel_lanes = [l for l in spec["rolloverLanes"] if l["group"] == "fuel"]
    if len(fuel_lanes) >= 2:
        fuel_ctrl = [(l["x"], l["y"]) for l in fuel_lanes]
        fuel_sampled = sample_catmull_2d(fuel_ctrl, samples_per_seg=12)
        f_px = [to_px(x, y) for x, y in fuel_sampled]
        td.line(f_px, fill=(4, 8, 20, 246), width=ipx(84), joint="curve")
        td.line(f_px, fill=(28, 20, 62, 232), width=ipx(68), joint="curve")
        td.line(f_px, fill=(*GOLD_COMMAND, 160), width=ipx(4), joint="curve")

    traj_glow = traj_glow.filter(ImageFilter.GaussianBlur(radius=fpx(10.0)))
    img = Image.alpha_composite(img, traj_glow)
    img = Image.alpha_composite(img, traj_layer)

    # -----------------------------------------------------------------------
    # 5. Sleek Lower Flipper Deck Housing (Dark Brushed Titanium / Violet Starship Bridge)
    # -----------------------------------------------------------------------
    bridge_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bridge_layer)

    bridge_outer = [
        to_px(-0.025, 0.306),
        to_px(0.056, 0.344),
        to_px(0.118, 0.388),
        to_px(0.172, 0.422),
        to_px(0.022, 0.504),
        to_px(0.022, pf_hl),
        to_px(-0.072, pf_hl),
        to_px(-0.072, 0.504),
        to_px(-0.222, 0.422),
        to_px(-0.168, 0.388),
        to_px(-0.106, 0.344),
    ]
    bd.polygon(bridge_outer, fill=(20, 22, 54, 245), outline=(6, 8, 20, 255))

    bridge_mid = [
        to_px(-0.025, 0.322),
        to_px(0.046, 0.354),
        to_px(0.098, 0.392),
        to_px(0.132, 0.418),
        to_px(0.016, 0.492),
        to_px(-0.025, 0.514),
        to_px(-0.066, 0.492),
        to_px(-0.182, 0.418),
        to_px(-0.148, 0.392),
        to_px(-0.096, 0.354),
    ]
    bd.polygon(bridge_mid, fill=(38, 28, 84, 234))

    bridge_core = [
        to_px(-0.025, 0.342),
        to_px(0.036, 0.372),
        to_px(0.068, 0.410),
        to_px(0.008, 0.468),
        to_px(-0.025, 0.484),
        to_px(-0.058, 0.468),
        to_px(-0.118, 0.410),
        to_px(-0.086, 0.372),
    ]
    bd.polygon(bridge_core, fill=(24, 34, 74, 240))

    # Crisp Gold & Space-Cadet-Crimson pinstripes framing the starship bridge
    bd.line(bridge_outer + [bridge_outer[0]], fill=(*CRIMSON_CADET, 240), width=ipx(8), joint="curve")
    bd.line(bridge_mid + [bridge_mid[0]], fill=(*GOLD_COMMAND, 240), width=ipx(5), joint="curve")
    bd.line(bridge_core + [bridge_core[0]], fill=(*CYAN_ORBIT, 190), width=ipx(3), joint="curve")

    # Machined flipper pivot bearing collars
    fl_left = spec["flippers"]["left"]
    fl_right = spec["flippers"]["right"]
    for fl_def in (fl_left, fl_right):
        fpx_x, fpy_y = to_px(fl_def["pivotX"], fl_def["pivotY"])
        frx, fry = rx_px(0.0185), ry_px(0.0185)
        bd.ellipse((fpx_x - frx, fpy_y - fry, fpx_x + frx, fpy_y + fry), fill=(6, 10, 26, 250), outline=(*GOLD_COMMAND, 230), width=ipx(5))
        irx, iry = rx_px(0.0132), ry_px(0.0132)
        bd.ellipse((fpx_x - irx, fpy_y - iry, fpx_x + irx, fpy_y + iry), outline=(*CYAN_ORBIT, 200), width=ipx(3))

    # Sleek wing thruster fairings tucked cleanly inside left/right lower inlane-apron channels
    for side in (-1, 1):
        piv_x = -0.122 if side == -1 else 0.072
        piv_y = 0.424
        tip_x = -0.242 if side == -1 else 0.192
        tip_y = 0.364
        dx_c, dy_c = tip_x - piv_x, tip_y - piv_y
        dl = math.hypot(dx_c, dy_c)
        ux_c, uy_c = dx_c / dl, dy_c / dl
        nx_c, ny_c = -uy_c, ux_c

        def wpt(a: float, p: float) -> tuple[float, float]:
            return to_px(piv_x + ux_c * a + nx_c * p, piv_y + uy_c * a + ny_c * p)

        pod_pts = [wpt(0.0, -0.011), wpt(dl * 0.42, -0.010), wpt(dl, -0.004), wpt(dl, 0.004), wpt(dl * 0.42, 0.010), wpt(0.0, 0.011)]
        bd.polygon(pod_pts, fill=(44, 58, 98, 246), outline=(8, 12, 30, 255))
        bd.line([wpt(0.006, 0.0), wpt(dl - 0.006, 0.0)], fill=(*CYAN_BRIGHT, 215), width=ipx(5))
        jx, jy = wpt(0.022, 0.0)
        jrx, jry = rx_px(0.0075), ry_px(0.0075)
        bd.ellipse((jx - jrx, jy - jry, jx + jrx, jy + jry), fill=(*AMBER_REACTOR, 248), outline=(*GOLD_BRIGHT, 240), width=ipx(3))

    # Armored dark-titanium lower apron corner wings strictly below leftApron & rightApron
    ig = spec["inlaneGuides"]
    left_apron_wing = [
        to_px(-pf_hw, ig["leftApron"][0]["y"]),
        to_px(ig["leftApron"][1]["x"], ig["leftApron"][1]["y"]),
        to_px(ig["leftApron"][2]["x"], pf_hl),
        to_px(-pf_hw, pf_hl),
    ]
    right_apron_wing = [
        to_px(ig["rightApron"][0]["x"], ig["rightApron"][0]["y"]),
        to_px(ig["rightApron"][1]["x"], ig["rightApron"][1]["y"]),
        to_px(ig["rightApron"][2]["x"], pf_hl),
        to_px(ig["rightApron"][0]["x"], pf_hl),
    ]
    bd.polygon(left_apron_wing, fill=(8, 13, 30, 254))
    bd.polygon(right_apron_wing, fill=(8, 13, 30, 254))
    bd.line([left_apron_wing[0], left_apron_wing[1], left_apron_wing[2]], fill=(*CRIMSON_CADET, 245), width=ipx(10), joint="curve")
    bd.line([right_apron_wing[0], right_apron_wing[1], right_apron_wing[2]], fill=(*CRIMSON_CADET, 245), width=ipx(10), joint="curve")
    bd.line(
        [to_px(-pf_hw, ig["leftApron"][0]["y"] + 0.010), to_px(ig["leftApron"][1]["x"] - 0.008, ig["leftApron"][1]["y"] + 0.006)],
        fill=(*GOLD_COMMAND, 225),
        width=ipx(4),
    )
    bd.line(
        [to_px(ig["rightApron"][0]["x"], ig["rightApron"][0]["y"] + 0.010), to_px(ig["rightApron"][1]["x"] + 0.008, ig["rightApron"][1]["y"] + 0.006)],
        fill=(*GOLD_COMMAND, 225),
        width=ipx(4),
    )

    img = Image.alpha_composite(img, bridge_layer)

    # -----------------------------------------------------------------------
    # 6. Concentric Gravity Well Reactor (centerX=-0.025, centerY=0.165)
    # -----------------------------------------------------------------------
    gw_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gwd = ImageDraw.Draw(gw_layer)

    gcx, gcy = to_px(gwx, gwy)
    outer_r = gw["outerRadius"]  # 0.084
    inner_r = gw["innerRadius"]  # 0.054

    # Outer machined gunmetal & brushed-gold stator flange (r = 0.0985 clears mission_spot LEDs at r=0.1046!)
    for r_ring, fill_c, out_c, w_c in (
        (0.0985, (6, 10, 26, 248), (*STEEL_SPECULAR, 195), ipx(4)),
        (0.0945, (14, 24, 56, 250), (*GOLD_COMMAND, 235), ipx(5)),
        (0.0725, (18, 32, 72, 248), (*CYAN_ORBIT, 215), ipx(5)),
        (0.0645, (8, 15, 38, 252), (*GOLD_COMMAND, 210), ipx(4)),
    ):
        rrx, rry = rx_px(r_ring), ry_px(r_ring)
        gwd.ellipse((gcx - rrx, gcy - rry, gcx + rrx, gcy + rry), fill=fill_c, outline=out_c, width=w_c)

    # Cardinal golden compass diamond lugs at N, S, and E (clearing mission_spot LEDs on W flank)
    for card_ang in (-math.pi * 0.5, 0.0, math.pi * 0.5):
        ca, sa = math.cos(card_ang), math.sin(card_ang)
        lug_pts = [
            to_px(gwx + ca * 0.111, gwy + sa * 0.111),
            to_px(gwx + ca * 0.099 - sa * 0.0085, gwy + sa * 0.099 + ca * 0.0085),
            to_px(gwx + ca * 0.093, gwy + sa * 0.093),
            to_px(gwx + ca * 0.099 + sa * 0.0085, gwy + sa * 0.099 - ca * 0.0085),
        ]
        gwd.polygon(lug_pts, fill=(*GOLD_BRIGHT, 250))
        gwd.line(lug_pts + [lug_pts[0]], fill=(5, 8, 20, 255), width=ipx(4), joint="curve")

    # 64 star-chart vernier degree ticks around outer flange
    for k in range(64):
        ang = (k / 64.0) * 2.0 * math.pi
        r0 = 0.0948
        r1 = 0.0982 if k % 4 == 0 else 0.0970
        col_tk = (*GOLD_BRIGHT, 225) if k % 8 == 0 else (*CYAN_ORBIT, 150)
        gwd.line(
            [
                to_px(gwx + math.cos(ang) * r0, gwy + math.sin(ang) * r0),
                to_px(gwx + math.cos(ang) * r1, gwy + math.sin(ang) * r1),
            ],
            fill=col_tk,
            width=ipx(4 if k % 8 == 0 else 2),
        )

    # 24 angled radial turbine stator blades in mid ring (r in [0.064..0.072])
    for k in range(24):
        a0 = (k / 24.0) * 2.0 * math.pi
        a1 = a0 + 0.085
        gwd.line(
            [
                to_px(gwx + math.cos(a0) * 0.0645, gwy + math.sin(a0) * 0.0645),
                to_px(gwx + math.cos(a1) * 0.0715, gwy + math.sin(a1) * 0.0715),
            ],
            fill=(*CYAN_BRIGHT, 170) if k % 2 == 0 else (*GOLD_COMMAND, 170),
            width=ipx(4),
        )

    # Multi-layered Warm Amber / Electric Cyan Reactor Core via smooth NumPy radial profile!
    core_r = 0.045
    d_core = np.sqrt(((nx - gwx) / core_r) ** 2 + ((ny - gwy) / core_r) ** 2)
    in_core = d_core <= 1.0
    tc = np.clip(1.0 - d_core, 0.0, 1.0)
    core_rgba = np.zeros((H, W, 4), dtype=np.uint8)
    amber_ring = np.exp(-(((d_core - 0.42) / 0.18) ** 2))
    cyan_ring = np.exp(-(((d_core - 0.76) / 0.16) ** 2))
    core_rgba[..., 0] = np.clip(14 + 235 * amber_ring + 48 * cyan_ring + 160 * (tc ** 2.6), 0, 255).astype(np.uint8)
    core_rgba[..., 1] = np.clip(38 + 146 * amber_ring + 195 * cyan_ring + 95 * (tc ** 2.2), 0, 255).astype(np.uint8)
    core_rgba[..., 2] = np.clip(88 + 34 * amber_ring + 245 * cyan_ring + 40 * (tc ** 2.0), 0, 255).astype(np.uint8)
    core_rgba[..., 3] = np.where(in_core, np.clip((1.0 - d_core) * 18.0, 0.0, 1.0) * 255, 0).astype(np.uint8)
    gw_layer = Image.alpha_composite(gw_layer, Image.fromarray(core_rgba, mode="RGBA"))
    gwd = ImageDraw.Draw(gw_layer)

    crx_o, cry_o = rx_px(core_r), ry_px(core_r)
    gwd.ellipse((gcx - crx_o, gcy - cry_o, gcx + crx_o, gcy + cry_o), outline=(*CYAN_BRIGHT, 235), width=ipx(5))
    # Precision reactor containment reticle crosshairs + 4 inward vector locking arrows
    for k in range(8):
        ang = k * (math.pi / 4.0)
        gwd.line(
            [
                to_px(gwx + math.cos(ang) * 0.017, gwy + math.sin(ang) * 0.017),
                to_px(gwx + math.cos(ang) * 0.043, gwy + math.sin(ang) * 0.043),
            ],
            fill=(255, 238, 178, 165) if k % 2 == 0 else (130, 238, 255, 140),
            width=ipx(3),
        )
        if k % 2 == 0:
            ca, sa = math.cos(ang), math.sin(ang)
            tip_pts = [
                to_px(gwx + ca * 0.024, gwy + sa * 0.024),
                to_px(gwx + ca * 0.036 - sa * 0.006, gwy + sa * 0.036 + ca * 0.006),
                to_px(gwx + ca * 0.036 + sa * 0.006, gwy + sa * 0.036 - ca * 0.006),
            ]
            gwd.polygon(tip_pts, fill=(*GOLD_BRIGHT, 235), outline=(6, 8, 20, 240))

    # 16 Recessed Dark-Bezel Outer Progress LED Sockets (CenterRingLED_0..15)
    for i in range(gw["outerCount"]):
        ang = (i / gw["outerCount"]) * 2.0 * math.pi - math.pi * 0.5
        lx, ly = to_px(gwx + math.cos(ang) * outer_r, gwy + math.sin(ang) * outer_r)
        srx, sry = rx_px(0.0108), ry_px(0.0108)
        irx, iry = rx_px(0.0082), ry_px(0.0082)
        gwd.ellipse((lx - srx, ly - sry, lx + srx, ly + sry), fill=(3, 6, 16, 255), outline=(*STEEL_SPECULAR, 210), width=ipx(4))
        gwd.ellipse((lx - irx, ly - iry, lx + irx, ly + iry), fill=(8, 18, 52, 255), outline=(*CYAN_ORBIT, 235), width=ipx(3))

    # 9 Recessed Dark-Bezel Inner Rank LED Sockets (InnerRingLED_0..8)
    for i in range(gw["innerCount"]):
        ang = (i / gw["innerCount"]) * 2.0 * math.pi - math.pi * 0.5
        lx, ly = to_px(gwx + math.cos(ang) * inner_r, gwy + math.sin(ang) * inner_r)
        srx, sry = rx_px(0.0102), ry_px(0.0102)
        irx, iry = rx_px(0.0076), ry_px(0.0076)
        gwd.ellipse((lx - srx, ly - sry, lx + srx, ly + sry), fill=(4, 5, 14, 255), outline=(*GOLD_COMMAND, 225), width=ipx(4))
        gwd.ellipse((lx - irx, ly - iry, lx + irx, ly + iry), fill=(30, 14, 8, 255), outline=(*AMBER_REACTOR, 240), width=ipx(3))

    # Recessed Center Core Socket (GravityWell_CoreLED)
    csrx, csry = rx_px(0.0155), ry_px(0.0155)
    cirx, ciry = rx_px(0.0118), ry_px(0.0118)
    gwd.ellipse((gcx - csrx, gcy - csry, gcx + csrx, gcy + csry), fill=(4, 6, 16, 255), outline=(*GOLD_BRIGHT, 245), width=ipx(5))
    gwd.ellipse((gcx - cirx, gcy - ciry, gcx + cirx, gcy + ciry), fill=(36, 8, 14, 255), outline=(*CRIMSON_CADET, 245), width=ipx(4))

    img = Image.alpha_composite(img, gw_layer)

    # -----------------------------------------------------------------------
    # 7. Recessed Dark-Bezel Light Wells & Precision Hardware Footprints (1:1 tableSpec.json)
    # -----------------------------------------------------------------------
    socket_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    skd = ImageDraw.Draw(socket_layer)

    def draw_round_socket(
        px_m: float,
        py_m: float,
        r_m: float,
        rim_col: tuple[int, int, int],
        core_col: tuple[int, int, int] = (10, 18, 42),
    ) -> None:
        cx_s, cy_s = to_px(px_m, py_m)
        orx, ory = rx_px(r_m * 1.32), ry_px(r_m * 1.32)
        mrx, mry = rx_px(r_m * 1.06), ry_px(r_m * 1.06)
        irx, iry = rx_px(r_m * 0.76), ry_px(r_m * 0.76)
        skd.ellipse((cx_s - orx, cy_s - ory, cx_s + orx, cy_s + ory), fill=(3, 5, 15, 254), outline=(*STEEL_SPECULAR, 185), width=ipx(4))
        skd.ellipse((cx_s - mrx, cy_s - mry, cx_s + mrx, cy_s + mry), fill=(6, 10, 24, 254), outline=(*rim_col, 240), width=ipx(4))
        skd.ellipse((cx_s - irx, cy_s - iry, cx_s + irx, cy_s + iry), fill=(*core_col, 250))

    def draw_rotated_bar_socket(
        px_m: float,
        py_m: float,
        w_m: float,
        l_m: float,
        ang_rad: float,
        rim_col: tuple[int, int, int],
    ) -> None:
        ca, sa = math.cos(ang_rad), math.sin(ang_rad)
        for scale, fill_c, out_c, lw in (
            (1.26, (3, 5, 15, 254), (*STEEL_SPECULAR, 180), ipx(3)),
            (1.00, (8, 14, 34, 252), (*rim_col, 240), ipx(4)),
        ):
            hw_s, hl_s = w_m * 0.5 * scale, l_m * 0.5 * scale
            corners = [(-hw_s, -hl_s), (hw_s, -hl_s), (hw_s, hl_s), (-hw_s, hl_s)]
            pts = [to_px(px_m + cx * ca - cy * sa, py_m + cx * sa + cy * ca) for cx, cy in corners]
            skd.polygon(pts, fill=fill_c)
            skd.line(pts + [pts[0]], fill=out_c, width=lw, joint="curve")

    # A. 4 Main-Deck Attack Bumpers: concentric shock-absorber azimuth rings + recessed base
    for b in spec["bumpers"]:
        if b["layer"] != "playfield":
            continue
        bx_p, by_p = to_px(b["x"], b["y"])
        r_b = b["radius"]
        for mult, fill_c, out_c, w_c in (
            (1.52, (6, 11, 28, 205), (*CYAN_ORBIT, 175), ipx(4)),
            (1.28, (10, 18, 44, 235), (*CRIMSON_CADET, 225), ipx(5)),
            (1.02, (4, 6, 18, 252), (*GOLD_COMMAND, 215), ipx(4)),
        ):
            brx, bry = rx_px(r_b * mult), ry_px(r_b * mult)
            skd.ellipse((bx_p - brx, by_p - bry, bx_p + brx, by_p + bry), fill=fill_c, outline=out_c, width=w_c)
        for k in range(12):
            ang = (k / 12.0) * 2.0 * math.pi
            skd.line(
                [
                    to_px(b["x"] + math.cos(ang) * r_b * 1.30, b["y"] + math.sin(ang) * r_b * 1.30),
                    to_px(b["x"] + math.cos(ang) * r_b * 1.49, b["y"] + math.sin(ang) * r_b * 1.49),
                ],
                fill=(*GOLD_BRIGHT, 195) if k % 3 == 0 else (*CYAN_BRIGHT, 165),
                width=ipx(4),
            )

    # B. Playfield Rollover Lanes (Top Re-Entry, Fuel Bargraph, Space Warp Hexagon, Inlanes/Bonus/Outlanes)
    for lane in spec["rolloverLanes"]:
        if lane["layer"] != "playfield":
            continue
        grp = lane["group"]
        lx, ly = lane["x"], lane["y"]
        if grp == "fuel":
            idx = fuel_lanes.index(lane)
            p_prev = fuel_lanes[max(0, idx - 1)]
            p_next = fuel_lanes[min(len(fuel_lanes) - 1, idx + 1)]
            tx, ty = p_next["x"] - p_prev["x"], p_next["y"] - p_prev["y"]
            ang_pf = math.atan2(ty, tx) - math.pi * 0.5
            draw_rotated_bar_socket(lx, ly, 0.026, 0.013, ang_pf, GOLD_COMMAND if idx < 3 else CRIMSON_CADET)
        elif grp == "warp":
            # Crisp Space Warp Hexagonal Portal + 6 Radial Emerald/Cyan Starburst Rays (zero micro-text!)
            r_w = lane["radius"]
            outer_hex = [
                to_px(lx + math.cos((k / 6.0) * 2 * math.pi) * r_w * 1.72,
                      ly + math.sin((k / 6.0) * 2 * math.pi) * r_w * 1.72)
                for k in range(6)
            ]
            skd.line(outer_hex + [outer_hex[0]], fill=(*CYAN_ORBIT, 175), width=ipx(3), joint="curve")
            for k in range(6):
                ang_w = (k / 6.0) * 2.0 * math.pi
                ca_w, sa_w = math.cos(ang_w), math.sin(ang_w)
                ray_pts = [
                    to_px(lx + ca_w * r_w * 1.98, ly + sa_w * r_w * 1.98),
                    to_px(lx + ca_w * r_w * 1.46 - sa_w * r_w * 0.24, ly + sa_w * r_w * 1.46 + ca_w * r_w * 0.24),
                    to_px(lx + ca_w * r_w * 1.46 + sa_w * r_w * 0.24, ly + sa_w * r_w * 1.46 - ca_w * r_w * 0.24),
                ]
                skd.polygon(ray_pts, fill=(*EMERALD_WARP, 238) if k % 2 == 0 else (*CYAN_BRIGHT, 232))
                skd.line(ray_pts + [ray_pts[0]], fill=(4, 10, 16, 250), width=ipx(3), joint="curve")
            for mult, fill_c, out_c, lw in (
                (1.38, (4, 10, 16, 254), (*STEEL_SPECULAR, 190), ipx(4)),
                (1.12, (8, 30, 22, 252), (*EMERALD_WARP, 248), ipx(5)),
            ):
                hex_pts = [
                    to_px(lx + math.cos((k / 6.0) * 2 * math.pi) * r_w * mult,
                          ly + math.sin((k / 6.0) * 2 * math.pi) * r_w * mult)
                    for k in range(6)
                ]
                skd.polygon(hex_pts, fill=fill_c)
                skd.line(hex_pts + [hex_pts[0]], fill=out_c, width=lw, joint="curve")
        else:
            col_map = {
                "top": GOLD_COMMAND,
                "inlane": CYAN_ORBIT,
                "bonus": GOLD_BRIGHT,
                "outlane": CRIMSON_CADET,
            }
            rim_c = col_map.get(grp, CYAN_ORBIT)
            lx_p, ly_p = to_px(lx, ly)
            ow, oh = rx_px(0.0125), ry_px(0.0235)
            iw, ih = rx_px(0.0088), ry_px(0.0185)
            skd.rounded_rectangle((lx_p - ow, ly_p - oh, lx_p + ow, ly_p + oh), radius=int(ow * 0.85), fill=(3, 6, 16, 254), outline=(*STEEL_SPECULAR, 190), width=ipx(4))
            skd.rounded_rectangle((lx_p - iw, ly_p - ih, lx_p + iw, ly_p + ih), radius=int(iw * 0.85), fill=(8, 15, 38, 252), outline=(*rim_c, 245), width=ipx(4))

    # C. 3 Wormholes, Black Hole & Hyperspace Kickout + 4 Hyperspace LED Bars
    for w_def in spec["wormholes"]:
        w_col = GOLD_COMMAND if w_def["id"] == "wormhole_1" else (CRIMSON_CADET if w_def["id"] == "wormhole_2" else EMERALD_WARP)
        draw_round_socket(w_def["x"], w_def["y"], w_def["radius"] * 0.98, w_col, core_col=(4, 6, 14))

    bh = spec["kickouts"]["blackHole"]
    draw_round_socket(bh["x"], bh["y"], bh["captureRadius"], (172, 74, 255), core_col=(4, 3, 12))

    hs = spec["kickouts"]["hyperspace"]
    draw_round_socket(hs["x"], hs["y"], hs["captureRadius"], CYAN_ORBIT, core_col=(4, 8, 20))
    for hp in hs["ledPositions"]:
        draw_round_socket(hp["x"], hp["y"], 0.0105, CYAN_BRIGHT, core_col=(8, 20, 52))

    # D. 3 Ramp Approach Chevron Sockets (Ramp_LED_0..2)
    for rcx, rcy in [(-0.104, 0.094), (-0.100, 0.069), (-0.093, 0.044)]:
        draw_precision_chevron(
            skd,
            rcx,
            rcy,
            -math.pi * 0.5 + 0.22,
            0.0125,
            (22, 18, 8, 252),
            (*GOLD_COMMAND, 245),
        )

    # E. 13 Standup Spot Target LED Wells + 3 Drop Target Bank Recessed Slot Tracks
    for st in spec["standupTargets"]:
        ox, oy = standup_led_offset(st)
        st_col = EMERALD_WARP if st["bank"] == "wormhole" else (GOLD_COMMAND if st["bank"] in ("fuel_spot", "mission_spot") else CRIMSON_CADET)
        draw_round_socket(st["x"] + ox, st["y"] + oy, 0.0085, st_col)

    for bank in spec["dropTargetBanks"]:
        t_list = bank["targets"]
        if len(t_list) >= 2:
            p0 = to_px(t_list[0]["x"], t_list[0]["y"])
            p1 = to_px(t_list[-1]["x"], t_list[-1]["y"])
            skd.line([p0, p1], fill=(3, 6, 16, 252), width=ipx(42), joint="curve")
            skd.line([p0, p1], fill=(*GOLD_COMMAND, 185), width=ipx(6), joint="curve")
        for t in t_list:
            is_left_side = t["x"] < 0.08
            ang = t["angle"]
            if t["bankId"] == "bank_booster":
                nx_t, ny_t = -1.0, 0.0
            else:
                nx_t, ny_t = -math.sin(ang), math.cos(ang)
            cx_in = t["x"] + nx_t * 0.020
            cy_in = t["y"] + ny_t * 0.020
            draw_precision_chevron(
                skd,
                cx_in,
                cy_in,
                math.atan2(t["y"] - cy_in, t["x"] - cx_in),
                0.0085,
                (*GOLD_BRIGHT, 228) if is_left_side else (*CYAN_BRIGHT, 228),
                (*GOLD_COMMAND, 245),
            )

    # F. 2 Outlane Kickbacks + CenterPost_Blocker + ReDeploy_LED + Lower Slingshot Plasma Sockets
    for kb in spec["kickbacks"]:
        draw_precision_chevron(
            skd,
            kb["x"],
            kb["y"],
            -math.pi * 0.5,
            0.0115,
            (22, 18, 6, 254),
            (*GOLD_COMMAND, 250),
        )
        draw_precision_chevron(
            skd,
            kb["x"],
            kb["y"] - 0.032,
            -math.pi * 0.5,
            0.0085,
            (*GOLD_BRIGHT, 228),
            (*CRIMSON_CADET, 242),
        )

    cp = spec["centerPost"]
    draw_round_socket(cp["x"], cp["y"], cp["radius"] * 1.18, GOLD_COMMAND, core_col=(14, 12, 8))
    rd_led = spec["redeployLed"]
    draw_round_socket(rd_led["x"], rd_led["y"], 0.0108, EMERALD_WARP, core_col=(6, 22, 12))

    # Crisp directional callout chevrons beneath lower lanes
    draw_precision_chevron(skd, -0.210, 0.326, math.pi * 0.5, 0.0092, (*GOLD_BRIGHT, 232), (*GOLD_COMMAND, 245))
    draw_precision_chevron(skd, -0.166, 0.326, math.pi * 0.5, 0.0085, (*CYAN_BRIGHT, 228), (*CYAN_ORBIT, 245))
    draw_precision_chevron(skd, 0.155, 0.326, math.pi * 0.5, 0.0085, (*CYAN_BRIGHT, 228), (*CYAN_ORBIT, 245))

    # Recessed dark-titanium plasma triangles under lower slingshots
    for s in spec["slingshots"]:
        if s["id"] not in ("slingshot_left", "slingshot_right"):
            continue
        verts = [(v["x"], v["y"]) for v in s["vertices"]]
        poly_px = [to_px(vx, vy) for vx, vy in verts]
        skd.polygon(poly_px, fill=(5, 10, 26, 252))
        skd.line(poly_px + [poly_px[0]], fill=(*CRIMSON_CADET, 245), width=ipx(8), joint="curve")
        cx_s = sum(v[0] for v in verts) / 3.0
        cy_s = sum(v[1] for v in verts) / 3.0
        draw_round_socket(cx_s, cy_s, 0.010, CYAN_ORBIT)

    # Double Orbital Top Arch Pinstripe + Outer Deck Framing
    for inset, col_a, w_a in (
        (0.005, (*CRIMSON_CADET, 238), ipx(10)),
        (0.014, (*GOLD_COMMAND, 205), ipx(4)),
    ):
        arch_stripe = [
            to_px(
                arch["centerX"] + (arch["rx"] - inset) * math.cos((k / 72.0) * math.pi),
                arch["centerY"] - (arch["ry"] - inset) * math.sin((k / 72.0) * math.pi),
            )
            for k in range(73)
        ]
        skd.line(arch_stripe, fill=col_a, width=w_a, joint="curve")

    skd.rectangle((0, 0, W - 1, H - 1), outline=(4, 7, 18, 255), width=ipx(16))

    img = Image.alpha_composite(img, socket_layer)

    # Downsample cleanly from 4096x8192 -> exact 2048x4096 Sharp-YUV WebP!
    final_img = img.convert("RGB").resize((FINAL_W, FINAL_H), Image.Resampling.LANCZOS)
    final_img = anchor_rec709_black_point(final_img)
    final_img = ImageEnhance.Contrast(final_img).enhance(1.04)
    final_img = ImageEnhance.Sharpness(final_img).enhance(1.12)

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    if LEGACY_PNG_PATH.exists():
        LEGACY_PNG_PATH.unlink()
    final_img.save(OUT_PATH, format="WEBP", quality=92, method=6, sharp_yuv=True)

    # Emit crisp 512x1024 ATTRACT_SHELL preview texture (< 60 KB on disk, 16x VRAM savings!)
    preview_img = final_img.resize((PREVIEW_W, PREVIEW_H), Image.Resampling.LANCZOS)
    preview_img = ImageEnhance.Sharpness(preview_img).enhance(1.06)
    preview_quality = 86
    while preview_quality >= 50:
        preview_img.save(
            PREVIEW_OUT_PATH,
            format="WEBP",
            quality=preview_quality,
            method=6,
            sharp_yuv=True,
        )
        if PREVIEW_OUT_PATH.stat().st_size < PREVIEW_MAX_BYTES:
            break
        preview_quality -= 4

    BASE_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    final_img.save(BASE_CACHE_PATH, format="WEBP", quality=92, method=6, sharp_yuv=True)

    print(
        f"[build_space_cadet_playfield] Saved {OUT_PATH} "
        f"({final_img.size[0]}x{final_img.size[1]}, {OUT_PATH.stat().st_size:,} bytes)"
    )
    print(
        f"[build_space_cadet_playfield] Saved {PREVIEW_OUT_PATH} "
        f"({preview_img.size[0]}x{preview_img.size[1]}, q={preview_quality}, "
        f"{PREVIEW_OUT_PATH.stat().st_size:,} bytes)"
    )


if __name__ == "__main__":
    main()
