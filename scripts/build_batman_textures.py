"""Generate crisp, glare-free, 2x-supersampled graphic-novel harmonized 1991 Data East Batman textures in
`/public/assets/textures/batman/` alignment-locked 1:1 to `src/tables/batman_layout.json`.

All output filenames follow clean drop-in Sharp-YUV WebP conventions (rendered at >= 2x supersampling
and downsampled via Image.Resampling.LANCZOS for silky antialiased edges with zero 1-bit PIL staircases):
  - backglass_translite.webp (2048x2048 -> 1024x1024 — Gotham night sky, Bat-Signal moon, Batman & Vicki Vale
                              gothic archway, menacing Joker & Jack Napier graphic-novel panels, chiseled gold BATMAN marquee)
  - cabinet_sides.webp       (2048x1024 -> 1024x512  — deep obsidian blue-black body, gold architectural trim rails,
                              Gotham cathedral skyline, 1991 Yellow-Oval Bat-Emblem, Batman/Joker medallions, single gold BATMAN logo)
  - cabinet_front.webp       (2048x1024 -> 1024x512  — crisp coin-door flank panels w/ high-res Joker & Batman portraits + gold trim)
  - apron.webp               (2048x1024 -> 1024x512  — bold 1991 Yellow-Oval Bat-Crest & wing chevrons, zero micro-text)
  - playfield.webp           (4096x8192 -> 2048x4096 — 2x supersampled Gotham gothic stone relief, comic ink-contour harmonization,
                              chiseled gothic stone arch w/ gold pinstripe, 4x rotated B-A-T-M-A-N tiles, zero micro-text)
  - playfield_preview.webp   (512x1024  — < 60 KB LANCZOS shell preview texture for 16x lobby VRAM savings)
  - joker_ramp.webp          (2048x4096 -> 1024x2048 — 2x supersampled Joker skee-ball ramp face, socket bevels & 2M badge)
  - flugelheim_facade.webp   (2048x2048 -> 1024x1024 — 2x supersampled chiseled gothic limestone facade, Bat-emblem & LOCK plaque)
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
ROOT = REPO_ROOT
OUT_DIR = REPO_ROOT / "public" / "assets" / "textures" / "batman"
SPEC_PATH = REPO_ROOT / "src" / "tables" / "batman_layout.json"
BASE_CACHE_PATH = Path.home() / ".cache" / "arcade" / "batman_playfield_base.webp"

WEBP_KW = dict(quality=94, method=6, sharp_yuv=True)


def _resolve_art_dir() -> Path:
    for env_key in (
        "BATMAN_ART_DIR",
        "PINBALL_ART_DIR",
        "PINBALL_ART_SOURCE_DIR",
        "PINBALL_REF_DIR",
        "PINBALL_REF_ART_DIR",
    ):
        raw = os.environ.get(env_key, "").strip()
        if raw:
            return Path(raw).expanduser().resolve()
    return REPO_ROOT / "assets_src" / "batman"


# Clean high-resolution stylized comic-book artwork illustrations (optional; falls back procedurally when unset)
ART_DIR = _resolve_art_dir()
ART_BATMAN_VICKI = ART_DIR / "batman_vicki_archway_1795759028926.jpg"
ART_YOUNG_JACK = ART_DIR / "young_jack_medallion_1795759038718.jpg"
ART_OLD_JACK = ART_DIR / "old_jack_medallion_1795759046876.jpg"
ART_JOKER_LEFT = ART_DIR / "joker_left_portrait_1795759055325.jpg"
ART_FLUGELHEIM = ART_DIR / "flugelheim_stone_facade_1795759063926.jpg"
ART_JOKER_RAMP = ART_DIR / "joker_ramp_art_1795759072493.jpg"
ART_STONE_TILE = ART_DIR / "gotham_stone_tile_1795759126954.jpg"

# Cohesive 1991 Data East Gotham Palette
OBSIDIAN_VOID = (6, 8, 16)
GOTHAM_NAVY = (10, 16, 36)
SAPPHIRE_TRIM = (54, 138, 236)
SAPPHIRE_BRIGHT = (138, 204, 255)
BAT_GOLD = (252, 208, 34)
GOLD_BRIGHT = (255, 242, 146)
GOLD_BRONZE = (176, 118, 16)
JOKER_VIOLET = (174, 78, 248)
JOKER_EMERALD = (118, 248, 62)

# Classic 1989/1991 24-vertex Bat-Emblem silhouette in normalized [-1..1] XY
BAT_SILHOUETTE_PTS: list[tuple[float, float]] = [
    (0.0, -0.50),
    (0.08, -0.34),
    (0.14, -0.62),
    (0.20, -0.30),
    (0.38, -0.34),
    (0.66, -0.58),
    (0.85, -0.22),
    (0.77, 0.18),
    (0.55, 0.06),
    (0.42, 0.34),
    (0.24, 0.18),
    (0.12, 0.56),
    (0.0, 0.72),
    (-0.12, 0.56),
    (-0.24, 0.18),
    (-0.42, 0.34),
    (-0.55, 0.06),
    (-0.77, 0.18),
    (-0.85, -0.22),
    (-0.66, -0.58),
    (-0.38, -0.34),
    (-0.20, -0.30),
    (-0.14, -0.62),
    (-0.08, -0.34),
]


def load_font(
    size: int, bold: bool = True, narrow: bool = False, condensed: bool = False
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if condensed:
        candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSansCondensed-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ]
    elif narrow:
        candidates = [
            "/usr/share/fonts/truetype/liberation/LiberationSansNarrow-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSansCondensed-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
    else:
        candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
            if bold
            else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ]
    for path in candidates:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def harmonize_comic_ink(
    img_rgb: Image.Image,
    ink_strength: float = 0.68,
    gotham_shadow: bool = True,
) -> Image.Image:
    """Procedural graphic-novel ink-contour reinforcement + unified Gotham midnight-blue shadow floor."""
    arr = np.asarray(img_rgb, dtype=np.float32)
    lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]

    # 3x3 Sobel edge detection across Rec.709 luminance + max RGB channel gradient
    def sobel_mag(ch: np.ndarray) -> np.ndarray:
        p = np.pad(ch, 1, mode="edge")
        gx = (p[:-2, 2:] + 2.0 * p[1:-1, 2:] + p[2:, 2:]) - (p[:-2, :-2] + 2.0 * p[1:-1, :-2] + p[2:, :-2])
        gy = (p[2:, :-2] + 2.0 * p[2:, 1:-1] + p[2:, 2:]) - (p[:-2, :-2] + 2.0 * p[:-2, 1:-1] + p[:-2, 2:])
        return np.hypot(gx, gy) * 0.25

    grad_lum = sobel_mag(lum)
    grad_rgb = np.maximum(
        sobel_mag(arr[:, :, 0]),
        np.maximum(sobel_mag(arr[:, :, 1]), sobel_mag(arr[:, :, 2])),
    )
    grad = np.maximum(grad_lum, grad_rgb * 0.72)

    # Concentrate ink reinforcement onto the darker contour side so bright highlights stay clean
    p_lum = np.pad(lum, 1, mode="edge")
    lmax = np.maximum.reduce(
        [
            p_lum[:-2, :-2], p_lum[:-2, 1:-1], p_lum[:-2, 2:],
            p_lum[1:-1, :-2], p_lum[1:-1, 1:-1], p_lum[1:-1, 2:],
            p_lum[2:, :-2], p_lum[2:, 1:-1], p_lum[2:, 2:],
        ]
    )
    dark_side = np.clip((lmax - lum + 6.0) / 38.0, 0.20, 1.0)
    edge_ink = (np.clip((grad - 20.0) / 76.0, 0.0, 1.0) ** 1.12) * dark_side * ink_strength

    # Reinforce existing dark linework (lum < 34) toward crisp jet comic ink (5, 7, 15)
    line_ink = (np.clip((34.0 - lum) / 34.0, 0.0, 1.0) ** 1.45) * 0.52
    total_ink = np.clip(np.maximum(edge_ink, line_ink), 0.0, 0.90)

    ink_col = np.array([5.0, 7.0, 15.0], dtype=np.float32)[None, None, :]
    out = arr * (1.0 - total_ink[:, :, None]) + ink_col * total_ink[:, :, None]

    if gotham_shadow:
        # Unify dark background/shadow regions toward deep Gotham midnight-indigo (7, 12, 28)
        lum2 = 0.2126 * out[:, :, 0] + 0.7152 * out[:, :, 1] + 0.0722 * out[:, :, 2]
        sh_mask = (np.clip((56.0 - lum2) / 56.0, 0.0, 1.0) ** 1.35) * 0.36
        gotham_floor = np.array([7.0, 12.0, 28.0], dtype=np.float32)[None, None, :]
        out = out * (1.0 - sh_mask[:, :, None]) + gotham_floor * sh_mask[:, :, None]

    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode="RGB")


def anchor_rec709_black_point(img_rgb: Image.Image) -> Image.Image:
    """Anchor dark recessed sockets along Rec.709 luminance so black wells have zero grey haze."""
    arr = np.asarray(img_rgb, dtype=np.float32)
    lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
    toe = np.clip(lum / 24.0, 0.0, 1.0)
    scale = 0.54 + 0.46 * (toe * toe * (3.0 - 2.0 * toe))
    arr = arr * scale[:, :, None]
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")


def draw_bat_emblem(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    outline_w: int | None = None,
) -> None:
    """Draw a crisp classic 1989/1991 yellow oval Bat-emblem."""
    ow = outline_w if outline_w is not None else max(2, int(ry * 0.11))
    pad = max(2.0, ow * 0.35)
    draw.ellipse(
        (cx - rx - pad, cy - ry - pad, cx + rx + pad, cy + ry + pad),
        fill=(8, 9, 15, 255),
    )
    draw.ellipse(
        (cx - rx, cy - ry, cx + rx, cy + ry),
        fill=(252, 208, 24, 255),
        outline=(8, 9, 15, 255),
        width=ow,
    )
    poly = [(cx + px * rx * 0.88, cy + py * ry * 0.82) for px, py in BAT_SILHOUETTE_PTS]
    draw.polygon(poly, fill=(6, 8, 14, 255))


def paste_bat_emblem_aa(
    canvas: Image.Image,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    outline_w: int = 5,
    ring_radius: float | None = None,
) -> None:
    """Composite a supersampled razor-smooth Bat-emblem (with optional gothic stone ring)."""
    ss = 3
    pad = int(max(rx, ry, ring_radius or 0) + 32)
    sz = pad * 2
    hi = Image.new("RGBA", (sz * ss, sz * ss), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hc = pad * ss
    if ring_radius is not None:
        rr = ring_radius * ss
        rim_scale = max(1.0, ring_radius / 170.0)
        hd.ellipse(
            (hc - rr - 6 * rim_scale * ss, hc - rr - 6 * rim_scale * ss, hc + rr + 6 * rim_scale * ss, hc + rr + 6 * rim_scale * ss),
            fill=(8, 12, 22, 242),
        )
        hd.ellipse(
            (hc - rr, hc - rr, hc + rr, hc + rr),
            fill=(18, 26, 42, 255),
            outline=(6, 9, 16, 255),
            width=max(2, int(round(7 * rim_scale * ss))),
        )
        ri = (ring_radius - 10 * rim_scale) * ss
        hd.ellipse(
            (hc - ri, hc - ri, hc + ri, hc + ri),
            outline=(244, 202, 54, 252),
            width=max(2, int(round(4 * rim_scale * ss))),
        )
    draw_bat_emblem(hd, hc, hc, rx * ss, ry * ss, outline_w=max(2, int(round(outline_w * ss))))
    smooth = hi.resize((sz, sz), Image.Resampling.LANCZOS)
    canvas.alpha_composite(smooth, (int(round(cx - pad)), int(round(cy - pad))))


def render_batman_marquee_logo(
    canvas: Image.Image,
    cx: float,
    cy: float,
    target_w: int,
    target_h: int,
    style: str = "translite",
) -> None:
    """Composite a 3x-supersampled monumental 1991 chiseled metallic-gold BATMAN marquee logotype.

    style="translite": Midnight-indigo chiseled interior encased inside a gleaming 3D gold bevel rim (classic 1991 backglass).
    style="gold_solid": Blazing 3D metallic-gold horizon-sheen face with obsidian contour & extrusion (cabinet side decal).
    """
    ss = 3
    pad_x, pad_y = 64, 52
    # Render base glyphs with condensed bold font, then stretch vertically for authentic 1989/1991 tall block proportions
    font_sz = 260
    font = load_font(font_sz, condensed=True)
    probe = Image.new("L", (16, 16), 0)
    pd = ImageDraw.Draw(probe)
    # Track letters tightly for monumental marquee presence
    letters = list("BATMAN")
    advs = []
    for ch in letters:
        bx = pd.textbbox((0, 0), ch, font=font)
        advs.append((ch, bx[2] - bx[0], bx[3] - bx[1], bx[0], bx[1]))
    tracking = int(font_sz * 0.045)
    raw_w = sum(a[1] for a in advs) + tracking * (len(letters) - 1)
    raw_h = max(a[2] for a in advs)

    # Render exact analytical FreeType vector strokes for outer comic ink, metallic gold rim, and glyph face!
    gold_sw = max(4, int(round(font_sz * 0.058)))
    ink_sw = gold_sw + max(3, int(round(font_sz * 0.034)))
    margin = ink_sw + 64
    buf_w = raw_w + margin * 2
    buf_h = raw_h + margin * 2

    def raster_layer(sw: int) -> Image.Image:
        im = Image.new("L", (buf_w, buf_h), 0)
        d = ImageDraw.Draw(im)
        cx_i = margin
        by_i = margin
        for ch, cw_i, _ch_i, ox_i, oy_i in advs:
            d.text((cx_i - ox_i, by_i - oy_i), ch, fill=255, font=font, stroke_width=sw, stroke_fill=255)
            cx_i += cw_i + tracking
        return im

    raw_ink = raster_layer(ink_sw)
    raw_gold = raster_layer(gold_sw)
    raw_face = raster_layer(0)

    bbox = raw_ink.getbbox()
    if bbox:
        raw_ink = raw_ink.crop(bbox)
        raw_gold = raw_gold.crop(bbox)
        raw_face = raw_face.crop(bbox)

    # Resize crisp analytical vector masks to supersampled target dimensions (tall 1989/1991 marquee aspect ratio)
    hi_w = target_w * ss
    hi_h = target_h * ss
    full_w = hi_w + pad_x * 2 * ss
    full_h = hi_h + pad_y * 2 * ss

    def place_hi(crop_im: Image.Image) -> Image.Image:
        dst = Image.new("L", (full_w, full_h), 0)
        dst.paste(crop_im.resize((hi_w, hi_h), Image.Resampling.LANCZOS), (pad_x * ss, pad_y * ss))
        return dst

    ink_im = place_hi(raw_ink)
    gold_im = place_hi(raw_gold)
    face_mask = place_hi(raw_face)

    m_ink_outer = np.asarray(ink_im, dtype=np.float32) / 255.0
    m_gold_outer = np.asarray(gold_im, dtype=np.float32) / 255.0
    f_f = np.asarray(face_mask, dtype=np.float32) / 255.0

    # Fast separable Gaussian level-set erosion for crisp inner bevel pinline
    inner_pin_r = max(2.0, target_h * 0.018 * ss)
    blur_face = np.asarray(face_mask.filter(ImageFilter.GaussianBlur(inner_pin_r)), dtype=np.float32) / 255.0
    m_inner_core = np.clip((blur_face - 0.72) / 0.16, 0.0, 1.0)

    yy, xx = np.mgrid[0:full_h, 0:full_w].astype(np.float32)
    ny = np.clip((yy - pad_y * ss) / max(1.0, float(hi_h)), 0.0, 1.0)

    # Smooth 3D bevel lighting across the metallic gold rim
    gold_bevel_field = np.asarray(
        gold_im.filter(ImageFilter.GaussianBlur(max(2.0, target_h * 0.025 * ss))),
        dtype=np.float32,
    ) / 255.0
    gy_g, gx_g = np.gradient(gold_bevel_field)
    light_bevel = np.clip((-gx_g * 0.65 - gy_g * 0.95) * 9.5, -1.0, 1.0)

    # Metallic 1991 Bat-Gold horizon reflection gradient
    horizon = np.exp(-(((ny - 0.34) / 0.14) ** 2))
    gold_r = np.clip(218.0 + 37.0 * (1.0 - ny * 0.45) + 42.0 * horizon + 36.0 * light_bevel, 0, 255)
    gold_g = np.clip(156.0 + 62.0 * (1.0 - ny * 0.55) + 58.0 * horizon + 44.0 * light_bevel, 0, 255)
    gold_b = np.clip(18.0 + 24.0 * (1.0 - ny) + 118.0 * horizon + 52.0 * np.maximum(0.0, light_bevel), 0, 255)
    gold_rgb = np.stack([gold_r, gold_g, gold_b], axis=-1)

    out_rgba = np.zeros((full_h, full_w, 4), dtype=np.float32)

    # 1) Soft warm backlit halo
    halo_im = Image.fromarray((m_ink_outer * 255.0).astype(np.uint8), mode="L").filter(
        ImageFilter.GaussianBlur(max(4, int(target_h * 0.09 * ss)))
    )
    halo_a = (np.asarray(halo_im, dtype=np.float32) / 255.0) * (0.48 if style == "translite" else 0.34)
    halo_col = np.array([255.0, 198.0, 44.0] if style == "translite" else [48.0, 128.0, 242.0], dtype=np.float32)
    out_rgba[:, :, :3] = halo_col[None, None, :]
    out_rgba[:, :, 3] = halo_a * 255.0

    def over(dst: np.ndarray, src_rgb: np.ndarray, src_a: np.ndarray) -> np.ndarray:
        sa = np.clip(src_a, 0.0, 1.0)[:, :, None]
        da = dst[:, :, 3:4] / 255.0
        out_a = sa + da * (1.0 - sa)
        safe_a = np.maximum(out_a, 1e-6)
        out_c = (src_rgb * sa + dst[:, :, :3] * da * (1.0 - sa)) / safe_a
        res = np.empty_like(dst)
        res[:, :, :3] = out_c
        res[:, :, 3:4] = out_a * 255.0
        return res

    # 2) 3D extruded comic-ink block shadow
    ext_dx = max(3, int(round(target_h * 0.042 * ss)))
    ext_dy = max(4, int(round(target_h * 0.056 * ss)))
    m_shadow = np.zeros_like(m_ink_outer)
    m_shadow[ext_dy:, ext_dx:] = m_ink_outer[:-ext_dy, :-ext_dx]
    ink_rgb = np.broadcast_to(np.array([4.0, 6.0, 14.0], dtype=np.float32), gold_rgb.shape)
    out_rgba = over(out_rgba, ink_rgb, m_shadow * 0.96)

    # 3) Jet-black outer comic ink contour + gleaming 3D metallic gold rim
    out_rgba = over(out_rgba, ink_rgb, m_ink_outer)
    out_rgba = over(out_rgba, gold_rgb, m_gold_outer)

    if style == "translite":
        # Classic 1991 Data East Backglass: Midnight-indigo chiseled face inside thick gleaming gold rim
        bar = np.exp(-(((ny - 0.46) / 0.11) ** 2))
        in_r = np.clip(10.0 + 18.0 * (1.0 - ny) + 34.0 * bar, 0, 255)
        in_g = np.clip(16.0 + 30.0 * (1.0 - ny) + 56.0 * bar, 0, 255)
        in_b = np.clip(40.0 + 54.0 * (1.0 - ny) + 92.0 * bar, 0, 255)
        indigo_rgb = np.stack([in_r, in_g, in_b], axis=-1)
        out_rgba = over(out_rgba, ink_rgb, f_f)
        out_rgba = over(out_rgba, indigo_rgb, m_inner_core)
    else:
        # Solid chiseled metallic gold face with crisp dark inner bevel pinline
        bright_gold = np.clip(gold_rgb * 1.08 + np.array([12.0, 16.0, 18.0]), 0, 255)
        out_rgba = over(out_rgba, ink_rgb, f_f * 0.85)
        out_rgba = over(out_rgba, bright_gold, m_inner_core)

    logo_hi = Image.fromarray(np.clip(out_rgba, 0, 255).astype(np.uint8), mode="RGBA")
    out_w = target_w + pad_x * 2
    out_h = target_h + pad_y * 2
    logo_smooth = logo_hi.resize((out_w, out_h), Image.Resampling.LANCZOS)
    canvas.alpha_composite(
        logo_smooth,
        (int(round(cx - out_w * 0.5)), int(round(cy - out_h * 0.5))),
    )


def draw_gotham_skyline(
    draw: ImageDraw.ImageDraw,
    x0: int,
    x1: int,
    horizon_y: int,
    max_spire_h: int,
    fill_back: tuple[int, int, int, int] = (11, 20, 46, 235),
    fill_front: tuple[int, int, int, int] = (5, 8, 18, 252),
    window_col: tuple[int, int, int, int] = (252, 206, 68, 165),
    seed: int = 1991,
) -> None:
    """Draw a crisp procedural Gothic cathedral & Art-Deco Gotham City skyline silhouette."""
    rng = np.random.default_rng(seed)
    span = x1 - x0

    # Distant slate-indigo Gotham tower layer
    cur_x = x0
    back_poly = [(x0, horizon_y)]
    while cur_x < x1:
        bw = int(rng.integers(max(36, span // 26), max(68, span // 14)))
        bh = int(rng.uniform(0.32, 0.78) * max_spire_h)
        nx_r = min(x1, cur_x + bw)
        mid_x = (cur_x + nx_r) * 0.5
        if rng.random() < 0.45:
            # Stepped art-deco tower + needle spire
            step = bw * 0.22
            back_poly.extend(
                [
                    (cur_x, horizon_y - bh * 0.72),
                    (cur_x + step, horizon_y - bh * 0.72),
                    (cur_x + step, horizon_y - bh * 0.88),
                    (mid_x, horizon_y - bh * 1.08),
                    (nx_r - step, horizon_y - bh * 0.88),
                    (nx_r - step, horizon_y - bh * 0.72),
                    (nx_r, horizon_y - bh * 0.72),
                ]
            )
        else:
            back_poly.extend([(cur_x, horizon_y - bh), (nx_r, horizon_y - bh)])
        cur_x = nx_r
    back_poly.append((x1, horizon_y))
    draw.polygon(back_poly, fill=fill_back)

    # Foreground Gothic cathedral spires & stepped turrets
    cur_x = x0
    front_buildings: list[tuple[int, int, int]] = []
    front_poly = [(x0, horizon_y)]
    idx = 0
    while cur_x < x1:
        bw = int(rng.integers(max(44, span // 22), max(84, span // 12)))
        bh = int(rng.uniform(0.28, 0.72) * max_spire_h)
        nx_r = min(x1, cur_x + bw)
        mid_x = (cur_x + nx_r) * 0.5
        if idx % 3 == 1:
            # Twin-pinnacle Gothic cathedral spire
            spire_h = int(bh * 1.32)
            pw = (nx_r - cur_x) * 0.18
            front_poly.extend(
                [
                    (cur_x, horizon_y - bh * 0.68),
                    (cur_x + pw * 0.5, horizon_y - bh * 0.92),
                    (cur_x + pw, horizon_y - bh * 0.68),
                    (mid_x - pw * 0.7, horizon_y - bh * 0.76),
                    (mid_x, horizon_y - spire_h),
                    (mid_x + pw * 0.7, horizon_y - bh * 0.76),
                    (nx_r - pw, horizon_y - bh * 0.68),
                    (nx_r - pw * 0.5, horizon_y - bh * 0.92),
                    (nx_r, horizon_y - bh * 0.68),
                ]
            )
            front_buildings.append((cur_x, nx_r, int(bh * 0.64)))
        else:
            front_poly.extend([(cur_x, horizon_y - bh), (nx_r, horizon_y - bh)])
            front_buildings.append((cur_x, nx_r, bh))
        cur_x = nx_r + int(rng.integers(4, 16))
        front_poly.append((min(x1, cur_x), horizon_y))
        idx += 1
    front_poly.append((x1, horizon_y))
    draw.polygon(front_poly, fill=fill_front)

    # Subtle glowing Gothic lancet / skyscraper window slits
    for bx0, bx1, bh in front_buildings:
        if bx1 - bx0 < 42 or bh < 80:
            continue
        cols = max(2, min(4, (bx1 - bx0 - 20) // 18))
        rows = max(2, min(6, (bh - 36) // 28))
        for r_i in range(rows):
            wy = horizon_y - bh + 26 + r_i * 24
            if wy > horizon_y - 24:
                break
            for c_i in range(cols):
                if rng.random() < 0.48:
                    continue
                wx = bx0 + 14 + c_i * ((bx1 - bx0 - 24) / max(1, cols))
                draw.rectangle((wx, wy, wx + 6, wy + 13), fill=window_col)


def composite_keyed_portrait_over_backdrop(
    src_rgb: Image.Image,
    backdrop_rgb: Image.Image,
    bg_tol_low: float = 13.0,
    bg_tol_high: float = 28.0,
) -> Image.Image:
    """Blend a clean solid-navy studio comic portrait seamlessly onto a rich Gotham backdrop."""
    w, h = backdrop_rgb.size
    fg = src_rgb.resize((w, h), Image.Resampling.LANCZOS)
    fg = ImageEnhance.Contrast(fg).enhance(1.10)
    fg = ImageEnhance.Color(fg).enhance(1.14)
    fg = ImageEnhance.Sharpness(fg).enhance(1.18)

    arr = np.asarray(fg, dtype=np.float32)
    # Estimate uniform background color from upper-left & upper-right corners
    bg_sample = np.median(
        np.concatenate(
            [
                arr[:20, :20, :].reshape(-1, 3),
                arr[:20, -20:, :].reshape(-1, 3),
            ],
            axis=0,
        ),
        axis=0,
    )
    dist = np.linalg.norm(arr - bg_sample[None, None, :], axis=2)
    raw_alpha = np.clip((dist - bg_tol_low) / max(1.0, bg_tol_high - bg_tol_low), 0.0, 1.0)

    # Close interior dark regions rapidly at 1/4 resolution while preserving 1:1 outer silhouette AA
    core_u8 = (raw_alpha > 0.28).astype(np.uint8) * 255
    low_im = Image.fromarray(core_u8, mode="L").resize((max(1, w // 4), max(1, h // 4)), Image.Resampling.NEAREST)
    closed = (
        low_im.filter(ImageFilter.MaxFilter(7))
        .filter(ImageFilter.MinFilter(9))
        .resize((w, h), Image.Resampling.BILINEAR)
        .filter(ImageFilter.GaussianBlur(1.4))
    )
    alpha = np.maximum(raw_alpha, np.asarray(closed, dtype=np.float32) / 255.0)
    alpha = np.clip(alpha, 0.0, 1.0)

    fg_harm = np.asarray(harmonize_comic_ink(fg, ink_strength=0.66, gotham_shadow=False), dtype=np.float32)
    bd_arr = np.asarray(backdrop_rgb, dtype=np.float32)
    comp = fg_harm * alpha[:, :, None] + bd_arr * (1.0 - alpha[:, :, None])
    return Image.fromarray(np.clip(comp, 0, 255).astype(np.uint8), mode="RGB")


def draw_text_outlined(
    draw: ImageDraw.ImageDraw,
    pos: tuple[float, float],
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    fill: tuple[int, ...],
    outline: tuple[int, ...] = (6, 8, 15, 255),
    stroke: int = 4,
    anchor: str = "mm",
) -> None:
    x, y = pos
    r2 = stroke * stroke + 1
    for ox in range(-stroke, stroke + 1):
        for oy in range(-stroke, stroke + 1):
            if ox * ox + oy * oy <= r2:
                draw.text((x + ox, y + oy), text, fill=outline, font=font, anchor=anchor)
    draw.text((x, y), text, fill=fill, font=font, anchor=anchor)


def draw_chevron_arrow(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    w: float,
    h: float,
    angle_rad: float,
    fill: tuple[int, ...],
    outline: tuple[int, ...] = (6, 8, 16, 250),
    width: int = 4,
) -> None:
    """Draw a crisp upward-pointing chevron arrow rotated by angle_rad (radians CW in pixel coords)."""
    raw = [
        (0.0, -h * 0.55),
        (w * 0.5, h * 0.25),
        (w * 0.26, h * 0.50),
        (0.0, h * 0.12),
        (-w * 0.26, h * 0.50),
        (-w * 0.5, h * 0.25),
    ]
    ca, sa = math.cos(angle_rad), math.sin(angle_rad)
    poly = [(cx + rx * ca - ry * sa, cy + rx * sa + ry * ca) for rx, ry in raw]
    draw.polygon(poly, fill=fill, outline=outline)
    draw.line(poly + [poly[0]], fill=outline, width=width, joint="curve")


def paste_lightning_bolt_aa(
    canvas: Image.Image,
    cx: float,
    cy: float,
    w: float = 52.0,
    h: float = 64.0,
    scale: float = 1.0,
) -> None:
    """Composite a razor-sharp supersampled high-voltage arcade lightning bolt icon with heavy dark ink outline."""
    ss = 3
    pad = int(max(w, h) * 0.75 + 16 * scale)
    sz = pad * 2
    hi = Image.new("RGBA", (sz * ss, sz * ss), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hc = pad * ss

    norm_pts = [
        (0.20, -0.50),
        (-0.46, 0.08),
        (-0.03, 0.08),
        (-0.22, 0.50),
        (0.46, -0.08),
        (0.03, -0.08),
    ]
    pts = [(hc + px * w * ss, hc + py * h * ss) for px, py in norm_pts]

    hd.line(pts + [pts[0]], fill=(8, 6, 14, 255), width=max(2, int(round(13 * scale * ss))), joint="curve")
    hd.polygon(pts, fill=(255, 220, 40, 255))
    hd.line(pts + [pts[0]], fill=(8, 6, 14, 255), width=max(2, int(round(6 * scale * ss))), joint="curve")
    hd.polygon(pts, fill=(255, 224, 46, 255))

    inner_pts = [(hc + px * w * 0.62 * ss, hc + py * h * 0.68 * ss) for px, py in norm_pts]
    hd.polygon(inner_pts, fill=(255, 248, 172, 235))

    smooth = hi.resize((sz, sz), Image.Resampling.LANCZOS)
    canvas.alpha_composite(smooth, (int(round(cx - pad)), int(round(cy - pad))))


def paste_save_shield_emblem_aa(
    canvas: Image.Image,
    cx: float,
    cy: float,
    radius: float = 42.0,
    scale: float = 1.0,
) -> None:
    """Composite a supersampled Bat-Shield / Twin-Chevron Save Emblem inside the Shoot Again circle."""
    ss = 3
    pad = int(radius + 14 * scale)
    sz = pad * 2
    hi = Image.new("RGBA", (sz * ss, sz * ss), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hc = pad * ss
    r = radius * ss

    for dy_f, w_f, h_f, col in (
        (-0.22, 1.32, 0.72, (255, 236, 108, 255)),
        (0.28, 1.12, 0.62, (255, 198, 48, 255)),
    ):
        cy_i = hc + dy_f * r
        cw = w_f * r
        ch = h_f * r
        pts = [
            (hc, cy_i - ch * 0.56),
            (hc + cw * 0.52, cy_i + ch * 0.22),
            (hc + cw * 0.28, cy_i + ch * 0.48),
            (hc, cy_i + ch * 0.06),
            (hc - cw * 0.28, cy_i + ch * 0.48),
            (hc - cw * 0.52, cy_i + ch * 0.22),
        ]
        hd.line(pts + [pts[0]], fill=(14, 5, 6, 255), width=max(2, int(round(9 * scale * ss))), joint="curve")
        hd.polygon(pts, fill=col)
        hd.line(pts + [pts[0]], fill=(14, 5, 6, 255), width=max(2, int(round(4 * scale * ss))), joint="curve")
        hd.polygon(pts, fill=col)

    smooth = hi.resize((sz, sz), Image.Resampling.LANCZOS)
    canvas.alpha_composite(smooth, (int(round(cx - pad)), int(round(cy - pad))))


def draw_rotated_insert_square(
    canvas: Image.Image,
    cx: float,
    cy: float,
    size: int,
    angle_deg: float,
    letter: str,
    font_size: int,
    scale: float = 1.0,
) -> None:
    """Paint a 2x-internally-supersampled rotated golden B-A-T-M-A-N arcade insert tile (zero staircases!)."""
    ss = 2
    pad = int(round(36 * scale))
    s_out = size + pad * 2
    s_hi = s_out * ss
    tile = Image.new("RGBA", (s_hi, s_hi), (0, 0, 0, 0))
    td = ImageDraw.Draw(tile)

    def sc(v: float) -> int:
        return max(1, int(round(v * scale * ss)))

    x0, y0 = pad * ss, pad * ss
    x1, y1 = (pad + size) * ss, (pad + size) * ss
    font_hi = load_font(max(12, int(round(font_size * ss))), bold=True)

    # Recessed dark obsidian outer socket + gunmetal rim
    td.rounded_rectangle(
        (x0 - sc(9), y0 - sc(9), x1 + sc(9), y1 + sc(9)),
        radius=sc(16),
        fill=(4, 6, 12, 254),
        outline=(86, 104, 138, 185),
        width=sc(4),
    )
    # Warm golden bezel & deep glowing clearcoat amber interior
    td.rounded_rectangle(
        (x0, y0, x1, y1),
        radius=sc(12),
        fill=(64, 34, 6, 252),
        outline=(252, 210, 44, 255),
        width=sc(7),
    )
    td.rounded_rectangle(
        (x0 + sc(8), y0 + sc(8), x1 - sc(8), y1 - sc(8)),
        radius=sc(6),
        fill=(112, 64, 12, 242),
        outline=(255, 236, 138, 205),
        width=sc(2),
    )
    td.rounded_rectangle(
        (x0 + sc(10), y0 + sc(10), x1 - sc(10), (y0 + y1) // 2),
        radius=sc(4),
        fill=(255, 224, 128, 38),
    )
    draw_text_outlined(
        td,
        (s_hi * 0.5, s_hi * 0.5 + sc(1)),
        letter,
        font_hi,
        fill=(255, 242, 142, 255),
        outline=(10, 7, 4, 255),
        stroke=sc(5),
        anchor="mm",
    )

    rot_hi = tile.rotate(angle_deg, resample=Image.Resampling.BICUBIC, expand=True)
    rotated = rot_hi.resize(
        (max(1, rot_hi.width // ss), max(1, rot_hi.height // ss)),
        Image.Resampling.LANCZOS,
    )
    px = int(round(cx - rotated.width * 0.5))
    py = int(round(cy - rotated.height * 0.5))
    canvas.alpha_composite(rotated, (px, py))


def draw_medallion_crest_badge(
    canvas: Image.Image,
    cx: int,
    cy: int,
    badge_kind: str,
    outer_col: tuple[int, int, int],
    inner_col: tuple[int, int, int],
    scale: float = 1.0,
) -> None:
    """Composite a supersampled non-text graphic emblem badge capping the bottom of a portrait medallion."""
    ss = 2
    pad = max(24, int(round(54 * scale)))
    sz = pad * 2
    hi = Image.new("RGBA", (sz * ss, sz * ss), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hc = pad * ss
    u = scale * ss

    rx_b, ry_b = 40 * u, 28 * u
    shield = [
        (hc, hc - ry_b),
        (hc + rx_b, hc),
        (hc, hc + ry_b),
        (hc - rx_b, hc),
    ]
    hd.line(shield + [shield[0]], fill=(5, 7, 14, 255), width=max(2, int(round(10 * u))), joint="curve")
    hd.polygon(shield, fill=(14, 18, 34, 254))
    hd.line(shield + [shield[0]], fill=(*outer_col, 255), width=max(2, int(round(5 * u))), joint="curve")

    in_shield = [
        (hc, hc - ry_b + 8 * u),
        (hc + rx_b - 10 * u, hc),
        (hc, hc + ry_b - 8 * u),
        (hc - rx_b + 10 * u, hc),
    ]
    hd.line(in_shield + [in_shield[0]], fill=(5, 7, 14, 255), width=max(1, int(round(3 * u))), joint="curve")

    if badge_kind == "gold_star":
        star = []
        for k in range(8):
            ang = k * math.pi / 4.0
            r_s = (20 if k % 2 == 0 else 7.5) * u
            star.append((hc + math.cos(ang) * r_s, hc + math.sin(ang) * r_s))
        hd.polygon(star, fill=(255, 232, 92, 255))
        hd.line(star + [star[0]], fill=(6, 8, 16, 255), width=max(1, int(round(3 * u))), joint="curve")
        rp = 4.5 * u
        hd.ellipse((hc - rp, hc - rp, hc + rp, hc + rp), fill=(*inner_col, 255))
    elif badge_kind == "bat_crest":
        draw_bat_emblem(hd, hc, hc, rx=26 * u, ry=16 * u, outline_w=max(2, int(round(2.5 * u))))
    elif badge_kind == "joker_crown":
        crown = [
            (hc - 18 * u, hc + 10 * u),
            (hc - 22 * u, hc - 8 * u),
            (hc - 9 * u, hc + 1 * u),
            (hc, hc - 14 * u),
            (hc + 9 * u, hc + 1 * u),
            (hc + 22 * u, hc - 8 * u),
            (hc + 18 * u, hc + 10 * u),
        ]
        hd.polygon(crown, fill=(255, 218, 56, 255))
        hd.line(crown + [crown[0]], fill=(6, 8, 16, 255), width=max(1, int(round(3 * u))), joint="curve")
        for px_c, py_c in ((hc - 22 * u, hc - 10 * u), (hc, hc - 16 * u), (hc + 22 * u, hc - 10 * u)):
            rp = 3.5 * u
            hd.ellipse(
                (px_c - rp, py_c - rp, px_c + rp, py_c + rp),
                fill=(122, 252, 68, 255),
                outline=(6, 8, 16, 255),
                width=max(1, int(round(1.5 * u))),
            )
    else:
        for dx_d, col_d in ((-9 * u, (124, 252, 68, 255)), (9 * u, (192, 96, 255, 255))):
            d_pts = [
                (hc + dx_d, hc - 14 * u),
                (hc + dx_d + 11 * u, hc),
                (hc + dx_d, hc + 14 * u),
                (hc + dx_d - 11 * u, hc),
            ]
            hd.polygon(d_pts, fill=col_d)
            hd.line(d_pts + [d_pts[0]], fill=(6, 8, 16, 255), width=max(1, int(round(3 * u))), joint="curve")

    smooth = hi.resize((sz, sz), Image.Resampling.LANCZOS)
    canvas.alpha_composite(smooth, (cx - pad, cy - pad))


def composite_medallion(
    canvas: Image.Image,
    art_path: Path,
    cx: int,
    cy: int,
    radius: int,
    ring_outer_col: tuple[int, int, int],
    ring_inner_col: tuple[int, int, int],
    badge_kind: str = "gold_star",
    crop_box_frac: tuple[float, float, float, float] = (0.04, 0.02, 0.96, 0.94),
    scale: float = 1.0,
) -> None:
    """Composite a circular comic portrait medallion with ink-outline harmonization & graphic crest badge."""
    if not art_path.exists():
        return
    src = Image.open(art_path).convert("RGB")
    sw, sh = src.size
    x0, y0, x1, y1 = crop_box_frac
    src = src.crop((int(sw * x0), int(sh * y0), int(sw * x1), int(sh * y1)))
    src = ImageEnhance.Contrast(src).enhance(1.10)
    src = ImageEnhance.Color(src).enhance(1.14)
    src = ImageEnhance.Sharpness(src).enhance(1.22)

    diam = radius * 2
    # Harmonize ink at 1x native contour scale before upsampling if diam exceeds crop size
    harm_d = min(diam, max(256, int(round(diam / max(1.0, scale)))))
    art_harm = harmonize_comic_ink(
        src.resize((harm_d, harm_d), Image.Resampling.LANCZOS),
        ink_strength=0.68,
        gotham_shadow=True,
    )
    art_rgb = art_harm.resize((diam, diam), Image.Resampling.LANCZOS) if harm_d != diam else art_harm

    arr = np.asarray(art_rgb, dtype=np.float32)
    yy, xx = np.mgrid[0:diam, 0:diam].astype(np.float32)
    rn = np.hypot(xx - radius, yy - radius) / max(1.0, float(radius))
    rim_vig = 1.0 - 0.32 * (np.clip((rn - 0.72) / 0.28, 0.0, 1.0) ** 1.5)
    arr = arr * rim_vig[:, :, None]
    art_fit = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")

    ss = 3
    mask_hi = Image.new("L", (diam * ss, diam * ss), 0)
    md = ImageDraw.Draw(mask_hi)
    md.ellipse((ss * 2, ss * 2, diam * ss - ss * 2, diam * ss - ss * 2), fill=255)
    mask = mask_hi.resize((diam, diam), Image.Resampling.LANCZOS)

    sh_pad = int(round(28 * scale))
    shadow = Image.new("RGBA", (diam + sh_pad * 2, diam + sh_pad * 2), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    in_sh = int(round(12 * scale))
    sd.ellipse((in_sh, in_sh, diam + sh_pad * 2 - in_sh, diam + sh_pad * 2 - in_sh), fill=(3, 5, 12, 236))
    shadow = shadow.filter(ImageFilter.GaussianBlur(13.0 * scale))
    canvas.alpha_composite(shadow, (cx - radius - sh_pad, cy - radius - sh_pad))

    med = Image.new("RGBA", (diam, diam), (0, 0, 0, 0))
    med.paste(art_fit, (0, 0), mask)
    canvas.alpha_composite(med, (cx - radius, cy - radius))

    ring_pad = int(round(30 * scale))
    ring_sz = (radius + ring_pad) * 2
    ring_hi = Image.new("RGBA", (ring_sz * 2, ring_sz * 2), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ring_hi)
    rc = ring_sz
    r2 = radius * 2
    u = scale
    rd.ellipse(
        (rc - r2 - 28 * u, rc - r2 - 28 * u, rc + r2 + 28 * u, rc + r2 + 28 * u),
        outline=(5, 7, 14, 255),
        width=max(2, int(round(30 * u))),
    )
    rd.ellipse(
        (rc - r2 - 14 * u, rc - r2 - 14 * u, rc + r2 + 14 * u, rc + r2 + 14 * u),
        outline=(*ring_outer_col, 255),
        width=max(2, int(round(18 * u))),
    )
    rd.ellipse(
        (rc - r2 + 3 * u, rc - r2 + 3 * u, rc + r2 - 3 * u, rc + r2 - 3 * u),
        outline=(*ring_inner_col, 255),
        width=max(2, int(round(7 * u))),
    )
    ring = ring_hi.resize((ring_sz, ring_sz), Image.Resampling.LANCZOS)
    canvas.alpha_composite(ring, (cx - ring_sz // 2, cy - ring_sz // 2))

    draw_medallion_crest_badge(
        canvas,
        cx=cx,
        cy=cy + radius + int(round(2 * scale)),
        badge_kind=badge_kind,
        outer_col=ring_outer_col,
        inner_col=ring_inner_col,
        scale=scale,
    )


def build_gotham_floor_base(w: int, h: int) -> Image.Image:
    """Build deep chiseled midnight-indigo Gotham gothic cobblestone floor at native 2048x4096 tile resolution."""
    tile_sz = w // 2  # 1024px tile at w=2048 preserves exact 2x4 cobblestone scale w/ 1:1 native detail
    if ART_STONE_TILE.exists():
        tile = Image.open(ART_STONE_TILE).convert("RGB").resize((tile_sz, tile_sz), Image.Resampling.LANCZOS)
        base = Image.new("RGB", (w, h))
        for ty in range(0, h, tile_sz):
            for tx in range(0, w, tile_sz):
                base.paste(tile, (tx, ty))
        arr = np.asarray(base, dtype=np.float32)
    else:
        arr = np.full((h, w, 3), [24.0, 32.0, 56.0], dtype=np.float32)

    lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
    dy_lum = np.zeros_like(lum)
    dx_lum = np.zeros_like(lum)
    dy_lum[1:-1, :] = (lum[2:, :] - lum[:-2, :]) * 0.5
    dx_lum[:, 1:-1] = (lum[:, 2:] - lum[:, :-2]) * 0.5
    emboss = np.clip((-dy_lum * 0.85 - dx_lum * 0.46) / 28.0, -0.36, 0.40)
    mortar_mask = np.clip((lum - 36.0) / 52.0, 0.38, 1.08)
    arr = arr * mortar_mask[:, :, None] * (1.0 + emboss[:, :, None] * 0.68)

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = xx / w
    ny = yy / h

    tint = np.zeros((h, w, 3), dtype=np.float32)
    tint[:, :, 0] = 0.50
    tint[:, :, 1] = 0.58
    tint[:, :, 2] = 0.80

    d_moon = ((nx - 0.48) / 0.34) ** 2 + ((ny - 0.20) / 0.16) ** 2
    moon_glow = np.exp(-d_moon * 1.45)
    tint[:, :, 0] += moon_glow * 0.16
    tint[:, :, 1] += moon_glow * 0.26
    tint[:, :, 2] += moon_glow * 0.40

    d_joker = ((nx - 0.15) / 0.14) ** 2 + ((ny - 0.27) / 0.20) ** 2
    joker_glow = np.exp(-d_joker * 1.5)
    tint[:, :, 0] += joker_glow * 0.24
    tint[:, :, 1] += joker_glow * 0.05
    tint[:, :, 2] += joker_glow * 0.32

    d_mus = ((nx - 0.79) / 0.15) ** 2 + ((ny - 0.26) / 0.13) ** 2
    mus_glow = np.exp(-d_mus * 1.6)
    tint[:, :, 0] += mus_glow * 0.18
    tint[:, :, 1] += mus_glow * 0.28
    tint[:, :, 2] += mus_glow * 0.36

    d_arch_moon = ((nx - 0.456) / 0.27) ** 2 + ((ny - 0.68) / 0.20) ** 2
    arch_moon = np.exp(-d_arch_moon * 1.35)
    tint[:, :, 0] += arch_moon * 0.16
    tint[:, :, 1] += arch_moon * 0.24
    tint[:, :, 2] += arch_moon * 0.38

    d_batsig = ((nx - 0.456) / 0.18) ** 2 + ((ny - 0.54) / 0.12) ** 2
    batsig_glow = np.exp(-d_batsig * 1.8)
    tint[:, :, 0] += batsig_glow * 0.26
    tint[:, :, 1] += batsig_glow * 0.22
    tint[:, :, 2] += batsig_glow * 0.08

    clearcoat = np.exp(-(((nx * 0.75 + ny * 0.55 - 0.68) / 0.22) ** 2)) * 0.07
    tint += clearcoat[:, :, None]

    edge_x = np.minimum(nx, 1.0 - nx) / 0.10
    edge_y = np.minimum(ny, 1.0 - ny) / 0.06
    vig = np.clip(np.minimum(edge_x, edge_y), 0.0, 1.0)
    vig = 0.50 + 0.50 * (vig * vig * (3.0 - 2.0 * vig))

    out = np.clip(arr * tint * vig[:, :, None], 0, 255).astype(np.uint8)
    return Image.fromarray(out, mode="RGB")


def make_gothic_arch_poly(
    w: int,
    h: int,
    inset: float = 0.0,
    scale: float = 1.0,
) -> list[tuple[float, float]]:
    """Build a crisp closed Gothic archway polygon with smooth dome & lower angled flipper chamfers."""
    x_l = 28.0 * scale + inset
    x_r = w - 28.0 * scale - inset
    top_y = 22.0 * scale + inset
    bot_y = h - 18.0 * scale - inset
    spring_y = h * 0.355

    cx = w * 0.5
    rx = max(10.0 * scale, (x_r - x_l) * 0.5)
    ry = max(10.0 * scale, spring_y - top_y)
    chamfer_w = max(24.0 * scale, 142.0 * scale - inset * 0.6)
    chamfer_h = max(36.0 * scale, 224.0 * scale - inset * 0.6)

    pts: list[tuple[float, float]] = []
    steps = 96
    for i in range(steps + 1):
        theta = math.pi + (i / steps) * math.pi
        pts.append((cx + math.cos(theta) * rx, spring_y + math.sin(theta) * ry))

    pts.append((x_r, bot_y - chamfer_h))
    pts.append((x_r - chamfer_w, bot_y))
    pts.append((x_l + chamfer_w, bot_y))
    pts.append((x_l, bot_y - chamfer_h))
    return pts


def build_playfield_texture() -> None:
    """Build crisp 2048x4096 comic-harmonized 1991 Batman playfield texture via 2x supersampling (4096x8192 -> LANCZOS)."""
    spec = json.loads(SPEC_PATH.read_text(encoding="utf-8"))
    final_w, final_h = 2048, 4096
    scale = 2
    w, h = final_w * scale, final_h * scale
    s = float(scale)

    def ipx(v: float) -> int:
        return max(1, int(round(v * s)))

    def fpx(v: float) -> float:
        return v * s

    hw = spec["halfWidth"]
    hl = spec["halfLength"]
    fw = spec["width"]
    fl = spec["length"]

    def to_px(px: float, py: float) -> tuple[float, float]:
        return ((px + hw) / fw * w, (py + hl) / fl * h)

    # 1. Deep Chiseled Gotham Cobblestone & Moonlight Floor Base (native 1:1 stone relief upsampled cleanly to 2x)
    floor_base = build_gotham_floor_base(final_w, final_h).resize((w, h), Image.Resampling.LANCZOS)
    canvas = floor_base.convert("RGBA")

    # 2. Architectural Art-Deco Floor Pathways & Recessed Tunnel Beds (rendered at 4096x8192!)
    deco = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    dd = ImageDraw.Draw(deco)

    arch = spec["topArch"]
    arch_steps = max(144, arch["segments"] * 2)
    arch_pts = []
    for i in range(arch_steps + 1):
        theta = math.pi + (i / arch_steps) * math.pi
        ax = arch["centerX"] + math.cos(theta) * (arch["rx"] - 0.008)
        ay = arch["centerY"] + math.sin(theta) * (arch["ry"] - 0.008)
        arch_pts.append(to_px(ax, ay))
    dd.line(arch_pts, fill=(6, 8, 16, 220), width=ipx(14), joint="curve")
    dd.line(arch_pts, fill=(214, 176, 68, 185), width=ipx(8), joint="curve")

    # Recessed asphalt Batcave tunnel roadbed & Joker ramp floor bed
    tunnel_bed = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    tbd = ImageDraw.Draw(tunnel_bed)
    bx0, by0 = to_px(-0.096, -0.268)
    bx1, by1 = to_px(-0.032, -0.056)
    tbd.rounded_rectangle((bx0 - fpx(8), by0 - fpx(8), bx1 + fpx(8), by1 + fpx(8)), radius=ipx(36), fill=(4, 6, 14, 224))
    jx0, jy0 = to_px(-0.232, -0.436)
    jx1, jy1 = to_px(-0.160, -0.086)
    tbd.rounded_rectangle((jx0 - fpx(8), jy0 - fpx(8), jx1 + fpx(8), jy1 + fpx(8)), radius=ipx(32), fill=(12, 6, 24, 214))
    tunnel_bed = tunnel_bed.filter(ImageFilter.GaussianBlur(fpx(12)))
    canvas = Image.alpha_composite(canvas, tunnel_bed)

    # Glowing yellow Batcave highway centerline dashes leading into Batmobile hood
    bc_cx, _ = to_px(-0.064, 0.0)
    dd.line((bx0 + fpx(12), by0 + fpx(20), bx0 + fpx(12), by1 - fpx(12)), fill=(112, 134, 178, 120), width=ipx(4))
    dd.line((bx1 - fpx(12), by0 + fpx(20), bx1 - fpx(12), by1 - fpx(12)), fill=(112, 134, 178, 120), width=ipx(4))
    for dash_y in (-0.072, -0.108, -0.144, -0.180, -0.216):
        _, dy0 = to_px(-0.064, dash_y)
        _, dy1 = to_px(-0.064, dash_y - 0.022)
        dd.line((bc_cx, dy0 + fpx(3), bc_cx, dy1 - fpx(3)), fill=(6, 8, 16, 235), width=ipx(16))
        dd.line((bc_cx, dy0, bc_cx, dy1), fill=(252, 208, 38, 225), width=ipx(10))

    # Crisp acid-green & purple entry chevrons ahead of Joker ramp entrance
    j_entry_x, j_entry_y1 = to_px(-0.196, -0.052)
    _, j_entry_y2 = to_px(-0.196, -0.026)
    draw_chevron_arrow(dd, j_entry_x, j_entry_y1, fpx(88), fpx(46), 0.0, fill=(122, 248, 64, 246), outline=(8, 12, 8, 255), width=ipx(5))
    draw_chevron_arrow(dd, j_entry_x, j_entry_y2, fpx(70), fpx(38), 0.0, fill=(178, 92, 252, 242), outline=(10, 6, 18, 255), width=ipx(5))

    # Art-deco Bat-Signal brass stone inlay on mid-right plaza
    bs_x, bs_y = to_px(0.146, 0.148)
    dd.ellipse((bs_x - fpx(94), bs_y - fpx(94), bs_x + fpx(94), bs_y + fpx(94)), fill=(5, 8, 18, 238), outline=(232, 190, 56, 205), width=ipx(6))
    dd.ellipse((bs_x - fpx(76), bs_y - fpx(76), bs_x + fpx(76), bs_y + fpx(76)), outline=(118, 162, 228, 155), width=ipx(4))

    # Recessed gothic vault stone floor under Flugelheim Museum + dark-bezel lock socket
    mus_poly = [to_px(p["x"], p["y"]) for p in spec["flugelheimMuseum"]["outerWalls"][0]]
    dd.polygon(mus_poly, fill=(12, 18, 32, 236))
    dd.line(mus_poly + [mus_poly[0]], fill=(122, 174, 212, 185), width=ipx(5), joint="curve")
    lock_x, lock_y = to_px(spec["flugelheimMuseum"]["lockSensor"]["x"], spec["flugelheimMuseum"]["lockSensor"]["y"])
    dd.ellipse((lock_x - fpx(82), lock_y - fpx(82), lock_x + fpx(82), lock_y + fpx(82)), fill=(4, 9, 18, 250), outline=(92, 128, 162, 190), width=ipx(6))
    dd.ellipse((lock_x - fpx(68), lock_y - fpx(68), lock_x + fpx(68), lock_y + fpx(68)), fill=(8, 28, 44, 242), outline=(78, 218, 250, 230), width=ipx(6))

    # Turbo Pop Bumper recessed stone collars & compass ticks (2x supersampled -> silky circular rings!)
    for b in spec["turboBumpers"]:
        tx, ty = to_px(b["x"], b["y"])
        r_px = b["radius"] / fw * w
        dd.ellipse((tx - r_px * 1.50, ty - r_px * 1.50, tx + r_px * 1.50, ty + r_px * 1.50), fill=(5, 7, 15, 225), outline=(242, 140, 28, 195), width=ipx(6))
        dd.ellipse((tx - r_px * 1.24, ty - r_px * 1.24, tx + r_px * 1.24, ty + r_px * 1.24), outline=(252, 208, 54, 225), width=ipx(4))
        for k in range(8):
            ang = k * (math.pi / 4.0)
            dd.line(
                (
                    tx + math.cos(ang) * r_px * 1.26,
                    ty + math.sin(ang) * r_px * 1.26,
                    tx + math.cos(ang) * r_px * 1.47,
                    ty + math.sin(ang) * r_px * 1.47,
                ),
                fill=(252, 188, 44, 195),
                width=ipx(4),
            )

    # Top & Lower Rollover Lane recessed dark-bezel sockets (ZERO "30K" micro-text; bold directional chevrons!)
    for lane in spec["rolloverLanes"]:
        lx, ly = to_px(lane["x"], lane["y"])
        if lane["group"] == "top":
            dd.rounded_rectangle((lx - fpx(52), ly - fpx(108), lx + fpx(52), ly + fpx(100)), radius=ipx(24), fill=(4, 6, 14, 238), outline=(94, 114, 148, 165), width=ipx(4))
            dd.rounded_rectangle((lx - fpx(44), ly - fpx(100), lx + fpx(44), ly + fpx(92)), radius=ipx(20), fill=(12, 16, 30, 224), outline=(248, 200, 48, 195), width=ipx(4))
            draw_chevron_arrow(dd, lx, ly + fpx(56), fpx(46), fpx(28), math.pi, fill=(252, 208, 44, 240), outline=(6, 8, 16, 250), width=ipx(4))
        else:
            is_out = lane["group"] == "outlane"
            rim_col = (248, 76, 56, 228) if is_out else (252, 208, 48, 228)
            chev_fill = (252, 72, 54, 248) if is_out else (255, 218, 48, 248)
            dd.rounded_rectangle((lx - fpx(40), ly - fpx(96), lx + fpx(40), ly + fpx(96)), radius=ipx(20), fill=(4, 6, 14, 238), outline=(88, 106, 140, 160), width=ipx(4))
            dd.rounded_rectangle((lx - fpx(34), ly - fpx(90), lx + fpx(34), ly + fpx(90)), radius=ipx(16), fill=(10, 14, 26, 224), outline=rim_col, width=ipx(4))
            draw_chevron_arrow(dd, lx, ly - fpx(48), fpx(44), fpx(28), math.pi, fill=chev_fill, outline=(6, 8, 16, 252), width=ipx(4))
            draw_chevron_arrow(dd, lx, ly + fpx(48), fpx(44), fpx(28), math.pi, fill=chev_fill, outline=(6, 8, 16, 252), width=ipx(4))

    guides = spec["inlaneGuides"]
    for key in ("leftDivider", "rightDivider", "leftApron", "rightApron"):
        pts = [to_px(p["x"], p["y"]) for p in guides[key]]
        dd.line(pts, fill=(5, 7, 15, 225), width=ipx(14), joint="curve")
        dd.line(pts, fill=(228, 188, 66, 185), width=ipx(8), joint="curve")

    for sl in spec["slingshots"]:
        pts = [to_px(v["x"], v["y"]) for v in sl["vertices"]]
        dd.polygon(pts, fill=(4, 6, 13, 232))
        dd.line(pts + [pts[0]], fill=(232, 186, 46, 185), width=ipx(5), joint="curve")

    canvas = Image.alpha_composite(canvas, deco)
    paste_bat_emblem_aa(canvas, cx=bs_x, cy=bs_y, rx=fpx(60), ry=fpx(38), outline_w=ipx(4))

    # 3. Hero Center Artwork: Batman & Vicki Vale w/ Comic Ink Harmonization & Chiseled Gothic Stone Arch Border
    if ART_BATMAN_VICKI.exists():
        bv = Image.open(ART_BATMAN_VICKI).convert("RGB")
        bv = ImageEnhance.Contrast(bv).enhance(1.10)
        bv = ImageEnhance.Color(bv).enhance(1.14)
        bv = ImageEnhance.Sharpness(bv).enhance(1.22)

        cx_bv, top_bv = to_px(spec["playfieldCenterX"], 0.121)
        _, bot_bv = to_px(spec["playfieldCenterX"], 0.448)
        target_h = int(round(bot_bv - top_bv))
        target_w = int(round(target_h * (bv.width / bv.height) * 1.07))
        bv_crop = bv.crop((0, 0, bv.width, int(bv.height * 0.94)))

        # Harmonize comic ink contours at native 1x scale so ink strokes keep exact graphic-novel crispness
        w_1x, h_1x = max(1, target_w // scale), max(1, target_h // scale)
        bv_1x = harmonize_comic_ink(
            bv_crop.resize((w_1x, h_1x), Image.Resampling.LANCZOS),
            ink_strength=0.68,
            gotham_shadow=True,
        )
        bv_fit = bv_1x.resize((target_w, target_h), Image.Resampling.LANCZOS)

        bv_arr = np.asarray(bv_fit, dtype=np.float32)
        byy, bxx = np.mgrid[0:target_h, 0:target_w].astype(np.float32)
        bnx = (bxx / target_w) * 2.0 - 1.0
        bny = byy / target_h
        moon_spot = np.exp(-(((bnx + 0.06) / 0.48) ** 2 + ((bny - 0.20) / 0.22) ** 2))
        hero_rim = np.exp(-(((bnx) / 0.65) ** 2 + ((bny - 0.52) / 0.36) ** 2))
        bv_arr[:, :, 0] += moon_spot * 20.0 + hero_rim * 8.0
        bv_arr[:, :, 1] += moon_spot * 22.0 + hero_rim * 11.0
        bv_arr[:, :, 2] += moon_spot * 26.0 + hero_rim * 18.0
        bv_rgba = Image.fromarray(np.clip(bv_arr, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")

        px_bv = int(round(cx_bv - target_w * 0.5))
        py_bv = int(round(top_bv))

        outer_arch_pts = make_gothic_arch_poly(target_w, target_h, inset=0.0, scale=s)
        sh_pad = ipx(32)
        arch_shadow = Image.new("RGBA", (target_w + sh_pad * 2, target_h + sh_pad * 2), (0, 0, 0, 0))
        asd = ImageDraw.Draw(arch_shadow)
        asd.polygon([(x + sh_pad, y + sh_pad) for x, y in outer_arch_pts], fill=(2, 4, 10, 242))
        arch_shadow = arch_shadow.filter(ImageFilter.GaussianBlur(fpx(14)))
        canvas.alpha_composite(arch_shadow, (px_bv - sh_pad, py_bv - sh_pad))

        ss_a = 2
        mask_hi = Image.new("L", (target_w * ss_a, target_h * ss_a), 0)
        mhd = ImageDraw.Draw(mask_hi)
        inner_arch_pts = make_gothic_arch_poly(target_w, target_h, inset=fpx(10.0), scale=s)
        mhd.polygon([(x * ss_a, y * ss_a) for x, y in inner_arch_pts], fill=255)
        mask = mask_hi.resize((target_w, target_h), Image.Resampling.LANCZOS)

        bv_masked = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
        bv_masked.paste(bv_rgba, (0, 0), mask)
        canvas.alpha_composite(bv_masked, (px_bv, py_bv))

        frame_pad = ipx(24)
        fw_a, fh_a = target_w + frame_pad * 2, target_h + frame_pad * 2
        frame_hi = Image.new("RGBA", (fw_a * ss_a, fh_a * ss_a), (0, 0, 0, 0))
        fhd = ImageDraw.Draw(frame_hi)

        stone_mid = [((x + frame_pad) * ss_a, (y + frame_pad) * ss_a) for x, y in make_gothic_arch_poly(target_w, target_h, inset=fpx(8.0), scale=s)]
        stone_out = [((x + frame_pad) * ss_a, (y + frame_pad) * ss_a) for x, y in make_gothic_arch_poly(target_w, target_h, inset=fpx(-4.0), scale=s)]
        gold_pin = [((x + frame_pad) * ss_a, (y + frame_pad) * ss_a) for x, y in make_gothic_arch_poly(target_w, target_h, inset=fpx(18.5), scale=s)]

        fhd.line(stone_mid + [stone_mid[0]], fill=(5, 7, 14, 255), width=ipx(34) * ss_a, joint="curve")
        fhd.line(stone_mid + [stone_mid[0]], fill=(24, 35, 56, 255), width=ipx(23) * ss_a, joint="curve")
        fhd.line(stone_out[:97], fill=(92, 126, 178, 195), width=ipx(4) * ss_a, joint="curve")

        cx_f = (target_w * 0.5 + frame_pad) * ss_a
        spring_f = (target_h * 0.355 + frame_pad) * ss_a
        rx_in, ry_in = (target_w * 0.5 - fpx(48.0)) * ss_a, (target_h * 0.355 - fpx(42.0)) * ss_a
        rx_out, ry_out = (target_w * 0.5 - fpx(24.0)) * ss_a, (target_h * 0.355 - fpx(18.0)) * ss_a
        for v_idx in range(1, 12):
            theta = math.pi + (v_idx / 12.0) * math.pi
            ct, st = math.cos(theta), math.sin(theta)
            fhd.line(
                [(cx_f + ct * rx_in, spring_f + st * ry_in), (cx_f + ct * rx_out, spring_f + st * ry_out)],
                fill=(6, 9, 18, 235),
                width=ipx(3) * ss_a,
            )

        fhd.line(gold_pin + [gold_pin[0]], fill=(6, 8, 16, 255), width=ipx(10) * ss_a, joint="curve")
        fhd.line(gold_pin + [gold_pin[0]], fill=(250, 208, 42, 255), width=ipx(5) * ss_a, joint="curve")

        ky_c = (fpx(28.0) + frame_pad) * ss_a
        key_pts = [
            (cx_f, ky_c - ipx(22) * ss_a),
            (cx_f + ipx(18) * ss_a, ky_c),
            (cx_f, ky_c + ipx(22) * ss_a),
            (cx_f - ipx(18) * ss_a, ky_c),
        ]
        fhd.polygon(key_pts, fill=(252, 212, 46, 255))
        fhd.line(key_pts + [key_pts[0]], fill=(6, 8, 16, 255), width=ipx(4) * ss_a, joint="curve")

        frame_smooth = frame_hi.resize((fw_a, fh_a), Image.Resampling.LANCZOS)
        canvas.alpha_composite(frame_smooth, (px_bv - frame_pad, py_bv - frame_pad))

    # 4. Stylized Illustrated Villain Portrait Medallions (2x scaled on 4096x8192!)
    yj_x, yj_y = to_px(-0.153, 0.080)
    composite_medallion(
        canvas,
        ART_YOUNG_JACK,
        int(round(yj_x)),
        int(round(yj_y)),
        radius=ipx(140),
        ring_outer_col=(246, 198, 38),
        ring_inner_col=(88, 174, 232),
        badge_kind="gold_star",
        scale=s,
    )

    oj_x, oj_y = to_px(0.098, -0.008)
    composite_medallion(
        canvas,
        ART_OLD_JACK,
        int(round(oj_x)),
        int(round(oj_y)),
        radius=ipx(148),
        ring_outer_col=(186, 96, 242),
        ring_inner_col=(250, 206, 50),
        badge_kind="joker_crown",
        scale=s,
    )

    jk_px, jk_py = to_px(-0.194, 0.184)
    composite_medallion(
        canvas,
        ART_JOKER_LEFT,
        int(round(jk_px)),
        int(round(jk_py)),
        radius=ipx(108),
        ring_outer_col=(108, 232, 58),
        ring_inner_col=(172, 76, 246),
        badge_kind="joker_diamond",
        crop_box_frac=(0.24, 0.04, 0.84, 0.68),
        scale=s,
    )

    # 5. Crisp 2x-Supersampled Dark-Bezel Vector Graphics & Oversized Inserts from `batman_layout.json`
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    # 5a. Far-Right Shooter Corridor (6 Bold Oversized Progressive Chevrons + Golden Bullseye Reticle)
    sx0, sy0 = to_px(spec["shooterDividerX"] + 0.004, -0.355)
    sx1, sy1 = to_px(hw - 0.003, hl - 0.008)
    draw.rectangle((sx0, sy0, sx1, sy1), fill=(7, 10, 18, 248))
    draw.rectangle((sx0, sy0, sx1, sy1), outline=(252, 206, 30, 252), width=ipx(8))
    draw.rectangle((sx0 + fpx(14), sy0 + fpx(14), sx1 - fpx(14), sy1 - fpx(14)), outline=(124, 148, 188, 150), width=ipx(3))

    scx = (sx0 + sx1) * 0.5
    chevron_ys = [0.24, 0.13, 0.02, -0.09, -0.20, -0.30]
    for idx_c, cy_m in enumerate(chevron_ys):
        _, cy_px = to_px(spec["shooterLaneCenterX"], cy_m)
        is_bright = idx_c % 2 == 1
        c_fill = (255, 236, 108, 252) if is_bright else (252, 206, 32, 248)
        draw_chevron_arrow(
            draw,
            scx,
            cy_px,
            w=fpx(98),
            h=fpx(58),
            angle_rad=0.0,
            fill=c_fill,
            outline=(5, 7, 14, 255),
            width=ipx(7),
        )

    for gy_m in (0.34, 0.375, 0.41, 0.445, 0.48):
        _, gy = to_px(spec["shooterLaneCenterX"], gy_m)
        draw.line((sx0 + fpx(22), gy, sx0 + fpx(48), gy), fill=(252, 206, 30, 225), width=ipx(6))
        draw.line((sx1 - fpx(48), gy, sx1 - fpx(22), gy), fill=(252, 206, 30, 225), width=ipx(6))

    ret_x, ret_y = to_px(0.242, -0.405)
    draw.ellipse((ret_x - fpx(66), ret_y - fpx(66), ret_x + fpx(66), ret_y + fpx(66)), fill=(4, 6, 14, 248), outline=(92, 114, 152, 180), width=ipx(4))
    draw.ellipse((ret_x - fpx(56), ret_y - fpx(56), ret_x + fpx(56), ret_y + fpx(56)), fill=(12, 16, 28, 242), outline=(255, 212, 34, 252), width=ipx(6))
    draw.ellipse((ret_x - fpx(30), ret_y - fpx(30), ret_x + fpx(30), ret_y + fpx(30)), outline=(255, 218, 48, 240), width=ipx(5))
    draw.line((ret_x - fpx(70), ret_y, ret_x + fpx(70), ret_y), fill=(255, 214, 38, 242), width=ipx(5))
    draw.line((ret_x, ret_y - fpx(70), ret_x, ret_y + fpx(70)), fill=(255, 214, 38, 242), width=ipx(5))
    draw.ellipse((ret_x - fpx(9), ret_y - fpx(9), ret_x + fpx(9), ret_y + fpx(9)), fill=(255, 240, 128, 255), outline=(6, 8, 16, 255), width=ipx(3))

    # 5b. Crisp 4x-Effective-Supersampled `B-A-T-M-A-N` Rotated Insert Squares
    for item in spec["flugelheimMuseum"]["batmanInserts"]:
        ix, iy = to_px(item["x"], item["y"])
        draw_rotated_insert_square(
            overlay,
            ix,
            iy,
            size=ipx(76),
            angle_deg=-21.8,
            letter=item["letter"],
            font_size=ipx(62),
            scale=s,
        )
    draw = ImageDraw.Draw(overlay)

    mx_ch, my_ch = to_px(0.146, -0.246)
    draw_chevron_arrow(draw, mx_ch, my_ch, fpx(68), fpx(36), 0.38, fill=(252, 208, 38, 248), outline=(6, 8, 16, 255), width=ipx(5))

    # 5c. Crisp Dark-Bezel Batcave Ramp Value Grid (`inserts.rampValues`)
    bc_arr_x, bc_arr_y = to_px(-0.064, -0.028)
    draw_chevron_arrow(draw, bc_arr_x, bc_arr_y, fpx(102), fpx(54), 0.0, fill=(252, 206, 36, 252), outline=(6, 8, 16, 255), width=ipx(6))

    font_rv_cond = load_font(ipx(80), condensed=True)
    font_rv_cash = load_font(ipx(76), condensed=True)
    font_rv_plus = load_font(ipx(86), narrow=True)

    for rv in spec["inserts"]["rampValues"]:
        rx, ry = to_px(rv["x"], rv["y"])
        rv_id = rv["id"]
        bw, bh = fpx(88), fpx(50)

        if rv_id == "FAST_MONEY":
            fill_outer, fill_inner, rim_outer, rim_inner = (12, 42, 24, 250), (18, 62, 34, 240), (112, 246, 138, 255), (255, 232, 118, 195)
        elif rv_id == "INSTANT_2_BALL":
            fill_outer, fill_inner, rim_outer, rim_inner = (10, 36, 56, 250), (16, 54, 82, 240), (92, 228, 255, 255), (255, 234, 122, 195)
        else:
            fill_outer, fill_inner, rim_outer, rim_inner = (52, 24, 8, 250), (76, 36, 10, 240), (255, 182, 42, 255), (255, 232, 138, 180)

        draw.rounded_rectangle(
            (rx - bw - fpx(3), ry - bh - fpx(5), rx + bw + fpx(3), ry + bh + fpx(5)),
            radius=ipx(18),
            fill=(4, 6, 12, 254),
            outline=(86, 104, 138, 170),
            width=ipx(3),
        )
        draw.rounded_rectangle(
            (rx - bw, ry - bh, rx + bw, ry + bh),
            radius=ipx(14),
            fill=fill_outer,
            outline=rim_outer,
            width=ipx(6),
        )
        draw.rounded_rectangle(
            (rx - bw + fpx(7), ry - bh + fpx(7), rx + bw - fpx(7), ry + bh - fpx(7)),
            radius=ipx(10),
            fill=fill_inner,
            outline=rim_inner,
            width=ipx(2),
        )
        draw.rounded_rectangle(
            (rx - bw + fpx(10), ry - bh + fpx(9), rx + bw - fpx(10), ry),
            radius=ipx(6),
            fill=(255, 232, 148, 34),
        )

        if rv_id == "SUPER_TURBOS":
            paste_lightning_bolt_aa(overlay, rx, ry, w=fpx(64.0), h=fpx(68.0), scale=s)
            draw = ImageDraw.Draw(overlay)
        elif rv_id == "1_MILLION":
            draw_text_outlined(
                draw, (rx, ry + fpx(1)), "1M", font_rv_cond,
                fill=(255, 236, 104, 255), outline=(8, 6, 12, 255), stroke=ipx(6),
            )
        elif rv_id == "FAST_MONEY":
            draw_text_outlined(
                draw, (rx, ry + fpx(1)), "$$", font_rv_cash,
                fill=(158, 255, 136, 255), outline=(6, 10, 8, 255), stroke=ipx(6),
            )
        elif rv_id == "MILLION_PLUS":
            draw_text_outlined(
                draw, (rx, ry + fpx(1)), "1M+", font_rv_plus,
                fill=(255, 232, 96, 255), outline=(8, 6, 12, 255), stroke=ipx(6),
            )
        elif rv_id == "MAX_MULTIPLIER":
            draw_text_outlined(
                draw, (rx, ry + fpx(1)), "6X", font_rv_cond,
                fill=(255, 236, 104, 255), outline=(8, 6, 12, 255), stroke=ipx(6),
            )
        elif rv_id == "INSTANT_2_BALL":
            draw_text_outlined(
                draw, (rx, ry + fpx(1)), "2B", font_rv_cond,
                fill=(172, 248, 255, 255), outline=(6, 8, 16, 255), stroke=ipx(6),
            )

    # 5d. Crisp Dark-Bezel `2X` / `4X` / `6X` Bonus Multiplier Badges
    font_mult = load_font(ipx(52), condensed=True)
    for m in spec["inserts"]["bonusMultipliers"]:
        mx, my = to_px(m["x"], m["y"])
        r = fpx(48)
        draw.ellipse((mx - r - fpx(9), my - r - fpx(9), mx + r + fpx(9), my + r + fpx(9)), fill=(4, 6, 12, 254), outline=(88, 112, 152, 180), width=ipx(4))
        draw.ellipse((mx - r, my - r, mx + r, my + r), fill=(20, 38, 78, 250), outline=(252, 210, 38, 255), width=ipx(7))
        draw.ellipse((mx - r + fpx(8), my - r + fpx(8), mx + r - fpx(8), my + r - fpx(8)), outline=(132, 198, 255, 190), width=ipx(2))
        draw_text_outlined(
            draw, (mx, my + fpx(1)), f"{m['mult']}X", font_mult,
            fill=(255, 236, 104, 255), outline=(6, 8, 18, 255), stroke=ipx(5),
        )

    # 5e. Between-Flippers `SHOOT AGAIN` Save Medallion
    sa = spec["inserts"]["shootAgain"]
    sax, say = to_px(sa["x"], sa["y"])
    r_sa = fpx(60)
    draw.ellipse((sax - r_sa - fpx(9), say - r_sa - fpx(9), sax + r_sa + fpx(9), say + r_sa + fpx(9)), fill=(4, 5, 11, 254), outline=(92, 106, 138, 175), width=ipx(4))
    draw.ellipse((sax - r_sa, say - r_sa, sax + r_sa, say + r_sa), fill=(108, 16, 14, 252), outline=(255, 92, 52, 255), width=ipx(8))
    draw.ellipse((sax - r_sa + fpx(8), say - r_sa + fpx(8), sax + r_sa - fpx(8), say + r_sa - fpx(8)), outline=(255, 212, 128, 205), width=ipx(3))
    paste_save_shield_emblem_aa(overlay, sax, say, radius=fpx(41.0), scale=s)
    draw = ImageDraw.Draw(overlay)

    # 5f. Left Mystery Scoop Socket + Oversized `?` Emblem Badge
    ms = spec["mysteryScoop"]
    msx, msy = to_px(ms["x"], ms["y"])
    r_ms = fpx(68)
    draw.ellipse((msx - r_ms - fpx(10), msy - r_ms - fpx(10), msx + r_ms + fpx(10), msy + r_ms + fpx(10)), fill=(4, 6, 12, 254), outline=(86, 112, 136, 175), width=ipx(4))
    draw.ellipse((msx - r_ms, msy - r_ms, msx + r_ms, msy + r_ms), fill=(6, 18, 20, 252), outline=(252, 208, 38, 252), width=ipx(8))
    draw.ellipse((msx - r_ms + fpx(10), msy - r_ms + fpx(10), msx + r_ms - fpx(10), msy + r_ms - fpx(10)), outline=(46, 242, 168, 230), width=ipx(4))

    qcx, qcy = msx + fpx(30.0), msy + fpx(148.0)
    qr = fpx(52.0)
    draw.ellipse((qcx - qr - fpx(7), qcy - qr - fpx(7), qcx + qr + fpx(7), qcy + qr + fpx(7)), fill=(4, 7, 12, 254))
    draw.ellipse((qcx - qr, qcy - qr, qcx + qr, qcy + qr), fill=(8, 30, 28, 252), outline=(56, 246, 168, 255), width=ipx(7))
    draw.ellipse((qcx - qr + fpx(9), qcy - qr + fpx(9), qcx + qr - fpx(9), qcy + qr - fpx(9)), outline=(252, 212, 48, 230), width=ipx(3))
    font_q = load_font(ipx(106), bold=True)
    draw_text_outlined(
        draw, (qcx, qcy + fpx(2)), "?", font_q,
        fill=(124, 255, 192, 255), outline=(4, 8, 12, 255), stroke=ipx(7),
    )

    # 5g. Clean Art-Deco Outer Playfield Border Frame
    draw.rectangle((0, 0, w - 1, h - 1), outline=(5, 7, 14, 254), width=ipx(28))
    draw.rectangle((ipx(16), ipx(16), w - 1 - ipx(16), h - 1 - ipx(16)), outline=(198, 160, 52, 145), width=ipx(4))

    # Downsample cleanly from 4096x8192 -> exact 2048x4096 via LANCZOS!
    comp_rgb = Image.alpha_composite(canvas, overlay).convert("RGB")
    final = comp_rgb.resize((final_w, final_h), Image.Resampling.LANCZOS)
    final = anchor_rec709_black_point(final)
    final = ImageEnhance.Contrast(final).enhance(1.04)
    final = ImageEnhance.Sharpness(final).enhance(1.08)
    final.save(OUT_DIR / "playfield.webp", "WEBP", **WEBP_KW)

    # Emit crisp 512x1024 ATTRACT_SHELL preview texture (< 60 KB on disk, 16x VRAM savings!)
    preview = final.resize((512, 1024), Image.Resampling.LANCZOS)
    preview = ImageEnhance.Sharpness(preview).enhance(1.06)
    preview_path = OUT_DIR / "playfield_preview.webp"
    preview_quality = 86
    while preview_quality >= 50:
        preview.save(preview_path, "WEBP", quality=preview_quality, method=6, sharp_yuv=True)
        if preview_path.stat().st_size < 58_000:
            break
        preview_quality -= 4

    BASE_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    final.save(BASE_CACHE_PATH, "WEBP", **WEBP_KW)


def build_joker_ramp_texture() -> None:
    """Build crisp 1024x2048 Joker Jump skee-ball ramp texture via 2x supersampling (2048x4096 -> LANCZOS)."""
    final_w, final_h = 1024, 2048
    scale = 2
    w, h = final_w * scale, final_h * scale
    s = float(scale)

    def ipx(v: float) -> int:
        return max(1, int(round(v * s)))

    def fpx(v: float) -> float:
        return v * s

    canvas = Image.new("RGBA", (w, h), (26, 11, 48, 255))

    if ART_JOKER_RAMP.exists():
        src = Image.open(ART_JOKER_RAMP).convert("RGB")
        sw, sh = src.size
        cropped = src.crop((int(sw * 0.085), int(sh * 0.080), int(sw * 0.915), sh))

        # Smooth feathered replacement of beige corner triangles (eliminating 1-bit boolean mask staircases!)
        arr = np.asarray(cropped, dtype=np.float32).copy()
        ch, cw, _ = arr.shape
        yy, xx = np.mgrid[0:ch, 0:cw]
        flank = ((xx < int(cw * 0.24)) | (xx > int(cw * 0.76))) & (yy > int(ch * 0.16)) & (yy < int(ch * 0.56))
        is_beige = (
            flank
            & (arr[:, :, 0] > 180)
            & (arr[:, :, 0] < 236)
            & (arr[:, :, 1] > 170)
            & (arr[:, :, 1] < 228)
            & (arr[:, :, 2] > 150)
            & (arr[:, :, 2] < 212)
            & ((arr[:, :, 0] - arr[:, :, 2]) > 6)
            & ((arr[:, :, 0] - arr[:, :, 2]) < 46)
        )
        beige_mask_im = Image.fromarray((is_beige.astype(np.uint8) * 255), mode="L").filter(
            ImageFilter.GaussianBlur(1.6)
        )
        bm_f = (np.asarray(beige_mask_im, dtype=np.float32) / 255.0)[:, :, None]
        purple_fill = np.array([44.0, 18.0, 76.0], dtype=np.float32)[None, None, :]
        arr = arr * (1.0 - bm_f) + purple_fill * bm_f
        cropped = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")

        cropped = ImageEnhance.Contrast(cropped).enhance(1.10)
        cropped = ImageEnhance.Color(cropped).enhance(1.16)
        cropped = ImageEnhance.Sharpness(cropped).enhance(1.20)

        art_h_1x = int(final_h * 0.878)
        art_1x = harmonize_comic_ink(
            cropped.resize((final_w, art_h_1x), Image.Resampling.LANCZOS),
            ink_strength=0.66,
            gotham_shadow=False,
        )
        art_h = art_h_1x * scale
        art_fit = art_1x.resize((w, art_h), Image.Resampling.LANCZOS)

        f_arr = np.asarray(art_fit, dtype=np.float32)
        fyy, fxx = np.mgrid[0:art_h, 0:w].astype(np.float32)
        fnx = (fxx / w) * 2.0 - 1.0
        curb_vig = 0.80 + 0.20 * np.clip((1.0 - np.abs(fnx)) / 0.18, 0.0, 1.0)
        sheen = np.exp(-(((fnx + 0.08) / 0.42) ** 2)) * 0.05
        f_arr = f_arr * (curb_vig[:, :, None] + sheen[:, :, None])
        art_rgba = Image.fromarray(np.clip(f_arr, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
        canvas.alpha_composite(art_rgba, (0, 0))

    # Recessed dark bevel halos + crisp machined socket rings around the 3 physical 3D skee-ball sockets
    sock_shadow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ssd = ImageDraw.Draw(sock_shadow)
    for scx_h, scy_h, sr_h in ((336, 350, 116), (688, 350, 116), (512, 812, 112)):
        cx_s, cy_s, r_s = fpx(scx_h), fpx(scy_h), fpx(sr_h)
        ssd.ellipse((cx_s - r_s, cy_s - r_s, cx_s + r_s, cy_s + r_s), outline=(6, 4, 14, 205), width=ipx(20))
    sock_shadow = sock_shadow.filter(ImageFilter.GaussianBlur(fpx(8)))
    canvas = Image.alpha_composite(canvas, sock_shadow)

    draw = ImageDraw.Draw(canvas, "RGBA")
    for scx_h, scy_h, sr_h in ((336, 350, 116), (688, 350, 116), (512, 812, 112)):
        cx_s, cy_s, r_s = fpx(scx_h), fpx(scy_h), fpx(sr_h)
        draw.ellipse(
            (cx_s - r_s + fpx(6), cy_s - r_s + fpx(6), cx_s + r_s - fpx(6), cy_s + r_s - fpx(6)),
            outline=(18, 8, 36, 228),
            width=ipx(6),
        )

    # Crisp 2x-supersampled bottom arcade ramp entrance banner: single oversized `2M` badge + acid-green chevrons
    draw.rectangle((0, ipx(1784), w, h), fill=(16, 7, 32, 255))
    draw.rounded_rectangle(
        (ipx(28), ipx(1810), w - ipx(28), h - ipx(28)),
        radius=ipx(20),
        fill=(28, 12, 54, 255),
        outline=(176, 84, 252, 225),
        width=ipx(6),
    )
    draw.line((0, ipx(1784), w, ipx(1784)), fill=(128, 252, 58, 255), width=ipx(12))
    draw.line((0, ipx(1796), w, ipx(1796)), fill=(8, 6, 14, 255), width=ipx(6))

    # Center beveled gold/obsidian `2M` badge
    draw.rounded_rectangle(
        (ipx(308), ipx(1828), ipx(716), ipx(2004)),
        radius=ipx(26),
        fill=(12, 6, 24, 252),
        outline=(252, 208, 42, 252),
        width=ipx(7),
    )
    draw.rounded_rectangle(
        (ipx(320), ipx(1840), ipx(704), ipx(1992)),
        radius=ipx(18),
        outline=(128, 252, 58, 200),
        width=ipx(3),
    )

    draw_chevron_arrow(draw, fpx(166), fpx(1918), fpx(142), fpx(88), 0.0, fill=(128, 252, 58, 252), outline=(8, 12, 8, 255), width=ipx(8))
    draw_chevron_arrow(draw, w - fpx(166), fpx(1918), fpx(142), fpx(88), 0.0, fill=(128, 252, 58, 252), outline=(8, 12, 8, 255), width=ipx(8))

    font_2m = load_font(ipx(152), bold=True)
    draw_text_outlined(
        draw,
        (w * 0.5, fpx(1918)),
        "2M",
        font_2m,
        fill=(255, 224, 48, 255),
        outline=(8, 6, 16, 255),
        stroke=ipx(10),
    )

    draw.rectangle((0, 0, w - 1, h - 1), outline=(88, 32, 154, 255), width=ipx(26))
    draw.rectangle((ipx(18), ipx(18), w - 1 - ipx(18), h - 1 - ipx(18)), outline=(128, 252, 58, 235), width=ipx(6))

    out = canvas.convert("RGB").resize((final_w, final_h), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.06)
    out.save(OUT_DIR / "joker_ramp.webp", "WEBP", **WEBP_KW)


def build_flugelheim_facade() -> None:
    """Build crisp 1024x1024 gothic limestone Flugelheim Museum facade via 2x supersampling (2048x2048 -> LANCZOS)."""
    final_w, final_h = 1024, 1024
    scale = 2
    w, h = final_w * scale, final_h * scale
    s = float(scale)

    def ipx(v: float) -> int:
        return max(1, int(round(v * s)))

    def fpx(v: float) -> float:
        return v * s

    if ART_FLUGELHEIM.exists():
        src = Image.open(ART_FLUGELHEIM).convert("RGB")
        sw, sh = src.size
        cropped = src.crop((int(sw * 0.03), int(sh * 0.08), int(sw * 0.97), int(sh * 0.98)))
        cropped = ImageEnhance.Contrast(cropped).enhance(1.12)
        cropped = ImageEnhance.Color(cropped).enhance(1.08)
        cropped = ImageEnhance.Sharpness(cropped).enhance(1.24)
        fit_1x = cropped.resize((final_w, final_h), Image.Resampling.LANCZOS)
        fit_1x = harmonize_comic_ink(fit_1x, ink_strength=0.64, gotham_shadow=False)

        f_arr = np.asarray(fit_1x, dtype=np.float32)
        lum = 0.2126 * f_arr[:, :, 0] + 0.7152 * f_arr[:, :, 1] + 0.0722 * f_arr[:, :, 2]
        dy_l = np.zeros_like(lum)
        dx_l = np.zeros_like(lum)
        dy_l[1:-1, :] = (lum[2:, :] - lum[:-2, :]) * 0.5
        dx_l[:, 1:-1] = (lum[:, 2:] - lum[:, :-2]) * 0.5
        relief = np.clip((-dy_l * 0.8 - dx_l * 0.5) / 34.0, -0.24, 0.26)

        yy, xx = np.mgrid[0:final_h, 0:final_w].astype(np.float32)
        nx = (xx / final_w) * 2.0 - 1.0
        ny = yy / final_h
        moon_top = np.exp(-((nx / 0.85) ** 2 + ((ny - 0.18) / 0.35) ** 2)) * 0.10
        side_shade = 0.82 + 0.18 * np.clip((1.0 - np.abs(nx)) / 0.22, 0.0, 1.0)

        f_arr[:, :, 0] = f_arr[:, :, 0] * side_shade * (1.0 + relief * 0.58 + moon_top * 0.6)
        f_arr[:, :, 1] = f_arr[:, :, 1] * side_shade * (1.0 + relief * 0.58 + moon_top * 0.9)
        f_arr[:, :, 2] = f_arr[:, :, 2] * side_shade * (1.0 + relief * 0.58 + moon_top * 1.3)
        base_1x = Image.fromarray(np.clip(f_arr, 0, 255).astype(np.uint8), mode="RGB")
        canvas = base_1x.resize((w, h), Image.Resampling.LANCZOS).convert("RGBA")
    else:
        canvas = Image.new("RGBA", (w, h), (168, 194, 210, 255))

    # Supersampled razor-smooth yellow-oval Bat-emblem inside recessed circular stone medallion
    paste_bat_emblem_aa(canvas, cx=fpx(512), cy=fpx(458), rx=fpx(146), ry=fpx(96), outline_w=ipx(8), ring_radius=fpx(170))

    draw = ImageDraw.Draw(canvas, "RGBA")

    # Oversized Chiseled Gold-on-Obsidian `"LOCK"` Plaque across the lower frieze (2x supersampled!)
    draw.rounded_rectangle(
        (ipx(56), ipx(718), w - ipx(56), ipx(964)),
        radius=ipx(26),
        fill=(6, 10, 18, 232),
    )
    draw.rounded_rectangle(
        (ipx(64), ipx(722), w - ipx(64), ipx(956)),
        radius=ipx(22),
        fill=(196, 218, 232, 254),
        outline=(10, 16, 28, 255),
        width=ipx(9),
    )
    draw.rounded_rectangle(
        (ipx(84), ipx(742), w - ipx(84), ipx(936)),
        radius=ipx(16),
        fill=(12, 18, 30, 254),
        outline=(252, 208, 38, 255),
        width=ipx(8),
    )
    draw.rounded_rectangle(
        (ipx(98), ipx(756), w - ipx(98), ipx(922)),
        radius=ipx(10),
        outline=(92, 134, 178, 175),
        width=ipx(3),
    )

    for sx_d in (fpx(148), w - fpx(148)):
        d_pts = [
            (sx_d, fpx(816)),
            (sx_d + fpx(22), fpx(839)),
            (sx_d, fpx(862)),
            (sx_d - fpx(22), fpx(839)),
        ]
        draw.polygon(d_pts, fill=(252, 210, 42, 255))
        draw.line(d_pts + [d_pts[0]], fill=(6, 8, 16, 255), width=ipx(4), joint="curve")

    font_lock = load_font(ipx(162), bold=True)
    draw_text_outlined(
        draw,
        (w * 0.5, fpx(840)),
        "LOCK",
        font_lock,
        fill=(255, 220, 46, 255),
        outline=(5, 7, 15, 255),
        stroke=ipx(10),
    )

    draw.rectangle((0, 0, w - 1, h - 1), outline=(14, 22, 34, 255), width=ipx(24))
    draw.rectangle((ipx(20), ipx(20), w - 1 - ipx(20), h - 1 - ipx(20)), outline=(212, 228, 240, 195), width=ipx(4))

    out = canvas.convert("RGB").resize((final_w, final_h), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.06)
    out.save(OUT_DIR / "flugelheim_facade.webp", "WEBP", **WEBP_KW)


def build_apron_texture() -> None:
    """Build crisp 1024x512 Batman (1991) lower apron centerpiece (2x supersampled, zero micro-text)."""
    W, H = 2048, 1024
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * 2.0 - 1.0
    ny = (yy / H) * 2.0 - 1.0
    t_y = yy / H

    brush = 0.60 * np.sin(xx * (2.0 * math.pi / 20.0)) + 0.40 * np.cos(yy * (2.0 * math.pi / 150.0))
    moon_glow = np.exp(-((nx / 0.56) ** 2 + (ny / 0.68) ** 2) * 1.55)
    bg = np.zeros((H, W, 3), dtype=np.float32)
    bg[:, :, 0] = 8.0 + 10.0 * (1.0 - t_y) + moon_glow * 22.0 + brush * 0.9
    bg[:, :, 1] = 11.0 + 15.0 * (1.0 - t_y) + moon_glow * 42.0 + brush * 1.2
    bg[:, :, 2] = 18.0 + 24.0 * (1.0 - t_y) + moon_glow * 78.0 + brush * 1.9

    canvas = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    draw = ImageDraw.Draw(canvas)

    draw.rounded_rectangle(
        (56, 62, W - 56, H - 62),
        radius=38,
        fill=(9, 13, 22, 246),
        outline=(56, 136, 232, 245),
        width=12,
    )
    draw.rounded_rectangle(
        (84, 90, W - 84, H - 90),
        radius=26,
        outline=(252, 208, 32, 228),
        width=6,
    )

    cx, cy = W * 0.5, H * 0.5
    for side in (-1, 1):
        w_top = [
            (cx + side * 380, 326),
            (cx + side * 900, 168),
            (cx + side * 900, 286),
            (cx + side * 380, 412),
        ]
        draw.polygon(w_top, fill=(36, 108, 212, 238))
        draw.line([w_top[0], w_top[1]], fill=(196, 232, 255, 225), width=6)
        draw.line(w_top + [w_top[0]], fill=(6, 8, 16, 255), width=7, joint="curve")

        w_mid = [
            (cx + side * 410, 474),
            (cx + side * 912, 434),
            (cx + side * 912, 520),
            (cx + side * 410, 536),
        ]
        draw.polygon(w_mid, fill=(252, 208, 30, 248))
        draw.line([w_mid[0], w_mid[1]], fill=(255, 244, 158, 235), width=5)
        draw.line(w_mid + [w_mid[0]], fill=(6, 8, 16, 255), width=7, joint="curve")

        w_bot = [
            (cx + side * 380, 602),
            (cx + side * 900, 742),
            (cx + side * 900, 852),
            (cx + side * 380, 688),
        ]
        draw.polygon(w_bot, fill=(26, 78, 168, 235))
        draw.line([w_bot[0], w_bot[1]], fill=(138, 196, 255, 205), width=5)
        draw.line(w_bot + [w_bot[0]], fill=(6, 8, 16, 255), width=7, joint="curve")

        ang_in = math.pi * 0.5 if side == -1 else -math.pi * 0.5
        draw_chevron_arrow(
            draw,
            cx + side * 748,
            cy,
            w=196,
            h=118,
            angle_rad=ang_in,
            fill=(252, 208, 30, 252),
            outline=(6, 8, 16, 255),
            width=10,
        )
        draw_chevron_arrow(
            draw,
            cx + side * 566,
            cy,
            w=156,
            h=96,
            angle_rad=ang_in,
            fill=(74, 162, 250, 248),
            outline=(6, 8, 16, 255),
            width=9,
        )

    draw.ellipse((cx - 446, cy - 294, cx + 446, cy + 294), fill=(4, 6, 12, 250))
    draw.ellipse(
        (cx - 430, cy - 280, cx + 430, cy + 280),
        fill=(12, 18, 32, 254),
        outline=(68, 152, 242, 245),
        width=12,
    )
    draw.ellipse(
        (cx - 404, cy - 256, cx + 404, cy + 256),
        outline=(252, 208, 32, 210),
        width=5,
    )
    paste_bat_emblem_aa(canvas, cx=cx, cy=cy, rx=374, ry=232, outline_w=14)

    draw = ImageDraw.Draw(canvas)
    for rx_r in (128, W - 128):
        for ry_r in (134, H - 134):
            draw.ellipse((rx_r - 12, ry_r - 12, rx_r + 12, ry_r + 12), fill=(6, 8, 16, 245), outline=(128, 156, 198, 190), width=3)
            draw.ellipse((rx_r - 5, ry_r - 5, rx_r + 2, ry_r + 2), fill=(216, 234, 255, 205))

    draw.rectangle((0, 0, W - 1, H - 1), outline=(6, 8, 14, 255), width=26)
    draw.rectangle((22, 22, W - 23, H - 23), outline=(252, 208, 30, 240), width=8)
    draw.rectangle((38, 38, W - 39, H - 39), outline=(56, 136, 232, 205), width=4)

    out = canvas.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out.save(OUT_DIR / "apron.webp", "WEBP", **WEBP_KW)


# ---------------------------------------------------------------------------
# Razor-Sharp 2x-Supersampled Graphic-Novel 1991 Data East Cabinet & Translite Art
# ---------------------------------------------------------------------------

def build_backglass_translite() -> None:
    """Build razor-sharp 1024x1024 backlit 1991 Data East graphic-novel translite (2048x2048 -> LANCZOS)."""
    W, H = 2048, 2048
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * 2.0 - 1.0
    ny = yy / H

    # 1. Dramatic Gotham Night Sky + Volumetric Searchlights + Bat-Signal Moon
    sky = np.zeros((H, W, 3), dtype=np.float32)
    sky_lift = np.clip(1.0 - ny * 0.85, 0.0, 1.0)
    horizon_glow = np.exp(-(((ny - 0.56) / 0.24) ** 2))
    sky[:, :, 0] = 6.0 + 10.0 * sky_lift + 22.0 * horizon_glow
    sky[:, :, 1] = 12.0 + 24.0 * sky_lift + 44.0 * horizon_glow
    sky[:, :, 2] = 30.0 + 58.0 * sky_lift + 96.0 * horizon_glow

    # Bat-Signal Moon corona in upper-left sky (cx=368, cy=318)
    mcx, mcy, mr = 368.0, 318.0, 178.0
    d_moon = np.hypot(xx - mcx, yy - mcy) / mr
    corona = np.exp(-((np.maximum(0.0, d_moon - 0.75) / 0.85) ** 2)) * 0.85
    sky[:, :, 0] += corona * 115.0
    sky[:, :, 1] += corona * 108.0
    sky[:, :, 2] += corona * 72.0

    # Theatrical Joker violet-emerald aura on upper-right sky
    d_jk_sky = np.hypot((xx - 1680.0) / 360.0, (yy - 420.0) / 380.0)
    jk_aura = np.exp(-(d_jk_sky ** 2) * 1.3)
    sky[:, :, 0] += jk_aura * 68.0
    sky[:, :, 1] += jk_aura * 22.0
    sky[:, :, 2] += jk_aura * 96.0

    canvas = Image.fromarray(np.clip(sky, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")

    # Conical volumetric searchlight beam sweeping from Gotham rooftops to the Bat-Signal Moon
    beam_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    bd = ImageDraw.Draw(beam_layer)
    bd.polygon(
        [(76, 980), (156, 980), (mcx + mr * 0.92, mcy + mr * 0.36), (mcx - mr * 0.92, mcy - mr * 0.36)],
        fill=(248, 238, 186, 68),
    )
    bd.polygon(
        [(1420, 980), (1490, 980), (1890, 80), (1710, 80)],
        fill=(146, 198, 255, 42),
    )
    beam_layer = beam_layer.filter(ImageFilter.GaussianBlur(22))
    canvas = Image.alpha_composite(canvas, beam_layer)

    sky_draw = ImageDraw.Draw(canvas)
    # Full Moon disc + projected Bat-Signal silhouette
    sky_draw.ellipse((mcx - mr, mcy - mr, mcx + mr, mcy + mr), fill=(255, 248, 212, 250), outline=(255, 232, 148, 210), width=6)
    sky_draw.ellipse((mcx - mr * 0.88, mcy - mr * 0.88, mcx + mr * 0.88, mcy + mr * 0.88), fill=(255, 252, 230, 255))
    ca_b, sa_b = math.cos(-0.18), math.sin(-0.18)
    bat_sig_poly = [
        (
            mcx + 12 + (px * 126 * ca_b - py * 78 * sa_b),
            mcy + 8 + (px * 126 * sa_b + py * 78 * ca_b),
        )
        for px, py in BAT_SILHOUETTE_PTS
    ]
    sky_draw.polygon(bat_sig_poly, fill=(14, 22, 48, 238))

    # Procedural Gothic Cathedral Skyline across upper horizon
    draw_gotham_skyline(
        sky_draw,
        x0=0,
        x1=W,
        horizon_y=820,
        max_spire_h=430,
        fill_back=(14, 24, 56, 228),
        fill_front=(6, 10, 24, 250),
        window_col=(252, 210, 82, 155),
        seed=1989,
    )

    # Helper to composite an angled/chamfered graphic-novel side panel with crisp comic ink & gold/accent bevels
    def paste_comic_panel(
        panel_img_rgb: Image.Image,
        box: tuple[int, int, int, int],
        outer_rim: tuple[int, int, int],
        inner_rim: tuple[int, int, int],
        chamfer: int = 34,
    ) -> None:
        px0, py0, px1, py1 = box
        pw, ph = px1 - px0, py1 - py0

        def chamfer_pts(ins: float) -> list[tuple[float, float]]:
            ch = max(10.0, chamfer - ins * 0.4)
            return [
                (ins + ch, ins),
                (pw - ins - ch, ins),
                (pw - ins, ins + ch),
                (pw - ins, ph - ins - ch),
                (pw - ins - ch, ph - ins),
                (ins + ch, ph - ins),
                (ins, ph - ins - ch),
                (ins, ins + ch),
            ]

        sh_pad = 36
        sh = Image.new("RGBA", (pw + sh_pad * 2, ph + sh_pad * 2), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        sd.polygon([(x + sh_pad, y + sh_pad) for x, y in chamfer_pts(0.0)], fill=(2, 4, 10, 238))
        sh = sh.filter(ImageFilter.GaussianBlur(18))
        canvas.alpha_composite(sh, (px0 - sh_pad, py0 - sh_pad))

        p_fit = panel_img_rgb.resize((pw, ph), Image.Resampling.LANCZOS).convert("RGBA")
        mask = Image.new("L", (pw, ph), 0)
        ImageDraw.Draw(mask).polygon(chamfer_pts(8.0), fill=255)
        masked = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
        masked.paste(p_fit, (0, 0), mask)
        canvas.alpha_composite(masked, (px0, py0))

        fd = ImageDraw.Draw(canvas)
        p_out = [(px0 + x, py0 + y) for x, y in chamfer_pts(6.0)]
        p_in = [(px0 + x, py0 + y) for x, y in chamfer_pts(19.0)]
        fd.line(p_out + [p_out[0]], fill=(4, 6, 14, 255), width=26, joint="curve")
        fd.line(p_out + [p_out[0]], fill=(*outer_rim, 255), width=11, joint="curve")
        fd.line(p_in + [p_in[0]], fill=(4, 6, 14, 255), width=9, joint="curve")
        fd.line(p_in + [p_in[0]], fill=(*inner_rim, 235), width=4, joint="curve")

    # 2A. Left Graphic-Novel Panel: Jack Napier (`ART_OLD_JACK`) over Gothic Sapphire-Violet Backdrop
    if ART_OLD_JACK.exists():
        lj_box = (56, 610, 684, 1554)
        lw, lh = lj_box[2] - lj_box[0], lj_box[3] - lj_box[1]
        lyy, lxx = np.mgrid[0:lh, 0:lw].astype(np.float32)
        lnx = (lxx / lw) * 2.0 - 1.0
        lny = lyy / lh
        l_bg = np.zeros((lh, lw, 3), dtype=np.float32)
        spot = np.exp(-((lnx / 0.72) ** 2 + ((lny - 0.42) / 0.44) ** 2))
        l_bg[:, :, 0] = 8.0 + 44.0 * spot
        l_bg[:, :, 1] = 14.0 + 32.0 * spot
        l_bg[:, :, 2] = 36.0 + 88.0 * spot
        l_bd = Image.fromarray(np.clip(l_bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
        draw_gotham_skyline(
            ImageDraw.Draw(l_bd), 0, lw, lh - 40, int(lh * 0.48),
            fill_back=(18, 28, 64, 210), fill_front=(7, 11, 24, 242), seed=77,
        )
        oj_src = Image.open(ART_OLD_JACK).convert("RGB")
        oj_crop = oj_src.crop((int(oj_src.width * 0.06), int(oj_src.height * 0.02), int(oj_src.width * 0.94), oj_src.height))
        oj_comp = composite_keyed_portrait_over_backdrop(oj_crop, l_bd.convert("RGB"))
        paste_comic_panel(oj_comp, lj_box, outer_rim=SAPPHIRE_TRIM, inner_rim=BAT_GOLD, chamfer=32)

    # 2B. Right Graphic-Novel Panel: Menacing Joker (`ART_JOKER_LEFT`) over Theatrical Violet-Emerald Backdrop
    if ART_JOKER_LEFT.exists():
        rj_box = (1316, 260, 1992, 1554)
        rw, rh = rj_box[2] - rj_box[0], rj_box[3] - rj_box[1]
        ryy, rxx = np.mgrid[0:rh, 0:rw].astype(np.float32)
        rnx = (rxx / rw) * 2.0 - 1.0
        rny = ryy / rh
        r_bg = np.zeros((rh, rw, 3), dtype=np.float32)
        v_spot = np.exp(-((rnx / 0.78) ** 2 + ((rny - 0.36) / 0.42) ** 2))
        e_rim = np.exp(-(((rnx + 0.15) / 0.52) ** 2 + ((rny - 0.22) / 0.25) ** 2))
        r_bg[:, :, 0] = 12.0 + 74.0 * v_spot + 24.0 * e_rim
        r_bg[:, :, 1] = 10.0 + 22.0 * v_spot + 86.0 * e_rim
        r_bg[:, :, 2] = 30.0 + 112.0 * v_spot + 28.0 * e_rim
        r_bd = Image.fromarray(np.clip(r_bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
        draw_gotham_skyline(
            ImageDraw.Draw(r_bd), 0, rw, rh - 60, int(rh * 0.44),
            fill_back=(28, 16, 58, 215), fill_front=(8, 7, 20, 245),
            window_col=(136, 252, 78, 145), seed=91,
        )
        jk_src = Image.open(ART_JOKER_LEFT).convert("RGB")
        jk_crop = jk_src.crop((int(jk_src.width * 0.12), int(jk_src.height * 0.01), int(jk_src.width * 0.92), jk_src.height))
        jk_comp = composite_keyed_portrait_over_backdrop(jk_crop, r_bd.convert("RGB"))
        paste_comic_panel(jk_comp, rj_box, outer_rim=JOKER_VIOLET, inner_rim=JOKER_EMERALD, chamfer=36)

    # 2C. Centerpiece Overlapping Hero Panel: Batman & Vicki Vale (`ART_BATMAN_VICKI`) in Chiseled Gothic Archway
    if ART_BATMAN_VICKI.exists():
        bv = Image.open(ART_BATMAN_VICKI).convert("RGB")
        bv = ImageEnhance.Contrast(bv).enhance(1.10)
        bv = ImageEnhance.Color(bv).enhance(1.15)
        bv = ImageEnhance.Sharpness(bv).enhance(1.20)
        bv_crop = bv.crop((0, 0, bv.width, int(bv.height * 0.95)))

        cw_bv, ch_bv = 980, 1480
        bv_1x = harmonize_comic_ink(
            bv_crop.resize((cw_bv // 2, ch_bv // 2), Image.Resampling.LANCZOS),
            ink_strength=0.66,
            gotham_shadow=True,
        )
        bv_rgba = bv_1x.resize((cw_bv, ch_bv), Image.Resampling.LANCZOS).convert("RGBA")

        px_bv = (W - cw_bv) // 2 - 20
        py_bv = 82

        sh_pad = 44
        arch_sh = Image.new("RGBA", (cw_bv + sh_pad * 2, ch_bv + sh_pad * 2), (0, 0, 0, 0))
        ImageDraw.Draw(arch_sh).polygon(
            [(x + sh_pad, y + sh_pad) for x, y in make_gothic_arch_poly(cw_bv, ch_bv, inset=0.0, scale=1.5)],
            fill=(2, 4, 12, 246),
        )
        arch_sh = arch_sh.filter(ImageFilter.GaussianBlur(22))
        canvas.alpha_composite(arch_sh, (px_bv - sh_pad, py_bv - sh_pad))

        mask_bv = Image.new("L", (cw_bv, ch_bv), 0)
        ImageDraw.Draw(mask_bv).polygon(make_gothic_arch_poly(cw_bv, ch_bv, inset=14.0, scale=1.5), fill=255)
        bv_masked = Image.new("RGBA", (cw_bv, ch_bv), (0, 0, 0, 0))
        bv_masked.paste(bv_rgba, (0, 0), mask_bv)
        canvas.alpha_composite(bv_masked, (px_bv, py_bv))

        fd = ImageDraw.Draw(canvas)
        stone_poly = [(px_bv + x, py_bv + y) for x, y in make_gothic_arch_poly(cw_bv, ch_bv, inset=12.0, scale=1.5)]
        gold_poly = [(px_bv + x, py_bv + y) for x, y in make_gothic_arch_poly(cw_bv, ch_bv, inset=28.0, scale=1.5)]
        fd.line(stone_poly + [stone_poly[0]], fill=(4, 6, 14, 255), width=42, joint="curve")
        fd.line(stone_poly + [stone_poly[0]], fill=(28, 42, 68, 255), width=26, joint="curve")
        fd.line(gold_poly + [gold_poly[0]], fill=(4, 6, 14, 255), width=14, joint="curve")
        fd.line(gold_poly + [gold_poly[0]], fill=(*BAT_GOLD, 255), width=7, joint="curve")

    # 3. Monumental Lower 1991 Data East `"BATMAN"` Marquee Plinth
    mdraw = ImageDraw.Draw(canvas)
    mdraw.rounded_rectangle(
        (44, 1572, W - 44, H - 44),
        radius=36,
        fill=(6, 10, 22, 250),
        outline=(4, 6, 14, 255),
        width=18,
    )
    mdraw.rounded_rectangle(
        (56, 1584, W - 56, H - 56),
        radius=28,
        fill=(10, 16, 36, 252),
        outline=(*SAPPHIRE_TRIM, 245),
        width=10,
    )
    mdraw.rounded_rectangle(
        (76, 1604, W - 76, H - 76),
        radius=20,
        outline=(*BAT_GOLD, 238),
        width=6,
    )

    # Swept golden art-deco side chevrons flanking the BATMAN marquee
    for side in (-1, 1):
        ang_in = math.pi * 0.5 if side == -1 else -math.pi * 0.5
        draw_chevron_arrow(
            mdraw,
            W * 0.5 + side * 836,
            1804,
            w=146,
            h=92,
            angle_rad=ang_in,
            fill=(*BAT_GOLD, 252),
            outline=(4, 6, 14, 255),
            width=8,
        )

    # Crowning 1991 Yellow-Oval Bat-Emblem bridging the archway sill & marquee plinth
    paste_bat_emblem_aa(canvas, cx=W * 0.5, cy=1566, rx=164, ry=100, outline_w=10)

    # Bold 3D Chiseled Metallic-Gold & Midnight-Indigo `"BATMAN"` Marquee Title
    render_batman_marquee_logo(canvas, cx=W * 0.5, cy=1812, target_w=1380, target_h=256, style="translite")

    # Outer Backlit Translite Bezel Frame
    fdraw = ImageDraw.Draw(canvas)
    fdraw.rectangle((0, 0, W - 1, H - 1), outline=(5, 7, 15, 255), width=28)
    fdraw.rectangle((22, 22, W - 23, H - 23), outline=(*SAPPHIRE_TRIM, 215), width=6)
    fdraw.rectangle((34, 34, W - 35, H - 35), outline=(*BAT_GOLD, 195), width=4)

    out = canvas.convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.06)
    out.save(OUT_DIR / "backglass_translite.webp", "WEBP", **WEBP_KW)


def build_cabinet_sides() -> None:
    """Build razor-sharp 1024x512 Batman side cabinet decal (2048x1024 -> LANCZOS, zero ghost double-text!)."""
    W, H = 2048, 1024
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * 2.0 - 1.0
    ny = (yy / H) * 2.0 - 1.0
    t_y = yy / H

    # 1. Deep Obsidian Blue-Black Cabinet Body + Central Bat-Signal Moonlight Aura
    brush = 0.55 * np.sin(xx * (2.0 * math.pi / 24.0)) + 0.45 * np.cos(yy * (2.0 * math.pi / 160.0))
    center_aura = np.exp(-((nx / 0.52) ** 2 + ((ny + 0.04) / 0.72) ** 2) * 1.35)
    bg = np.zeros((H, W, 3), dtype=np.float32)
    bg[:, :, 0] = 6.0 + 9.0 * (1.0 - t_y) + center_aura * 22.0 + brush * 0.8
    bg[:, :, 1] = 10.0 + 16.0 * (1.0 - t_y) + center_aura * 46.0 + brush * 1.1
    bg[:, :, 2] = 20.0 + 34.0 * (1.0 - t_y) + center_aura * 92.0 + brush * 1.8

    canvas = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")

    # Twin diagonal Gotham searchlights behind skyline
    beams = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    bmd = ImageDraw.Draw(beams)
    bmd.polygon([(560, 940), (640, 940), (1040, 60), (880, 60)], fill=(252, 224, 118, 44))
    bmd.polygon([(1488, 940), (1408, 940), (1008, 60), (1168, 60)], fill=(118, 188, 255, 42))
    beams = beams.filter(ImageFilter.GaussianBlur(18))
    canvas = Image.alpha_composite(canvas, beams)

    draw = ImageDraw.Draw(canvas)

    # 2. Crisp Gotham Cathedral & Art-Deco Skyline Silhouette across Cabinet Span
    draw_gotham_skyline(
        draw,
        x0=48,
        x1=W - 48,
        horizon_y=942,
        max_spire_h=520,
        fill_back=(12, 22, 50, 225),
        fill_front=(5, 8, 18, 248),
        window_col=(252, 208, 72, 140),
        seed=1991,
    )

    # 3. Swept Data-East Gold & Sapphire Speed Spears + Architectural Trim Rails
    cx = W * 0.5
    for side in (-1, 1):
        spear_top = [
            (cx + side * 340, 560),
            (cx + side * 964, 462),
            (cx + side * 964, 536),
            (cx + side * 340, 614),
        ]
        draw.polygon(spear_top, fill=(*SAPPHIRE_TRIM, 232))
        draw.line([spear_top[0], spear_top[1]], fill=(*SAPPHIRE_BRIGHT, 220), width=5)
        draw.line(spear_top + [spear_top[0]], fill=(4, 6, 14, 255), width=7, joint="curve")

        spear_gold = [
            (cx + side * 320, 646),
            (cx + side * 964, 616),
            (cx + side * 964, 684),
            (cx + side * 320, 698),
        ]
        draw.polygon(spear_gold, fill=(*BAT_GOLD, 248))
        draw.line([spear_gold[0], spear_gold[1]], fill=(*GOLD_BRIGHT, 235), width=5)
        draw.line(spear_gold + [spear_gold[0]], fill=(4, 6, 14, 255), width=7, joint="curve")

        spear_bot = [
            (cx + side * 340, 730),
            (cx + side * 964, 804),
            (cx + side * 964, 868),
            (cx + side * 340, 778),
        ]
        draw.polygon(spear_bot, fill=(28, 84, 178, 228))
        draw.line(spear_bot + [spear_bot[0]], fill=(4, 6, 14, 255), width=6, joint="curve")

    # 4. Crisp High-Res Batman (Left Flank) & Joker (Right Flank) Comic Medallion Accents
    composite_medallion(
        canvas,
        ART_BATMAN_VICKI,
        cx=316,
        cy=524,
        radius=198,
        ring_outer_col=BAT_GOLD,
        ring_inner_col=SAPPHIRE_TRIM,
        badge_kind="bat_crest",
        crop_box_frac=(0.232, 0.150, 0.560, 0.396),
        scale=1.35,
    )
    composite_medallion(
        canvas,
        ART_JOKER_LEFT,
        cx=W - 316,
        cy=524,
        radius=198,
        ring_outer_col=JOKER_VIOLET,
        ring_inner_col=JOKER_EMERALD,
        badge_kind="joker_diamond",
        crop_box_frac=(0.20, 0.03, 0.82, 0.65),
        scale=1.35,
    )

    # 5. Bold 1991 Yellow-Oval Bat-Emblem Centerpiece + Stepped Sapphire/Gold Oval Bezel
    draw = ImageDraw.Draw(canvas)
    ecy = 656
    draw.ellipse((cx - 316, ecy - 208, cx + 316, ecy + 208), fill=(4, 6, 14, 252))
    draw.ellipse(
        (cx - 300, ecy - 194, cx + 300, ecy + 194),
        fill=(10, 16, 34, 254),
        outline=(*SAPPHIRE_TRIM, 248),
        width=11,
    )
    draw.ellipse(
        (cx - 280, ecy - 176, cx + 280, ecy + 176),
        outline=(*BAT_GOLD, 220),
        width=5,
    )
    paste_bat_emblem_aa(canvas, cx=cx, cy=ecy, rx=258, ry=158, outline_w=11)

    # 6. ONE Razor-Sharp Chiseled Metallic-Gold `"BATMAN"` Logotype (zero ghost double-text!)
    render_batman_marquee_logo(canvas, cx=cx, cy=254, target_w=880, target_h=196, style="gold_solid")

    # 7. Crisp Top & Bottom Gold + Sapphire Architectural Cabinet Trim Rails
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((0, 0, W, 62), fill=(5, 7, 15, 255))
    draw.rectangle((0, H - 62, W, H), fill=(5, 7, 15, 255))

    # Top molding rail
    draw.rectangle((24, 20, W - 24, 38), fill=(*BAT_GOLD, 255))
    draw.line((24, 22, W - 24, 22), fill=(*GOLD_BRIGHT, 240), width=4)
    draw.rectangle((24, 44, W - 24, 54), fill=(*SAPPHIRE_TRIM, 245))

    # Bottom molding rail
    draw.rectangle((24, H - 54, W - 24, H - 44), fill=(*SAPPHIRE_TRIM, 245))
    draw.rectangle((24, H - 38, W - 24, H - 20), fill=(*BAT_GOLD, 255))
    draw.line((24, H - 36, W - 24, H - 36), fill=(*GOLD_BRIGHT, 240), width=4)

    draw.rectangle((0, 0, 22, H), fill=(5, 7, 15, 255))
    draw.rectangle((W - 22, 0, W, H), fill=(5, 7, 15, 255))

    out = canvas.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.06)
    out.save(OUT_DIR / "cabinet_sides.webp", "WEBP", **WEBP_KW)


def build_cabinet_front() -> None:
    """Build razor-sharp 1024x512 front coin-door flank artwork (2048x1024 -> LANCZOS, high-res Joker & Batman panels)."""
    W, H = 2048, 1024
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * 2.0 - 1.0
    ny = (yy / H) * 2.0 - 1.0
    t_y = yy / H

    # 1. Brushed Obsidian-Sapphire Cabinet Front Armor Plate
    brush = 0.55 * np.sin(xx * (2.0 * math.pi / 22.0)) + 0.45 * np.cos(yy * (2.0 * math.pi / 160.0))
    left_glow = np.exp(-(((nx + 0.68) * 2.4) ** 2 + (ny * 1.35) ** 2) * 1.5)
    right_glow = np.exp(-(((nx - 0.68) * 2.4) ** 2 + (ny * 1.35) ** 2) * 1.5)

    bg = np.zeros((H, W, 3), dtype=np.float32)
    bg[:, :, 0] = 6.0 + 10.0 * (1.0 - t_y) + left_glow * 46.0 + right_glow * 24.0 + brush * 0.9
    bg[:, :, 1] = 10.0 + 16.0 * (1.0 - t_y) + left_glow * 22.0 + right_glow * 48.0 + brush * 1.2
    bg[:, :, 2] = 22.0 + 34.0 * (1.0 - t_y) + left_glow * 74.0 + right_glow * 92.0 + brush * 1.9

    canvas = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    draw = ImageDraw.Draw(canvas)

    # 2. Central Recessed Coin-Door Surround Frame (aligned 1:1 with 0.22m Cabinet_CoinDoorFrame)
    draw.rounded_rectangle(
        (618, 70, 1430, 954),
        radius=28,
        fill=(6, 9, 20, 252),
        outline=(118, 152, 204, 205),
        width=6,
    )
    draw.rounded_rectangle(
        (636, 88, 1412, 936),
        radius=20,
        outline=(*BAT_GOLD, 225),
        width=5,
    )
    draw.rounded_rectangle(
        (650, 102, 1398, 922),
        radius=14,
        outline=(*SAPPHIRE_TRIM, 175),
        width=3,
    )

    def paste_flank_portrait_panel(
        art_rgb: Image.Image,
        box: tuple[int, int, int, int],
        outer_col: tuple[int, int, int],
        inner_col: tuple[int, int, int],
        badge_kind: str,
    ) -> None:
        x0, y0, x1, y1 = box
        pw, ph = x1 - x0, y1 - y0
        ch = 28

        def oct_pts(ins: float) -> list[tuple[float, float]]:
            c = max(8.0, ch - ins * 0.4)
            return [
                (ins + c, ins),
                (pw - ins - c, ins),
                (pw - ins, ins + c),
                (pw - ins, ph - ins - c),
                (pw - ins - c, ph - ins),
                (ins + c, ph - ins),
                (ins, ph - ins - c),
                (ins, ins + c),
            ]

        sh_p = 28
        sh = Image.new("RGBA", (pw + sh_p * 2, ph + sh_p * 2), (0, 0, 0, 0))
        ImageDraw.Draw(sh).polygon([(x + sh_p, y + sh_p) for x, y in oct_pts(0.0)], fill=(2, 4, 10, 236))
        sh = sh.filter(ImageFilter.GaussianBlur(14))
        canvas.alpha_composite(sh, (x0 - sh_p, y0 - sh_p))

        fit = art_rgb.resize((pw, ph), Image.Resampling.LANCZOS).convert("RGBA")
        mask = Image.new("L", (pw, ph), 0)
        ImageDraw.Draw(mask).polygon(oct_pts(8.0), fill=255)
        panel_rgba = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
        panel_rgba.paste(fit, (0, 0), mask)
        canvas.alpha_composite(panel_rgba, (x0, y0))

        fd = ImageDraw.Draw(canvas)
        p_o = [(x0 + x, y0 + y) for x, y in oct_pts(6.0)]
        p_i = [(x0 + x, y0 + y) for x, y in oct_pts(18.0)]
        fd.line(p_o + [p_o[0]], fill=(4, 6, 14, 255), width=22, joint="curve")
        fd.line(p_o + [p_o[0]], fill=(*outer_col, 255), width=10, joint="curve")
        fd.line(p_i + [p_i[0]], fill=(4, 6, 14, 255), width=8, joint="curve")
        fd.line(p_i + [p_i[0]], fill=(*inner_col, 238), width=4, joint="curve")

        draw_medallion_crest_badge(
            canvas,
            cx=(x0 + x1) // 2,
            cy=y1 - 6,
            badge_kind=badge_kind,
            outer_col=outer_col,
            inner_col=inner_col,
            scale=1.25,
        )

    # 3. Left Flank Panel: High-Res Graphic-Novel Joker (`ART_JOKER_LEFT` — 1024x1024 native!)
    if ART_JOKER_LEFT.exists():
        l_box = (84, 88, 568, 908)
        lw, lh = l_box[2] - l_box[0], l_box[3] - l_box[1]
        lyy, lxx = np.mgrid[0:lh, 0:lw].astype(np.float32)
        lnx = (lxx / lw) * 2.0 - 1.0
        lny = lyy / lh
        lbg = np.zeros((lh, lw, 3), dtype=np.float32)
        v_s = np.exp(-((lnx / 0.78) ** 2 + ((lny - 0.38) / 0.44) ** 2))
        lbg[:, :, 0] = 12.0 + 72.0 * v_s
        lbg[:, :, 1] = 10.0 + 38.0 * v_s
        lbg[:, :, 2] = 28.0 + 108.0 * v_s
        lbd = Image.fromarray(np.clip(lbg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
        draw_gotham_skyline(
            ImageDraw.Draw(lbd), 0, lw, lh - 30, int(lh * 0.42),
            fill_back=(26, 16, 56, 215), fill_front=(7, 7, 18, 245),
            window_col=(132, 252, 74, 150), seed=31,
        )
        jk = Image.open(ART_JOKER_LEFT).convert("RGB")
        jk_crop = jk.crop((int(jk.width * 0.14), int(jk.height * 0.02), int(jk.width * 0.90), int(jk.height * 0.96)))
        jk_panel = composite_keyed_portrait_over_backdrop(jk_crop, lbd.convert("RGB"))
        paste_flank_portrait_panel(jk_panel, l_box, outer_col=BAT_GOLD, inner_col=JOKER_VIOLET, badge_kind="joker_diamond")

    # 4. Right Flank Panel: High-Res Graphic-Novel Batman & Bat-Signal Moon (`ART_BATMAN_VICKI` solo hero crop!)
    if ART_BATMAN_VICKI.exists():
        r_box = (W - 568, 88, W - 84, 908)
        rw, rh = r_box[2] - r_box[0], r_box[3] - r_box[1]
        bv = Image.open(ART_BATMAN_VICKI).convert("RGB")
        # Clean solo crop of Batman's cowl, Bat-Signal moon, cathedral spire, chest Bat-oval & utility belt
        bm_crop = bv.crop((204, 176, 501, 656))
        bm_crop = ImageEnhance.Contrast(bm_crop).enhance(1.10)
        bm_crop = ImageEnhance.Color(bm_crop).enhance(1.15)
        bm_crop = ImageEnhance.Sharpness(bm_crop).enhance(1.20)
        bm_harm = harmonize_comic_ink(
            bm_crop.resize((rw // 2, rh // 2), Image.Resampling.LANCZOS),
            ink_strength=0.66,
            gotham_shadow=True,
        ).resize((rw, rh), Image.Resampling.LANCZOS)
        paste_flank_portrait_panel(bm_harm, r_box, outer_col=BAT_GOLD, inner_col=SAPPHIRE_TRIM, badge_kind="bat_crest")

    # 5. Corner Brushed-Steel Rivets + Double Gold & Sapphire Outer Pinstripe Border
    draw = ImageDraw.Draw(canvas)
    for rx_r in (58, 594, 1454, W - 58):
        for ry_r in (58, H - 58):
            draw.ellipse((rx_r - 9, ry_r - 9, rx_r + 9, ry_r + 9), fill=(6, 8, 16, 242), outline=(128, 158, 204, 185), width=3)
            draw.ellipse((rx_r - 4, ry_r - 4, rx_r + 2, ry_r + 2), fill=(216, 236, 255, 205))

    draw.rectangle((0, 0, W - 1, H - 1), outline=(5, 7, 15, 255), width=26)
    draw.rectangle((22, 22, W - 23, H - 23), outline=(*BAT_GOLD, 245), width=8)
    draw.rectangle((38, 38, W - 39, H - 39), outline=(*SAPPHIRE_TRIM, 205), width=4)

    out = canvas.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.06)
    out.save(OUT_DIR / "cabinet_front.webp", "WEBP", **WEBP_KW)


def main() -> None:
    parser = argparse.ArgumentParser(description="Build 2x-supersampled Batman (1991) Sharp-YUV WebP textures.")
    parser.add_argument(
        "--all",
        action="store_true",
        help="Build full 8-texture Batman set (default also builds full set).",
    )
    _args = parser.parse_args()

    if not ART_DIR.is_dir():
        print(
            f"[build_batman_textures] Note: optional reference art dir not found ({ART_DIR}); "
            "using standalone procedural Gotham layers. Set PINBALL_ART_DIR or PINBALL_ART_SOURCE_DIR "
            "to composite external comic plates."
        )
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # Remove any stray legacy PNGs so public/assets/textures/batman stays 100% pure WebP
    for legacy_png in OUT_DIR.glob("*.png"):
        legacy_png.unlink()

    build_backglass_translite()
    build_cabinet_sides()
    build_cabinet_front()
    build_apron_texture()
    build_joker_ramp_texture()
    build_flugelheim_facade()
    build_playfield_texture()

    for fname in (
        "backglass_translite.webp",
        "cabinet_sides.webp",
        "cabinet_front.webp",
        "apron.webp",
        "joker_ramp.webp",
        "flugelheim_facade.webp",
        "playfield.webp",
        "playfield_preview.webp",
    ):
        p = OUT_DIR / fname
        with Image.open(p) as im:
            print(f"[build_batman_textures] {fname}: {im.size[0]}x{im.size[1]} ({p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
