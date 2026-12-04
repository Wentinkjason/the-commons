# What: turns the owner's animated GIFs into the files the web app serves from public/art: each scene becomes an
# animated WebP (same frames, same timing, loops forever) plus one still frame as WebP; a reaction becomes a sprite
# sheet (every frame side by side, its flat background cut to transparent) that CSS steps through once.
# RUN BY HAND, once per new picture, on a machine with Python 3.11 and Pillow. It is not a build step: the build only
# copies what this wrote into public/art, and the results are committed.
# Why: the GIFs are 0.5 to 0.8 MB each; WebP at quality 90 is about half that with no loss you can see at 3x zoom
# (checked 2026-12-03 by eye on the wave and the chess scene). A GIF cannot be told reliably to play once and stop on
# its last frame in every browser, and cannot be restarted without loading it again, so a reaction is a sprite sheet.
# How to tell it works: it prints one line per file written with its size; src/art/registry.ts names the same files;
# e2e/art.mjs shows each one in its place.
# What makes it stale: a new picture (add a line to SCENES, PICTURES or REACTIONS), or the registry's file names
# changing. PICTURES (2026-12-04): a large still drawing (PNG) made into one WebP sized for where it shows.
# Usage: python apps/web/scripts/prepare-art.py <folder with the owner's GIFs> [output name ...]
#   With names (e.g. `cozy-office`), only those pictures are written; the others' GIFs need not be in the folder.
# Lossless (2026-12-04, Cozy Office): a scene marked lossless is written exactly, frame for frame. For Cozy Office that
# is 608 KB against 528 KB at quality 90 (the GIF is 784 KB), and quality 90 moved some pixels' colour by up to 111 of
# 255 at the edges of the pixel art; the earlier scenes stay as they were made.
import os
import sys
from collections import deque

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, "..", "public", "art"))
QUALITY = 90

# (source GIF, output name, which frame is the still: the one that says the most when nothing moves[, lossless])
SCENES = [
    ("art1-animated-pixel-art-robot-chess-night-1-1.gif", "robot-chess-alone", 0),
    ("art2-cozy-moonlit-chess-match-animation.gif", "chess-night", 0),
    ("art3-cozy-pixel-friends-animation-2-1.gif", "friends-laughing", 1),
    ("art4-cozy-robot-s-nighttime-wave-3-1.gif", "robot-wave", 4),
    # Jason's "Cozy Office Pixel Animation Grid" (2026-12-04, 553x309, 9 frames of 150 ms): the load screen. The still
    # is frame 5 (index 4): the lamp lit and the robot reaching for the monitor; frame 1 carries light speckles.
    ("cozy-office.gif", "cozy-office", 4, True),
    # Jason's Tabletop series (2026-12-04), from the research folder's art/incoming. Stills: index 4 in each (the party
    # mid-stride under the brightest glow; the robot holding up the crystal it summoned; the troll's swing with the
    # arrow, the sword's arc and the spell all in flight). Lossless: 789 and 633 KB against GIFs of 980 and 832 KB.
    ("tabletop-party-march.gif", "tabletop-party-march", 4, True),
    ("tabletop-robot-pedestal.gif", "tabletop-robot-pedestal", 4, True),
    ("tabletop-troll-battle.gif", "tabletop-troll-battle", 4, True),
    # The FORUMS and GAMES cutscenes (2026-12-04, same series): the party at the town notice board (still: index 4, the
    # robot pinning its note) and at the tavern table (still: index 7, the d20 landing and everyone cheering).
    ("forums-quest-board.gif", "forums-quest-board", 4, True),
    ("games-critical-roll-tavern.gif", "games-critical-roll-tavern", 7, True),
]

# Still drawings (2026-12-04): a large PNG becomes one WebP, made at most MAX_WIDTH wide (never larger than the
# original), at quality 95. 960 is twice the widest box such a picture shows in (420 to 480 px), so a 2x screen keeps
# its detail. Quality 95 matched the source at 3x zoom where 90 softened the edges a little (campfire lantern, checked
# 2026-12-04); lossless was 0.86 to 1.3 MB a picture. (source PNG, output name)
MAX_WIDTH = 960
PICTURES = [
    ("tabletop-crystal-ruin.png", "tabletop-crystal-ruin"),
    ("tabletop-campfire.png", "tabletop-campfire"),
    ("tabletop-ruins-adventure.png", "tabletop-ruins-adventure"),
    ("tabletop-dragon-battle.png", "tabletop-dragon-battle"),
    # The research folder's copy, its banner's emblem repainted as a gold star (incoming/README.md): never the original.
    ("tabletop-ogre-battle.png", "tabletop-ogre-battle"),
]

# (source GIF, output name, frame size in the sheet). 280 px is twice the largest size the app shows (140 px), so a
# 2x phone screen still gets one sheet pixel per screen pixel.
REACTIONS = [
    ("reaction1-robot-peek.gif", "reaction-thumbs-up", 280),
]


def frames_of(path):
    im = Image.open(path)
    frames, durations = [], []
    for i in range(im.n_frames):
        im.seek(i)
        frames.append(im.convert("RGBA"))
        durations.append(im.info.get("duration", 100))
    return frames, durations


def say(path):
    print(f"wrote {os.path.relpath(path, OUT)}  {os.path.getsize(path):,} bytes")


def scene(src, name, still, lossless=False):
    frames, durations = frames_of(src)
    rgb = [f.convert("RGB") for f in frames]
    how = dict(lossless=True, quality=100, method=6) if lossless else dict(quality=QUALITY, method=6)
    out = os.path.join(OUT, f"{name}.webp")
    rgb[0].save(out, save_all=True, append_images=rgb[1:], duration=durations, loop=0, **how)
    say(out)
    out = os.path.join(OUT, f"{name}-still.webp")
    rgb[still].save(out, **how)
    say(out)


def picture(src, name):
    im = Image.open(src).convert("RGB")
    w = min(MAX_WIDTH, im.width)
    h = round(im.height * w / im.width)
    if (w, h) != im.size:
        im = im.resize((w, h), Image.LANCZOS)
    out = os.path.join(OUT, f"{name}.webp")
    im.save(out, quality=95, method=6)
    say(out)
    print(f"  {w}x{h}")


def background_of(frame):
    """The commonest colour: the flat ground the picture was drawn on."""
    colours = frame.convert("RGB").getcolors(maxcolors=1 << 24)
    return max(colours)[1]


def cut_background(frame, ground, reach=12):
    """
    Make the ground transparent: every pixel joined to the picture's edge through pixels within `reach` of the ground
    colour (the second shade the owner mentioned is a step or two off, well inside 12). Joined to the edge, not every
    pixel of that colour: the robot's dark visor is near the ground's colour too, but it sits inside the cream head,
    so it stays. The robot's black outline is about 40 away, so it stops the fill.
    """
    w, h = frame.size
    px = frame.load()
    near = lambda c: abs(c[0] - ground[0]) + abs(c[1] - ground[1]) + abs(c[2] - ground[2]) <= reach
    seen = bytearray(w * h)
    todo = deque()
    for x in range(w):
        todo.append((x, 0))
        todo.append((x, h - 1))
    for y in range(h):
        todo.append((0, y))
        todo.append((w - 1, y))
    while todo:
        x, y = todo.popleft()
        i = y * w + x
        if seen[i]:
            continue
        seen[i] = 1
        if not near(px[x, y]):
            continue
        px[x, y] = (0, 0, 0, 0)
        if x > 0: todo.append((x - 1, y))
        if x < w - 1: todo.append((x + 1, y))
        if y > 0: todo.append((x, y - 1))
        if y < h - 1: todo.append((x, y + 1))
    return frame


def reaction(src, name, size):
    frames, durations = frames_of(src)
    ground = background_of(frames[0])
    sheet = Image.new("RGBA", (size * len(frames), size), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        cut = cut_background(f.copy(), ground)
        sheet.paste(cut.resize((size, size), Image.LANCZOS), (i * size, 0))
    out = os.path.join(OUT, f"{name}.webp")
    # Colour at quality 90, the cut edge (alpha) kept exact: 115 KB against 329 KB lossless, no difference at 2x zoom
    # on the cream and the navy grounds (checked 2026-12-03).
    sheet.save(out, quality=QUALITY, alpha_quality=100, method=6)
    say(out)
    print(f"  {len(frames)} frames of {size}x{size}, {durations[0]} ms each, ground {ground}")


def main():
    if len(sys.argv) < 2:
        sys.exit("usage: prepare-art.py <folder with the owner's GIFs> [output name ...]")
    folder, only = sys.argv[1], set(sys.argv[2:])
    known = {s[1] for s in SCENES} | {r[1] for r in REACTIONS} | {p[1] for p in PICTURES}
    if only - known:
        sys.exit(f"unknown picture: {', '.join(sorted(only - known))} (known: {', '.join(sorted(known))})")
    for src, name, still, *rest in SCENES:
        if not only or name in only:
            scene(os.path.join(folder, src), name, still, *rest)
    for src, name in PICTURES:
        if not only or name in only:
            picture(os.path.join(folder, src), name)
    for src, name, size in REACTIONS:
        if not only or name in only:
            reaction(os.path.join(folder, src), name, size)


if __name__ == "__main__":
    main()
