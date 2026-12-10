import { parse } from 'csv-parse/sync';
import { config } from '../config.js';
import { badRequest } from '../lib/errors.js';
import { isValidEmail, normalizeEmail } from '../lib/emails.js';
import { suppressedSet } from './suppression.js';

export function parseCsv(text) {
  if (!text || !String(text).trim()) throw badRequest('The CSV is empty.');
  let records;
  try {
    records = parse(String(text), { columns: true, skip_empty_lines: true, trim: true, bom: true, relax_column_count: true });
  } catch (e) {
    throw badRequest(`Could not read the CSV: ${e.message}`);
  }
  if (!records.length) throw badRequest('The CSV has a header row but no people.');
  return { columns: Object.keys(records[0]), rows: records };
}

// Prefer a column named like "Email"; otherwise the column with the most valid addresses.
export function detectEmailColumn(columns, rows) {
  const byName = columns.find((c) => /^e-?mail( address)?$/i.test(c.trim())) || columns.find((c) => /mail/i.test(c));
  if (byName) return byName;
  let best = null;
  let bestScore = 0;
  for (const c of columns) {
    const score = rows.slice(0, 200).filter((r) => isValidEmail(r[c])).length;
    if (score > bestScore) [best, bestScore] = [c, score];
  }
  return best;
}

export function displayName(row) {
  const get = (re) => Object.entries(row).find(([k]) => re.test(k))?.[1]?.trim();
  return get(/^(full ?)?name$/i) || [get(/^first ?name$/i), get(/^last ?name$/i)].filter(Boolean).join(' ') || '';
}

/**
 * Cleans a recipient list: finds the email column, drops invalid and duplicate
 * addresses and anyone on the do-not-email list. The server always re-runs this;
 * it never trusts counts sent by the browser.
 */
// `owner`: whose do-not-email list to check.
export async function analyzeRecipients({ csv, rows, columns, emailColumn, owner }) {
  if (csv) ({ columns, rows } = parseCsv(csv));
  if (!Array.isArray(rows) || !rows.length) throw badRequest('Add at least one recipient.');
  columns = columns?.length ? columns : Object.keys(rows[0]);
  if (rows.length > config.maxRecipients) throw badRequest(`Lists are limited to ${config.maxRecipients.toLocaleString('en-IN')} people.`);

  emailColumn = emailColumn && columns.includes(emailColumn) ? emailColumn : detectEmailColumn(columns, rows);
  if (!emailColumn) throw badRequest('Could not find a column with email addresses.');

  const seen = new Set();
  const unique = [];
  const invalid = [];
  let duplicates = 0;
  rows.forEach((row, i) => {
    const email = normalizeEmail(row[emailColumn]);
    if (!isValidEmail(email)) {
      if (invalid.length < 50) invalid.push({ row: i + 2, value: String(row[emailColumn] ?? '') }); // +2: header + 1-based
      else invalid.push(null);
      return;
    }
    if (seen.has(email)) {
      duplicates++;
      return;
    }
    seen.add(email);
    unique.push({ email, row });
  });

  const blocked = await suppressedSet(unique.map((u) => u.email), owner);
  const ready = unique.filter((u) => !blocked.has(u.email));

  return {
    columns,
    emailColumn,
    counts: { rows: rows.length, ready: ready.length, duplicates, invalid: invalid.length, suppressed: blocked.size },
    invalid: invalid.filter(Boolean),
    sample: ready.slice(0, 5).map((r) => r.row),
    ready,
  };
}
