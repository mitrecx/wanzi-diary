from pathlib import Path

from PIL import Image, ImageDraw


root = Path(__file__).resolve().parents[1]
assets = root / "miniprogram" / "assets"
assets.mkdir(parents=True, exist_ok=True)
scale = 4
canvas = Image.new("RGB", (432 * scale, 432 * scale), "#F6F1E7")
drawing = ImageDraw.Draw(canvas)


def coordinates(values):
    return tuple(value * scale for value in values)


def polygon(points, color):
    drawing.polygon([coordinates(point) for point in points], fill=color)


drawing.ellipse(coordinates((117, 333, 324, 358)), fill="#E4DED0")
drawing.rounded_rectangle(coordinates((108, 91, 319, 345)), radius=25 * scale, fill="#214F43")
drawing.rounded_rectangle(coordinates((108, 91, 145, 345)), radius=19 * scale, fill="#1A4137")
drawing.rectangle(coordinates((128, 91, 146, 345)), fill="#1A4137")
drawing.line([coordinates((147, 105)), coordinates((147, 331))], fill="#487063", width=2 * scale)
polygon([(255, 91), (277, 91), (277, 160), (266, 151), (255, 160)], "#D7B574")
for bounds in [(176, 193, 277, 200), (176, 217, 277, 224), (176, 241, 245, 248)]:
    drawing.rounded_rectangle(coordinates(bounds), radius=3 * scale, fill="#EFE9DA")
polygon([(330, 66), (338, 88), (360, 96), (338, 104), (330, 126), (322, 104), (300, 96), (322, 88)], "#C79A4D")
drawing.ellipse(coordinates((350, 130, 359, 139)), fill="#C79A4D")
canvas.resize((432, 432), Image.Resampling.LANCZOS).save(assets / "avatar.png", optimize=True)

for name in ["today", "calendar", "goal", "profile"]:
    for active in [False, True]:
        icon = Image.new("RGBA", (96 * scale, 96 * scale))
        pen = ImageDraw.Draw(icon)
        color = "#214F43" if active else "#7D847B"
        width = 5 * scale
        if name == "today":
            pen.rounded_rectangle(coordinates((24, 17, 73, 80)), radius=7 * scale, outline=color, width=width)
            pen.line([coordinates((36, 19)), coordinates((36, 78))], fill=color, width=3 * scale)
            pen.line([coordinates((47, 40)), coordinates((63, 40))], fill=color, width=3 * scale)
            pen.line([coordinates((47, 51)), coordinates((63, 51))], fill=color, width=3 * scale)
        elif name == "calendar":
            pen.rounded_rectangle(coordinates((17, 22, 79, 78)), radius=8 * scale, outline=color, width=width)
            pen.line([coordinates((19, 38)), coordinates((77, 38))], fill=color, width=4 * scale)
            for horizontal in [33, 63]:
                pen.line([coordinates((horizontal, 14)), coordinates((horizontal, 29))], fill=color, width=5 * scale)
            for horizontal, vertical in [(33, 51), (48, 51), (63, 51), (33, 65), (48, 65)]:
                pen.ellipse(coordinates((horizontal - 2, vertical - 2, horizontal + 2, vertical + 2)), fill=color)
        elif name == "goal":
            pen.ellipse(coordinates((17, 18, 79, 80)), outline=color, width=width)
            pen.ellipse(coordinates((33, 34, 63, 64)), outline=color, width=width)
            pen.ellipse(coordinates((44, 45, 52, 53)), fill=color)
        else:
            pen.ellipse(coordinates((34, 15, 62, 43)), outline=color, width=width)
            pen.arc(coordinates((18, 48, 78, 103)), start=180, end=360, fill=color, width=width)
            pen.line([coordinates((20, 75)), coordinates((76, 75))], fill=color, width=4 * scale)
        suffix = "-active" if active else ""
        icon.resize((96, 96), Image.Resampling.LANCZOS).save(assets / f"tab-{name}{suffix}.png", optimize=True)

print(f"Created 9 PNG assets in {assets}")
