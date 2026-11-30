from pathlib import Path
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "icons"
SIZE = 1024


def lerp_color(c1, c2, t):
    return tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))


def multi_stop_gradient(t, stops):
    if t <= 0:
        return stops[0][1]
    if t >= 1:
        return stops[-1][1]
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        if t0 <= t <= t1:
            local_t = (t - t0) / (t1 - t0)
            return lerp_color(c0, c1, local_t)
    return stops[-1][1]


def make_diagonal_gradient(size, stops):
    img = Image.new("RGBA", (size, size))
    px = img.load()
    denom = 2.0 * (size - 1)
    for y in range(size):
        for x in range(size):
            t = (x + y) / denom
            r, g, b = multi_stop_gradient(t, stops)
            px[x, y] = (r, g, b, 255)
    return img


def draw_thick_line(draw, p1, p2, width, color):
    draw.line([p1, p2], fill=color, width=width)
    r = width // 2
    for px, py in (p1, p2):
        draw.ellipse((px - r, py - r, px + r, py + r), fill=color)


def draw_icon(rounded=False, padding_ratio=0.0):
    bg_stops = [(0.0, (24, 24, 27)), (1.0, (9, 9, 11))]
    base = make_diagonal_gradient(SIZE, bg_stops)

    if rounded:
        mask = Image.new("L", (SIZE, SIZE), 0)
        mask_draw = ImageDraw.Draw(mask)
        radius = int(SIZE * 0.22)
        mask_draw.rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=radius, fill=255)
        canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
        canvas.paste(base, (0, 0), mask)
    else:
        canvas = base

    # Subtle accent border glow for rounded icon
    accent_stops = [
        (0.0, (99, 102, 241)),
        (0.5, (168, 85, 247)),
        (1.0, (236, 72, 153)),
    ]
    accent_grad = make_diagonal_gradient(SIZE, accent_stops)

    if rounded:
        border_mask = Image.new("L", (SIZE, SIZE), 0)
        b_draw = ImageDraw.Draw(border_mask)
        inset = int(SIZE * 0.045)
        b_draw.rounded_rectangle(
            (inset, inset, SIZE - 1 - inset, SIZE - 1 - inset),
            radius=int(SIZE * 0.18),
            outline=90,
            width=int(SIZE * 0.012),
        )
        border_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
        border_layer.paste(accent_grad, (0, 0), border_mask)
        canvas = Image.alpha_composite(canvas, border_layer)

    # Scale inner artwork according to padding_ratio (maskable safe zone)
    scale = 1.0 - 2.0 * padding_ratio
    cx = SIZE / 2
    cy = SIZE / 2

    def pt(nx, ny):
        # Map normalized [0..1] into scaled centered region
        x = cx + (nx - 0.5) * SIZE * scale
        y = cy + (ny - 0.5) * SIZE * scale
        return (x, y)

    stroke_arrow = max(12, int(SIZE * 0.068 * scale))
    stroke_tray = max(12, int(SIZE * 0.060 * scale))

    # Arrow mask (gradient fill)
    arrow_mask = Image.new("L", (SIZE, SIZE), 0)
    a_draw = ImageDraw.Draw(arrow_mask)
    top = pt(0.5, 0.22)
    tip = pt(0.5, 0.59)
    left_wing = pt(0.355, 0.445)
    right_wing = pt(0.645, 0.445)

    draw_thick_line(a_draw, top, tip, stroke_arrow, 255)
    draw_thick_line(a_draw, left_wing, tip, stroke_arrow, 255)
    draw_thick_line(a_draw, right_wing, tip, stroke_arrow, 255)

    arrow_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    arrow_layer.paste(accent_grad, (0, 0), arrow_mask)
    canvas = Image.alpha_composite(canvas, arrow_layer)

    # Bottom tray (crisp off-white #f4f4f5)
    tray_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    t_draw = ImageDraw.Draw(tray_layer)
    tray_color = (244, 244, 245, 255)
    tl = pt(0.265, 0.67)
    bl = pt(0.265, 0.785)
    br = pt(0.735, 0.785)
    tr = pt(0.735, 0.67)

    draw_thick_line(t_draw, tl, bl, stroke_tray, tray_color)
    draw_thick_line(t_draw, bl, br, stroke_tray, tray_color)
    draw_thick_line(t_draw, br, tr, stroke_tray, tray_color)

    canvas = Image.alpha_composite(canvas, tray_layer)
    return canvas


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    full_bleed = draw_icon(rounded=False, padding_ratio=0.04)
    full_bleed.resize((180, 180), Image.Resampling.LANCZOS).save(
        OUT_DIR / "apple-touch-icon.png", format="PNG", optimize=True
    )

    rounded_icon = draw_icon(rounded=True, padding_ratio=0.0)
    rounded_icon.resize((192, 192), Image.Resampling.LANCZOS).save(
        OUT_DIR / "icon-192.png", format="PNG", optimize=True
    )
    rounded_icon.resize((512, 512), Image.Resampling.LANCZOS).save(
        OUT_DIR / "icon-512.png", format="PNG", optimize=True
    )

    maskable = draw_icon(rounded=False, padding_ratio=0.14)
    maskable.resize((512, 512), Image.Resampling.LANCZOS).save(
        OUT_DIR / "icon-maskable-512.png", format="PNG", optimize=True
    )

    print("Generated icons in", OUT_DIR)


if __name__ == "__main__":
    main()
