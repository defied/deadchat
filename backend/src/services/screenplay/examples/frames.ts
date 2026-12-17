// Stills from a shot example: the image itself, or frames sampled across a
// video clip (ffmpeg). ShotVL reads the stills; the middle one stands for the
// shot when a frame is drawn from it.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

export const FRAME_COUNT = 8;

export interface Stills {
  /** JPEG stills in time order (one for an image). */
  frames: Buffer[];
  /** Index of the still that stands for the shot. */
  key: number;
  width: number;
  height: number;
  /** Video length, seconds. */
  duration?: number;
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.toString());
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('Videos need ffmpeg on the server. Add it to the backend image, or use a still from the clip.'));
      reject(new Error((stderr || err.message).toString().trim().split('\n').pop() || `${cmd} failed`));
    }),
  );
}

export const frameDeps = { run };

/** Shrink a still for the models: long side 1280, JPEG. */
async function still(buf: Buffer): Promise<{ jpg: Buffer; width: number; height: number }> {
  const img = sharp(buf, { animated: false }).rotate().resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 });
  const { data, info } = await img.toBuffer({ resolveWithObject: true });
  return { jpg: data, width: info.width, height: info.height };
}

export async function imageStills(file: string): Promise<Stills> {
  const s = await still(fs.readFileSync(file));
  return { frames: [s.jpg], key: 0, width: s.width, height: s.height };
}

export async function videoDuration(file: string): Promise<number> {
  const out = await frameDeps.run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
  const d = parseFloat(out.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error('Couldn’t read the length of that video');
  return d;
}

/** Times to sample: evenly inside [from, to], away from the cut at either end. */
export function sampleTimes(from: number, to: number, count = FRAME_COUNT): number[] {
  const len = Math.max(0.04, to - from);
  return Array.from({ length: count }, (_, i) => +(from + (len * (i + 0.5)) / count).toFixed(3));
}

export async function videoStills(file: string, range?: { in?: number; out?: number }, count = FRAME_COUNT): Promise<Stills> {
  const duration = await videoDuration(file);
  const from = Math.min(Math.max(0, range?.in ?? 0), duration);
  const to = Math.min(duration, Math.max(from + 0.1, range?.out ?? duration));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'example-frames-'));
  try {
    const frames: Buffer[] = [];
    let size = { width: 0, height: 0 };
    for (const [i, t] of sampleTimes(from, to, count).entries()) {
      const out = path.join(dir, `f${i}.png`);
      await frameDeps.run('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-y', out]);
      if (!fs.existsSync(out)) continue;
      const s = await still(fs.readFileSync(out));
      size = { width: s.width, height: s.height };
      frames.push(s.jpg);
    }
    if (!frames.length) throw new Error('Couldn’t read any frames from that video');
    return { frames, key: Math.floor(frames.length / 2), ...size, duration };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
