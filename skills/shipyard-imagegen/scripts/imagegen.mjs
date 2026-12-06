#!/usr/bin/env node
import { readFile, mkdir, open, lstat, link, rename, unlink, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `shipyard-imagegen <generate|edit> --model ID --prompt TEXT --out FILE [options]
shipyard-imagegen models [--filter TEXT] [--ids]

Generate or edit images through Shipyard using an explicitly selected model.
  --filter TEXT         Case-insensitive model ID substring (models only)
  --ids                 Print one model ID per line (models only)
  --model ID            Required model ID; use models to discover live availability
  --prompt-file FILE    Read prompt from UTF-8 file instead of --prompt
  --image FILE          Edit target/reference; repeat for multiple images (edit only)
  --mask FILE           Optional PNG mask (edit only; transparent areas are edited)
  --size SIZE           auto, 1024x1024, 1536x1024, 1024x1536 (default: auto)
  --quality QUALITY     auto, low, medium, high (default: auto)
  --format FORMAT       png, jpeg, webp (default: inferred from --out)
  --background VALUE    auto, opaque, transparent (optional; provider-dependent)
  --timeout SECONDS     Request timeout (default: 300)
  --force               Replace an existing output (default: refuse)
  --dry-run             Print request summary without authentication/network/output
  --help                Show help

Gateway: SHIPYARD_AI_BASE_URL or ~/.config/shipyard-ai/base-url
  (an OpenAI-compatible origin such as https://gateway.example.com; a trailing /v1 is accepted).
Auth: SHIPYARD_AI_API_KEY or ~/.config/shipyard-ai/api-key.
No automatic retries (avoid duplicate charges).
Success prints JSON with the absolute output path. One image per invocation.
`;

export async function main(argv = process.argv.slice(2)) {
  if (!argv.length || (argv.length === 1 && argv[0] === '--help') ||
      (argv.length === 2 && ['models', 'generate', 'edit'].includes(argv[0]) && argv[1] === '--help')) {
    console.log(HELP); return;
  }
  const [mode, ...args] = argv;
  argv = args;
  if (mode === 'models') {
    let filter, ids = false;
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '--ids') {
        if (ids) throw Error('Duplicate --ids');
        ids = true;
      } else if (argv[i] === '--filter') {
        if (filter !== undefined) throw Error('Duplicate --filter');
        filter = argv[++i];
        if (!filter || filter.startsWith('--')) throw Error('Missing value for --filter');
      } else throw Error(`Unknown models option: ${argv[i]}`);
    }
    const base = await loadBaseUrl();
    const key = await loadKey();
    const response = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`Model discovery HTTP ${response.status}`);
    const data = await response.json();
    if (filter === undefined && !ids) { console.log(JSON.stringify(data, null, 2)); return; }
    if (!Array.isArray(data?.data) || data.data.some(model => typeof model?.id !== 'string')) {
      throw Error('Invalid model discovery response; expected data[] with string IDs');
    }
    const models = data.data.filter(model => filter === undefined || model.id.toLowerCase().includes(filter.toLowerCase()));
    if (ids) { if (models.length) console.log(models.map(model => model.id).join('\n')); }
    else console.log(JSON.stringify({ ...data, data: models }, null, 2));
    return;
  }
  if (!['generate', 'edit'].includes(mode)) throw Error('Expected generate or edit');
  const opts = { image: [] };
  const valued = new Set(['model', 'prompt', 'prompt-file', 'out', 'image', 'mask', 'size', 'quality', 'format', 'background', 'timeout']);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i].replace(/^--/, '');
    if (argv[i] !== `--${flag}`) throw Error(`Unexpected argument: ${argv[i]}`);
    if (['force', 'dry-run'].includes(flag)) {
      if (opts[flag]) throw Error(`Duplicate --${flag}`);
      opts[flag] = true; continue;
    }
    if (!valued.has(flag)) throw Error(`Unknown option: ${argv[i]}`);
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw Error(`Missing value for --${flag}`);
    if (flag === 'image') opts.image.push(value);
    else { if (opts[flag] !== undefined) throw Error(`Duplicate --${flag}`); opts[flag] = value; }
  }
  if (Boolean(opts.prompt) === Boolean(opts['prompt-file'])) throw Error('Provide exactly one of --prompt or --prompt-file');
  const prompt = opts['prompt-file'] ? await readFile(opts['prompt-file'], 'utf8') : opts.prompt;
  if (!prompt.trim()) throw Error('Prompt cannot be empty');
  if (!opts.out) throw Error('--out is required');
  if (!opts.model?.trim()) throw Error('--model is required; discover available IDs with models');
  if (mode === 'edit' && !opts.image.length) throw Error('edit requires --image');
  if (mode === 'generate' && (opts.image.length || opts.mask)) throw Error('Use edit for image inputs or masks');
  const format = opts.format ?? ({ '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp' }[extname(opts.out).toLowerCase()]);
  const size = opts.size ?? 'auto', quality = opts.quality ?? 'auto';
  for (const [name, value, choices] of [
    ['format', format, ['png','jpeg','webp']],
    ['size', size, ['auto','1024x1024','1536x1024','1024x1536']],
    ['quality', quality, ['auto','low','medium','high']],
    ['background', opts.background ?? 'auto', ['auto','opaque','transparent']],
  ]) if (!choices.includes(value)) throw Error(`Invalid ${name}; choose ${choices.join(', ')}`);
  const timeout = Number(opts.timeout ?? 300);
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 3600) throw Error('Timeout must be between 0 and 3600 seconds');
  const output = resolve(opts.out);
  const payload = { model: opts.model, prompt, n: 1, size, quality, output_format: format };
  if (opts.background) payload.background = opts.background;
  const form = new FormData();
  if (mode === 'edit') {
    for (const [key, value] of Object.entries(payload)) form.append(key, String(value));
    let target;
    for (const file of opts.image) {
      const expected = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp' }[extname(file).toLowerCase()];
      if (!expected) throw Error('Input images must be PNG, JPEG, or WebP');
      const bytes = await readFile(file), info = imageInfo(bytes);
      if (!info || info.format !== expected) throw Error(`Invalid input image or encoding/extension mismatch: ${file}`);
      target ??= info;
      form.append('image[]', new Blob([bytes], { type: `image/${info.format}` }), file.split('/').pop());
    }
    if (opts.mask) {
      const bytes = await readFile(opts.mask), info = imageInfo(bytes);
      if (info?.format !== 'png') throw Error('Mask must be a structurally valid PNG');
      if (info.width !== target.width || info.height !== target.height) throw Error('Mask dimensions must match the first edit image');
      form.append('mask', new Blob([bytes], { type: 'image/png' }), 'mask.png');
    }
  }
  const route = `/images/${mode === 'edit' ? 'edits' : 'generations'}`;
  if (opts['dry-run']) {
    // Dry runs work without configuration; a configured base URL is still validated.
    const base = await loadBaseUrl({ optional: true });
    console.log(JSON.stringify({ endpoint: base ? `${base}${route}` : null, ...payload, images: opts.image, mask: opts.mask, output }, null, 2));
    return;
  }
  const endpoint = `${await loadBaseUrl()}${route}`;
  const key = await loadKey();
  await mkdir(dirname(output), { recursive: true });
  // Cooperating invocations fail before billing; never reserve an empty output.
  // A crash can leave this sidecar lock; remove it only after checking no writer is active.
  const lockPath = `${output}.lock`;
  const lock = await open(lockPath, 'wx');
  let temporary;
  try {
    const existing = await lstat(output).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (existing && !opts.force) throw Error(`EEXIST: output already exists: ${output}`);
    if (existing?.isDirectory()) throw Error(`EISDIR: output is a directory: ${output}`);
    const response = await fetch(endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, ...(mode === 'generate' ? { 'Content-Type': 'application/json' } : {}) },
      body: mode === 'generate' ? JSON.stringify(payload) : form,
      signal: AbortSignal.timeout(timeout * 1000),
    });
    if (!response.ok) throw Error(`Shipyard HTTP ${response.status}: ${(await response.text()).replaceAll(key, '[redacted]').slice(0, 1500)}`);
    const data = await response.json();
    const image = Array.isArray(data?.data) ? data.data[0] : undefined;
    const encoded = image?.b64_json;
    if (encoded === undefined) throw Error('Shipyard returned no base64 image; expected data[0].b64_json');
    if (typeof encoded !== 'string' || !encoded.length || encoded.length % 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      throw Error('Shipyard returned invalid base64 image');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw Error('Shipyard returned non-canonical base64 image');
    const info = imageInfo(bytes);
    if (!info) throw Error('Shipyard returned an invalid or unrecognized PNG, JPEG, or WebP image');
    if (info.format !== format) throw Error(`Image format mismatch: requested ${format}, received ${info.format}`);
    const { width, height } = info;
    const candidate = `${output}.${randomUUID()}.tmp`;
    const handle = await open(candidate, 'wx');
    temporary = candidate;
    try { await handle.writeFile(bytes); } finally { await handle.close(); }
    // link() is atomic and fails if another writer created output during the request.
    // --force replaces only after the complete image has been validated and written.
    if (opts.force) await rename(temporary, output);
    else await link(temporary, output);
    const warnings = [];
    if (size !== 'auto' && `${width}x${height}` !== size) {
      warnings.push(`Requested ${size}, received ${width}x${height}; output was not resized.`);
    }
    for (const warning of warnings) console.error(`shipyard-imagegen: warning: ${warning}`);
    console.log(JSON.stringify({ output, bytes: bytes.length, model: payload.model, ...info, ...(warnings.length ? { warnings } : {}), ...(image.revised_prompt ? { revised_prompt: image.revised_prompt } : {}) }));
  } finally {
    try { if (temporary) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    finally { try { await lock.close(); } finally { await unlink(lockPath); } }
  }
}
export function imageDimensions(bytes) {
  const info = imageInfo(bytes);
  if (info) return { width: info.width, height: info.height };
}

// Static image header/container checks, not a pixel decoder or checksum validator.
function imageInfo(bytes) {
  const text = (start, end) => bytes.toString('latin1', start, end);
  const info = (format, width, height) => width > 0 && height > 0 ? { format, width, height } : undefined;
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) {
    if (bytes.readUInt32BE(8) !== 13 || text(12, 16) !== 'IHDR') return;
    const depths = { 0: [1,2,4,8,16], 2: [8,16], 3: [1,2,4,8], 4: [8,16], 6: [8,16] };
    if (!depths[bytes[25]]?.includes(bytes[24]) || bytes[26] || bytes[27] || bytes[28] > 1) return;
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    if (width > 0x7fffffff || height > 0x7fffffff) return;
    let imageData = false;
    for (let offset = 33; offset + 12 <= bytes.length;) {
      const length = bytes.readUInt32BE(offset), type = text(offset + 4, offset + 8);
      offset += 12 + length;
      if (offset > bytes.length || type === 'IHDR') return;
      if (type === 'IDAT' && length) imageData = true;
      if (type === 'IEND') return length === 0 && offset === bytes.length && imageData ? info('png', width, height) : undefined;
    }
  }
  if (bytes.length >= 26 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') {
    if (bytes.readUInt32LE(4) !== bytes.length - 8) return;
    let canvas, frame;
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const type = text(offset, offset + 4), length = bytes.readUInt32LE(offset + 4), start = offset + 8;
      offset = start + length + (length % 2);
      if (offset > bytes.length) return;
      if (type === 'VP8X') {
        if (canvas || length !== 10) return;
        canvas = info('webp', 1 + bytes.readUIntLE(start + 4, 3), 1 + bytes.readUIntLE(start + 7, 3));
      } else if (type === 'VP8 ') {
        if (frame || length < 10 || (bytes[start] & 1) || text(start + 3, start + 6) !== '\x9d\x01\x2a') return;
        frame = info('webp', bytes.readUInt16LE(start + 6) & 0x3fff, bytes.readUInt16LE(start + 8) & 0x3fff);
        if (!frame) return;
      } else if (type === 'VP8L') {
        if (frame || length < 5 || bytes[start] !== 0x2f) return;
        const bits = bytes.readUInt32LE(start + 1);
        if (bits >>> 29) return;
        frame = info('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      }
    }
    if (offset !== bytes.length || !frame || (canvas && (canvas.width !== frame.width || canvas.height !== frame.height))) return;
    return canvas ?? frame;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    let offset = 2, frame;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 0xff) return;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) return;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) return;
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
        if (length < 11 || ![8,12,16].includes(bytes[offset + 2]) || length !== 8 + 3 * bytes[offset + 7]) return;
        frame = info('jpeg', bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
      }
      if (marker === 0xda) return length >= 6 && length === 6 + 2 * bytes[offset + 2] && offset + length < bytes.length - 2 ? frame : undefined;
      offset += length;
    }
  }
}

const configFile = name => `${homedir()}/.config/shipyard-ai/${name}`;
const readConfig = async name => (await readFile(configFile(name), 'utf8').catch(() => '')).trim();

// Accepts an origin (https://gateway.example.com) or an origin + /v1; returns the /v1 API root.
export function normalizeBaseUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw Error('Invalid Shipyard base URL: expected an http(s) URL such as https://gateway.example.com'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('Invalid Shipyard base URL: only http and https are supported');
  if (url.username || url.password) throw Error('Invalid Shipyard base URL: credentials belong in SHIPYARD_AI_API_KEY, not the URL');
  if (url.search || url.hash) throw Error('Invalid Shipyard base URL: remove the query string or fragment');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  return `${url.origin}${path}/v1`;
}

async function loadBaseUrl({ optional = false } = {}) {
  const raw = (process.env.SHIPYARD_AI_BASE_URL || '').trim() || await readConfig('base-url');
  if (!raw) {
    if (optional) return;
    throw Error('Missing Shipyard base URL: set SHIPYARD_AI_BASE_URL or write it to ~/.config/shipyard-ai/base-url');
  }
  return normalizeBaseUrl(raw);
}

async function loadKey() {
  const key = (process.env.SHIPYARD_AI_API_KEY || '').trim() || await readConfig('api-key');
  if (!key) throw Error('Missing Shipyard key: set SHIPYARD_AI_API_KEY or ~/.config/shipyard-ai/api-key');
  return key;
}
if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(resolve(process.argv[1])).catch(() => resolve(process.argv[1]))).href) {
  main().catch(error => { console.error(`shipyard-imagegen: ${error.message}`); process.exitCode = 1; });
}
