# Accept the actual artifact

Use this branch for exact copy, preserved inputs, transparency, or required dimensions. Compare the saved file against the production brief, not a model's revised prompt. Keep the original generation and its prompt when making a corrected version.

| Requirement | Check | Decision |
| --- | --- | --- |
| Exact text | View a readable crop and compare every requested string, including punctuation, script and digits. OCR may help locate text; inspect the pixels to resolve doubtful characters. | Wrong or unreadable required text fails acceptance even if OCR guessed it correctly. Prefer deterministic text overlay when editable lettering is in scope; otherwise revise the image within the authorized count. |
| Preserve a product/person or unchanged region | Compare input and output side by side at matching scale; inspect each named invariant and any mask boundary. A similarity score cannot establish exact identity or unchanged pixels. | Record specific drift. If pixel preservation is essential, use an authorized deterministic compositing workflow or report that this generation cannot satisfy it. Another stochastic edit is not a preservation guarantee. |
| Exact dimensions or format | Read the actual decoded dimensions/format using available local image tooling; CLI warnings identify a mismatch, not a repaired artifact. | If a deterministic resize/crop is permitted, save a derivative and recheck subject/copy framing at the target size. A crop that loses required content fails. Otherwise return the native output and explicit unmet size. |
| Transparent background | Decode the image and inspect the alpha channel plus a preview on contrasting backgrounds. | An alpha-capable container with every alpha value opaque, or a painted checkerboard, fails the transparency requirement. Missing decoder/viewer leaves this check unverified. |
| Multiple outputs | Check each output against hard requirements, then view the set together for its shared direction. | Keep accepted outputs; revise only named failing items. A coherent set still fails if a required frame is missing. |

Choose the smallest repair that addresses the observed defect. Reuse existing authorization for a bounded revision already in scope; when the call count is exhausted, deliver the accepted outputs and a concrete next-call proposal rather than spending another call. Deterministic edits need their own output check because resizing, overlays and compositing can change framing, edge quality or transparency.

Record a short acceptance note with the working artifacts: output path, hard requirement, observed result, and accepted/revision/unverified disposition. State which checks were visual and which were measured. When no viewer or decoder is available, preserve the file and identify the exact pending check; do not silently convert that lack of evidence into either a pass or a defect.
