"""Camera paths for DeadChat's shot moves, as per-frame camera-to-world poses.

Pure numpy so it can be tested without ComfyUI. Conventions follow ComfyUI's
WanCameraEmbedding (OpenCV camera: x right, y down, z forward; the pose is
camera-to-world; translations are in the same units as its presets, where
base_T_norm = 1.5).
"""
import math

import numpy as np

MOVES = [
    "Static", "Pan", "Tilt", "Dolly in", "Dolly out", "Truck", "Pedestal",
    "Zoom in", "Zoom out", "Handheld", "Arc", "Crane",
]
DIRECTIONS = ["default", "left", "right", "up", "down"]

# How far each move goes over the whole clip at strength 1.
PAN_DEG = 35.0
TILT_DEG = 25.0
DOLLY = 2.0
TRUCK = 1.5
PEDESTAL = 1.5
ZOOM = 1.8  # focal length multiplier at the end of a zoom in
ARC_DEG = 45.0
ARC_RADIUS = 2.5  # distance to the subject the camera orbits
CRANE_RISE = 1.8
CRANE_TILT_DEG = 18.0


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]], dtype=np.float64)


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], dtype=np.float64)


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], dtype=np.float64)


def ease(t):
    """Smooth start and stop, like a real camera move."""
    return t * t * (3 - 2 * t)


def camera_path(move, direction="default", n=81, strength=1.0):
    """Per-frame (focal multiplier, 3x4 camera-to-world pose) for a move.

    Pan right turns the camera right; tilt up turns it up; truck right moves it
    right; pedestal up raises it; arc right orbits it to the right around a
    subject ARC_RADIUS ahead, turning to keep the subject centred; crane rises
    while tilting down onto the scene.
    """
    if move not in MOVES:
        raise ValueError(f"unknown move {move!r}")
    d = direction if direction in DIRECTIONS else "default"
    sign = -1.0 if d in ("left", "up") else 1.0  # +1: right / down
    up = -1.0 if d == "down" else 1.0  # +1: up
    rng = np.random.default_rng(7)
    shake = rng.uniform(0, 2 * math.pi, size=6)
    out = []
    for i in range(n):
        t = ease(i / max(1, n - 1))
        R = np.eye(3)
        T = np.zeros(3)
        focal = 1.0
        if move == "Pan":
            R = rot_y(math.radians(PAN_DEG) * strength * t * sign)
        elif move == "Tilt":
            R = rot_x(math.radians(TILT_DEG) * strength * t * up)
        elif move == "Dolly in":
            T = np.array([0, 0, DOLLY * strength * t])
        elif move == "Dolly out":
            T = np.array([0, 0, -DOLLY * strength * t])
        elif move == "Truck":
            T = np.array([TRUCK * strength * t * sign, 0, 0])
        elif move == "Pedestal":
            T = np.array([0, -PEDESTAL * strength * t * up, 0])
        elif move == "Zoom in":
            focal = 1.0 + (ZOOM - 1.0) * strength * t
        elif move == "Zoom out":
            focal = 1.0 / (1.0 + (ZOOM - 1.0) * strength * t)
        elif move == "Arc":
            # Orbit around a subject straight ahead: arc right moves the camera
            # right and turns it left so the subject stays centred.
            phi = -math.radians(ARC_DEG) * strength * t * sign
            pivot = np.array([0, 0, ARC_RADIUS])
            R = rot_y(phi)
            T = pivot + R @ np.array([0, 0, -ARC_RADIUS])
        elif move == "Crane":
            R = rot_x(-math.radians(CRANE_TILT_DEG) * strength * t * up)
            T = np.array([0, -CRANE_RISE * strength * t * up, 0])
        elif move == "Handheld":
            s = i / max(1, n - 1) * 2 * math.pi
            k = 0.012 * strength
            R = rot_z(k * math.sin(1.3 * s + shake[0])) @ rot_y(k * 1.5 * math.sin(2.1 * s + shake[1])) @ rot_x(k * 1.5 * math.sin(1.7 * s + shake[2]))
            T = 0.04 * strength * np.array([math.sin(1.1 * s + shake[3]), math.sin(1.9 * s + shake[4]), 0.5 * math.sin(0.7 * s + shake[5])])
        out.append((focal, np.concatenate([R, T.reshape(3, 1)], axis=1)))
    return out
