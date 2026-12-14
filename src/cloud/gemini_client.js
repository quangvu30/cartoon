import fs from 'node:fs/promises';

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export function hasCloudKey() {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

async function fileToInlinePart(filePath) {
  const buf = await fs.readFile(filePath);
  const ext = filePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  return {
    inline_data: {
      mime_type: ext,
      data: buf.toString('base64'),
    },
  };
}

/**
 * Call Gemini Text / Vision LLM with structured JSON output support.
 */
export async function callGeminiJson({
  prompt,
  imagePaths = [],
  model = process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash',
  temperature = 0.2,
}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured');

  const parts = [];
  for (const p of imagePaths) {
    parts.push(await fileToInlinePart(p));
  }
  parts.push({ text: prompt });

  const res = await fetch(`${BASE_URL}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  return JSON.parse(text);
}

/**
 * Call Nano Banana (Gemini Image Generation / Editing model) to inpaint occluded parts
 * or synthesize a target pose reference image of the same character.
 */
export async function callNanoBananaEdit({
  prompt,
  imagePaths = [],
  outPath,
  model = process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image',
}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured');

  const parts = [];
  for (const p of imagePaths) {
    parts.push(await fileToInlinePart(p));
  }
  parts.push({ text: prompt });

  const res = await fetch(`${BASE_URL}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Nano Banana API ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const resParts = data.candidates?.[0]?.content?.parts || [];
  for (const part of resParts) {
    const imgData = part.inlineData || part.inline_data;
    if (imgData?.data) {
      await fs.writeFile(outPath, Buffer.from(imgData.data, 'base64'));
      return outPath;
    }
  }
  throw new Error('Nano Banana response did not contain an image');
}
