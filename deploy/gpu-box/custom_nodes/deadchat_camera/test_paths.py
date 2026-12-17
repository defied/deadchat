"""python -m unittest test_paths (numpy only)."""
import math
import unittest

import numpy as np

from paths import MOVES, camera_path


def pos(pose):
    return pose[1][:, 3]


def forward(pose):
    return pose[1][:, :3] @ np.array([0, 0, 1.0])


class Paths(unittest.TestCase):
    def test_every_move_starts_at_the_frame(self):
        for m in MOVES:
            p = camera_path(m, n=81)
            self.assertEqual(len(p), 81)
            self.assertTrue(np.allclose(p[0][1], np.concatenate([np.eye(3), np.zeros((3, 1))], 1), atol=0.05), m)

    def test_arc_orbits_the_subject(self):
        p = camera_path("Arc", "right", 81)
        end = p[-1]
        self.assertGreater(pos(end)[0], 1.0, "moves right")
        # Still looks at the subject 2.5 ahead of where it started.
        to_subject = np.array([0, 0, 2.5]) - pos(end)
        cos = forward(end) @ to_subject / np.linalg.norm(to_subject)
        self.assertGreater(cos, 0.999)
        self.assertAlmostEqual(np.linalg.norm(to_subject), 2.5, places=6)
        self.assertLess(pos(camera_path("Arc", "left", 81)[-1])[0], -1.0)

    def test_pan_turns_without_moving_and_dolly_moves_without_turning(self):
        pan = camera_path("Pan", "right")[-1]
        self.assertTrue(np.allclose(pos(pan), 0))
        self.assertGreater(forward(pan)[0], 0.5)
        dolly = camera_path("Dolly in")[-1]
        self.assertTrue(np.allclose(dolly[1][:, :3], np.eye(3)))
        self.assertGreater(pos(dolly)[2], 1.9)

    def test_crane_rises_and_looks_down(self):
        c = camera_path("Crane")[-1]
        self.assertLess(pos(c)[1], -1.5, "up is -y")
        self.assertGreater(forward(c)[1], 0.2, "looks down (+y)")

    def test_zoom_changes_focal_only(self):
        z = camera_path("Zoom in")[-1]
        self.assertAlmostEqual(z[0], 1.8)
        self.assertTrue(np.allclose(pos(z), 0))


if __name__ == "__main__":
    unittest.main()
