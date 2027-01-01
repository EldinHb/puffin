"""Makes the logo of Puffin: `python3 design/logo/make.py`. Needs rsvg-convert, and iconutil of macOS for the .icns."""
import subprocess, sys, tempfile
from pathlib import Path

HERE = Path(__file__).parent
BIRD = '''
  <g id="puffin">
    <!-- feet -->
    <g fill="#F47B32">
      <path d="M400 828 q-10 -34 24 -36 h36 q34 2 30 36 q-2 18 -20 14 q-14 -8 -25 0 q-13 -8 -25 0 q-18 4 -20 -14z"/>
      <path d="M530 828 q-10 -34 24 -36 h36 q34 2 30 36 q-2 18 -20 14 q-14 -8 -25 0 q-13 -8 -25 0 q-18 4 -20 -14z"/>
    </g>
    <!-- tail, body, belly -->
    <path d="M318 690 L222 748 Q214 768 238 772 L372 786z" fill="#18223C"/>
    <path d="M500 196 C366 196 292 296 292 424 C292 480 268 536 268 616 C268 742 366 812 508 812 C650 812 742 738 742 612 C742 536 708 484 708 416 C708 292 634 196 500 196z" fill="#26345A"/>
    <path d="M530 566 C626 552 694 584 694 656 C694 736 618 786 524 786 C432 786 380 736 386 668 C392 606 446 576 530 566z" fill="#FFFFFF"/>
    <!-- wing -->
    <path d="M284 520 C364 500 426 560 422 640 C418 706 368 748 306 758 C274 716 266 664 268 616 C269 580 276 550 284 520z" fill="#18223C"/>
    <!-- face -->
    <path d="M546 262 C640 256 690 322 688 398 C686 472 628 504 552 500 C464 496 408 448 410 380 C412 312 470 266 546 262z" fill="#FFFFFF"/>
    <ellipse cx="470" cy="444" rx="34" ry="22" fill="#FFC2B0"/>
    <!-- beak: three bands inside one outline -->
    <clipPath id="beak"><path d="M588 318 C700 286 806 336 846 432 C854 456 842 470 820 468 C744 462 664 500 606 502 C566 446 562 376 588 318z"/></clipPath>
    <g clip-path="url(#beak)">
      <path d="M540 260 H880 V520 H540z" fill="#F4622F"/>
      <path d="M540 260 H722 C684 340 690 430 730 520 H540z" fill="#FFD25A"/>
      <path d="M540 260 H690 C652 340 658 430 698 520 H540z" fill="#5B7FB5"/>
    </g>
    <path d="M716 416 C762 410 806 420 842 440" fill="none" stroke="#C9431C" stroke-width="10" stroke-linecap="round"/>
    <!-- eye -->
    <circle cx="512" cy="372" r="49" fill="#F47B32"/>
    <circle cx="512" cy="372" r="39" fill="#18223C"/>
    <circle cx="527" cy="357" r="14" fill="#FFFFFF"/>
    <circle cx="499" cy="388" r="6" fill="#FFFFFF"/>
  </g>'''
TILE = '<rect x="100" y="100" width="824" height="824" rx="186" fill="#8ED3E6"/>'
svg = lambda inside, box='0 0 1024 1024': f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}" role="img" aria-label="Puffin">{inside}\n</svg>\n'

(HERE / 'puffin-icon.svg').write_text(svg(TILE + BIRD))
(HERE / 'puffin.svg').write_text(svg(BIRD, '194 172 672 672'))
png = lambda name, size, to: subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), HERE / f'{name}.svg', '-o', to], check=True)
for name in ('puffin-icon', 'puffin'):
    png(name, 1024, HERE / f'{name}.png')
# For a home screen: the whole square is filled, because a phone cuts its own shape out of it and paints what is clear black.
(HERE / 'puffin-web.svg').write_text(svg('<rect width="1024" height="1024" fill="#8ED3E6"/>' + BIRD))
for size in (180, 192, 512):
    png('puffin-web', size, HERE / f'puffin-web-{size}.png')
if sys.platform == 'darwin':
    with tempfile.TemporaryDirectory(suffix='.iconset') as folder:
        for size in (16, 32, 128, 256, 512):
            png('puffin-icon', size, f'{folder}/icon_{size}x{size}.png')
            png('puffin-icon', size * 2, f'{folder}/icon_{size}x{size}@2x.png')
        subprocess.run(['iconutil', '-c', 'icns', folder, '-o', HERE / 'puffin.icns'], check=True)
