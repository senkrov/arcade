"""Build crisp, 2x-supersampled Sharp-YUV Upright Casino-Arcade Video Poker cabinet artwork
into `public/assets/textures/video_poker/`:
  - marquee.webp       (2048x1024 -> 1024x512  LANCZOS) — Backlit ROYAL DRAW • VIDEO POKER marquee
  - cabinet_sides.webp (2048x2048 -> 1024x1024 LANCZOS) — Dual Left/Right emerald & gold suit-ribbon atlas
  - cabinet_front.webp (2048x2048 -> 1024x1024 LANCZOS) — Lower front panel around dual-slot 25c coin door
  - bezel.webp         (2048x2048 -> 1024x1024 LANCZOS) — Casino-gold monitor bezel framing 4:3 CRT opening
  - control_panel.webp (2048x1024 -> 1024x512  LANCZOS) — Sloped button deck legends (HOLD 1..5 / CASH / BET / DEAL)

100% path-portable and self-contained (zero micro-text; bold arcade cap heights).
"""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "public" / "assets" / "textures" / "video_poker"

WEBP_KW = dict(quality=94, method=6, sharp_yuv=True)

EMERALD_DARK = (4, 34, 24)
EMERALD_MID = (8, 66, 46)
EMERALD_BRIGHT = (16, 185, 129)
COBALT_DEEP = (6, 20, 86)
COBALT_BRIGHT = (28, 78, 216)
GOLD_BRIGHT = (254, 240, 138)
GOLD = (250, 204, 21)
GOLD_DEEP = (146, 92, 14)
CRIMSON = (206, 28, 42)
CRIMSON_DARK = (112, 14, 24)
OBSIDIAN = (10, 14, 22)
CREAM = (252, 250, 240)

# Shared Bezel 4:3 Landscape CRT Opening Ratios (matches blender_scripts/video_poker_cabinet.py 1:1!)
BEZEL_W_M = 0.616
BEZEL_H_M = 0.540
CRT_W_M = 0.480000
CRT_H_M = 0.360000
HOLE_U0 = 0.5 - (CRT_W_M / BEZEL_W_M) * 0.5
HOLE_U1 = 0.5 + (CRT_W_M / BEZEL_W_M) * 0.5
HOLE_V0 = 0.5 - (CRT_H_M / BEZEL_H_M) * 0.5
HOLE_V1 = 0.5 + (CRT_H_M / BEZEL_H_M) * 0.5


def load_font(size: int, mono: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if mono:
        candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
        ]
    else:
        candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ]
    for p in candidates:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def make_vertical_gradient(
    w: int, h: int, top_rgb: tuple[int, int, int], bot_rgb: tuple[int, int, int]
) -> Image.Image:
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
    strength: float = 0.50,
) -> Image.Image:
    w, h = img.size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    dist2 = ((xx - cx) / max(1.0, rx)) ** 2 + ((yy - cy) / max(1.0, ry)) ** 2
    falloff = np.exp(-dist2 * 2.1) * strength
    base = np.array(img, dtype=np.float32)
    for ch in range(3):
        base[:, :, ch] = np.clip(base[:, :, ch] + falloff * color[ch], 0.0, 255.0)
    return Image.fromarray(base.astype(np.uint8), mode="RGBA")


def draw_suit_emblem(
    draw: ImageDraw.ImageDraw,
    suit: str,
    cx: float,
    cy: float,
    r: float,
    fill: tuple[int, int, int, int],
) -> None:
    if suit == "D":
        draw.polygon(
            [(cx, cy - r * 1.15), (cx + r * 0.88, cy), (cx, cy + r * 1.15), (cx - r * 0.88, cy)],
            fill=fill,
        )
    elif suit == "H":
        lr = r * 0.54
        draw.ellipse((cx - r * 0.96, cy - r * 0.92, cx + 0.04 * r, cy + 0.08 * r), fill=fill)
        draw.ellipse((cx - 0.04 * r, cy - r * 0.92, cx + r * 0.96, cy + 0.08 * r), fill=fill)
        draw.polygon(
            [(cx - r * 0.94, cy - r * 0.24), (cx + r * 0.94, cy - r * 0.24), (cx, cy + r * 1.08)],
            fill=fill,
        )
        _ = lr
    elif suit == "S":
        draw.ellipse((cx - r * 0.92, cy - r * 0.16, cx + 0.04 * r, cy + r * 0.76), fill=fill)
        draw.ellipse((cx - 0.04 * r, cy - r * 0.16, cx + r * 0.92, cy + r * 0.76), fill=fill)
        draw.polygon(
            [(cx - r * 0.90, cy + r * 0.16), (cx + r * 0.90, cy + r * 0.16), (cx, cy - r * 1.10)],
            fill=fill,
        )
        draw.polygon(
            [
                (cx - r * 0.16, cy + r * 0.45),
                (cx + r * 0.16, cy + r * 0.45),
                (cx + r * 0.36, cy + r * 1.10),
                (cx - r * 0.36, cy + r * 1.10),
            ],
            fill=fill,
        )
    else:
        lr = r * 0.48
        draw.ellipse((cx - lr, cy - r * 0.96, cx + lr, cy - r * 0.96 + lr * 2), fill=fill)
        draw.ellipse((cx - r * 0.95, cy - r * 0.32, cx - r * 0.95 + lr * 2, cy - r * 0.32 + lr * 2), fill=fill)
        draw.ellipse((cx + r * 0.95 - lr * 2, cy - r * 0.32, cx + r * 0.95, cy - r * 0.32 + lr * 2), fill=fill)
        draw.polygon(
            [
                (cx - r * 0.16, cy + r * 0.22),
                (cx + r * 0.16, cy + r * 0.22),
                (cx + r * 0.38, cy + r * 1.10),
                (cx - r * 0.38, cy + r * 1.10),
            ],
            fill=fill,
        )


def draw_royal_card_fan(draw: ImageDraw.ImageDraw, cx: float, cy: float, scale: float = 1.0) -> None:
    cards = [
        ("10", "S", -36, -18),
        ("J", "H", -18, -9),
        ("Q", "C", 0, 0),
        ("K", "D", 18, 9),
        ("A", "S", 36, 18),
    ]
    cw = int(124 * scale)
    ch = int(174 * scale)
    font_r = load_font(max(18, int(36 * scale)))

    for rank, suit, dx_raw, rot_deg in cards:
        card_img = Image.new("RGBA", (cw + 16, ch + 16), (0, 0, 0, 0))
        cd = ImageDraw.Draw(card_img)
        cd.rounded_rectangle((8, 8, 8 + cw, 8 + ch), radius=int(14 * scale), fill=(*CREAM, 255), outline=(*GOLD_DEEP, 255), width=max(2, int(4 * scale)))
        ink = (*CRIMSON, 255) if suit in ("H", "D") else (*OBSIDIAN, 255)
        cd.text((8 + int(12 * scale), 8 + int(8 * scale)), rank, font=font_r, fill=ink)
        draw_suit_emblem(cd, suit, 8 + cw * 0.54, 8 + ch * 0.58, 28 * scale, ink)
        rotated = card_img.rotate(-rot_deg, resample=Image.Resampling.BICUBIC, expand=True)
        px = int(cx + dx_raw * scale * 2.4 - rotated.width * 0.5)
        py = int(cy + abs(rot_deg) * scale * 0.85 - rotated.height * 0.5)
        draw._image.alpha_composite(rotated, (px, py))


def build_marquee() -> None:
    W, H = 2048, 1024
    img = make_vertical_gradient(W, H, COBALT_DEEP, EMERALD_DARK)
    img = add_radial_glow(img, W * 0.5, H * 0.48, W * 0.44, H * 0.48, GOLD, strength=0.38)
    img = add_radial_glow(img, W * 0.5, H * 0.52, W * 0.30, H * 0.34, EMERALD_BRIGHT, strength=0.28)
    draw = ImageDraw.Draw(img)

    # Double brass-gold casino marquee frame
    draw.rounded_rectangle((28, 28, W - 28, H - 28), radius=34, outline=(*GOLD, 255), width=16)
    draw.rounded_rectangle((54, 54, W - 54, H - 54), radius=24, outline=(*CRIMSON, 255), width=10)

    # Left & Right Royal Card Fans framed cleanly outside title lettering
    draw_royal_card_fan(draw, 220, H * 0.50, scale=1.08)
    draw_royal_card_fan(draw, W - 220, H * 0.50, scale=1.08)

    # Bold Hero Title
    font_top = load_font(82)
    font_hero = load_font(152)
    font_sub = load_font(70)

    draw.text((W * 0.5, 168), "ROYAL DRAW", font=font_top, fill=(*GOLD_BRIGHT, 255), anchor="mm")

    # Drop shadow + gold hero lettering
    draw.text((W * 0.5 + 8, 444 + 9), "VIDEO POKER", font=font_hero, fill=(*CRIMSON_DARK, 255), anchor="mm")
    draw.text((W * 0.5, 444), "VIDEO POKER", font=font_hero, fill=(*GOLD, 255), anchor="mm", stroke_width=6, stroke_fill=(*CREAM, 255))

    # Bottom crimson-gold ribbon (generous width so text sits cleanly inside pill)
    draw.rounded_rectangle((320, 668, W - 320, 810), radius=26, fill=(*CRIMSON, 255), outline=(*GOLD_BRIGHT, 255), width=7)
    draw.text((W * 0.5, 739), "MULTI-GAME  •  JACKS OR BETTER", font=load_font(62), fill=(*CREAM, 255), anchor="mm")

    out = img.resize((1024, 512), Image.Resampling.LANCZOS).convert("RGB")
    out.save(OUT_DIR / "marquee.webp", "WEBP", **WEBP_KW)


def build_bezel() -> None:
    W, H = 2048, 2048
    img = make_vertical_gradient(W, H, (8, 24, 22), (4, 10, 18))
    draw = ImageDraw.Draw(img)

    hx0 = int(HOLE_U0 * W)
    hx1 = int(HOLE_U1 * W)
    hy0 = int(HOLE_V0 * H)
    hy1 = int(HOLE_V1 * H)

    # Outer gold pinstripe + CRT surround collar
    draw.rectangle((22, 22, W - 22, H - 22), outline=(*GOLD, 255), width=10)
    draw.rectangle((hx0 - 18, hy0 - 18, hx1 + 18, hy1 + 18), outline=(*GOLD_BRIGHT, 255), width=12)
    draw.rectangle((hx0 - 34, hy0 - 34, hx1 + 34, hy1 + 34), outline=(*CRIMSON, 255), width=8)

    # Top header bar above 4:3 CRT opening (y in 0..hy0 ~ 341px -> ~170px @ 1024)
    font_top = load_font(86)
    font_sub = load_font(58)
    draw.text((W * 0.5, 130), "ROYAL FLUSH  •  4000", font=font_top, fill=(*GOLD_BRIGHT, 255), anchor="mm")
    draw.text((W * 0.5, 242), "5 COINS MAX BET  •  9 / 6 PAY", font=font_sub, fill=(*EMERALD_BRIGHT, 255), anchor="mm")

    # Left & Right vertical suit pillars flanking CRT opening
    suits = ["S", "H", "C", "D"]
    for idx, s in enumerate(suits):
        sy = hy0 + 165 + idx * 340
        col = (*CRIMSON, 255) if s in ("H", "D") else (*GOLD, 255)
        draw_suit_emblem(draw, s, hx0 * 0.5, sy, 48, col)
        draw_suit_emblem(draw, s, hx1 + (W - hx1) * 0.5, sy, 48, col)

    # Bottom instruction bar below 4:3 CRT opening (y in hy1..H ~ 1707..2048)
    draw.rounded_rectangle((220, hy1 + 78, W - 220, H - 78), radius=24, fill=(*COBALT_DEEP, 255), outline=(*GOLD, 255), width=8)
    draw.text((W * 0.5, hy1 + 148), "TOUCH CARDS OR PRESS 1-5 TO HOLD", font=font_sub, fill=(*CREAM, 255), anchor="mm")
    draw.text((W * 0.5, hy1 + 228), "100 CREDIT BUY-IN  •  CASH OUT ANYTIME", font=font_sub, fill=(*GOLD_BRIGHT, 255), anchor="mm")

    # Dark mask inside CRT opening
    draw.rectangle((hx0, hy0, hx1, hy1), fill=(*OBSIDIAN, 255))

    out = img.resize((1024, 1024), Image.Resampling.LANCZOS).convert("RGB")
    out.save(OUT_DIR / "bezel.webp", "WEBP", **WEBP_KW)


def build_control_panel() -> None:
    W, H = 2048, 1024
    img = make_vertical_gradient(W, H, (6, 44, 32), (4, 22, 18))
    draw = ImageDraw.Draw(img)

    draw.rounded_rectangle((20, 20, W - 20, H - 20), radius=28, outline=(*GOLD, 255), width=10)
    draw.line((44, int(H * 0.54), W - 44, int(H * 0.54)), fill=(*GOLD_DEEP, 255), width=6)

    font_lbl_top = load_font(46)
    font_lbl_bot = load_font(44)

    # Upper row: HOLD 1..5 labels cleanly above button collars (v=0.340)
    hold_u = [0.140, 0.320, 0.500, 0.680, 0.860]
    for i, u in enumerate(hold_u):
        cx = u * W
        draw.text((cx, H * 0.115), f"HOLD {i + 1}", font=font_lbl_top, fill=(*GOLD_BRIGHT, 255), anchor="mm")

    # Lower row: CASH OUT / BET ONE / MAX BET / DEAL-DRAW labels (v=0.725)
    lower_specs = [
        (0.165, "CASH OUT", EMERALD_BRIGHT),
        (0.385, "BET ONE", GOLD_BRIGHT),
        (0.600, "MAX BET", (255, 130, 140)),
        (0.825, "DEAL / DRAW", GOLD),
    ]
    for u, text, col in lower_specs:
        draw.text((u * W, H * 0.922), text, font=font_lbl_bot, fill=(*col, 255), anchor="mm")

    out = img.resize((1024, 512), Image.Resampling.LANCZOS).convert("RGB")
    out.save(OUT_DIR / "control_panel.webp", "WEBP", **WEBP_KW)


def build_cabinet_front() -> None:
    W, H = 2048, 2048
    img = make_vertical_gradient(W, H, EMERALD_MID, EMERALD_DARK)
    draw = ImageDraw.Draw(img)

    draw.rounded_rectangle((36, 36, W - 36, H - 36), radius=36, outline=(*GOLD, 255), width=14)
    draw.rounded_rectangle((68, 68, W - 68, H - 68), radius=24, outline=(*COBALT_BRIGHT, 255), width=8)

    # Top banner above physical 3D coin door
    font_hdr = load_font(92)
    draw.text((W * 0.5, 220), "25¢  DRAW POKER", font=font_hdr, fill=(*GOLD_BRIGHT, 255), anchor="mm")

    # Four corner suit medallions
    corners = [("S", 230, 230), ("H", W - 230, 230), ("D", 230, H - 230), ("C", W - 230, H - 230)]
    for s, cx, cy in corners:
        col = (*CRIMSON, 255) if s in ("H", "D") else (*GOLD, 255)
        draw_suit_emblem(draw, s, cx, cy, 72, col)

    # Lower badge below coin door
    font_bot = load_font(84)
    draw.text((W * 0.5, H - 220), "JACKS OR BETTER", font=font_bot, fill=(*CREAM, 255), anchor="mm")

    out = img.resize((1024, 1024), Image.Resampling.LANCZOS).convert("RGB")
    out.save(OUT_DIR / "cabinet_front.webp", "WEBP", **WEBP_KW)


def build_cabinet_sides() -> None:
    W, H = 2048, 2048
    img = make_vertical_gradient(W, H, EMERALD_MID, EMERALD_DARK)
    draw = ImageDraw.Draw(img)

    font_big = load_font(104)
    font_med = load_font(68)

    # Dual atlas: Left flank [0..1024], Right flank [1024..2048]
    for half in range(2):
        x0 = half * 1024
        xc = x0 + 512

        # Diagonal gold & crimson casino stripes
        draw.polygon(
            [(x0 + 80, H - 180), (x0 + 944, H - 640), (x0 + 944, H - 510), (x0 + 80, H - 50)],
            fill=(*GOLD, 255),
        )
        draw.polygon(
            [(x0 + 80, H - 330), (x0 + 944, H - 790), (x0 + 944, H - 670), (x0 + 80, H - 210)],
            fill=(*CRIMSON, 255),
        )
        draw.polygon(
            [(x0 + 80, H - 460), (x0 + 944, H - 920), (x0 + 944, H - 815), (x0 + 80, H - 355)],
            fill=(*COBALT_BRIGHT, 255),
        )

        # Royal Card Fan centerpiece
        draw_royal_card_fan(draw, xc, 780, scale=1.35)

        # Bold upright typography on BOTH flanks
        draw.text((xc + 5, 345), "ROYAL", font=font_big, fill=(*OBSIDIAN, 255), anchor="mm")
        draw.text((xc, 340), "ROYAL", font=font_big, fill=(*GOLD_BRIGHT, 255), anchor="mm")
        draw.text((xc + 5, 465), "POKER", font=font_big, fill=(*OBSIDIAN, 255), anchor="mm")
        draw.text((xc, 460), "POKER", font=font_big, fill=(*CREAM, 255), anchor="mm")

        draw.rounded_rectangle((xc - 340, 1060, xc + 340, 1170), radius=22, fill=(*COBALT_DEEP, 255), outline=(*GOLD, 255), width=7)
        draw.text((xc, 1115), "9 / 6  FULL PAY", font=font_med, fill=(*GOLD_BRIGHT, 255), anchor="mm")

    out = img.resize((1024, 1024), Image.Resampling.LANCZOS).convert("RGB")
    out.save(OUT_DIR / "cabinet_sides.webp", "WEBP", **WEBP_KW)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    build_marquee()
    build_bezel()
    build_control_panel()
    build_cabinet_front()
    build_cabinet_sides()
    print(f"Built 5 Sharp-YUV Video Poker textures in {OUT_DIR}")


if __name__ == "__main__":
    main()
