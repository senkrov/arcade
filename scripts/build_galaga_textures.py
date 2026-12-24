"""Build crisp, 2x-supersampled Sharp-YUV retro 1981 Galaga upright cabinet artwork
into `public/assets/textures/galaga/`:
  - marquee.webp       (2048x1024 -> 1024x512  LANCZOS) — Backlit angled top marquee
  - cabinet_sides.webp (2048x2048 -> 1024x1024 LANCZOS) — Dual Left/Right side art atlas (upright text on BOTH flanks!)
  - cabinet_front.webp (2048x2048 -> 1024x1024 LANCZOS) — Lower front panel around physical dual-slot coin door
  - bezel.webp         (2048x2048 -> 1024x1024 LANCZOS) — Smoked monitor bezel framing 3:4 CRT opening
  - control_panel.webp (2048x1024 -> 1024x512  LANCZOS) — Sloped control deck overlay (MOVE / FIRE / 1P / 2P)

100% path-portable and self-contained (zero external artwork files required).
"""

from __future__ import annotations

import math
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "public" / "assets" / "textures" / "galaga"

WEBP_KW = dict(quality=94, method=6, sharp_yuv=True)

# 1981 Galaga Arcade Cabinet Color Palette (cohesive with Space Cadet & Batman hall)
SPACE_BLACK = (5, 7, 18)
SPACE_NAVY = (10, 16, 42)
SPACE_INDIGO = (20, 28, 72)
CRIMSON = (232, 36, 52)
CRIMSON_BRIGHT = (255, 76, 86)
CRIMSON_DEEP = (132, 16, 28)
GOLD = (255, 198, 34)
GOLD_BRIGHT = (255, 236, 132)
GOLD_DEEP = (168, 108, 12)
CYAN = (34, 214, 255)
CYAN_GLOW = (146, 242, 255)
COBALT = (38, 102, 244)
EMERALD = (36, 224, 136)
WHITE = (246, 249, 255)
SLATE_DARK = (18, 22, 36)

# Shared Bezel CRT Opening Ratios (must match blender_scripts/galaga_cabinet.py 1:1!)
BEZEL_W_M = 0.616
BEZEL_H_M = 0.540
CRT_W_M = 0.373333  # Exact 224/288 = 7/9 aspect ratio at 0.480m height
CRT_H_M = 0.480000
HOLE_U0 = 0.5 - (CRT_W_M / BEZEL_W_M) * 0.5
HOLE_U1 = 0.5 + (CRT_W_M / BEZEL_W_M) * 0.5
HOLE_V0 = 0.5 - (CRT_H_M / BEZEL_H_M) * 0.5
HOLE_V1 = 0.5 + (CRT_H_M / BEZEL_H_M) * 0.5


def load_font(size: int, bold: bool = True, mono: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if mono:
        candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
        ]
    elif bold:
        candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ]
    else:
        candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        ]
    for p in candidates:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def make_vertical_gradient(w: int, h: int, top_rgb: tuple[int, int, int], bot_rgb: tuple[int, int, int]) -> Image.Image:
    t = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None, None]
    c0 = np.array(top_rgb, dtype=np.float32)[None, None, :]
    c1 = np.array(bot_rgb, dtype=np.float32)[None, None, :]
    arr = np.broadcast_to(c0 * (1.0 - t) + c1 * t, (h, w, 3)).clip(0, 255).astype(np.uint8)
    return Image.fromarray(arr, mode="RGB").convert("RGBA")


def add_radial_glow(
    img: Image.Image,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    color: tuple[int, int, int],
    strength: float = 0.55,
) -> Image.Image:
    w, h = img.size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    dist2 = ((xx - cx) / max(1.0, rx)) ** 2 + ((yy - cy) / max(1.0, ry)) ** 2
    falloff = np.exp(-dist2 * 2.1) * strength
    base = np.array(img, dtype=np.float32)
    for ch in range(3):
        base[:, :, ch] = np.clip(base[:, :, ch] + falloff * color[ch], 0.0, 255.0)
    return Image.fromarray(base.astype(np.uint8), mode="RGBA")


def draw_starfield(
    draw: ImageDraw.ImageDraw,
    w: int,
    h: int,
    seed: int = 1981,
    count: int = 160,
    x_bounds: tuple[int, int] | None = None,
    y_bounds: tuple[int, int] | None = None,
) -> None:
    rng = np.random.default_rng(seed)
    x0, x1 = x_bounds if x_bounds else (0, w)
    y0, y1 = y_bounds if y_bounds else (0, h)
    palette = [WHITE, CYAN_GLOW, GOLD_BRIGHT, (255, 130, 145), (160, 196, 255)]
    for _ in range(count):
        sx = float(rng.uniform(x0, x1))
        sy = float(rng.uniform(y0, y1))
        r = float(rng.choice([2.0, 2.5, 3.2, 4.2, 5.5], p=[0.42, 0.28, 0.18, 0.09, 0.03]))
        col = palette[int(rng.integers(0, len(palette)))]
        alpha = int(rng.integers(140, 255))
        draw.ellipse((sx - r, sy - r, sx + r, sy + r), fill=(*col, alpha))
        if r >= 4.0:
            arm = r * 2.4
            draw.line((sx - arm, sy, sx + arm, sy), fill=(*col, 175), width=2)
            draw.line((sx, sy - arm, sx, sy + arm), fill=(*col, 175), width=2)


# ---------------------------------------------------------------------------
# Crisp Pixel-Art Sprites (scaled cleanly to HiDPI for authentic Galaga icons!)
# ---------------------------------------------------------------------------
STARFIGHTER_PIXELS = [
    ".......W.......",
    ".......W.......",
    "......WWW......",
    "......WWW......",
    ".....WWRWW.....",
    "...B.WWRWW.B...",
    "...B.WWWWW.B...",
    "..RWWWWWWWWWR..",
    "..RWWBWWWBWWR..",
    ".WWWWWWWWWWWWW.",
    ".WWWRWWWWWRWWW.",
    ".WWWRWWWWWRWWW.",
    ".WW.W..W..W.WW.",
    ".W..W..W..W..W.",
    "....R.....R....",
]

BOSS_GALAGA_PIXELS = [
    ".....GGGGG.....",
    "....GGGGGGG....",
    "...GYYGGGYYG...",
    "..GGGGGGGGGGG..",
    ".GGBBGGGGGBBGG.",
    ".GGGGYYYYYGGGG.",
    ".GGGRRGGGRRGGG.",
    "..GGGGGGGGGGG..",
    ".BGGGGGGGGGGGB.",
    "BBBGG.GGG.GGBBB",
    "BB.GG.GGG.GG.BB",
    "...G...G...G...",
]

BUTTERFLY_PIXELS = [
    "..RR.......RR..",
    ".RRRR.....RRRR.",
    ".RYYRR...RRYYR.",
    "..RRRRRRRRRRR..",
    "...RRBBBBBRR...",
    "..RRRRRRRRRRR..",
    ".RR.RRBBBRR.RR.",
    "RR...RRRRR...RR",
    "......R.R......",
]

BEE_PIXELS = [
    ".....YYYYY.....",
    "....YYYYYYY....",
    "...YYBBBBBYY...",
    "..YYYYYYYYYYY..",
    ".CCYYRRRRRYYCC.",
    "CCCYYYYYYYYYCCC",
    ".CC.YYYYYYY.CC.",
    "....YY...YY....",
    "...Y.......Y...",
]

SPRITE_PALETTE = {
    "W": WHITE,
    "R": CRIMSON_BRIGHT,
    "B": COBALT,
    "C": CYAN,
    "G": EMERALD,
    "Y": GOLD,
}


def draw_pixel_sprite(
    img: Image.Image,
    rows: list[str],
    cx: float,
    cy: float,
    px_size: int,
    angle_deg: float = 0.0,
    glow_color: tuple[int, int, int] | None = None,
) -> None:
    gh = len(rows)
    gw = len(rows[0])
    pad = px_size * 4
    spr = Image.new("RGBA", (gw * px_size + pad * 2, gh * px_size + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(spr)
    for r, row in enumerate(rows):
        for c, ch in enumerate(row):
            col = SPRITE_PALETTE.get(ch)
            if col is None:
                continue
            x0 = pad + c * px_size
            y0 = pad + r * px_size
            d.rectangle((x0, y0, x0 + px_size - 1, y0 + px_size - 1), fill=(*col, 255))
    if glow_color is not None:
        glow = Image.new("RGBA", spr.size, (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        for r, row in enumerate(rows):
            for c, ch in enumerate(row):
                if ch in SPRITE_PALETTE:
                    x0 = pad + c * px_size
                    y0 = pad + r * px_size
                    gd.rectangle((x0, y0, x0 + px_size - 1, y0 + px_size - 1), fill=(*glow_color, 180))
        glow = glow.filter(ImageFilter.GaussianBlur(radius=px_size * 1.4))
        spr = Image.alpha_composite(glow, spr)
    if abs(angle_deg) > 1e-3:
        spr = spr.rotate(angle_deg, resample=Image.Resampling.BICUBIC, expand=True)
    img.alpha_composite(spr, (int(round(cx - spr.width * 0.5)), int(round(cy - spr.height * 0.5))))


def draw_galaga_logo(
    img: Image.Image,
    cx: float,
    cy: float,
    font_size: int,
    tracking: int = 12,
    tilt_deg: float = 0.0,
) -> None:
    """Render a bold, retro 1981 layered arcade GALAGA logo with deep cobalt extrusion,
    gold-to-crimson chrome gradient fill, crisp black bevel outline, and warm outer glow.
    """
    text = "GALAGA"
    font = load_font(font_size, bold=True)
    tmp = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    glyph_boxes = [tmp.textbbox((0, 0), ch, font=font) for ch in text]
    glyph_ws = [b[2] - b[0] for b in glyph_boxes]
    glyph_h = max(b[3] - b[1] for b in glyph_boxes)
    total_w = sum(glyph_ws) + tracking * (len(text) - 1)

    pad = int(font_size * 0.45)
    cw = total_w + pad * 2
    ch = glyph_h + pad * 2

    # 1. Soft neon red-gold halo
    halo = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    hd = ImageDraw.Draw(halo)
    x = pad
    for idx, ch_txt in enumerate(text):
        bx = glyph_boxes[idx]
        hd.text((x - bx[0], pad - bx[1]), ch_txt, font=font, fill=(*CRIMSON_BRIGHT, 220))
        x += glyph_ws[idx] + tracking
    halo = halo.filter(ImageFilter.GaussianBlur(radius=max(6, font_size // 12)))

    # 2. Deep 3D extruded cobalt-indigo bevel shadow
    extrude = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    ed = ImageDraw.Draw(extrude)
    depth = max(8, font_size // 13)
    for step in range(depth, 0, -1):
        t = step / depth
        col = (
            int(16 + (1.0 - t) * 42),
            int(34 + (1.0 - t) * 92),
            int(128 + (1.0 - t) * 116),
            255,
        )
        x = pad + step
        y_off = pad + int(step * 1.15)
        for idx, ch_txt in enumerate(text):
            bx = glyph_boxes[idx]
            ed.text(
                (x - bx[0], y_off - bx[1]),
                ch_txt,
                font=font,
                fill=col,
                stroke_width=max(4, font_size // 28),
                stroke_fill=(*SPACE_BLACK, 255),
            )
            x += glyph_ws[idx] + tracking

    # 3. Gradient face mask (bright gold top -> fiery crimson mid -> warm gold horizon sheen)
    mask = Image.new("L", (cw, ch), 0)
    md = ImageDraw.Draw(mask)
    x = pad
    for idx, ch_txt in enumerate(text):
        bx = glyph_boxes[idx]
        md.text((x - bx[0], pad - bx[1]), ch_txt, font=font, fill=255)
        x += glyph_ws[idx] + tracking

    grad = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    yy = np.linspace(0.0, 1.0, ch, dtype=np.float32)
    # Normalize within glyph vertical span [pad .. pad + glyph_h]
    gy = np.clip((yy - pad / ch) / max(1e-4, glyph_h / ch), 0.0, 1.0)
    arr = np.zeros((ch, cw, 4), dtype=np.uint8)
    for row in range(ch):
        t = float(gy[row])
        if t < 0.36:
            k = t / 0.36
            rgb = (
                int(GOLD_BRIGHT[0] * (1 - k) + GOLD[0] * k),
                int(GOLD_BRIGHT[1] * (1 - k) + GOLD[1] * k),
                int(GOLD_BRIGHT[2] * (1 - k) + GOLD[2] * k),
            )
        elif t < 0.62:
            k = (t - 0.36) / 0.26
            rgb = (
                int(GOLD[0] * (1 - k) + CRIMSON_BRIGHT[0] * k),
                int(GOLD[1] * (1 - k) + CRIMSON_BRIGHT[1] * k),
                int(GOLD[2] * (1 - k) + CRIMSON_BRIGHT[2] * k),
            )
        else:
            k = (t - 0.62) / 0.38
            rgb = (
                int(CRIMSON[0] * (1 - k) + CRIMSON_BRIGHT[0] * k),
                int(CRIMSON[1] * (1 - k) + GOLD[1] * 0.45 * k),
                int(CRIMSON[2] * (1 - k) + CRIMSON_BRIGHT[2] * k),
            )
        arr[row, :, 0] = rgb[0]
        arr[row, :, 1] = rgb[1]
        arr[row, :, 2] = rgb[2]
        arr[row, :, 3] = 255
    grad = Image.fromarray(arr, mode="RGBA")
    face = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    face.paste(grad, (0, 0), mask)

    # 4. Crisp outline + inner highlight rim
    outline = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    od = ImageDraw.Draw(outline)
    x = pad
    sw = max(4, font_size // 26)
    for idx, ch_txt in enumerate(text):
        bx = glyph_boxes[idx]
        od.text((x - bx[0], pad - bx[1]), ch_txt, font=font, fill=(0, 0, 0, 0), stroke_width=sw, stroke_fill=(*WHITE, 235))
        x += glyph_ws[idx] + tracking

    comp = Image.alpha_composite(halo, extrude)
    comp = Image.alpha_composite(comp, outline)
    comp = Image.alpha_composite(comp, face)

    if abs(tilt_deg) > 1e-3:
        comp = comp.rotate(tilt_deg, resample=Image.Resampling.BICUBIC, expand=True)

    img.alpha_composite(comp, (int(round(cx - comp.width * 0.5)), int(round(cy - comp.height * 0.5))))


def draw_striped_chevron_frame(draw: ImageDraw.ImageDraw, w: int, h: int, pad: int = 26) -> None:
    draw.rectangle((pad, pad, w - pad, h - pad), outline=(*GOLD, 245), width=10)
    draw.rectangle((pad + 18, pad + 18, w - pad - 18, h - pad - 18), outline=(*CRIMSON_BRIGHT, 235), width=7)
    draw.rectangle((pad + 34, pad + 34, w - pad - 34, h - pad - 34), outline=(*CYAN, 180), width=4)


# ---------------------------------------------------------------------------
# 1. Backlit Angled Marquee (`marquee.webp`: 2048x1024 -> 1024x512)
# ---------------------------------------------------------------------------
def build_marquee() -> None:
    w, h = 2048, 1024
    img = make_vertical_gradient(w, h, (8, 14, 48), (18, 10, 38))
    img = add_radial_glow(img, w * 0.50, h * 0.48, w * 0.44, h * 0.42, (255, 86, 62), strength=0.42)
    img = add_radial_glow(img, w * 0.16, h * 0.52, w * 0.20, h * 0.40, CYAN, strength=0.35)
    img = add_radial_glow(img, w * 0.84, h * 0.50, w * 0.20, h * 0.40, GOLD, strength=0.34)
    d = ImageDraw.Draw(img)

    # Dynamic diagonal laser speed ribbons behind logo
    for dy, col, thick in (
        (-130, (*COBALT, 165), 42),
        (-74, (*CYAN, 195), 26),
        (76, (*CRIMSON, 195), 32),
        (132, (*GOLD, 210), 22),
    ):
        d.line((70, h * 0.5 + dy + 88, w - 70, h * 0.5 + dy - 88), fill=col, width=thick)

    draw_starfield(d, w, h, seed=1981, count=200, x_bounds=(60, w - 60), y_bounds=(60, h - 60))

    # Flanking pixel-crisp Galaga icons: Boss Galaga (left) + Starfighter (right)
    draw_pixel_sprite(img, BOSS_GALAGA_PIXELS, 260, h * 0.50, px_size=18, angle_deg=-10, glow_color=EMERALD)
    draw_pixel_sprite(img, STARFIGHTER_PIXELS, w - 250, h * 0.50, px_size=17, angle_deg=24, glow_color=CYAN)

    # Subtle twin laser bolts streaking from Starfighter
    d = ImageDraw.Draw(img)
    for ox, oy in ((-105, -62), (-74, -84)):
        d.line((w - 250 + ox, h * 0.50 + oy, w - 250 + ox - 95, h * 0.50 + oy - 48), fill=(*GOLD_BRIGHT, 240), width=10)

    # Iconic bold GALAGA centerpiece logo
    draw_galaga_logo(img, w * 0.50, h * 0.45, font_size=268, tracking=14)

    # Bold high-contrast retro badge below logo (large crisp text, zero micro-text)
    badge_font = load_font(54, bold=True, mono=True)
    badge_txt = "STARFIGHTER  •  1981"
    bb = d.textbbox((0, 0), badge_txt, font=badge_font)
    bw = bb[2] - bb[0]
    bh = bb[3] - bb[1]
    bx = (w - bw) * 0.5
    by = h * 0.77
    d.rounded_rectangle((bx - 42, by - 14, bx + bw + 42, by + bh + 22), radius=18, fill=(8, 12, 30, 210), outline=(*CYAN, 220), width=5)
    d.text((bx - bb[0], by - bb[1]), badge_txt, font=badge_font, fill=(*GOLD_BRIGHT, 255))

    draw_striped_chevron_frame(d, w, h, pad=22)

    out = img.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out.save(OUT_DIR / "marquee.webp", format="WEBP", **WEBP_KW)


# ---------------------------------------------------------------------------
# 2. Dual-Flank Side Art Atlas (`cabinet_sides.webp`: 2048x2048 -> 1024x1024)
#    Left half  [0..1024]    = Left side of cabinet  (back=left, front=right)
#    Right half [1024..2048] = Right side of cabinet (front=left, back=right)
#    BOTH halves render GALAGA text strictly upright & left-to-right!
# ---------------------------------------------------------------------------
def _render_single_side_panel(front_on_right: bool) -> Image.Image:
    w, h = 1024, 2048
    img = make_vertical_gradient(w, h, (8, 14, 42), (5, 7, 18))
    front_x = w * (0.82 if front_on_right else 0.18)
    back_x = w * (0.12 if front_on_right else 0.88)
    img = add_radial_glow(img, w * 0.50, h * 0.34, w * 0.45, h * 0.24, CRIMSON, strength=0.32)
    img = add_radial_glow(img, front_x, h * 0.58, w * 0.38, h * 0.25, CYAN, strength=0.28)
    d = ImageDraw.Draw(img)

    draw_starfield(d, w, h, seed=2081 if front_on_right else 2082, count=140, x_bounds=(40, w - 40), y_bounds=(60, h - 60))

    # Sweeping 1981 geometric arcade racing stripes rising from base toward upper marquee
    dir_sign = 1.0 if front_on_right else -1.0
    stripe_specs = [
        (0, (*CRIMSON, 235), 76),
        (90, (*GOLD, 240), 46),
        (152, (*CYAN, 225), 34),
    ]
    for offset, col, width_px in stripe_specs:
        p0 = (back_x - dir_sign * 40, h * 0.90 - offset)
        p1 = (w * 0.50, h * 0.62 - offset * 0.95)
        p2 = (front_x + dir_sign * 90, h * 0.16 - offset * 0.7)
        d.line([p0, p1, p2], fill=col, width=width_px, joint="curve")

    # Crisp dark bevel border accents along top/bottom margins
    d.rectangle((28, 34, w - 28, h - 34), outline=(*GOLD, 165), width=8)
    d.rectangle((46, 52, w - 46, h - 52), outline=(*CRIMSON, 175), width=5)

    # Heroic Starfighter banking upward toward the cabinet front
    ship_angle = -28 if front_on_right else 28
    draw_pixel_sprite(img, STARFIGHTER_PIXELS, w * 0.50, h * 0.56, px_size=26, angle_deg=ship_angle, glow_color=CYAN)

    # Escort Boss Galaga + Butterflies swooping near top marquee region
    draw_pixel_sprite(img, BOSS_GALAGA_PIXELS, w * (0.42 if front_on_right else 0.58), h * 0.22, px_size=18, angle_deg=-8 if front_on_right else 8, glow_color=EMERALD)
    draw_pixel_sprite(img, BUTTERFLY_PIXELS, w * (0.64 if front_on_right else 0.36), h * 0.34, px_size=14, angle_deg=12 if front_on_right else -12, glow_color=CRIMSON_BRIGHT)
    draw_pixel_sprite(img, BEE_PIXELS, w * (0.30 if front_on_right else 0.70), h * 0.36, px_size=13, angle_deg=-14 if front_on_right else 14, glow_color=GOLD)

    # Bold upright GALAGA crest centered cleanly inside the lower cabinet flank (Z_BACK..Z_FRONT_LOWER spans ~78% of depth)
    # so both 'G' and the final 'A' have generous margin before the crimson front T-molding on BOTH flanks!
    logo_cx = w * (0.39 if front_on_right else 0.61)
    draw_galaga_logo(img, logo_cx, h * 0.78, font_size=114, tracking=5, tilt_deg=-4 if front_on_right else 4)

    return img


def build_cabinet_sides() -> None:
    atlas = Image.new("RGBA", (2048, 2048), (*SPACE_BLACK, 255))
    left_panel = _render_single_side_panel(front_on_right=True)
    right_panel = _render_single_side_panel(front_on_right=False)
    atlas.paste(left_panel, (0, 0))
    atlas.paste(right_panel, (1024, 0))

    out = atlas.convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)
    out.save(OUT_DIR / "cabinet_sides.webp", format="WEBP", **WEBP_KW)


# ---------------------------------------------------------------------------
# 3. Lower Front Panel (`cabinet_front.webp`: 2048x2048 -> 1024x1024)
#    Frames the centered physical 3D dual-slot coin door cleanly
# ---------------------------------------------------------------------------
def build_cabinet_front() -> None:
    w, h = 2048, 2048
    img = make_vertical_gradient(w, h, (11, 17, 44), (5, 7, 16))
    img = add_radial_glow(img, w * 0.50, h * 0.16, w * 0.42, h * 0.16, CRIMSON, strength=0.34)
    d = ImageDraw.Draw(img)

    draw_starfield(d, w, h, seed=1983, count=110, x_bounds=(90, w - 90), y_bounds=(70, h - 220))

    # Twin symmetrical vertical racing stripes framing the physical coin door
    for side in (-1, 1):
        cx = w * 0.5
        for dist, col, thick in (
            (860, (*CRIMSON, 235), 44),
            (795, (*GOLD, 240), 22),
            (748, (*CYAN, 200), 14),
        ):
            x = cx + side * dist
            d.line((x, 76, x, h - 240), fill=col, width=thick)

    # Top emblem strip (cleanly above coin door at y=0..18%)
    draw_galaga_logo(img, w * 0.50, h * 0.125, font_size=144, tracking=10)
    d = ImageDraw.Draw(img)

    # Subtle recessed frame outline behind physical coin door
    d.rounded_rectangle((w * 0.25, h * 0.26, w * 0.75, h * 0.73), radius=24, fill=(6, 9, 20, 235), outline=(*GOLD, 160), width=8)

    # Dark brushed metallic kickplate along bottom 14%
    kick_y = int(h * 0.85)
    d.rectangle((0, kick_y, w, h), fill=(14, 17, 28, 255))
    d.line((0, kick_y, w, kick_y), fill=(*CRIMSON, 235), width=14)
    d.line((0, kick_y + 18, w, kick_y + 18), fill=(*GOLD, 210), width=6)

    # Outer border frame
    d.rectangle((26, 26, w - 26, h - 26), outline=(*GOLD, 185), width=10)

    out = img.convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)
    out.save(OUT_DIR / "cabinet_front.webp", format="WEBP", **WEBP_KW)


# ---------------------------------------------------------------------------
# 4. Smoked Monitor Bezel (`bezel.webp`: 2048x2048 -> 1024x1024)
#    Frames the central 3:4 CRT viewport hole with authentic Galaga cockpit art
# ---------------------------------------------------------------------------
def build_bezel() -> None:
    w, h = 2048, 2048
    img = make_vertical_gradient(w, h, (8, 12, 28), (5, 7, 18))
    d = ImageDraw.Draw(img)

    # Exact central CRT hole coordinates in pixels
    hx0 = int(round(HOLE_U0 * w))
    hx1 = int(round(HOLE_U1 * w))
    hy0 = int(round(HOLE_V0 * h))
    hy1 = int(round(HOLE_V1 * h))

    # Subtle deep-space wing glow on left & right bezel columns
    img = add_radial_glow(img, hx0 * 0.5, h * 0.50, hx0 * 0.75, h * 0.42, COBALT, strength=0.35)
    img = add_radial_glow(img, (hx1 + w) * 0.5, h * 0.50, (w - hx1) * 0.75, h * 0.42, CRIMSON, strength=0.32)
    d = ImageDraw.Draw(img)

    draw_starfield(d, w, h, seed=1984, count=120, x_bounds=(24, hx0 - 24), y_bounds=(80, h - 80))
    draw_starfield(d, w, h, seed=1985, count=120, x_bounds=(hx1 + 24, w - 24), y_bounds=(80, h - 80))

    # Left bezel wing: Classic Galaga scoring totem (large crisp icons + bold points!)
    lx = hx0 * 0.5
    score_font = load_font(52, bold=True, mono=True)
    header_font = load_font(44, bold=True, mono=True)

    hdr_l = "SCORE"
    hb = d.textbbox((0, 0), hdr_l, font=header_font)
    d.text((lx - (hb[2] - hb[0]) * 0.5, 190), hdr_l, font=header_font, fill=(*GOLD_BRIGHT, 255))
    d.line((52, 254, hx0 - 52, 254), fill=(*CRIMSON_BRIGHT, 230), width=6)

    for rows, pts, cy_icon, glow_c in (
        (BOSS_GALAGA_PIXELS, "400", 470, EMERALD),
        (BUTTERFLY_PIXELS, "160", 980, CRIMSON_BRIGHT),
        (BEE_PIXELS, "100", 1480, GOLD),
    ):
        draw_pixel_sprite(img, rows, lx, cy_icon, px_size=13, glow_color=glow_c)
        d = ImageDraw.Draw(img)
        tb = d.textbbox((0, 0), pts, font=score_font)
        d.text((lx - (tb[2] - tb[0]) * 0.5, cy_icon + 120), pts, font=score_font, fill=(*CYAN_GLOW, 255))

    # Right bezel wing: Iconic Galaga Tractor Beam Capture -> Dual Fighter rescue visual!
    rx = (hx1 + w) * 0.5
    hdr_r = "DUAL"
    hb2 = d.textbbox((0, 0), hdr_r, font=header_font)
    d.text((rx - (hb2[2] - hb2[0]) * 0.5, 190), hdr_r, font=header_font, fill=(*GOLD_BRIGHT, 255))
    d.line((hx1 + 52, 254, w - 52, 254), fill=(*CYAN, 230), width=6)

    # Top: Boss Galaga projecting shimmering cyan/blue tractor beam rings
    draw_pixel_sprite(img, BOSS_GALAGA_PIXELS, rx, 440, px_size=13, glow_color=EMERALD)
    d = ImageDraw.Draw(img)
    for ring_i in range(6):
        ry = 560 + ring_i * 58
        half_span = 44 + ring_i * 18
        col = CYAN if ring_i % 2 == 0 else COBALT
        d.arc((rx - half_span, ry - 22, rx + half_span, ry + 22), start=10, end=170, fill=(*col, 230), width=9)

    # Bottom: Rescued Twin Starfighter emblem!
    draw_pixel_sprite(img, STARFIGHTER_PIXELS, rx - 76, 1340, px_size=10, glow_color=CYAN)
    draw_pixel_sprite(img, STARFIGHTER_PIXELS, rx + 76, 1340, px_size=10, glow_color=CYAN)
    d = ImageDraw.Draw(img)
    dual_txt = "2X FIRE"
    db = d.textbbox((0, 0), dual_txt, font=header_font)
    d.text((rx - (db[2] - db[0]) * 0.5, 1515), dual_txt, font=header_font, fill=(*CRIMSON_BRIGHT, 255))

    # Crisp double-rule neon cockpit border framing the outer bezel AND the inner CRT cutout
    d.rectangle((22, 22, w - 22, h - 22), outline=(*COBALT, 220), width=10)
    d.rectangle((38, 38, w - 38, h - 38), outline=(*CRIMSON, 210), width=5)

    # Inner CRT hole frame (clean pinstripe border right outside [hx0..hx1, hy0..hy1])
    d.rectangle((hx0 - 20, hy0 - 20, hx1 + 20, hy1 + 20), outline=(*GOLD, 240), width=8)
    d.rectangle((hx0 - 8, hy0 - 8, hx1 + 8, hy1 + 8), outline=(*CRIMSON_BRIGHT, 245), width=6)
    d.rectangle((hx0, hy0, hx1, hy1), fill=(4, 5, 10, 255))

    out = img.convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)
    out.save(OUT_DIR / "bezel.webp", format="WEBP", **WEBP_KW)


# ---------------------------------------------------------------------------
# 5. Sloped Control Panel Overlay (`control_panel.webp`: 2048x1024 -> 1024x512)
#    Aligned 1:1 with Joystick_Pivot, FireButton_Cap, and 1P/2P Start buttons!
# ---------------------------------------------------------------------------
def build_control_panel() -> None:
    w, h = 2048, 1024
    img = make_vertical_gradient(w, h, (11, 16, 44), (6, 9, 24))
    d = ImageDraw.Draw(img)

    # Classic sweeping Galaga control deck horizontal speed stripes
    for y_band, col, thick in (
        (110, (*CRIMSON, 235), 42),
        (162, (*GOLD, 240), 22),
        (198, (*CYAN, 210), 14),
        (h - 92, (*CRIMSON, 230), 30),
        (h - 52, (*GOLD, 235), 16),
    ):
        d.line((44, y_band, w - 44, y_band), fill=col, width=thick)

    # Outer frame border
    d.rectangle((24, 24, w - 24, h - 24), outline=(*GOLD, 230), width=10)
    d.rectangle((42, 42, w - 42, h - 42), outline=(*CYAN, 180), width=5)

    # Left Zone: Joystick_Pivot ring centered at u = 0.2565, v = 0.515
    jx = int(round(0.2565 * w))
    jy = int(round(0.515 * h))
    d.ellipse((jx - 160, jy - 160, jx + 160, jy + 160), fill=(8, 12, 30, 240), outline=(*CYAN, 240), width=12)
    d.ellipse((jx - 122, jy - 122, jx + 122, jy + 122), outline=(*GOLD, 220), width=6)

    # Bold directional left/right chevrons flanking joystick
    for side in (-1, 1):
        cx = jx + side * 230
        pts = [
            (cx + side * 46, jy),
            (cx - side * 26, jy - 52),
            (cx - side * 26, jy + 52),
        ]
        d.polygon(pts, fill=(*GOLD_BRIGHT, 245), outline=(*CRIMSON, 255))

    label_font = load_font(76, bold=True)
    small_font = load_font(56, bold=True)

    move_txt = "MOVE"
    mb = d.textbbox((0, 0), move_txt, font=label_font)
    d.text((jx - (mb[2] - mb[0]) * 0.5, jy + 185), move_txt, font=label_font, fill=(*WHITE, 255))

    # Right-Center Zone: FireButton_Cap burst ring centered at u = 0.646, v = 0.515
    fx = int(round(0.646 * w))
    fy = int(round(0.515 * h))
    # Starburst accent rays around fire button
    for k in range(12):
        ang = (k / 12.0) * math.tau
        r0 = 135
        r1 = 195 if k % 2 == 0 else 165
        d.line(
            (fx + math.cos(ang) * r0, fy + math.sin(ang) * r0, fx + math.cos(ang) * r1, fy + math.sin(ang) * r1),
            fill=(*GOLD_BRIGHT, 235),
            width=10,
        )
    d.ellipse((fx - 134, fy - 134, fx + 134, fy + 134), fill=(26, 8, 16, 245), outline=(*CRIMSON_BRIGHT, 250), width=12)

    fire_txt = "FIRE"
    fb = d.textbbox((0, 0), fire_txt, font=label_font)
    d.text((fx - (fb[2] - fb[0]) * 0.5, fy + 185), fire_txt, font=label_font, fill=(*GOLD_BRIGHT, 255))

    # Upper-Right Zone: 1P & 2P Start button rings (u = 0.808, u = 0.899, v = 0.285)
    for u_btn, lbl in ((0.808, "1P"), (0.899, "2P")):
        bx = int(round(u_btn * w))
        by = int(round(0.285 * h))
        d.ellipse((bx - 64, by - 64, bx + 64, by + 64), fill=(10, 14, 32, 245), outline=(*WHITE, 225), width=8)
        lb = d.textbbox((0, 0), lbl, font=small_font)
        d.text((bx - (lb[2] - lb[0]) * 0.5, by + 78), lbl, font=small_font, fill=(*CYAN_GLOW, 255))

    # Subtle centered crest badge between Move and Fire
    draw_pixel_sprite(img, STARFIGHTER_PIXELS, w * 0.455, h * 0.50, px_size=12, glow_color=CYAN)

    out = img.convert("RGB").resize((1024, 512), Image.Resampling.LANCZOS)
    out.save(OUT_DIR / "control_panel.webp", format="WEBP", **WEBP_KW)


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    build_marquee()
    build_cabinet_sides()
    build_cabinet_front()
    build_bezel()
    build_control_panel()

    total = 0
    for fn in ("marquee.webp", "cabinet_sides.webp", "cabinet_front.webp", "bezel.webp", "control_panel.webp"):
        sz = (OUT_DIR / fn).stat().st_size
        total += sz
        print(f"  {fn:20s} {sz / 1024:6.1f} KB")
    print(f"Generated 5 Galaga textures in {OUT_DIR} ({total / 1024:.1f} KB total)")


if __name__ == "__main__":
    main()
