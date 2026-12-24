"""Build crisp, high-contrast 2x-supersampled stylized retro-sci-fi cabinet & translite textures
for Machine #1 (Space Cadet) in /public/assets/textures/space_cadet/:
  - backglass_translite.webp (2048x2048 -> 1024x1024 LANCZOS)
  - cabinet_sides.webp       (2048x1024 -> 1024x512  LANCZOS)
  - cabinet_front.webp       (2048x1024 -> 1024x512  LANCZOS)
  - apron.webp               (2048x1024 -> 1024x512  LANCZOS)
  - playfield_preview.webp   (512x1024  < 60 KB LANCZOS preview from playfield.webp)

Combines curated illustrated retro-sci-fi plates with 2x-supersampled PIL/NumPy vector art,
volumetric backlit glow, Sharp-YUV WebP encoding, and brushed starship bevel frames with zero micro-text.
"""

from __future__ import annotations

import math
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
ROOT = REPO_ROOT
OUT_DIR = REPO_ROOT / "public" / "assets" / "textures" / "space_cadet"


def _resolve_art_dir() -> Path:
    for env_key in (
        "SPACE_CADET_ART_DIR",
        "PINBALL_ART_DIR",
        "PINBALL_ART_SOURCE_DIR",
        "PINBALL_REF_DIR",
        "PINBALL_REF_ART_DIR",
    ):
        raw = os.environ.get(env_key, "").strip()
        if raw:
            return Path(raw).expanduser().resolve()
    return REPO_ROOT / "assets_src" / "space_cadet"


ART_DIR = _resolve_art_dir()

BACKGLASS_SRC = ART_DIR / "space_cadet_backglass_v2_1795759064316.jpg"
SIDE_SRC = ART_DIR / "space_cadet_side_raw_1795759034125.jpg"
EMBLEM_SRC = ART_DIR / "space_cadet_emblem_raw_1795759041995.jpg"

# Cohesive Space Cadet Retro-Sci-Fi Diorama Palette
NAVY_DEEP = (6, 12, 36)
NAVY_MID = (15, 28, 76)
VIOLET_ROYAL = (86, 42, 168)
VIOLET_BRIGHT = (154, 82, 245)
CYAN_COSMIC = (38, 212, 255)
CYAN_GLOW = (142, 246, 255)
GOLD_WARM = (255, 194, 42)
GOLD_BRIGHT = (255, 232, 126)
CRIMSON_CORAL = (232, 42, 58)
STEEL_SPECULAR = (112, 154, 218)
WHITE_CRISP = (244, 248, 255)

WEBP_KW = dict(quality=94, method=6, sharp_yuv=True)


def load_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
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


def _build_procedural_emblem_rgba(target_size: tuple[int, int]) -> Image.Image:
    """Synthesize a crisp 2x-supersampled cosmic wing-star emblem when external reference art is absent."""
    sz = 1024
    im = Image.new("RGBA", (sz, sz), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx, cy = sz * 0.5, sz * 0.5
    for side in (-1, 1):
        for dy, span, h_bar, col in (
            (-110, 440, 68, (*CRIMSON_CORAL, 248)),
            (-18, 468, 62, (*CYAN_COSMIC, 248)),
            (72, 412, 58, (*GOLD_WARM, 250)),
        ):
            pts = [
                (cx + side * 120, cy + dy),
                (cx + side * span, cy + dy - 42),
                (cx + side * (span - 44), cy + dy + h_bar - 42),
                (cx + side * 120, cy + dy + h_bar),
            ]
            d.polygon(pts, fill=col, outline=(*NAVY_DEEP, 255))
            d.line(pts + [pts[0]], fill=(*NAVY_DEEP, 255), width=8, joint="curve")
    r_med = 216
    d.ellipse((cx - r_med, cy - r_med, cx + r_med, cy + r_med), fill=(*NAVY_MID, 252), outline=(*GOLD_WARM, 255), width=14)
    d.ellipse((cx - r_med + 26, cy - r_med + 26, cx + r_med - 26, cy + r_med - 26), outline=(*CYAN_COSMIC, 235), width=8)
    draw_star4(d, cx, cy, 168, 52, (*GOLD_BRIGHT, 255), (*NAVY_DEEP, 255), width=8)
    im.thumbnail(target_size, Image.Resampling.LANCZOS)
    return im


def extract_emblem_rgba(target_size: tuple[int, int]) -> Image.Image | None:
    """Load the 1024x1024 illustrated cosmic wing badge and cleanly key out its navy background with smooth AA."""
    if not EMBLEM_SRC.exists():
        return _build_procedural_emblem_rgba(target_size)
    img = Image.open(EMBLEM_SRC).convert("RGBA")
    arr = np.array(img, dtype=np.float32)
    bg = np.median(
        np.concatenate(
            [
                arr[:24, :24, :3].reshape(-1, 3),
                arr[:24, -24:, :3].reshape(-1, 3),
                arr[-24:, :24, :3].reshape(-1, 3),
                arr[-24:, -24:, :3].reshape(-1, 3),
            ],
            axis=0,
        ),
        axis=0,
    )
    dist = np.linalg.norm(arr[:, :, :3] - bg[None, None, :], axis=2)
    alpha = np.clip((dist - 13.0) / 18.0, 0.0, 1.0)
    # Fill interior dark holes strictly inside the silhouette (MinFilter(17) > MaxFilter(15) prevents 1px outer halo!)
    mask_u8 = (alpha > 0.30).astype(np.uint8) * 255
    mask_img = Image.fromarray(mask_u8, mode="L")
    closed_interior = (
        mask_img.filter(ImageFilter.MaxFilter(15))
        .filter(ImageFilter.MinFilter(17))
        .filter(ImageFilter.GaussianBlur(1.2))
    )
    filled = np.maximum(alpha, np.array(closed_interior, dtype=np.float32) / 255.0)
    final_alpha = np.clip(filled * 255.0, 0, 255).astype(np.uint8)
    arr[:, :, 3] = final_alpha
    cutout = Image.fromarray(arr.astype(np.uint8), mode="RGBA")
    bbox = cutout.getbbox()
    if bbox:
        cutout = cutout.crop(bbox)
    cutout = ImageEnhance.Color(cutout).enhance(1.15)
    cutout = ImageEnhance.Contrast(cutout).enhance(1.12)
    cutout = ImageEnhance.Sharpness(cutout).enhance(1.14)
    cutout.thumbnail(target_size, Image.Resampling.LANCZOS)
    return cutout


def draw_star4(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    r_outer: float,
    r_inner: float,
    fill: tuple[int, int, int, int],
    outline: tuple[int, int, int, int] | None = None,
    width: int = 2,
) -> None:
    pts = []
    for i in range(8):
        ang = i * math.pi / 4.0
        r = r_outer if i % 2 == 0 else r_inner
        pts.append((cx + math.cos(ang) * r, cy + math.sin(ang) * r))
    draw.polygon(pts, fill=fill, outline=outline)
    if outline and width > 1:
        draw.line(pts + [pts[0]], fill=outline, width=width, joint="curve")


def draw_chevron(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    angle_rad: float,
    size: float,
    fill: tuple[int, int, int, int],
    outline: tuple[int, int, int, int] | None = None,
    outline_w: int = 3,
) -> None:
    ca, sa = math.cos(angle_rad), math.sin(angle_rad)
    raw = [
        (size * 0.95, 0.0),
        (-size * 0.72, -size * 0.78),
        (-size * 0.24, 0.0),
        (-size * 0.72, size * 0.78),
    ]
    pts = [(cx + rx * ca - ry * sa, cy + rx * sa + ry * ca) for rx, ry in raw]
    draw.polygon(pts, fill=fill)
    if outline:
        draw.line(pts + [pts[0]], fill=outline, width=outline_w, joint="curve")


def draw_rivet(draw: ImageDraw.ImageDraw, cx: float, cy: float, r: float = 7.0, outline_w: int = 2) -> None:
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(6, 10, 26, 235), outline=(*STEEL_SPECULAR, 175), width=outline_w)
    draw.ellipse((cx - r * 0.45, cy - r * 0.45, cx + r * 0.15, cy + r * 0.15), fill=(210, 236, 255, 205))


def _build_procedural_backglass_canvas(w: int, h: int) -> Image.Image:
    """Synthesize a crisp 2048x2048 Space Cadet cosmic nebula & orbital marquee canvas when raw art is absent."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx / w) * 2.0 - 1.0
    ny = (yy / h) * 2.0 - 1.0
    neb_c = np.exp(-((nx / 0.72) ** 2 + ((ny + 0.05) / 0.62) ** 2))
    neb_v = np.exp(-(((nx - 0.28) / 0.56) ** 2 + ((ny - 0.18) / 0.52) ** 2))
    bg = np.zeros((h, w, 3), dtype=np.float32)
    bg[:, :, 0] = 8.0 + 44.0 * neb_v + 18.0 * neb_c
    bg[:, :, 1] = 16.0 + 28.0 * neb_v + 68.0 * neb_c
    bg[:, :, 2] = 44.0 + 96.0 * neb_v + 118.0 * neb_c
    im = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    d = ImageDraw.Draw(im)
    cx, cy = w * 0.5, h * 0.54
    for r_o, col_o, lw in ((680, (*CYAN_COSMIC, 190), 8), (520, (*GOLD_WARM, 210), 10), (360, (*CRIMSON_CORAL, 205), 8)):
        d.ellipse((cx - r_o, cy - r_o * 0.68, cx + r_o, cy + r_o * 0.68), outline=col_o, width=lw)
    emblem = _build_procedural_emblem_rgba((920, 920))
    im.alpha_composite(emblem, (int(cx - emblem.width * 0.5), int(cy - emblem.height * 0.5)))
    font_title = load_font(196, bold=True)
    d.text((cx, 290), "SPACE CADET", fill=(*GOLD_BRIGHT, 255), font=font_title, anchor="mm", stroke_width=14, stroke_fill=(*NAVY_DEEP, 255))
    return im.convert("RGB")


def _build_procedural_side_canvas(w: int, h: int) -> Image.Image:
    """Synthesize a crisp 2048x960 Space Cadet starship cabinet side plate when raw art is absent."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx / w) * 2.0 - 1.0
    ny = (yy / h) * 2.0 - 1.0
    glow = np.exp(-((nx / 0.65) ** 2 + (ny / 0.68) ** 2))
    bg = np.zeros((h, w, 3), dtype=np.float32)
    bg[:, :, 0] = 8.0 + 24.0 * glow
    bg[:, :, 1] = 16.0 + 54.0 * glow
    bg[:, :, 2] = 44.0 + 96.0 * glow
    im = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    d = ImageDraw.Draw(im)
    d.polygon([(80, 560), (w - 80, 240), (w - 80, 350), (80, 660)], fill=(*CRIMSON_CORAL, 232))
    d.polygon([(80, 680), (w - 80, 380), (w - 80, 460), (80, 748)], fill=(*CYAN_COSMIC, 228))
    d.polygon([(80, 768), (w - 80, 480), (w - 80, 548), (80, 824)], fill=(*GOLD_WARM, 238))
    emblem = _build_procedural_emblem_rgba((580, 580))
    im.alpha_composite(emblem, (int(w * 0.22 - emblem.width * 0.5), int(h * 0.5 - emblem.height * 0.5)))
    font_side = load_font(154, bold=True)
    d.text((w * 0.62, h * 0.44), "SPACE CADET", fill=(*GOLD_BRIGHT, 255), font=font_side, anchor="mm", stroke_width=12, stroke_fill=(*NAVY_DEEP, 255))
    return im.convert("RGB")


def build_backglass_translite() -> None:
    """Generate rich backlit 1024x1024 Space Cadet full-bleed translite via 2x supersampling (2048x2048 -> LANCZOS)."""
    W, H = 2048, 2048
    if BACKGLASS_SRC.exists():
        raw = Image.open(BACKGLASS_SRC).convert("RGB")
        rw, rh = raw.size
        crop_x = int(rw * 0.02)
        cropped = raw.crop((crop_x, 0, rw - crop_x, rh))

        # Enhance crisp native source lines before 2x supersampled canvas composition
        cropped = ImageEnhance.Color(cropped).enhance(1.12)
        cropped = ImageEnhance.Contrast(cropped).enhance(1.09)
        cropped = ImageEnhance.Sharpness(cropped).enhance(1.22)
        hi_art = cropped.resize((W, H), Image.Resampling.LANCZOS)
    else:
        hi_art = _build_procedural_backglass_canvas(W, H)

    arr = np.asarray(hi_art, dtype=np.float32)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * 2.0 - 1.0
    ny = (yy / H) * 2.0 - 1.0

    title_glow = np.exp(-(((nx) / 0.85) ** 2 + ((ny + 0.62) / 0.28) ** 2)) * 0.12
    center_glow = np.exp(-(((nx - 0.04) / 0.72) ** 2 + ((ny - 0.08) / 0.68) ** 2)) * 0.08
    edge_x = np.minimum((1.0 - np.abs(nx)) / 0.09, 1.0)
    edge_y = np.minimum((1.0 - np.abs(ny)) / 0.09, 1.0)
    vig = 0.76 + 0.24 * (edge_x * edge_y)

    arr[:, :, 0] = arr[:, :, 0] * (vig + title_glow * 1.15 + center_glow * 0.6)
    arr[:, :, 1] = arr[:, :, 1] * (vig + title_glow * 0.95 + center_glow * 1.0)
    arr[:, :, 2] = arr[:, :, 2] * (vig + title_glow * 0.55 + center_glow * 1.15)
    rgba = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")

    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    od.rectangle((0, 0, W - 1, H - 1), outline=(6, 10, 26, 252), width=28)
    od.rectangle((24, 24, W - 25, H - 25), outline=(*CYAN_COSMIC, 195), width=6)
    od.rectangle((38, 38, W - 39, H - 39), outline=(*GOLD_WARM, 155), width=4)

    for rx_c in (68, W - 68):
        for ry_c in (68, H - 68):
            draw_rivet(od, rx_c, ry_c, r=9.0, outline_w=3)

    final = Image.alpha_composite(rgba, overlay).convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)
    final = ImageEnhance.Sharpness(final).enhance(1.06)
    final.save(OUT_DIR / "backglass_translite.webp", "WEBP", **WEBP_KW)


def build_cabinet_sides() -> None:
    """Generate crisp 1024x512 stylized retro-sci-fi side cabinet artwork via 2x supersampling (2048x1024 -> LANCZOS)."""
    W, H = 2048, 1024
    if SIDE_SRC.exists():
        raw = Image.open(SIDE_SRC).convert("RGB")
        raw = ImageEnhance.Color(raw).enhance(1.10)
        raw = ImageEnhance.Contrast(raw).enhance(1.08)
        raw = ImageEnhance.Sharpness(raw).enhance(1.20)
        art = raw.resize((W, 960), Image.Resampling.LANCZOS)
    else:
        art = _build_procedural_side_canvas(W, 960)

    arr = np.asarray(art, dtype=np.float32)
    _yy, xx = np.mgrid[0:960, 0:W].astype(np.float32)
    fade_x = np.clip(np.minimum(xx, (W - 1.0) - xx) / 56.0, 0.0, 1.0)
    bg_col = np.array(NAVY_DEEP, dtype=np.float32)[None, None, :]
    arr = arr * fade_x[:, :, None] + bg_col * (1.0 - fade_x[:, :, None])
    art_clean = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")

    canvas = Image.new("RGBA", (W, H), (*NAVY_DEEP, 255))
    canvas.paste(art_clean, (0, 32))

    draw = ImageDraw.Draw(canvas)
    draw.rectangle((0, 0, W, 30), fill=(*NAVY_DEEP, 255))
    draw.rectangle((0, 994, W, H), fill=(*NAVY_DEEP, 255))

    # Top 2x supersampled dimensional crimson-coral & gold trim rails
    draw.rectangle((0, 18, W, 32), fill=(*CRIMSON_CORAL, 255))
    draw.line((0, 20, W, 20), fill=(255, 148, 156, 215), width=2)
    draw.rectangle((0, 34, W, 42), fill=(*GOLD_WARM, 255))

    # Bottom 2x supersampled dimensional cosmic-cyan & gold trim rails
    draw.rectangle((0, 980, W, 988), fill=(*CYAN_COSMIC, 255))
    draw.rectangle((0, 990, W, 1006), fill=(*GOLD_WARM, 255))
    draw.line((0, 992, W, 992), fill=(*GOLD_BRIGHT, 228), width=2)

    draw.rectangle((0, 0, 16, H), fill=(*NAVY_DEEP, 255))
    draw.rectangle((W - 16, 0, W, H), fill=(*NAVY_DEEP, 255))

    out = canvas.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.06)
    out.save(OUT_DIR / "cabinet_sides.webp", "WEBP", **WEBP_KW)


def build_cabinet_front() -> None:
    """Generate crisp 1024x512 front cabinet artwork framing the central coin door (2048x1024 -> LANCZOS)."""
    W, H = 2048, 1024
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * 2.0 - 1.0
    ny = (yy / H) * 2.0 - 1.0

    bg = np.zeros((H, W, 3), dtype=np.float32)
    t_y = np.clip(yy / H, 0.0, 1.0)
    brush = 0.6 * np.sin(xx * (2.0 * math.pi / 24.0)) + 0.4 * np.cos(yy * (2.0 * math.pi / 180.0))
    bg[:, :, 0] = 8.0 + 12.0 * (1.0 - t_y) + brush * 1.1
    bg[:, :, 1] = 16.0 + 22.0 * (1.0 - t_y) + brush * 1.6
    bg[:, :, 2] = 44.0 + 42.0 * (1.0 - t_y) + brush * 2.6

    for cx_norm in (-0.69, 0.69):
        d2 = ((nx - cx_norm) * 2.5) ** 2 + (ny * 1.45) ** 2
        glow = np.exp(-d2 * 1.7)
        bg[:, :, 0] += glow * 28.0
        bg[:, :, 1] += glow * 58.0
        bg[:, :, 2] += glow * 102.0

    canvas = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    draw = ImageDraw.Draw(canvas)

    for side in (-1, 1):
        cx = W * 0.5
        draw.line([(cx + side * 340, 88), (cx + side * 1004, 88)], fill=(5, 9, 22, 210), width=6)
        draw.line([(cx + side * 340, 936), (cx + side * 1004, 936)], fill=(5, 9, 22, 210), width=6)

        draw.polygon(
            [(cx + side * 340, 118), (cx + side * 1024, 244), (cx + side * 1024, 328), (cx + side * 340, 188)],
            fill=(*CRIMSON_CORAL, 228),
        )
        draw.line([(cx + side * 340, 118), (cx + side * 1024, 244)], fill=(255, 152, 162, 190), width=4)
        draw.polygon(
            [(cx + side * 340, 202), (cx + side * 1024, 344), (cx + side * 1024, 392), (cx + side * 340, 242)],
            fill=(*CYAN_COSMIC, 220),
        )
        draw.polygon(
            [(cx + side * 340, 812), (cx + side * 1024, 684), (cx + side * 1024, 750), (cx + side * 340, 874)],
            fill=(*GOLD_WARM, 232),
        )
        draw.line([(cx + side * 340, 812), (cx + side * 1024, 684)], fill=(*GOLD_BRIGHT, 215), width=4)
        draw.polygon(
            [(cx + side * 340, 886), (cx + side * 1024, 764), (cx + side * 1024, 800), (cx + side * 340, 914)],
            fill=(*VIOLET_BRIGHT, 185),
        )

    draw.rounded_rectangle(
        (612, 74, 1436, 950),
        radius=28,
        fill=(7, 12, 30, 250),
        outline=(*STEEL_SPECULAR, 195),
        width=6,
    )
    draw.rounded_rectangle(
        (630, 92, 1418, 932),
        radius=20,
        outline=(*GOLD_WARM, 205),
        width=5,
    )
    draw.rounded_rectangle(
        (644, 106, 1404, 918),
        radius=14,
        outline=(*CYAN_COSMIC, 155),
        width=3,
    )

    emblem = extract_emblem_rgba((506, 506))
    if emblem is not None:
        ew, eh = emblem.size
        for wing_cx in (312, W - 312):
            r_halo = 248
            draw.ellipse(
                (wing_cx - r_halo - 6, 502 - r_halo - 6, wing_cx + r_halo + 6, 502 + r_halo + 6),
                fill=(4, 8, 22, 225),
            )
            draw.ellipse(
                (wing_cx - r_halo, 502 - r_halo, wing_cx + r_halo, 502 + r_halo),
                fill=(8, 15, 42, 232),
                outline=(*CYAN_COSMIC, 210),
                width=6,
            )
            draw.ellipse(
                (wing_cx - r_halo + 14, 502 - r_halo + 14, wing_cx + r_halo - 14, 502 + r_halo - 14),
                outline=(*GOLD_WARM, 175),
                width=4,
            )
            canvas.alpha_composite(emblem, (int(wing_cx - ew * 0.5), int(502 - eh * 0.5)))

    for side, wing_cx in ((-1, 312), (1, W - 312)):
        for i in range(3):
            draw_chevron(
                draw,
                wing_cx,
                828 + i * 44,
                -math.pi * 0.5,
                28,
                (*GOLD_WARM, 245) if i != 1 else (*CYAN_COSMIC, 245),
                (*NAVY_DEEP, 255),
                outline_w=4,
            )
        draw_star4(draw, wing_cx - side * 195, 162, 32, 9, (*GOLD_BRIGHT, 255), (*NAVY_DEEP, 255), 3)
        draw_star4(draw, wing_cx + side * 185, 195, 20, 6, (*CYAN_GLOW, 255), (*NAVY_DEEP, 255), 2)

    for rx_r in (72, 580, 1468, 1976):
        for ry_r in (72, 952):
            draw_rivet(draw, rx_r, ry_r, r=8.0, outline_w=3)

    draw.rectangle((0, 0, W - 1, H - 1), outline=(*NAVY_DEEP, 255), width=26)
    draw.rectangle((22, 22, W - 23, H - 23), outline=(*GOLD_WARM, 240), width=8)
    draw.rectangle((38, 38, W - 39, H - 39), outline=(*CYAN_COSMIC, 190), width=4)

    out = canvas.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.05)
    out.save(OUT_DIR / "cabinet_front.webp", "WEBP", **WEBP_KW)


def build_apron() -> None:
    """Generate crisp 1024x512 Space Cadet lower apron Cosmic Wing Crest Badge (2048x1024 -> LANCZOS)."""
    W, H = 2048, 1024
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = (xx / W) * 2.0 - 1.0
    ny = (yy / H) * 2.0 - 1.0
    t_y = yy / H

    brush = 0.65 * np.sin(xx * (2.0 * math.pi / 22.0)) + 0.35 * np.cos(yy * (2.0 * math.pi / 160.0))
    center_glow = np.exp(-((nx / 0.58) ** 2 + (ny / 0.72) ** 2) * 1.45)
    bg = np.zeros((H, W, 3), dtype=np.float32)
    bg[:, :, 0] = 7.0 + 14.0 * (1.0 - t_y) + center_glow * 26.0 + brush
    bg[:, :, 1] = 14.0 + 24.0 * (1.0 - t_y) + center_glow * 56.0 + brush * 1.5
    bg[:, :, 2] = 42.0 + 46.0 * (1.0 - t_y) + center_glow * 98.0 + brush * 2.4

    canvas = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    draw = ImageDraw.Draw(canvas)

    draw.rounded_rectangle(
        (60, 66, W - 60, H - 66),
        radius=44,
        fill=(6, 12, 36, 238),
        outline=(*CYAN_COSMIC, 242),
        width=10,
    )
    draw.rounded_rectangle(
        (86, 92, W - 86, H - 92),
        radius=32,
        outline=(*GOLD_WARM, 215),
        width=5,
    )

    cx, cy = W * 0.5, H * 0.5
    for side in (-1, 1):
        p_crim = [
            (cx + side * 340, 290),
            (cx + side * 900, 178),
            (cx + side * 900, 274),
            (cx + side * 340, 366),
        ]
        draw.polygon(p_crim, fill=(*CRIMSON_CORAL, 240))
        draw.line([p_crim[0], p_crim[1]], fill=(255, 168, 176, 215), width=5)
        draw.line(p_crim + [p_crim[0]], fill=(*NAVY_DEEP, 255), width=6, joint="curve")

        p_cyan = [
            (cx + side * 355, 456),
            (cx + side * 912, 420),
            (cx + side * 912, 500),
            (cx + side * 355, 516),
        ]
        draw.polygon(p_cyan, fill=(*CYAN_COSMIC, 235))
        draw.line([p_cyan[0], p_cyan[1]], fill=(*CYAN_GLOW, 225), width=4)
        draw.line(p_cyan + [p_cyan[0]], fill=(*NAVY_DEEP, 255), width=6, joint="curve")

        p_gold = [
            (cx + side * 340, 608),
            (cx + side * 900, 718),
            (cx + side * 900, 816),
            (cx + side * 340, 686),
        ]
        draw.polygon(p_gold, fill=(*GOLD_WARM, 245))
        draw.line([p_gold[0], p_gold[1]], fill=(*GOLD_BRIGHT, 230), width=5)
        draw.line(p_gold + [p_gold[0]], fill=(*NAVY_DEEP, 255), width=6, joint="curve")

        p_viol = [
            (cx + side * 360, 704),
            (cx + side * 888, 832),
            (cx + side * 888, 882),
            (cx + side * 360, 744),
        ]
        draw.polygon(p_viol, fill=(*VIOLET_BRIGHT, 195))
        draw.line(p_viol + [p_viol[0]], fill=(*NAVY_DEEP, 245), width=5, joint="curve")

        ang_in = 0.0 if side == -1 else math.pi
        draw_chevron(
            draw,
            cx + side * 748,
            cy,
            ang_in,
            106,
            (*GOLD_BRIGHT, 252),
            (*NAVY_DEEP, 255),
            outline_w=10,
        )
        draw_chevron(
            draw,
            cx + side * 562,
            cy,
            ang_in,
            88,
            (*WHITE_CRISP, 248),
            (*NAVY_DEEP, 255),
            outline_w=9,
        )

        draw_star4(draw, cx + side * 770, 196, 40, 12, (*GOLD_BRIGHT, 255), (*NAVY_DEEP, 255), 4)
        draw_star4(draw, cx + side * 620, 836, 30, 9, (*CYAN_GLOW, 255), (*NAVY_DEEP, 255), 3)

    r_outer = 408
    draw.ellipse(
        (cx - r_outer - 12, cy - r_outer - 12, cx + r_outer + 12, cy + r_outer + 12),
        fill=(4, 8, 22, 245),
    )
    draw.ellipse(
        (cx - r_outer, cy - r_outer, cx + r_outer, cy + r_outer),
        fill=(7, 13, 38, 252),
        outline=(*GOLD_WARM, 250),
        width=12,
    )
    draw.ellipse(
        (cx - r_outer + 22, cy - r_outer + 22, cx + r_outer - 22, cy + r_outer - 22),
        outline=(*CRIMSON_CORAL, 235),
        width=7,
    )
    draw.ellipse(
        (cx - r_outer + 38, cy - r_outer + 38, cx + r_outer - 38, cy + r_outer - 38),
        fill=(10, 18, 52, 248),
        outline=(*CYAN_COSMIC, 225),
        width=5,
    )
    for k in range(16):
        ang = (k / 16.0) * 2.0 * math.pi
        r0 = r_outer - 20
        r1 = r_outer - 4
        draw.line(
            [
                (cx + math.cos(ang) * r0, cy + math.sin(ang) * r0),
                (cx + math.cos(ang) * r1, cy + math.sin(ang) * r1),
            ],
            fill=(*GOLD_BRIGHT, 235) if k % 2 == 0 else (*CYAN_GLOW, 195),
            width=5 if k % 4 == 0 else 3,
        )

    emblem = extract_emblem_rgba((768, 768))
    if emblem is not None:
        ew, eh = emblem.size
        canvas.alpha_composite(emblem, (int(cx - ew * 0.5), int(cy - eh * 0.5)))

    for rx_r in (128, W - 128):
        for ry_r in (134, H - 134):
            draw_rivet(draw, rx_r, ry_r, r=11.0, outline_w=3)

    draw.rectangle((0, 0, W - 1, H - 1), outline=(*NAVY_DEEP, 255), width=26)
    draw.rectangle((22, 22, W - 23, H - 23), outline=(*GOLD_WARM, 245), width=10)
    draw.rectangle((40, 40, W - 41, H - 41), outline=(*CYAN_COSMIC, 195), width=4)

    out = canvas.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out = ImageEnhance.Sharpness(out).enhance(1.05)
    out.save(OUT_DIR / "apron.webp", "WEBP", **WEBP_KW)


def build_playfield_preview() -> None:
    """Downsample playfield.webp (2048x4096) to crisp 512x1024 playfield_preview.webp (< 60 KB)."""
    pf_path = OUT_DIR / "playfield.webp"
    if not pf_path.exists():
        return
    preview_path = OUT_DIR / "playfield_preview.webp"
    with Image.open(pf_path) as pf_im:
        preview = pf_im.convert("RGB").resize((512, 1024), Image.Resampling.LANCZOS)
    preview = ImageEnhance.Sharpness(preview).enhance(1.06)
    quality = 86
    while quality >= 50:
        preview.save(preview_path, "WEBP", quality=quality, method=6, sharp_yuv=True)
        if preview_path.stat().st_size < 58_000:
            break
        quality -= 4


def main() -> None:
    if not ART_DIR.is_dir():
        print(
            f"[space_cadet_textures] Note: optional reference art dir not found ({ART_DIR}); "
            "using standalone procedural starship layers. Set PINBALL_ART_DIR or PINBALL_ART_SOURCE_DIR "
            "to composite external source illustrations."
        )
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for legacy_png in OUT_DIR.glob("*.png"):
        legacy_png.unlink()

    build_backglass_translite()
    build_cabinet_sides()
    build_cabinet_front()
    build_apron()
    build_playfield_preview()

    for fname in (
        "backglass_translite.webp",
        "cabinet_sides.webp",
        "cabinet_front.webp",
        "apron.webp",
        "playfield_preview.webp",
    ):
        p = OUT_DIR / fname
        if not p.exists():
            continue
        with Image.open(p) as im:
            print(f"[space_cadet_textures] {fname}: {im.size[0]}x{im.size[1]} ({p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
