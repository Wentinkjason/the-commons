# What: makes the Pillow-generated part of the walker corpus (UPLOADS-SPEC F1b): camera-STYLE JPEGs (EXIF with a
# GPS block, XMP, a comment, an ICC profile; baseline and progressive; orientation 6; grayscale; CMYK with Adobe),
# PNGs carrying every kept ancillary chunk, and a GIF and a WebP for the "coming soon" refusal.
# Why: no real phone photos exist in the repo or in commons-art-in, and none may be taken from elsewhere on the
# machine. These are STAND-INS: they have the structure a camera writes, not a camera's exact bytes. Real JPEGs from
# two phones are still owed (spec F1b tests; the hand check in F1h).
# How to run: any Python 3 with Pillow (made with Pillow 12.3.0), from anywhere:
#   python make-pillow.py <this folder>
# Output is deterministic for one Pillow version. The test file plants its own markers on top of these.
# Stale when: real phone files land (keep these for the odd cases, CMYK and grayscale, and drop the camera ones).
import io
import sys
from pathlib import Path

from PIL import Image, ImageCms, ImageDraw, ExifTags
from PIL.PngImagePlugin import PngInfo

out = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
MARK = "COMMONS-MARKER"


def scene(w, h, mode="RGB"):
    im = Image.new("RGB", (w, h))
    px = im.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = (x * 255 // max(w - 1, 1), y * 255 // max(h - 1, 1), (x + y) % 256)
    d = ImageDraw.Draw(im)
    d.ellipse((w // 4, h // 4, 3 * w // 4, 3 * h // 4), outline=(255, 255, 255), width=3)
    d.rectangle((4, 4, w // 5, h // 5), fill=(20, 40, 200))
    return im.convert(mode) if mode != "RGB" else im


def camera_exif(orientation=1):
    ex = Image.Exif()
    ex[ExifTags.Base.Make] = "FixtureCam"
    ex[ExifTags.Base.Model] = "Generated 1"
    ex[ExifTags.Base.Orientation] = orientation
    ex[ExifTags.Base.ImageDescription] = MARK + "-EXIF-DESCRIPTION"
    gps = ex.get_ifd(ExifTags.IFD.GPSInfo)
    gps[ExifTags.GPS.GPSLatitudeRef] = "N"
    gps[ExifTags.GPS.GPSLatitude] = (41.0, 52.0, 10.5)
    gps[ExifTags.GPS.GPSLongitudeRef] = "W"
    gps[ExifTags.GPS.GPSLongitude] = (80.0, 47.0, 22.25)
    gps[ExifTags.GPS.GPSMapDatum] = MARK + "-GPS"
    return ex


srgb = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
xmp = ('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
       '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:title="' + MARK + '-XMP"/>'
       '</rdf:RDF></x:xmpmeta>').encode()

base = scene(320, 240)
common = dict(quality=88, exif=camera_exif(), icc_profile=srgb, xmp=xmp, comment=(MARK + "-COM").encode())
base.save(out / "camera-baseline.jpg", "JPEG", subsampling="4:2:0", **common)
base.save(out / "camera-progressive.jpg", "JPEG", progressive=True, subsampling="4:4:4", **common)
scene(240, 320).save(out / "camera-orient6.jpg", "JPEG", quality=85, exif=camera_exif(6))
scene(200, 150, "L").save(out / "gray.jpg", "JPEG", quality=80)
scene(120, 90, "CMYK").save(out / "cmyk.jpg", "JPEG", quality=80)

# PNG with every kept ancillary chunk (and one dropped tEXt; the test plants more).
info = PngInfo()
info.add(b"gAMA", (45455).to_bytes(4, "big"))
info.add(b"cHRM", b"".join(v.to_bytes(4, "big") for v in (31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000)))
info.add(b"sBIT", bytes([8, 8, 8, 8]))
info.add(b"bKGD", (255).to_bytes(2, "big") * 3)
info.add_text("Comment", MARK + "-PNG-TEXT")
rgba = scene(200, 120).convert("RGBA")
rgba.save(out / "kept-chunks.png", "PNG", pnginfo=info, icc_profile=srgb, dpi=(72, 72))

pal = scene(64, 48).convert("P", palette=Image.ADAPTIVE, colors=16)
pal.info["transparency"] = 0
pal.save(out / "palette.png", "PNG", transparency=0)

scene(48, 32).convert("I;16").save(out / "gray16.png", "PNG")

small = scene(32, 24)
small.save(out / "small.gif", "GIF")
small.save(out / "small.webp", "WEBP", quality=70)
print("written to", out.resolve())
