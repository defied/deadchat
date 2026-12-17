"""DeadChat camera path: a WanCameraEmbedding for every shot move DeadChat uses.

ComfyUI's own WanCameraEmbedding only knows sideways/up-down moves, dolly
("Zoom") and roll. This node adds pan and tilt (rotation), truck, pedestal,
real zooms, handheld, arc (orbit around the subject) and crane, for Wan 2.2
Fun Camera Control. Install: copy this folder into ComfyUI's custom_nodes.
"""
import numpy as np
import torch

import comfy.model_management
from comfy_extras.nodes_camera_trajectory import process_pose_params

from .paths import DIRECTIONS, MOVES, camera_path


def embedding(move, direction, width, height, length, strength, fx=0.5, fy=0.5, cx=0.5, cy=0.5):
    rows = []
    for focal, pose in camera_path(move, direction, length, strength):
        row = [0.0, fx * focal, fy * focal, cx, cy, 0.0, 0.0]
        row.extend(pose[0].tolist())
        row.extend(pose[1].tolist())
        row.extend(pose[2].tolist())
        row.extend([0.0, 0.0, 0.0, 1.0])
        rows.append(row)
    cam_params = np.array(rows, dtype=np.float64)
    video = process_pose_params(cam_params, width=width, height=height)
    video = video.permute([3, 0, 1, 2]).unsqueeze(0).to(device=comfy.model_management.intermediate_device())
    # Same packing as ComfyUI's WanCameraEmbedding (first frame repeated, 4 frames per latent).
    video = torch.concat([torch.repeat_interleave(video[:, :, 0:1], repeats=4, dim=2), video[:, :, 1:]], dim=2).transpose(1, 2)
    b, f, c, h, w = video.shape
    video = video.contiguous().view(b, f // 4, 4, c, h, w).transpose(2, 3)
    video = video.contiguous().view(b, f // 4, c * 4, h, w).transpose(1, 2)
    return video


class DeadchatCameraPath:
    CATEGORY = "model/conditioning/wan/camera"
    RETURN_TYPES = ("WAN_CAMERA_EMBEDDING", "INT", "INT", "INT")
    RETURN_NAMES = ("camera_embedding", "width", "height", "length")
    FUNCTION = "run"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "move": (MOVES, {"default": "Static"}),
                "direction": (DIRECTIONS, {"default": "default"}),
                "width": ("INT", {"default": 832, "min": 16, "max": 8192, "step": 16}),
                "height": ("INT", {"default": 480, "min": 16, "max": 8192, "step": 16}),
                "length": ("INT", {"default": 81, "min": 1, "max": 8192, "step": 4}),
                "strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 3.0, "step": 0.05}),
            }
        }

    def run(self, move, direction, width, height, length, strength):
        return (embedding(move, direction, width, height, length, strength), width, height, length)


NODE_CLASS_MAPPINGS = {"DeadchatCameraPath": DeadchatCameraPath}
NODE_DISPLAY_NAME_MAPPINGS = {"DeadchatCameraPath": "DeadChat Camera Path (Wan)"}
