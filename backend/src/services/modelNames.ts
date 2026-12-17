/**
 * Clean up a model name typed or pasted into "Pull model".
 *
 * Ollama wants Hugging Face models as `hf.co/<user>/<repo>[:<quant>]`, but
 * people paste links: `https://hf.co/...`, `huggingface.co/...`,
 * `https://huggingface.co/<user>/<repo>/tree/main`. Those either fail or get
 * treated as a registry name. Plain Ollama names (`llama3`, `qwen3:8b`) pass
 * through unchanged.
 */
export function normalizePullName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let name = raw.trim();
  name = name.replace(/^https?:\/\//i, '');
  name = name.replace(/^(www\.)?huggingface\.co\//i, 'hf.co/');
  name = name.replace(/^hf\.co\//i, 'hf.co/');
  if (name.startsWith('hf.co/')) {
    // Drop web-page suffixes such as /tree/main or /blob/main/file.gguf.
    const [path, tag] = splitTag(name);
    const parts = path.split('/');
    name = parts.slice(0, 3).join('/') + (tag ? `:${tag}` : '');
  }
  return name.replace(/\/+$/, '');
}

function splitTag(name: string): [string, string | null] {
  const lastSlash = name.lastIndexOf('/');
  const colon = name.indexOf(':', lastSlash + 1);
  return colon < 0 ? [name, null] : [name.slice(0, colon), name.slice(colon + 1)];
}
