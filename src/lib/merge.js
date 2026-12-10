// {{Field}} mail merge. Must behave exactly like Frontend/src/lib/merge.js
// so the preview staff see is what recipients get.
const FIELD = /\{\{\s*([\w .-]+?)\s*\}\}/g;

const lowerKeys = (obj = {}) =>
  Object.fromEntries(Object.entries(obj).map(([k, v]) => [String(k).toLowerCase(), v]));

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Fills placeholders from `row`; an empty cell uses `fallbacks[field]`, then ''.
 * Field names match case-insensitively. Pass { html: true } when the result is
 * HTML so values from the sheet can't inject markup.
 */
export function merge(template, row, fallbacks = {}, { html = false } = {}) {
  const r = lowerKeys(row);
  const fb = lowerKeys(fallbacks);
  return String(template || '').replace(FIELD, (_, name) => {
    const key = name.toLowerCase();
    const raw = r[key];
    const value = raw !== undefined && raw !== null && String(raw).trim() !== '' ? raw : fb[key] ?? '';
    return html ? escapeHtml(value) : String(value);
  });
}

export function fieldsIn(template) {
  return [...new Set([...String(template || '').matchAll(FIELD)].map((m) => m[1]))];
}

// Phase 1 messages are written as plain text; this makes the HTML part.
export function textToHtml(text) {
  return escapeHtml(text)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 1em">${p.replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}
