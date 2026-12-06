#!/usr/bin/env node
// Renders README terminal screenshots into assets/ by running the real CLI
// against a local mock gateway. Never contacts a real gateway or uses a real key.
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'skills/shipyard-imagegen/scripts/imagegen.mjs');
const PORT = 8787;
const KEY = 'demo-key';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function gradientPNG(width, height) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      row[1 + x * 3] = 20 + (x * 60) / width;
      row[2 + x * 3] = 90 + (y * 100) / height;
      row[3 + x * 3] = 160 + (x * 80) / width;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const image = gradientPNG(1536, 1024).toString('base64');
const server = createServer((req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'unauthorized' });
  if (req.method === 'GET' && req.url === '/v1/models') {
    return send(200, { object: 'list', data: ['gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2', 'text-model-large']
      .map(id => ({ id, object: 'model', owned_by: 'mock' })) });
  }
  if (req.method === 'POST' && req.url === '/v1/images/generations') {
    req.resume();
    return req.on('end', () => send(200, { data: [{ b64_json: image }] }));
  }
  send(404, { error: 'not found' });
});
await new Promise(done => server.listen(PORT, '127.0.0.1', done));

const work = await realpath(await mkdtemp(join(tmpdir(), 'shipyard-shots-')));
const home = join(work, 'home');
const project = join(work, 'project');
await mkdir(home); await mkdir(project);
const clean = { PATH: process.env.PATH, HOME: home, NO_COLOR: '1' };
const configured = { ...clean, SHIPYARD_AI_BASE_URL: `http://127.0.0.1:${PORT}`, SHIPYARD_AI_API_KEY: KEY };

function run(args, env) {
  return new Promise(done => execFile(process.execPath, [cli, ...args], { cwd: project, env }, (error, stdout, stderr) =>
    done({ code: error?.code ?? 0, text: (stdout + stderr).replaceAll(project, '~/project').trimEnd() })));
}

const sessions = {
  help: [{ cmd: 'shipyard-imagegen --help', ...(await run(['--help'], clean)) }],
  'missing-config': [
    { cmd: 'shipyard-imagegen models --ids', ...(await run(['models', '--ids'], clean)) },
    { cmd: 'export SHIPYARD_AI_BASE_URL=https://gateway.example.com', text: '' },
    { cmd: 'shipyard-imagegen models --ids', ...(await run(['models', '--ids'], { ...clean, SHIPYARD_AI_BASE_URL: 'https://gateway.example.com' })) },
  ],
  'models-generate': [
    { cmd: `export SHIPYARD_AI_BASE_URL=http://127.0.0.1:${PORT}   # local mock gateway`, text: '' },
    { cmd: 'shipyard-imagegen models --filter image --ids', ...(await run(['models', '--filter', 'image', '--ids'], configured)) },
    { cmd: "shipyard-imagegen generate --model gpt-image-2.5 \\\n    --prompt 'A ceramic mug on a sunlit oak table' \\\n    --size 1536x1024 --out output/mug.png",
      ...(await run(['generate', '--model', 'gpt-image-2.5', '--prompt', 'A ceramic mug on a sunlit oak table', '--size', '1536x1024', '--out', 'output/mug.png'], configured)) },
  ],
};
server.close();
await rm(work, { recursive: true, force: true });

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function wrap(line, width) {
  if (line.length <= width) return [line];
  const parts = [];
  let rest = line;
  while (rest.length > width) {
    let cut = Math.max(rest.lastIndexOf(',', width - 1), rest.lastIndexOf(' ', width - 1));
    cut = cut > width / 2 ? cut + 1 : width;
    parts.push(rest.slice(0, cut)); rest = '  ' + rest.slice(cut);
  }
  return [...parts, rest];
}
function render(name, session) {
  const cols = 96, charW = 8.4, lineH = 20, padX = 20, top = 52;
  const lines = [];
  for (const step of session) {
    step.cmd.split('\n').forEach((part, i) => lines.push({ kind: i ? 'cmdcont' : 'cmd', text: part }));
    for (const line of step.text ? step.text.split('\n') : []) {
      for (const piece of wrap(line, cols)) lines.push({ kind: /^shipyard-imagegen: /.test(line) ? 'err' : 'out', text: piece });
    }
  }
  const width = Math.round(cols * charW + padX * 2), height = top + lines.length * lineH + 20;
  const body = lines.map((line, i) => {
    const y = top + i * lineH + 14;
    if (line.kind === 'cmd') return `<text x="${padX}" y="${y}"><tspan class="p">$ </tspan><tspan class="c">${esc(line.text)}</tspan></text>`;
    if (line.kind === 'cmdcont') return `<text x="${padX}" y="${y}" class="c">${esc(line.text)}</text>`;
    return `<text x="${padX}" y="${y}" class="${line.kind === 'err' ? 'e' : 'o'}">${esc(line.text)}</text>`;
  }).join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Terminal: ${esc(session[0].cmd.split('\n')[0])}">
  <style>
    text { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace; font-size: 14px; white-space: pre; }
    .p { fill: #5eead4; font-weight: 700; } .c { fill: #f8fafc; font-weight: 600; } .o { fill: #cbd5e1; } .e { fill: #fca5a5; }
  </style>
  <rect width="${width}" height="${height}" rx="10" fill="#0f172a"/>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="none" stroke="#334155"/>
  <circle cx="22" cy="20" r="6" fill="#f87171"/><circle cx="42" cy="20" r="6" fill="#fbbf24"/><circle cx="62" cy="20" r="6" fill="#34d399"/>
  <text x="${width / 2}" y="25" text-anchor="middle" style="fill:#64748b;font-size:12px">shipyard-imagegen — ${name}</text>
  ${body}
</svg>
`;
}
await mkdir(join(root, 'assets'), { recursive: true });
for (const [name, session] of Object.entries(sessions)) {
  await writeFile(join(root, 'assets', `${name}.svg`), render(name, session));
  console.log(`assets/${name}.svg`);
}
