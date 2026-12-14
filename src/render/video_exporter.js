import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);

/**
 * Encode a numbered PNG sequence into MP4 using NVIDIA NVENC GPU acceleration,
 * falling back to libx264 if NVENC is unavailable.
 */
export async function exportMp4({
  framesDir,
  prefix = 'frame_',
  fps = 30,
  outPath,
  codec = process.env.VIDEO_CODEC || 'auto',
}) {
  const inputPattern = path.join(framesDir, `${prefix}%04d.png`);
  const codecsToTry = codec === 'auto' ? ['h264_nvenc', 'libx264'] : [codec];

  let lastErr = null;
  for (const vcodec of codecsToTry) {
    try {
      const args = [
        '-y',
        '-framerate', String(fps),
        '-i', inputPattern,
        '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-c:v', vcodec,
        '-pix_fmt', 'yuv420p',
      ];
      if (vcodec === 'h264_nvenc') {
        args.push('-preset', 'p4', '-cq', '19');
      } else {
        args.push('-crf', '18', '-preset', 'medium');
      }
      args.push(outPath);

      await execFileAsync('ffmpeg', args);
      return { outPath, codecUsed: vcodec };
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`FFmpeg export failed: ${lastErr?.message || 'unknown error'}`);
}
