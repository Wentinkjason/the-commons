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
# What makes it stale: a new picture (add a line to SCENES or REACTIONS), or the registry's file names changing.
# Usage: python apps/web/scripts/prepare-art.py <folder with the owner's GIFs>
import os
import sys
from collections import deque

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, "..", "public", "art"))
QUALITY = 90

# (source GIF, output name, which frame is the still: the one that says the most when nothing moves)
SCENES = [
    ("art1-animated-pixel-art-robot-chess-night-1-1.gif", "robot-chess-alone", 0),
    ("art2-cozy-moonlit-chess-match-animation.gif", "chess-night", 0),
    ("art3-cozy-pixel-friends-animation-2-1.gif", "friends-laughing", 1),
    ("art4-cozy-robot-s-nighttime-wave-3-1.gif", "robot-wave", 4),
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


def scene(src, name, still):
    frames, durations = frames_of(src)
    rgb = [f.convert("RGB") for f in frames]
    out = os.path.join(OUT, f"{name}.webp")
    rgb[0].save(out, save_all=True, append_images=rgb[1:], duration=durations, loop=0, quality=QUALITY, method=6)
    say(out)
    out = os.path.join(OUT, f"{name}-still.webp")
    rgb[still].save(out, quality=QUALITY, method=6)
    say(out)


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
    if len(sys.argv) != 2:
        sys.exit("usage: prepare-art.py <folder with the owner's GIFs>")
    folder = sys.argv[1]
    for src, name, still in SCENES:
        scene(os.path.join(folder, src), name, still)
    for src, name, size in REACTIONS:
        reaction(os.path.join(folder, src), name, size)


if __name__ == "__main__":
    main()
