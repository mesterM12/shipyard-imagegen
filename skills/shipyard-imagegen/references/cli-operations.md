# CLI examples and failure handling

Use the model selected from SKILL.md and live discovery in place of `$MODEL`. These examples assume that shell variable is already assigned to the chosen ID. Consult `--help` for current options; these are workflows, not a second flag reference.

## Generate

```bash
shipyard-imagegen generate --model "$MODEL" \
  --prompt-file output/imagegen/hero-prompt.txt \
  --size 1536x1024 --out output/imagegen/hero.png
```

## Local edit or reference-conditioned generation

```bash
shipyard-imagegen edit --model "$MODEL" \
  --image assets/product.png \
  --prompt 'Preserve the product shape, label wording, and camera angle. Replace only the background with warm ivory.' \
  --out output/imagegen/product-ivory.png
```

Repeat `--image` for additional references and name their roles by input order in the prompt. Both preservation edits and reference-conditioned new compositions use the edit endpoint. The wrapper does not implement a separate reference-only generate option.

## Masks and transparency

Optional features require confirmed gateway/model support. The CLI preflights input encoding against its filename extension and checks PNG mask dimensions against the first edit image before authentication or a request. These are container checks, not complete pixel decoding. A PNG mask must align to the edit target; transparent regions indicate where to change it. A mask is not proof of pixel-perfect preservation. For a transparent output, choose an alpha-capable format and inspect actual alpha rather than accepting a checkerboard painted into an opaque image. Report unsupported operations instead of promising a workaround the CLI cannot perform. Explicit outpainting/canvas expansion and vector export are not implemented.

## Recovery

| Situation | Response |
| --- | --- |
| Local argument or missing input error | Fix locally; `--dry-run` sends no request. |
| Existing output | Choose a versioned filename; use `--force` only for intentional replacement. |
| Missing key / authentication rejected | Ask for local credential configuration; never request a secret in chat. |
| Unsupported field/model | Report the rejection; obtain approval for a materially different capability/model. |
| Timeout, 429, network loss, 5xx | Report uncertainty. A remote generation may have completed or incurred a charge; no automatic retry. |
| Missing base64 image in response | Report the response-shape limitation. The wrapper currently expects `data[0].b64_json`, not an output URL. |
| Some images in a set failed | List successful paths and missing items; resume only the missing work after resolving the cause. |

Success prints JSON containing the absolute output path, byte count, selected model, detected format and width/height, any dimension warnings, and any returned revised prompt. A detected dimension mismatch is saved with a warning, not resized. Verify that the resulting dimensions suit the consuming project.

The wrapper validates canonical base64 and PNG/JPEG/WebP container structure and dimensions, and rejects an actual/requested encoding mismatch. This is structural validation, not full pixel decoding or checksum verification; animated WebP is unsupported. Saves use a same-directory temporary file and atomic installation; existing outputs remain intact on failure. Cooperating invocations use an exclusive sidecar lock to avoid duplicate work. After a process crash, a stale lock/temp file may remain: confirm no invocation is running before manually removing it. Default no-clobber installation requires filesystem hard-link support and fails safely when unavailable. Atomic visibility does not guarantee power-loss durability.

## Observed cross-harness behavior

A previously reported Pi, Codex, and Claude Code smoke test completed one generation and one edit per harness using the preferred general candidate from SKILL.md. All six outputs were 1254×1254 despite 1024×1024 requests. Treat size as requested, not guaranteed. All three edits changed the background but redrew fine mug texture; one noticeably changed interior highlights.

This small smoke test is not a model comparison and does not establish mask, transparency, multi-reference, format, quality, cost, or latency guarantees. For strict pixel preservation, use a user-approved deterministic mask/compositing workflow with the original foreground; that operation is outside this CLI.

Exit status zero alone does not establish visual quality. The wrapper supports synchronous image generation/edit endpoints, not asynchronous job management or remote cancellation. A local timeout does not confirm remote cancellation.
