import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main, imageDimensions, normalizeBaseUrl } from '../skills/shipyard-imagegen/scripts/imagegen.mjs';
import { mkdtemp, readFile, writeFile, access, readdir, rm, symlink, mkdir, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Real 2×3 images, generated once with ImageMagick. No image libraries needed at test time.
const fixtures = {
  png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADAQMAAACDJEzCAAAAA1BMVEUoeMjjfZP+AAAAC0lEQVQI12NgAAEAAAYAAWb0yWwAAAAASUVORK5CYII=', 'base64'),
  jpeg: Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAIDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAHCP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AASjQE//2Q==', 'base64'),
  webp: Buffer.from('UklGRjgAAABXRUJQVlA4ICwAAADQAQCdASoCAAMAAgA0JaACdLoB+AADsAD+6mX//M0THMfyZ/+Uq8FjdmwAAA==', 'base64'),
  lossless: Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAYAAAAdQvKIUuf+BiOh/AAA=', 'base64'),
  alpha: Buffer.from('UklGRloAAABXRUJQVlA4WAoAAAAQAAAAAQAAAgAAQUxQSAcAAAAAgICAgICAAFZQOCAsAAAA0AEAnQEqAgADAAIANCWgAnS6AfgAA7AA/upl//zNExzH8mf/lKvBY3ZsAAA=', 'base64'),
};
const imageResponse = (bytes = fixtures.png, extra = {}) => Response.json({ data: [{ b64_json: bytes.toString('base64'), ...extra }] });
const run = promisify(execFile);

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'shipyard-test-'));
  const original = { key: process.env.SHIPYARD_AI_API_KEY, base: process.env.SHIPYARD_AI_BASE_URL, home: process.env.HOME };
  process.env.SHIPYARD_AI_API_KEY = 'test-secret';
  process.env.SHIPYARD_AI_BASE_URL = 'https://gateway.example.com';
  // Isolate from any real ~/.config/shipyard-ai files on the test machine.
  process.env.HOME = dir;
  const logs = [], errors = [], calls = [];
  t.mock.method(console, 'log', value => logs.push(value));
  t.mock.method(console, 'error', value => errors.push(value));
  const network = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return imageResponse();
  });
  t.after(async () => {
    for (const [name, value] of [['SHIPYARD_AI_API_KEY', original.key], ['SHIPYARD_AI_BASE_URL', original.base], ['HOME', original.home]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const output = join(dir, 'result.png');
  const args = ['generate', '--model', 'test-model', '--prompt', 'test', '--out', output];
  return { dir, output, args, calls, logs, errors, network };
}

async function absent(path) {
  await assert.rejects(access(path), { code: 'ENOENT' });
}

function changed(bytes, mutate) {
  const copy = Buffer.from(bytes);
  mutate(copy);
  return copy;
}

test('recognizes real PNG, JPEG and all three static WebP headers and dimensions', () => {
  for (const [name, bytes] of Object.entries(fixtures)) {
    assert.deepEqual(imageDimensions(bytes), { width: 2, height: 3 }, name);
    for (let end = 0; end < bytes.length; end++) {
      assert.equal(imageDimensions(bytes.subarray(0, end)), undefined, `${name} truncated at ${end}`);
    }
  }
});

test('rejects invented headers, zero dimensions and malformed containers without throwing', () => {
  const fakePNG = Buffer.alloc(24);
  fixtures.png.copy(fakePNG, 0, 0, 8);
  fakePNG.writeUInt32BE(2, 16); fakePNG.writeUInt32BE(3, 20);
  const invalid = [
    Buffer.from('not-an-image'), fakePNG,
    changed(fixtures.png, b => b.writeUInt32BE(0, 16)),
    changed(fixtures.png, b => b.writeUInt32BE(0x80000000, 20)),
    changed(fixtures.png, b => b.write('NOPE', 12)),
    changed(fixtures.png, b => { b[24] = 3; }),
    changed(fixtures.png, b => { b[25] = 1; }),
    changed(fixtures.png, b => b.writeUInt32BE(0xffffffff, 33)),
    changed(fixtures.png, b => b.write('JUNK', 52)), // no IDAT
    changed(fixtures.jpeg, b => b.writeUInt16BE(0, 163)),
    changed(fixtures.jpeg, b => b.writeUInt16BE(1, 160)),
    changed(fixtures.jpeg, b => { b[0] = 0; }),
    changed(fixtures.webp, b => { b[23] = 0; }), // VP8 key-frame signature
    changed(fixtures.webp, b => b.writeUInt16LE(0, 26)),
    changed(fixtures.webp, b => b.writeUInt32LE(0xffffffff, 16)),
    changed(fixtures.webp, b => b.writeUInt32LE(1, 4)),
    changed(fixtures.lossless, b => { b[20] = 0; }),
    changed(fixtures.lossless, b => { b[24] |= 0x80; }), // reserved version bits
    changed(fixtures.alpha, b => { b[24] = 7; }), // canvas/frame disagree
  ];
  for (const [index, bytes] of invalid.entries()) assert.equal(imageDimensions(bytes), undefined, `case ${index}`);
});

test('models preserves default full response and filters arbitrary IDs, case-insensitively', async t => {
  const { network, logs } = await sandbox(t);
  const data = { object: 'list', metadata: { next: null }, data: [
    { id: 'Acme.Paint-v9', owned_by: 'one' },
    { id: 'vendor/PAINT.preview', owned_by: 'two' },
    { id: 'unrelated-3', owned_by: 'three' },
  ] };
  network.mock.mockImplementation(async (url, options) => {
    assert.equal(url, 'https://gateway.example.com/v1/models');
    assert.equal(options.method, undefined);
    assert.equal(options.headers.Authorization, 'Bearer test-secret');
    return Response.json(data);
  });
  const originalArgs = ['models'];
  await main(originalArgs);
  assert.deepEqual(originalArgs, ['models']);
  assert.equal(logs.pop(), JSON.stringify(data, null, 2));
  await main(['models', '--filter', 'pAiNt']);
  assert.deepEqual(JSON.parse(logs.pop()), { ...data, data: data.data.slice(0, 2) });
  await main(['models', '--ids', '--filter', 'PAINT']);
  assert.equal(logs.pop(), 'Acme.Paint-v9\nvendor/PAINT.preview');
  await main(['models', '--filter', '.paint-v']);
  assert.deepEqual(JSON.parse(logs.pop()).data, [data.data[0]]);
  await main(['models', '--ids']);
  assert.equal(logs.pop(), data.data.map(model => model.id).join('\n'));
  await main(['models', '--filter', 'no-such-model']);
  assert.deepEqual(JSON.parse(logs.pop()), { ...data, data: [] });
  await main(['models', '--filter', 'no-such-model', '--ids']);
  assert.equal(logs.length, 0);
});

test('models rejects invalid args before network and validates transformed response shapes', async t => {
  const { network, logs } = await sandbox(t);
  for (const args of [
    ['--filter'], ['--filter', ''], ['--filter', '--ids'],
    ['--filter', 'a', '--filter', 'b'], ['--ids', '--ids'],
    ['--ids', 'true'], ['--out', 'file'], ['--filter=x'], ['x'],
    ['--ids', '--help'], ['--force'],
  ]) await assert.rejects(main(['models', ...args]));
  assert.equal(network.mock.callCount(), 0);
  for (const data of [null, {}, { data: {} }, { data: [null] }, { data: [{ id: 4 }] }]) {
    network.mock.mockImplementation(async () => Response.json(data));
    await assert.rejects(main(['models', '--ids']), /Invalid model discovery response/);
    await assert.rejects(main(['models', '--filter', 'x']), /Invalid model discovery response/);
  }
  network.mock.mockImplementation(async () => Response.json({ data: [] }));
  await main(['models', '--ids']);
  assert.equal(logs.length, 0);
  network.mock.mockImplementation(async () => new Response('test-secret', { status: 401 }));
  await assert.rejects(main(['models']), /^Error: Model discovery HTTP 401$/);
});

test('local validation and dry-run do not authenticate, fetch, or create output directories', async t => {
  const { dir, args, network, logs } = await sandbox(t);
  await assert.rejects(main(['generate', '--prompt', 'test', '--out', 'result.png']), /model is required/);
  for (const extra of [
    ['--wat'], ['--size', '1x1'], ['--format', 'gif'], ['--quality', 'best'],
    ['--background', 'blue'], ['--timeout', 'NaN'], ['--timeout', '0'],
    ['--timeout', '3601'], ['--force', '--force'], ['--dry-run', '--dry-run'],
    ['--image', 'file.png'], ['--model', 'duplicate'], ['--prompt-file', 'file.txt'],
    ['--help', '--wat'], ['--filter', 'x'], ['--ids'],
  ]) await assert.rejects(main([...args, ...extra]));
  const promptFile = join(dir, 'prompt.txt');
  await writeFile(promptFile, 'a prompt from a file');
  const output = join(dir, 'nested', 'result.png');
  process.env.SHIPYARD_AI_API_KEY = '';
  await main(['generate', '--model', 'custom-v9', '--prompt-file', promptFile, '--out', output, '--dry-run']);
  const summary = JSON.parse(logs.pop());
  assert.equal(summary.prompt, 'a prompt from a file');
  assert.equal(summary.output, output);
  assert.equal(summary.model, 'custom-v9');
  assert.equal(network.mock.callCount(), 0);
  await absent(join(dir, 'nested'));
});

test('generation, dimension warnings, nested directories, edit form and detected format', async t => {
  const { dir, output, args, calls, logs, errors } = await sandbox(t);
  await main([...args, '--size', '1024x1024']);
  assert.deepEqual(await readFile(output), fixtures.png);
  assert.match(calls[0].url, /images\/generations$/);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    model: 'test-model', prompt: 'test', n: 1, size: '1024x1024', quality: 'auto', output_format: 'png',
  });
  const result = JSON.parse(logs.pop());
  assert.deepEqual({ width: result.width, height: result.height, format: result.format }, { width: 2, height: 3, format: 'png' });
  assert.equal(result.bytes, fixtures.png.length);
  assert.match(result.warnings[0], /Requested 1024x1024, received 2x3; output was not resized/);
  assert.equal(errors.length, 1);
  const edited = join(dir, 'nested', 'edit.png');
  await main(['edit', '--model', 'another-model', '--prompt', 'change background',
    '--image', output, '--image', output, '--mask', output, '--background', 'opaque', '--out', edited]);
  assert.match(calls[1].url, /images\/edits$/);
  const form = calls[1].options.body;
  assert.equal(form.get('model'), 'another-model');
  assert.equal(form.get('background'), 'opaque');
  assert.equal(form.getAll('image[]').length, 2);
  assert.equal(form.get('image[]').type, 'image/png');
  assert.deepEqual(Buffer.from(await form.get('mask').arrayBuffer()), fixtures.png);
  assert.deepEqual(await readFile(edited), fixtures.png);
  assert.equal(JSON.parse(logs.pop()).warnings, undefined);
  assert.deepEqual((await readdir(dir)).sort(), ['nested', 'result.png']);
  assert.deepEqual(await readdir(join(dir, 'nested')), ['edit.png']);
});

test('saves JPEG and all static WebP types, reporting actual format, not filename', async t => {
  const { dir, network, logs } = await sandbox(t);
  for (const name of ['jpeg', 'webp', 'lossless', 'alpha']) {
    const bytes = fixtures[name], format = name === 'jpeg' ? 'jpeg' : 'webp';
    const output = join(dir, `${name}.png`); // explicit format overrides extension
    network.mock.mockImplementation(async () => imageResponse(bytes, { revised_prompt: 'revised' }));
    await main(['generate', '--model', 'custom', '--prompt', 'test', '--out', output, '--format', format]);
    assert.deepEqual(await readFile(output), bytes);
    const result = JSON.parse(logs.pop());
    assert.equal(result.format, format);
    assert.equal(result.revised_prompt, 'revised');
    assert.equal(result.warnings, undefined);
  }
});

test('malformed payloads, invalid base64, non-images and truncated images preserve outputs and clean up', async t => {
  const { dir, output, args, network } = await sandbox(t);
  const invalid = [
    () => new Response('{'),
    ...[null, {}, { data: null }, { data: [] }, { data: [null] }, { data: [{}] },
      { data: { 0: { b64_json: fixtures.png.toString('base64') } } },
      ...[null, 42, {}, [], '', '!!!!', 'aGVsbG8', 'aGVsbG8===', 'aG Vs', 'AA=A', 'AB==', 'AAB=',
        'data:image/png;base64,AAAA', `${fixtures.png.toString('base64')}\n`,
        Buffer.from('not-an-image').toString('base64'),
        ...Object.values(fixtures).map(bytes => bytes.subarray(0, -1).toString('base64')),
      ].map(b64_json => ({ data: [{ b64_json }] })),
    ].map(data => () => Response.json(data)),
  ];
  for (const [index, response] of invalid.entries()) {
    network.mock.mockImplementation(async () => response());
    await assert.rejects(main(args), undefined, `new output, case ${index}`);
    assert.deepEqual(await readdir(dir), [], `cleanup, case ${index}`);
    await writeFile(output, 'keep-original');
    await assert.rejects(main([...args, '--force']), undefined, `force, case ${index}`);
    assert.equal(await readFile(output, 'utf8'), 'keep-original');
    assert.deepEqual(await readdir(dir), ['result.png']);
    await rm(output);
  }
});

test('rejects response format mismatches in both directions without touching existing output', async t => {
  const { dir, network } = await sandbox(t);
  for (const requested of ['png', 'jpeg', 'webp']) {
    for (const actual of ['png', 'jpeg', 'webp']) {
      if (actual === requested) continue;
      const output = join(dir, `result.${requested}`);
      const args = ['generate', '--model', 'custom', '--prompt', 'test', '--out', output];
      network.mock.mockImplementation(async () => imageResponse(fixtures[actual]));
      const error = new RegExp(`format mismatch: requested ${requested}, received ${actual}`);
      await assert.rejects(main(args), error);
      await absent(output);
      await writeFile(output, 'original');
      await assert.rejects(main([...args, '--force']), error);
      assert.equal(await readFile(output, 'utf8'), 'original');
      await rm(output);
      assert.deepEqual(await readdir(dir), []);
    }
  }
});

test('HTTP, network, and timeout failures preserve originals, redact HTTP secrets and release locks', async t => {
  const { dir, output, args, network } = await sandbox(t);
  for (const fail of [
    async () => new Response('bad test-secret', { status: 400 }),
    async () => new Response(`${'x'.repeat(1498)}test-secret`, { status: 400 }),
    async () => { throw Error('network unavailable'); },
    async () => { throw new DOMException('request timed out', 'TimeoutError'); },
  ]) {
    network.mock.mockImplementation(fail);
    await assert.rejects(main(args), error => {
      assert.doesNotMatch(error.message, /test-secret|xxte/);
      return true;
    });
    assert.deepEqual(await readdir(dir), []);
    await writeFile(output, 'original');
    await assert.rejects(main([...args, '--force']));
    assert.equal(await readFile(output, 'utf8'), 'original');
    await rm(output);
  }
  network.mock.mockImplementation(async () => imageResponse());
  await main(args); // failures did not leave a blocking sidecar
  assert.deepEqual(await readdir(dir), ['result.png']);
});

test('existing files, directories and dangling symlinks refuse before a paid request; force is atomic', async t => {
  const { dir, output, args, network } = await sandbox(t);
  await writeFile(output, 'original');
  await assert.rejects(main(args), /EEXIST/);
  assert.equal(await readFile(output, 'utf8'), 'original');
  await rm(output);
  await mkdir(output);
  await assert.rejects(main(args), /EEXIST/);
  await rm(output, { recursive: true });
  const target = join(dir, 'target.png');
  await symlink(target, output);
  await assert.rejects(main(args), /EEXIST/);
  await absent(target);
  assert.equal(network.mock.callCount(), 0);
  await writeFile(target, 'target-original');
  network.mock.mockImplementation(async () => {
    assert.equal(await readFile(output, 'utf8'), 'target-original');
    return imageResponse();
  });
  await main([...args, '--force']);
  assert.deepEqual(await readFile(output), fixtures.png);
  assert.equal(await readFile(target, 'utf8'), 'target-original'); // rename replaces symlink, not its target
  assert.deepEqual((await readdir(dir)).sort(), ['result.png', 'target.png']);
});

test('same-path concurrent invocations fail before billing, without output placeholders', async t => {
  const { dir, output, args, network } = await sandbox(t);
  for (const force of [false, true]) {
    if (force) await writeFile(output, 'original');
    const command = force ? [...args, '--force'] : args;
    let release, started;
    const ready = new Promise(resolve => { started = resolve; });
    network.mock.mockImplementation(async () => {
      started();
      return new Promise(resolve => { release = () => resolve(imageResponse()); });
    });
    const winner = main(command);
    try {
      await ready;
      if (force) assert.equal(await readFile(output, 'utf8'), 'original');
      else await absent(output);
      assert.deepEqual((await readdir(dir)).sort(), force ? ['result.png', 'result.png.lock'] : ['result.png.lock']);
      const calls = network.mock.callCount();
      await assert.rejects(main(command), /EEXIST/);
      assert.equal(network.mock.callCount(), calls);
      await access(`${output}.lock`); // losing invocation must not delete the winner's lock
    } finally { release(); await winner; }
    assert.deepEqual(await readFile(output), fixtures.png);
    assert.deepEqual(await readdir(dir), ['result.png']);
    await rm(output);
  }
});

test('atomic no-clobber installation preserves a file created by a non-cooperating writer', async t => {
  const { dir, output, args, network } = await sandbox(t);
  network.mock.mockImplementation(async () => {
    await absent(output);
    await writeFile(output, 'external-writer', { flag: 'wx' });
    return imageResponse();
  });
  await assert.rejects(main(args), /EEXIST/);
  assert.equal(await readFile(output, 'utf8'), 'external-writer');
  assert.deepEqual(await readdir(dir), ['result.png']);
});

test('partial temporary write failure preserves forced output and cleans temp and lock', async t => {
  const { dir, output, args } = await sandbox(t);
  await writeFile(output, 'original');
  const probe = await open(join(dir, 'probe'), 'w');
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  await rm(join(dir, 'probe'));
  const originalWrite = prototype.writeFile;
  const mockedWrite = t.mock.method(prototype, 'writeFile', async function () {
    await originalWrite.call(this, Buffer.from('partial'));
    // The final output must still contain its original bytes during the write.
    assert.equal(await readFile(output, 'utf8'), 'original');
    throw Object.assign(Error('simulated disk full'), { code: 'ENOSPC' });
  });
  try { await assert.rejects(main([...args, '--force']), /simulated disk full/); }
  finally { mockedWrite.mock.restore(); }
  assert.equal(await readFile(output, 'utf8'), 'original');
  assert.deepEqual(await readdir(dir), ['result.png']);
});

test('forced directory is rejected before provider request and preserves contents', async t => {
  const { dir, output, args, calls } = await sandbox(t);
  await mkdir(output);
  await writeFile(join(output, 'keep.txt'), 'original');
  await assert.rejects(main([...args, '--force']), /EISDIR/);
  assert.equal(calls.length, 0);
  assert.equal(await readFile(join(output, 'keep.txt'), 'utf8'), 'original');
  assert.deepEqual(await readdir(dir), ['result.png']);
});

test('executable symlink entrypoint supports --help and --dry-run without credentials or network', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shipyard-entry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executable = join(dir, 'shipyard-imagegen');
  await symlink(fileURLToPath(new URL('../skills/shipyard-imagegen/scripts/imagegen.mjs', import.meta.url)), executable);
  // A fetch guard makes accidental requests fail without leaving the machine.
  const guard = join(dir, 'no-network.mjs');
  await writeFile(guard, 'globalThis.fetch = () => { throw Error("NETWORK FORBIDDEN"); };');
  const env = { ...process.env, SHIPYARD_AI_API_KEY: '', SHIPYARD_AI_BASE_URL: '', HOME: dir, NODE_OPTIONS: '' };
  const help = await run(executable, ['--help'], { env });
  assert.match(help.stdout, /models \[--filter TEXT\] \[--ids\]/);
  assert.equal(help.stderr, '');
  const output = join(dir, 'nested', 'result.webp');
  const dry = await run(executable, ['generate', '--model', 'arbitrary-model', '--prompt', 'test',
    '--out', output, '--dry-run'], { env: { ...env, NODE_OPTIONS: `--import=${guard}` } });
  assert.equal(JSON.parse(dry.stdout).output_format, 'webp');
  assert.equal(JSON.parse(dry.stdout).model, 'arbitrary-model');
  assert.equal(dry.stderr, '');
  await absent(join(dir, 'nested'));
  await assert.rejects(run(executable, ['models', '--ids', '--wat'], { env }), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /Unknown models option/);
    return true;
  });
});


test('edit rejects invalid inputs and misaligned masks before authentication or billing', async t => {
  const { dir, calls, logs } = await sandbox(t);
  const input = join(dir, 'input.png'), mask = join(dir, 'mask.png');
  const output = join(dir, 'never-created', 'result.png');
  const args = ['edit', '--model', 'test-model', '--prompt', 'preserve subject', '--image', input, '--out', output];
  for (const bytes of [Buffer.from('not-an-image'), fixtures.jpeg]) {
    await writeFile(input, bytes);
    await assert.rejects(main(args), /Invalid input image or encoding\/extension mismatch/);
    await assert.rejects(main([...args, '--dry-run']), /Invalid input image or encoding\/extension mismatch/);
  }
  await writeFile(input, fixtures.png);
  await writeFile(mask, fixtures.jpeg);
  await assert.rejects(main([...args, '--mask', mask]), /Mask must be a structurally valid PNG/);
  await writeFile(mask, changed(fixtures.png, b => b.writeUInt32BE(3, 16)));
  await assert.rejects(main([...args, '--mask', mask]), /Mask dimensions must match/);
  assert.equal(calls.length, 0);
  await absent(join(dir, 'never-created'));
  await writeFile(mask, fixtures.png);
  await main([...args, '--mask', mask, '--dry-run']);
  assert.equal(calls.length, 0);
  assert.equal(JSON.parse(logs.at(-1)).images[0], input);
  await absent(join(dir, 'never-created'));
});

test('base URL normalizes an origin or an origin with /v1, and rejects unsafe forms', () => {
  for (const raw of ['https://gateway.example.com', 'https://gateway.example.com/', 'https://gateway.example.com/v1', 'https://gateway.example.com/v1/']) {
    assert.equal(normalizeBaseUrl(raw), 'https://gateway.example.com/v1', raw);
  }
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8080/proxy/v1'), 'http://127.0.0.1:8080/proxy/v1');
  assert.equal(normalizeBaseUrl('https://gateway.example.com/proxy'), 'https://gateway.example.com/proxy/v1');
  for (const raw of ['gateway.example.com', 'ftp://gateway.example.com', 'https://user:pass@gateway.example.com', 'https://gateway.example.com/?a=1', 'not a url']) {
    assert.throws(() => normalizeBaseUrl(raw), /Invalid Shipyard base URL/, raw);
  }
});

test('base URL and key come from env first, then ~/.config/shipyard-ai files', async t => {
  const { dir, args, calls, network } = await sandbox(t);
  network.mock.mockImplementation(async (url, options) => {
    calls.push({ url, options });
    return Response.json({ data: [{ id: 'img-1' }] });
  });
  const config = join(dir, '.config', 'shipyard-ai');
  await mkdir(config, { recursive: true });
  await writeFile(join(config, 'base-url'), '  https://files.example.com/v1/\n');
  await writeFile(join(config, 'api-key'), 'file-secret\n');

  await main(['models', '--ids']);
  assert.equal(calls.at(-1).url, 'https://gateway.example.com/v1/models');
  assert.equal(calls.at(-1).options.headers.Authorization, 'Bearer test-secret');

  process.env.SHIPYARD_AI_BASE_URL = '';
  process.env.SHIPYARD_AI_API_KEY = '';
  await main(['models', '--ids']);
  assert.equal(calls.at(-1).url, 'https://files.example.com/v1/models');
  assert.equal(calls.at(-1).options.headers.Authorization, 'Bearer file-secret');

  await rm(join(config, 'base-url'));
  const before = calls.length;
  await assert.rejects(main(['models']), /Missing Shipyard base URL: set SHIPYARD_AI_BASE_URL or write it to ~\/\.config\/shipyard-ai\/base-url/);
  await assert.rejects(main(args), /Missing Shipyard base URL/);
  assert.equal(calls.length, before);
  await absent(join(dir, 'result.png'));

  process.env.SHIPYARD_AI_BASE_URL = 'https://gateway.example.com';
  await rm(join(config, 'api-key'));
  await assert.rejects(main(['models']), /Missing Shipyard key/);
  assert.equal(calls.length, before);
});

test('dry-run reports the configured endpoint, or null when unconfigured, without network', async t => {
  const { args, network, logs } = await sandbox(t);
  await main([...args, '--dry-run']);
  assert.equal(JSON.parse(logs.pop()).endpoint, 'https://gateway.example.com/v1/images/generations');
  process.env.SHIPYARD_AI_BASE_URL = '';
  process.env.SHIPYARD_AI_API_KEY = '';
  await main([...args, '--dry-run']);
  assert.equal(JSON.parse(logs.pop()).endpoint, null);
  process.env.SHIPYARD_AI_BASE_URL = 'ftp://gateway.example.com';
  await assert.rejects(main([...args, '--dry-run']), /Invalid Shipyard base URL/);
  assert.equal(network.mock.callCount(), 0);
});
