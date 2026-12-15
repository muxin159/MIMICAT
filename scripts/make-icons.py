#!/usr/bin/env python3
"""从真实猫猫 UI(brand-cat-raw.png)派生图标/Logo,不再手绘猫形。"""
import os
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")


def trim(image, pad=4):
    alpha = image.getchannel("A")
    box = alpha.getbbox()
    if not box:
        return image
    left, top, right, bottom = box
    return image.crop((
        max(0, left - pad), max(0, top - pad),
        min(image.width, right + pad), min(image.height, bottom + pad),
    ))


def fit(image, width, height):
    ratio = min(width / image.width, height / image.height)
    return image.resize((max(1, round(image.width * ratio)), max(1, round(image.height * ratio))), Image.Resampling.LANCZOS)


def centered(image, width, height):
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    x = (width - image.width) // 2
    y = (height - image.height) // 2
    canvas.alpha_composite(image, (x, y))
    return canvas


def main():
    raw = Image.open(os.path.join(ASSETS, "brand-cat-raw.png")).convert("RGBA")
    mark = trim(raw, pad=2)

    # 设置页标题:保留 4x 方便高分屏
    brand = fit(mark, 320, 160)
    brand.save(os.path.join(ASSETS, "brand-mark.png"))

    # 横向 Logo:不写字,留一点透明边
    logo = fit(mark, 600, 300)
    logo_canvas = centered(logo, 640, max(200, logo.height + 40))
    logo_canvas.save(os.path.join(ASSETS, "logo.png"))

    # App 图标:长条猫居中,透明底
    icon_mark = fit(mark, 460, 300)
    icon = centered(icon_mark, 512, 512)
    icon.save(os.path.join(ASSETS, "icon.png"))
    icon.save(os.path.join(ASSETS, "icon.ico"), sizes=[
        (16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256),
    ])

    # 托盘:32 下保留完整长条
    tray_mark = fit(mark, 30, 18)
    tray = centered(tray_mark, 32, 32)
    tray.save(os.path.join(ASSETS, "tray.png"))
    print("[icon] derived icon.ico/icon.png/tray.png/logo.png/brand-mark.png from brand-cat-raw.png")


if __name__ == "__main__":
    main()
