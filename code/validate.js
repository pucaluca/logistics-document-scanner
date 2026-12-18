// Parse the model's JSON and check it with plain rules
const CONTAINER_PATTERN = /^[A-Z]{4}\d{7}$/; // ISO 6346 shape: 4 letters + 7 digits
const REQUIRED_TEXT_FIELDS = ['doc_number', 'issue_date', 'shipper_name', 'consignee_name'];
const WEIGHT_TOLERANCE = 0.01; // 1 percent
const KG_PER_POUND = 0.45359237;

// Package counts the model sometimes copies into the container list, e.g. "400CARTONS" or "10SKIDS"
const PACKAGE_WORDS = /(CARTONS?|CTNS?|SKIDS?|PALLETS?|PLTS?|BAGS?|BOX(ES)?|BALES?|CRATES?|PIECES?|PCS|PKGS?|PACKAGES?|ROLLS?|UNITS?|DRUMS?)$/;

// Where each document came from ('image' or 'pdf_text'), in the same order as the items here
const requestItems = $('Build Ollama Request').all();

// Rejects impossible dates like 2026-02-30, which JavaScript would roll over to March
const isRealDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

// Turns common printed date formats into YYYY-MM-DD.
// Returns { value, guessed } or null if the text is not a date we know.
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const pad = (n) => String(n).padStart(2, '0');
const normalizeDate = (raw) => {
  const text = String(raw ?? '').trim().toUpperCase();
  if (isRealDate(text)) return { value: text, guessed: false };

  // 08/14/2026, 14.08.2026, 8-14-26
  let match = text.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/);
  if (match) {
    let [, first, second, year] = match.map(Number);
    if (year < 100) year += 2000;
    // US style (month first) unless the first part can't be a month
    let month = first;
    let day = second;
    if (first > 12) { month = second; day = first; }
    const value = `${year}-${pad(month)}-${pad(day)}`;
    // If both parts could be a month, we guessed the order
    return isRealDate(value) ? { value, guessed: first <= 12 && second <= 12 && first !== second } : null;
  }

  // 14 AUG 2026, 14-Aug-2026
  match = text.match(/^(\d{1,2})[\s\-.]+([A-Z]{3})[A-Z]*[\s\-.,]+(\d{4})$/);
  if (match && MONTHS[match[2]]) {
    const value = `${match[3]}-${pad(MONTHS[match[2]])}-${pad(match[1])}`;
    return isRealDate(value) ? { value, guessed: false } : null;
  }

  // AUG 14, 2026 / AUGUST 14 2026
  match = text.match(/^([A-Z]{3})[A-Z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (match && MONTHS[match[1]]) {
    const value = `${match[3]}-${pad(MONTHS[match[1]])}-${pad(match[2])}`;
    return isRealDate(value) ? { value, guessed: false } : null;
  }

  return null;
};

// Compares two values ignoring case and extra spaces
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

// A plain number ("300") or a count with a package word ("400CARTONS") is not a container number
const isNotAContainer = (value) => /^\d+$/.test(value) || (/^\d/.test(value) && PACKAGE_WORDS.test(value));

// ISO 6346 check digit: letters get values 10-38 (skipping multiples of 11), each position is weighted by 2^i
const LETTER_VALUES = {};
{
  let value = 10;
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    if (value % 11 === 0) value++;
    LETTER_VALUES[letter] = value;
    value++;
  }
}
const hasValidCheckDigit = (container) => {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const char = container[i];
    const charValue = /\d/.test(char) ? Number(char) : LETTER_VALUES[char];
    sum += charValue * 2 ** i;
  }
  return (sum % 11) % 10 === Number(container[10]);
};

const output = [];

for (const [index, item] of $input.all().entries()) {
  const reasons = [];
  let doc = {};

  try {
    doc = JSON.parse(item.json.message?.content ?? '');
  } catch (error) {
    reasons.push('Model output is not valid JSON');
  }

  // Rule 1: required fields are present
  for (const field of REQUIRED_TEXT_FIELDS) {
    if (!String(doc[field] ?? '').trim()) reasons.push(`Missing ${field}`);
  }

  // Rule 2: the date is a real calendar date (converted to YYYY-MM-DD when printed another way)
  if (doc.issue_date) {
    const original = String(doc.issue_date).trim();
    const normalized = normalizeDate(original);
    if (!normalized) {
      reasons.push(`issue_date is not a real date: ${original}`);
    } else {
      doc.issue_date = normalized.value;
      if (normalized.guessed) {
        reasons.push(`Date ${original} was read as ${normalized.value} (month first): check it`);
      }
      // A document can't be issued in the future (1 day of slack for time zones)
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (normalized.value > tomorrow) {
        reasons.push(`issue_date ${normalized.value} is in the future`);
      }
    }
  }

  // Rule 3: container numbers have the right shape and a correct check digit
  const rawContainers = Array.isArray(doc.container_numbers) ? doc.container_numbers : [];
  const containers = rawContainers
    .map((c) => String(c).replace(/[\s-]/g, '').toUpperCase())
    .filter((c) => c && !isNotAContainer(c)); // drop package counts before checking
  for (const container of containers) {
    if (!CONTAINER_PATTERN.test(container)) {
      reasons.push(`Bad container number: ${container}`);
    } else if (!hasValidCheckDigit(container)) {
      reasons.push(`Container ${container} has a wrong check digit`);
    }
  }

  // Rule 4: weights printed in pounds are converted to kg, and flagged for a human check
  const lines = Array.isArray(doc.items) ? doc.items : [];
  const weightUnit = String(doc.weight_unit ?? 'kg').trim().toLowerCase();
  const isPounds = /^(lb|lbs|pound)/.test(weightUnit);
  const toKg = (value) => {
    const number = Number(value) || 0;
    return isPounds ? Math.round(number * KG_PER_POUND) : number;
  };
  for (const line of lines) {
    line.gross_weight_kg = toKg(line.gross_weight_kg);
  }
  const total = toKg(doc.total_gross_weight_kg);
  if (isPounds) {
    reasons.push('Weights were printed in lbs and converted to kg: check them');
  }

  // Rule 5: line weights add up to the total
  const lineSum = lines.reduce((sum, line) => sum + (Number(line.gross_weight_kg) || 0), 0);
  if (total > 0 && lineSum > 0 && Math.abs(lineSum - total) > total * WEIGHT_TOLERANCE) {
    reasons.push(`Item weights add up to ${lineSum} kg but the total says ${total} kg`);
  }

  // Rule 6: two different parties (a model that can't read often copies one into the other)
  if (doc.shipper_name && sameText(doc.shipper_name, doc.consignee_name)) {
    reasons.push('Shipper and consignee are the same');
  }

  // Rule 7: goods actually travel somewhere
  if (doc.port_of_loading && sameText(doc.port_of_loading, doc.port_of_discharge)) {
    reasons.push('Port of loading and port of discharge are the same');
  }

  // Rule 8: no copy-pasted cargo lines
  const lineKeys = lines.map((line) => `${String(line.description).toLowerCase()}|${line.quantity}|${line.gross_weight_kg}`);
  if (new Set(lineKeys).size < lineKeys.length) {
    reasons.push('Two or more cargo lines are identical');
  }

  // Rule 9: image-path results always get a human check until accuracy is proven
  const source = requestItems[index]?.json.source;
  if (source === 'image') {
    reasons.push('Read from an image: verify against the original');
  }

  output.push({
    json: {
      processed_at: $now.toISO(),
      doc_type: doc.doc_type ?? '',
      doc_number: doc.doc_number ?? '',
      // Only kept when it points to a different document (the model sometimes repeats doc_number here)
      related_doc_number: sameText(doc.related_doc_number, doc.doc_number) ? '' : String(doc.related_doc_number ?? '').trim(),
      issue_date: doc.issue_date ?? '',
      shipper_name: doc.shipper_name ?? '',
      consignee_name: doc.consignee_name ?? '',
      port_of_loading: doc.port_of_loading ?? '',
      port_of_discharge: doc.port_of_discharge ?? '',
      container_numbers: containers.join(', '),
      item_count: lines.length,
      total_packages: lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0),
      total_gross_weight_kg: total,
      items_json: JSON.stringify(lines),
      needs_review: reasons.length > 0,
      review_reasons: reasons.join('; '),
      model_seconds: Math.round((item.json.total_duration ?? 0) / 1e9),
    },
  });
}

return output;
