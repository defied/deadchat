"""Object tracking for deadchat's UFO files pipeline, served on the GPU box.

    GET  /health          -> {ok, root, opencv, cuda}
    POST /track  {"path": "videos/flir-01.mp4"}
                          -> {width, height, fps, stabilized, frames, tracks: [{id, points: [{t, x, y}], area, frames}]}

`path` is relative to UFO_SHARE_ROOT, the UFO data share as this machine sees it (a mapped drive
such as Z:\\ or a UNC path like \\\\192.168.0.8\\ufo-files). Videos are read from the share; nothing
is uploaded.

How it works (classical computer vision, no model weights):
1. Frames are read at up to TRACK_MAX_FPS and scaled to at most TRACK_MAX_WIDTH pixels wide.
2. Camera motion between frames is estimated from background features (optical flow + RANSAC),
   so a panning or gimbal-locked camera doesn't make the background look like moving objects.
3. Objects are found two ways: things that move against the stabilized background, and small
   bright or dark blobs that stand out from their surroundings (for objects that hover).
4. Detections are joined into tracks by nearest neighbour with a predicted position.
5. Points are returned in stabilized coordinates (the first frame's), so a path is the object's
   motion against the scene, not against the camera.

Run:  python -m uvicorn server:app --host 0.0.0.0 --port 8791
"""

from __future__ import annotations

import asyncio
import math
import os
import threading
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel

ROOT = Path(os.environ.get("UFO_SHARE_ROOT", "Z:\\")).resolve()
MAX_FPS = float(os.environ.get("TRACK_MAX_FPS", "15"))
MAX_WIDTH = int(os.environ.get("TRACK_MAX_WIDTH", "960"))
MAX_SECONDS = float(os.environ.get("TRACK_MAX_SECONDS", "900"))
MIN_TRACK_POINTS = int(os.environ.get("TRACK_MIN_POINTS", "8"))

app = FastAPI(title="deadchat ufo-vision")
_lock = threading.Lock()  # one video at a time


class TrackRequest(BaseModel):
    path: str


@dataclass
class Track:
    id: int
    points: list[tuple[float, float, float]] = field(default_factory=list)  # (t, x, y) stabilized
    areas: list[float] = field(default_factory=list)
    missed: int = 0

    def predict(self) -> tuple[float, float]:
        if len(self.points) >= 2:
            (t0, x0, y0), (t1, x1, y1) = self.points[-2], self.points[-1]
            k = 1 + self.missed
            return x1 + (x1 - x0) * k, y1 + (y1 - y0) * k
        return self.points[-1][1], self.points[-1][2]


def resolve(rel: str) -> Path:
    p = (ROOT / rel).resolve()
    if ROOT not in p.parents and p != ROOT:
        raise HTTPException(400, "path is outside the share")
    if not p.is_file():
        raise HTTPException(404, f"not found on the share: {rel}")
    return p


def camera_motion(prev_gray: np.ndarray, gray: np.ndarray) -> np.ndarray:
    """2x3 similarity transform mapping prev → current (identity if it can't be estimated)."""
    pts = cv2.goodFeaturesToTrack(prev_gray, maxCorners=400, qualityLevel=0.01, minDistance=12, blockSize=7)
    if pts is None or len(pts) < 12:
        return np.eye(2, 3, dtype=np.float64)
    nxt, st, _ = cv2.calcOpticalFlowPyrLK(prev_gray, gray, pts, None, winSize=(21, 21), maxLevel=3)
    good = st.reshape(-1) == 1
    if good.sum() < 12:
        return np.eye(2, 3, dtype=np.float64)
    m, _ = cv2.estimateAffinePartial2D(pts[good], nxt[good], method=cv2.RANSAC, ransacReprojThreshold=2.0)
    return m if m is not None else np.eye(2, 3, dtype=np.float64)


def to3(m: np.ndarray) -> np.ndarray:
    return np.vstack([m, [0.0, 0.0, 1.0]])


def blobs(mask: np.ndarray, min_area: float, max_area: float) -> list[tuple[float, float, float]]:
    n, _, stats, cents = cv2.connectedComponentsWithStats(mask, connectivity=8)
    out = []
    for i in range(1, n):
        a = float(stats[i, cv2.CC_STAT_AREA])
        if min_area <= a <= max_area:
            out.append((float(cents[i][0]), float(cents[i][1]), a))
    return out


def detect(prev_gray: np.ndarray, gray: np.ndarray, m_prev_to_cur: np.ndarray) -> list[tuple[float, float, float]]:
    h, w = gray.shape
    frame_area = h * w
    min_a, max_a = max(2.0, frame_area * 0.00002), frame_area * 0.05
    # Moving against the background: warp the previous frame onto this one and compare.
    warped = cv2.warpAffine(prev_gray, m_prev_to_cur, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    diff = cv2.absdiff(gray, warped)
    thr = max(18.0, float(np.percentile(diff, 99.5)))
    moving = cv2.morphologyEx((diff > thr).astype(np.uint8) * 255, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    moving = cv2.dilate(moving, np.ones((3, 3), np.uint8))
    found = blobs(moving, min_a, max_a)
    # Standing out from the surroundings (hovering objects): white and black top-hat.
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    for th in (cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, k), cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, k)):
        t = max(40.0, float(th.mean() + 6 * th.std()))
        found += blobs((th > t).astype(np.uint8) * 255, min_a, frame_area * 0.01)
    # Merge detections closer than a few pixels.
    merged: list[tuple[float, float, float]] = []
    for x, y, a in sorted(found, key=lambda d: -d[2]):
        if all(math.hypot(x - mx, y - my) > 6 for mx, my, _ in merged):
            merged.append((x, y, a))
    return merged[:30]


class Cancelled(Exception):
    """The caller hung up; stop working on this video."""


def track_video(path: Path, stop: threading.Event | None = None) -> dict:
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise HTTPException(422, "OpenCV can't read this video")
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    step = max(1, round(src_fps / MAX_FPS))
    fps = src_fps / step
    tracks: list[Track] = []
    done: list[Track] = []
    next_id = 1
    prev_gray = None
    acc = np.eye(3)  # current frame → first frame
    idx = -1
    used = 0
    width = height = 0
    while True:
        if stop is not None and stop.is_set():
            cap.release()
            raise Cancelled
        ok, frame = cap.read()
        if not ok:
            break
        idx += 1
        if idx % step:
            continue
        t = idx / src_fps
        if t > MAX_SECONDS:
            break
        if frame.shape[1] > MAX_WIDTH:
            s = MAX_WIDTH / frame.shape[1]
            frame = cv2.resize(frame, (MAX_WIDTH, round(frame.shape[0] * s)), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        gray = cv2.GaussianBlur(gray, (3, 3), 0)
        height, width = gray.shape
        used += 1
        if prev_gray is None:
            prev_gray = gray
            continue
        m = camera_motion(prev_gray, gray)
        # acc maps frame k → frame 0: compose with the inverse of prev→cur.
        acc = acc @ np.linalg.inv(to3(m))
        dets = detect(prev_gray, gray, m)
        stab = []
        for x, y, a in dets:
            p = acc @ np.array([x, y, 1.0])
            stab.append((float(p[0]), float(p[1]), a))
        # Greedy nearest-neighbour association with a gate that grows while a track is missed.
        gate = max(width, height) * 0.06
        free = set(range(len(stab)))
        for tr in sorted(tracks, key=lambda tr: -len(tr.points)):
            px, py = tr.predict()
            best, bd = None, gate * (1 + tr.missed)
            for j in free:
                d = math.hypot(stab[j][0] - px, stab[j][1] - py)
                if d < bd:
                    best, bd = j, d
            if best is None:
                tr.missed += 1
            else:
                free.discard(best)
                tr.points.append((t, stab[best][0], stab[best][1]))
                tr.areas.append(stab[best][2])
                tr.missed = 0
        for j in free:
            tracks.append(Track(next_id, [(t, stab[j][0], stab[j][1])], [stab[j][2]]))
            next_id += 1
        keep = []
        for tr in tracks:
            (done if tr.missed > max(3, round(fps * 0.5)) else keep).append(tr)
        tracks = keep
        prev_gray = gray
    cap.release()
    done += tracks
    good = [tr for tr in done if len(tr.points) >= MIN_TRACK_POINTS]
    good.sort(key=lambda tr: -len(tr.points))
    return {
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "stabilized": True,
        "frames": used,
        "tracks": [
            {
                "id": tr.id,
                "points": [{"t": round(t, 3), "x": round(x, 1), "y": round(y, 1)} for t, x, y in tr.points],
                "area": round(float(np.median(tr.areas)), 1),
                "frames": len(tr.points),
            }
            for tr in good[:20]
        ],
    }


@app.get("/health")
async def health() -> dict:
    cuda = 0
    try:
        cuda = cv2.cuda.getCudaEnabledDeviceCount()
    except Exception:  # noqa: BLE001
        pass
    return {"ok": ROOT.exists(), "root": str(ROOT), "opencv": cv2.__version__, "cuda": cuda}


@app.post("/track")
async def track(req: TrackRequest, request: Request) -> dict:
    path = resolve(req.path)
    stop = threading.Event()

    def work() -> dict:
        with _lock:
            return track_video(path, stop)

    job = asyncio.create_task(asyncio.to_thread(work))
    # Stop when the caller hangs up, so an abandoned video doesn't hold up the next one.
    while not (await asyncio.wait({job}, timeout=2))[0]:
        if await request.is_disconnected():
            stop.set()
    try:
        return job.result()
    except Cancelled:
        raise HTTPException(499, "caller disconnected") from None
