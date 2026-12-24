// Loads data/tuning.json in both browser (fetch) and Node (fs).
export async function loadTuning(url = './data/tuning.json') {
  if (typeof window === 'undefined' && typeof process !== 'undefined') {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const filePath = path.resolve(here, '../data/tuning.json');
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error('Failed to load tuning.json: ' + res.status);
  return await res.json();
}
