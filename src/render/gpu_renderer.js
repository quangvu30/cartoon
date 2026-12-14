import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { Resvg } from '@resvg/resvg-js';

/**
 * Render an array of SVG strings to PNG files on disk.
 * Uses GPU-accelerated Headless Chromium (ANGLE/Vulkan/WebGL) by default,
 * with automatic fallback to @resvg/resvg-js if GPU browser fails.
 */
export async function renderSvgFrames({
  svgs,
  outDir,
  width,
  height,
  backend = process.env.RENDER_BACKEND || 'gpu',
  prefix = 'frame_',
}) {
  await fs.mkdir(outDir, { recursive: true });
  const framePaths = [];

  if (backend === 'gpu') {
    try {
      const browser = await chromium.launch({
        headless: true,
        args: [
          '--use-gl=angle',
          '--use-angle=vulkan',
          '--enable-features=Vulkan',
          '--ignore-gpu-blocklist',
          '--enable-webgl',
          '--no-sandbox',
        ],
      });

      try {
        const context = await browser.newContext({
          viewport: { width, height },
          deviceScaleFactor: 1,
        });
        const page = await context.newPage();

        await page.setContent(`<!DOCTYPE html>
<html>
<head>
<style>
  html, body { margin: 0; padding: 0; overflow: hidden; background: transparent; }
  canvas { display: block; width: ${width}px; height: ${height}px; }
</style>
</head>
<body>
  <canvas id="c" width="${width}" height="${height}"></canvas>
  <script>
    const canvas = document.getElementById('c');
    const ctx = canvas.getContext('2d', { alpha: true, willReadFrequently: false });
    window.renderSvgFrame = async (svgText) => {
      const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.decoding = 'sync';
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
          img.src = url;
        });
        ctx.clearRect(0, 0, ${width}, ${height});
        ctx.drawImage(img, 0, 0, ${width}, ${height});
      } finally {
        URL.revokeObjectURL(url);
      }
    };
  </script>
</body>
</html>`);

        const canvasEl = page.locator('#c');
        for (let i = 0; i < svgs.length; i++) {
          await page.evaluate((s) => window.renderSvgFrame(s), svgs[i]);
          const filePath = path.join(outDir, `${prefix}${String(i + 1).padStart(4, '0')}.png`);
          await canvasEl.screenshot({ path: filePath, omitBackground: true });
          framePaths.push(filePath);
        }
        return { backendUsed: 'gpu-chromium', framePaths };
      } finally {
        await browser.close();
      }
    } catch (err) {
      console.warn(`[gpu_renderer] GPU Chromium fallback to resvg: ${err.message}`);
    }
  }

  // Fallback / fast CPU vector rasterizer
  for (let i = 0; i < svgs.length; i++) {
    const resvg = new Resvg(svgs[i], {
      fitTo: { mode: 'width', value: width },
    });
    const pngBuffer = resvg.render().asPng();
    const filePath = path.join(outDir, `${prefix}${String(i + 1).padStart(4, '0')}.png`);
    await fs.writeFile(filePath, pngBuffer);
    framePaths.push(filePath);
  }
  return { backendUsed: 'resvg', framePaths };
}

/**
 * Render a horizontal contact sheet strip of key frames for VLM visual critique or inspection.
 */
export async function renderContactSheet({ framePaths, outPath, sharp }) {
  const metas = await Promise.all(framePaths.map((p) => sharp(p).metadata()));
  const w = metas[0].width;
  const h = metas[0].height;
  const composites = framePaths.map((p, idx) => ({
    input: p,
    left: idx * w,
    top: 0,
  }));
  await sharp({
    create: {
      width: w * framePaths.length,
      height: h,
      channels: 4,
      background: { r: 245, g: 245, b: 245, alpha: 1 },
    },
  })
    .composite(composites)
    .png()
    .toFile(outPath);
  return outPath;
}
