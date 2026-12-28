import argparse
import base64
import json
import os
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent


def data_url(path, mime):
    encoded = base64.b64encode(path.read_bytes()).decode('ascii')
    return f'data:{mime};base64,{encoded}'


textures = {
    'splash': 'SplashScreens/Splash_9_0.png',
    'back': 'UI/PanelBackground.png',
    'border': 'UI/PanelBorder.png',
    'button': 'UI/ButtonBacking.png',
    'inner': 'UI/InnerPanelBackground.png',
    'chest': 'Tiles_21.png',
}


def build_styles(images, font):
    styles = (root / 'src/style.css').read_text('utf-8')
    face = f'url("{data_url(font, "font/ttf")}")' if font else 'local("Andy")'
    variables = []
    if images:
        for name, path in textures.items():
            url = data_url(images / path, 'image/png')
            variables.append(f'--{name}: url("{url}");')

    return styles.replace('{{ANDY}}', face).replace('{{TEXTURES}}', '\n  '.join(variables))


def build_page(images, font):
    imports = {
        f'#{name}': data_url(root / 'src' / f'{name}.js', 'text/javascript')
        for name in ('image', 'queue', 'zip', 'desktop')
    }
    html = (root / 'app.template.html').read_text('utf-8')
    html = html.replace('{{ICON}}', data_url(root / 'assets/icon.png', 'image/png'))
    html = html.replace('{{THEME}}', ' class="terraria"' if images else '')
    html = html.replace('{{STYLES}}', build_styles(images, font))
    html = html.replace('{{IMPORT_MAP}}', json.dumps({'imports': imports}))
    html = html.replace('{{MAIN_MODULE}}', (root / 'src/main.js').read_text('utf-8'))
    target = root / 'web/index.html'
    target.parent.mkdir(exist_ok=True)
    target.write_text(html, encoding='utf-8', newline='\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--images', type=Path, help='Terraria Images folder with PNG textures')
    parser.add_argument('--font', type=Path, help='Andy Bold TTF')
    parser.add_argument('--web-only', action='store_true')
    args = parser.parse_args()
    build_page(args.images, args.font)
    if not args.web_only:
        env = dict(os.environ, GOOS='windows', GOARCH='amd64', CGO_ENABLED='0')
        subprocess.run(['go', 'build', '-trimpath', '-ldflags=-s -w -H=windowsgui',
                        '-o', 'TSprite.exe', '.'], cwd=root, env=env, check=True)
