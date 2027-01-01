// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

/** A local model's id as setup says it: "Qwen3.5-9B" for `hf.co/unsloth/Qwen3.5-9B-GGUF:Q4_K_M`. An id
 *  that isn't a Hugging Face tag is a name already. */
export const plainModelName = (id: string) =>
  /^(?:hf\.co|huggingface\.co)\/[^/]+\/(.+?)(?:-GGUF)?(?::[^:]*)?$/i.exec(id)?.[1] ?? id;
