# TSprite

TSprite scales sprite and stitches or separates tile sheets.
Specifically made for Terraria Sprites but can be used for general sprite upscaling or descaling.

## Building TSprite

Run `python build.py` with Python 3.10+ and Go 1.23+ installed. Add `--web-only` to build just the HTML page.

For the Terraria overlay, point the build at your own PNGs and font.

```
python build.py --images "C:\Terraria\Content\Images" --font "C:\Fonts\Andy-Bold.ttf"
```

The Images folder needs `SplashScreens/Splash_9_0.png`, `Tiles_21.png` and four files under `UI` — `PanelBackground.png`, `PanelBorder.png`, `ButtonBacking.png` and `InnerPanelBackground.png`.

The build embeds the files you supply. Run `python build.py --web-only` without the extra options before committing `web/index.html` to keep local assets out of the repo.
