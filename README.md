<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="shipyard-imagegen logo: a sailboat inside an image frame">
</p>

<h1 align="center">shipyard-imagegen</h1>

<p align="center">
  <strong>Generate and edit images from your terminal or coding agent through an OpenAI-compatible Shipyard gateway. One file, zero dependencies.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&amp;logoColor=white" alt="Node.js >=22"></a>
  <a href="https://github.com/mesterM12/shipyard-imagegen/releases/latest"><img src="https://img.shields.io/github/v/release/mesterM12/shipyard-imagegen?color=0f766e" alt="Latest release"></a>
</p>

`shipyard-imagegen` is a small command-line client for the image endpoints of a Shipyard AI gateway (`/v1/models`, `/v1/images/generations`, `/v1/images/edits`). It ships with an agent skill that teaches coding agents such as Claude Code, Codex, and Pi when and how to use it: how to pick a live model, write a production brief, run edits without clobbering files, and check the result before calling it done.

<p align="center">
  <img src="assets/models-generate.svg" alt="Terminal: listing image models and generating a 1536x1024 PNG against a local mock gateway">
</p>

## Contents

- [Why shipyard-imagegen](#why-shipyard-imagegen)
- [Features](#features)
- [Install](#install)
- [Configuration](#configuration)
- [Usage](#usage)
- [Agent skill](#agent-skill)
- [Development](#development)
- [License](#license)

## Why shipyard-imagegen

Agents that can write code often can't make pictures. When they try, they tend to write a one-off API script, guess a model name, overwrite the last output, and call any saved file a success. `shipyard-imagegen` replaces that with one predictable command:

- **No guessing.** You pass `--model` on every call, and `models` lists what your gateway offers right now. The CLI has no built-in model list or default.
- **No surprises on disk.** Existing outputs are never overwritten unless you pass `--force`. Images are validated, written to a temporary file, then moved into place atomically.
- **No surprise charges.** Requests are never retried automatically, `--dry-run` checks a request without sending it, and argument errors are caught before any network call.
- **Nothing to install but Node.** One ES module, no runtime dependencies, no build step.

## Features

- **Generate** an image from a prompt or a UTF-8 prompt file.
- **Edit** one or more input images, with an optional PNG mask, through the edit endpoint. Repeat `--image` to pass several references.
- **Discover models** with `models`, filtered by a case-insensitive ID substring, as full JSON or one ID per line.
- **Validate before spending:** input images must match their file extension, masks must match the first image's size, and option values are checked before authentication.
- **Check the response:** the CLI rejects malformed base64 and PNG, JPEG, or WebP containers that don't parse, and warns when the returned size differs from the requested size.
- **Script-friendly output:** success prints one JSON line with the absolute output path, byte count, model, format, and dimensions. Errors print one `shipyard-imagegen: ...` line and exit `1`.
- **Agent skill** in [`skills/shipyard-imagegen`](skills/shipyard-imagegen/SKILL.md), with references for model evidence, web assets and design comps, and acceptance checks.

## Install

Requires Node.js 22 or newer. Each [GitHub release](https://github.com/mesterM12/shipyard-imagegen/releases) ships a pnpm package tarball and its SHA-256 checksum. The package is not published to the npm registry.

### With mise

Add the release tarball to your global mise config (`~/.config/mise/config.toml`). The value is the tarball's SHA-256, the same as in the release's `shipyard-imagegen-1.0.0.tgz.sha256` file, and it's what `mise ls` shows as the version:

```toml
[tools]
"npm:https://github.com/mesterM12/shipyard-imagegen/releases/download/v1.0.0/shipyard-imagegen-1.0.0.tgz" = "1ceb7c4f9fdf77332610701996066e13e93eb5f73798f1658f78ca7ff48c5d5a"
```

Then run `mise install` and check it with `shipyard-imagegen --help`. To try it without touching your global config, put the same `[tools]` entry in a `mise.toml` in a scratch directory, then run `mise trust && mise install && mise exec -- shipyard-imagegen --help` there.

### With pnpm

Download the tarball and its checksum, verify it, then install it globally:

```sh
release='https://github.com/mesterM12/shipyard-imagegen/releases/download/v1.0.0'
curl --fail --location --remote-name "$release/shipyard-imagegen-1.0.0.tgz" &&
  curl --fail --location --remote-name "$release/shipyard-imagegen-1.0.0.tgz.sha256" &&
  shasum -a 256 --check shipyard-imagegen-1.0.0.tgz.sha256

pnpm add -g ./shipyard-imagegen-1.0.0.tgz
shipyard-imagegen --help
```

The checksum is produced after a clean `pnpm pack` with `shasum -a 256 shipyard-imagegen-1.0.0.tgz > shipyard-imagegen-1.0.0.tgz.sha256`. It confirms that the download is intact; because it is published next to the tarball, it doesn't prove who published it. Install the tarball only after the checksum matches. A global pnpm install needs pnpm's global bin directory on your `PATH`; run `pnpm setup` if pnpm says it isn't.

### From a checkout

No install or build step is needed:

```sh
git clone https://github.com/mesterM12/shipyard-imagegen.git
node shipyard-imagegen/skills/shipyard-imagegen/scripts/imagegen.mjs --help
```

## Configuration

The CLI needs two values. Each is read from an environment variable first, then from a file. Empty values count as unset.

| Setting | Environment variable | File fallback |
| --- | --- | --- |
| Gateway base URL | `SHIPYARD_AI_BASE_URL` | `~/.config/shipyard-ai/base-url` |
| API key | `SHIPYARD_AI_API_KEY` | `~/.config/shipyard-ai/api-key` |

The base URL can be the gateway origin (`https://gateway.example.com`) or include the API prefix (`https://gateway.example.com/v1`); both resolve to the same `/v1` routes. It must be an `http` or `https` URL without credentials, a query string, or a fragment. There is no default gateway: if neither the variable nor the file is set, the CLI stops before sending anything and says which settings it checked.

<p align="center">
  <img src="assets/missing-config.svg" alt="Terminal: models fails with a clear message naming SHIPYARD_AI_BASE_URL and the base-url file, then the API key equivalents">
</p>

To store both in files, keeping the key out of your shell history:

```sh
mkdir -p ~/.config/shipyard-ai && chmod 700 ~/.config/shipyard-ai
printf '%s\n' 'https://gateway.example.com' > ~/.config/shipyard-ai/base-url
read -rs key && printf '%s\n' "$key" > ~/.config/shipyard-ai/api-key && unset key
chmod 600 ~/.config/shipyard-ai/api-key
```

Prompts and input images are sent to the configured gateway, and live requests may be billed. `--help` and `--dry-run` work without any configuration.

## Usage

<p align="center">
  <img src="assets/help.svg" alt="Terminal: shipyard-imagegen --help">
</p>

### List models

```sh
shipyard-imagegen models --filter image --ids   # one matching ID per line
shipyard-imagegen models                        # the gateway's full JSON response
```

`--filter` matches a case-insensitive substring of the model ID; it doesn't check what a model can do.

### Generate

```sh
shipyard-imagegen generate --model gpt-image-2.5 \
  --prompt 'A studio photograph of a ceramic cup on warm ivory paper' \
  --size 1536x1024 --out output/cup.png
```

Use `--prompt-file brief.txt` for long or shell-sensitive prompts. The output format follows the file extension (`.png`, `.jpg`/`.jpeg`, `.webp`) unless you pass `--format`. Add `--dry-run` to see the request summary without authenticating, sending anything, or creating files.

### Edit

```sh
shipyard-imagegen edit --model gpt-image-2.5 \
  --image assets/product.png \
  --prompt 'Keep the bottle shape and label unchanged. Replace only the background with soft ivory.' \
  --out output/product-ivory.png
```

Repeat `--image` to add references, and describe each input's role by order in the prompt. `--mask mask.png` adds a PNG mask whose transparent areas mark what to change; it must have the same dimensions as the first image.

### Output and exit status

On success, stdout gets one JSON line:

```json
{"output":"/abs/path/output/cup.png","bytes":2183464,"model":"gpt-image-2.5","format":"png","width":1536,"height":1024}
```

It also includes `warnings` when the returned size differs from `--size`, and `revised_prompt` when the gateway returns one. Any failure exits `1` with a single `shipyard-imagegen: ...` line on stderr. A gateway error body is included with the API key redacted.

| Option | Values |
| --- | --- |
| `--size` | `auto` (default), `1024x1024`, `1536x1024`, `1024x1536` |
| `--quality` | `auto` (default), `low`, `medium`, `high` |
| `--background` | `auto`, `opaque`, `transparent` (provider-dependent) |
| `--timeout` | Seconds, greater than 0 and at most 3600 (default: 300) |
| `--force` | Replace an existing output, only after the new image is validated |

Each invocation produces one image. Requests are never retried: a timed-out call may still have completed, and been billed, on the gateway. Whether a model supports a size, mask, or transparent background depends on the gateway; the CLI checks the request shape, not provider capabilities.

## Agent skill

The skill lives in [`skills/shipyard-imagegen`](skills/shipyard-imagegen/SKILL.md): `SKILL.md`, its `references/`, and the CLI itself under `scripts/`. Agents call `shipyard-imagegen` from `PATH`. If that isn't available, the skill tells them to run `node <skill-directory>/scripts/imagegen.mjs`, which works from a checkout, an installed package, or a linked copy.

Link the skill directory into your agents' skill folders. From a checkout:

```sh
skill="$PWD/skills/shipyard-imagegen"
mkdir -p ~/.agents/skills ~/.claude/skills
ln -s "$skill" ~/.agents/skills/shipyard-imagegen   # shared Agent Skills location (Pi, Codex, others)
ln -s "$skill" ~/.claude/skills/shipyard-imagegen   # Claude Code
```

From a global pnpm install, link `"$(pnpm root -g)/shipyard-imagegen/skills/shipyard-imagegen"` instead. With mise, the skill is at `"$(mise where "npm:https://github.com/mesterM12/shipyard-imagegen/releases/download/v1.0.0/shipyard-imagegen-1.0.0.tgz")/node_modules/shipyard-imagegen/skills/shipyard-imagegen"`; that path changes with each version, so relink after upgrading or link a checkout instead. Installing the skill doesn't configure the gateway or key.

[`evals/evals.json`](evals/evals.json) holds example prompts and expected agent behavior for evaluating the skill.

## Development

```sh
pnpm test          # offline CLI tests (node:test)
pnpm check         # syntax check
pnpm screenshots   # re-render the README terminal screenshots
```

The tests mock `fetch`, use synthetic keys and `https://gateway.example.com`, and point `HOME` at a temporary directory, so they never read your real config or contact a gateway. They cover argument validation, model listing, base URL and key resolution, dry runs, image container checks, mask alignment, atomic and no-clobber writes, and symlinked entry points.

`pnpm screenshots` runs the real CLI against a local mock gateway on `127.0.0.1` and writes the SVGs in `assets/`. The mock returns a generated gradient, not a real image.

To build a release tarball: `pnpm pack`, then `shasum -a 256 shipyard-imagegen-<version>.tgz > shipyard-imagegen-<version>.tgz.sha256`. The `files` list in `package.json` limits the package to the skill directory (with the CLI), this README, and the license.

## License

[MIT](LICENSE)
