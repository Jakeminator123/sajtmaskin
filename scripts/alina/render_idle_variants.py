"""Render Alina's three silent idle variations from the tracked anchor and computer plate.

Run offline with `python scripts/alina/render_idle_variants.py`. No model or service
is involved. Coordinates are pixels of the original 1080 x 1440 portrait.
"""

from math import cos, exp, pi
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import imageio_ffmpeg
from PIL import Image


ROOT = Path(__file__).resolve().parents[2] / "public/video/alina/presenter-v2/IDLE"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
FPS = 25


def ease(t):
    return (1 - cos(pi * min(1, max(0, t)))) / 2


def pulse(t, rise_end, release_start):
    if t < rise_end:
        return ease(t / rise_end)
    return 1 - ease((t - release_start) / (1 - release_start))


def bell(x, y, center_x, center_y, radius_x, radius_y):
    return exp(-((x - center_x) / radius_x) ** 2 - ((y - center_y) / radius_y) ** 2)


def looks(x, y, t):
    # The nose travels further than the hair and neck in a slight turn.
    yaw = pulse(t, 0.40, 0.56)
    eyes = pulse(t, 0.22, 0.50)
    face = bell(x, y, 540, 310, 225, 254)
    nose = bell(x, y, 542, 380, 88, 117)
    hair = bell(x, y, 525, 230, 300, 375)
    turn = yaw * (14 * face + 8 * nose + 4 * hair)
    # Sample iris motion in face space after the turn, leaving both eye corners fixed.
    iris = sum(exp(-((x - turn - cx) / 24) ** 4 - ((y - 297) / 12) ** 4) for cx in (475, 606))
    return turn + eyes * 8 * iris, 0


def brows(x, y, t):
    # Lower the medial ends of the existing brows; eyelids and lips stay still.
    weight = pulse(t, 0.38, 0.53)
    left = bell(x, y, 493, 264, 35, 18)
    right = bell(x, y, 580, 263, 35, 18)
    return weight * (3.5 * left - 3.5 * right), weight * (6 * left + 5 * right)


def portrait_frames(anchor, frames, box, step, motion):
    # The mesh maps destination pixels back to the source. Pin the outer edge.
    x0, y0, x1, y1 = box
    crop = anchor.crop(box)
    xs = list(range(0, crop.width, step)) + [crop.width]
    ys = list(range(0, crop.height, step)) + [crop.height]
    for i in range(frames):
        if i in (0, frames - 1):
            yield anchor
            continue
        t = i / (frames - 1)
        grid = {}
        for y in ys:
            for x in xs:
                dx, dy = motion(x + x0, y + y0, t)
                edge = ease(min(x, y, crop.width - x, crop.height - y) / (2 * step))
                grid[x, y] = (x - edge * dx, y - edge * dy)
        mesh = []
        for top, bottom in zip(ys, ys[1:]):
            for left, right in zip(xs, xs[1:]):
                quad = grid[left, top] + grid[left, bottom] + grid[right, bottom] + grid[right, top]
                mesh.append(((left, top, right, bottom), quad))
        frame = anchor.copy()
        frame.paste(crop.transform(crop.size, Image.Transform.MESH, mesh, Image.Resampling.BICUBIC), (x0, y0))
        yield frame


def hand_frames():
    # The first 23 frames precede the camera and glasses. Keep the original
    # fingers on every frame. The short reach settles at chest height and returns.
    width, height = 1296, 1080
    source = ROOT.parent / "A-DATOR/v2/A-DATOR-v2.mp4"
    raw = subprocess.check_output([
        FFMPEG, "-v", "error", "-i", str(source), "-an", "-frames:v", "23",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ])
    frame_bytes = width * height * 3
    assert len(raw) == 23 * frame_bytes
    # Median eye displacement against the first source frame, measured in pixels.
    # Undo the camera's downward shift; ease the correction out below the ledge.
    eye_x = (0, 0, 0, 0, 0, 0, 0, -1, -1, -1, -1, -1, -2, -2, -2, -2, -2, -3, -3, -3, -4, -4, -4)
    eye_y = (0, 0, 0, 1, 2, 3, 4, 6, 7, 9, 11, 13, 15, 18, 20, 25, 28, 31, 33, 35, 38, 41, 44)
    arc = [*range(23), 22, *reversed(range(22))]
    for pos in arc:
        start = pos * frame_bytes
        frame = Image.frombytes("RGB", (width, height), raw[start:start + frame_bytes])
        dx, dy = eye_x[pos], eye_y[pos]
        ledge = 864
        top = (dx, dy, dx, ledge + dy, width + dx, ledge + dy, width + dx, dy)
        bottom = (dx, ledge + dy, 0, height, width, height, width + dx, ledge + dy)
        mesh = [((0, 0, width, ledge), top), ((0, ledge, width, height), bottom)]
        yield frame.transform(frame.size, Image.Transform.MESH, mesh, Image.Resampling.BICUBIC,
                              fillcolor=(0, 254, 0))


def encode(target, frames, preview_time):
    frames = iter(frames)
    first = next(frames)
    with subprocess.Popen([
        FFMPEG, "-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", f"{first.width}x{first.height}", "-framerate", str(FPS), "-i", "pipe:0",
        "-an", "-c:v", "libx264", "-threads", "3", "-pix_fmt", "yuv420p",
        "-crf", "17", "-preset", "medium", "-movflags", "+faststart", str(target),
    ], stdin=subprocess.PIPE) as encoder:
        encoder.stdin.write(first.tobytes())
        for frame in frames:
            encoder.stdin.write(frame.tobytes())
        encoder.stdin.close()
        if encoder.wait():
            raise RuntimeError(f"Failed to encode {target.name}")

    # The library uses the held pose for a small, keyed preview button.
    subprocess.run([
        FFMPEG, "-y", "-v", "error", "-ss", str(preview_time),
        "-i", str(target), "-f", "lavfi", "-i", "color=c=0x44534a:s=160x176",
        "-filter_complex", "[0:v]scale=-1:221,crop=160:176:(iw-160)/2:0,format=rgba,"
        "colorkey=0x00fe00:0.35:0.10[actor];[1:v][actor]overlay",
        "-frames:v", "1", "-c:v", "libwebp", "-quality", "90", str(target.with_suffix(".webp")),
    ], check=True)


if __name__ == "__main__":
    with Image.open(ROOT / "vilobild.png") as source:
        base = source.convert("RGB")
    destination = ROOT / "VARIANTER"
    with TemporaryDirectory(dir=destination) as tmp:
        output = Path(tmp)
        encode(output / "liten-sidovandning.mp4",
               portrait_frames(base, 37, (108, 0, 972, 850), 6, looks), 0.60)
        encode(output / "samlade-bryn.mp4",
               portrait_frames(base, 34, (394, 211, 686, 309), 4, brows), 0.60)
        encode(output / "liten-handgest.mp4", hand_frames(), 0.88)
        for asset in output.iterdir():
            asset.replace(destination / asset.name)
