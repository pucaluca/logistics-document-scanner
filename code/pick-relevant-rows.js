// Pick the rows the question is about (from Processed AND Needs Review),
// and pre-compute counts and totals so the model never does arithmetic
const MAX_ROWS = 25; // keeps the prompt inside the model's 4,096-token context
const DETAIL_LIMIT = 5; // more rows than this: leave out cargo lines to save space

const question = String($('When chat message received').first().json.chatInput ?? '').trim();
const lastDoc = String($('Look up last document').first().json.last_doc_number ?? '').trim();

const formatNumber = (value) => Number(value || 0).toLocaleString('en-US');
const upper = (value) => String(value ?? '').trim().toUpperCase();

// Rows from a sheet read node, or an empty list if the node has no rows
const rowsFrom = (nodeName) => {
  try {
    return $(nodeName).all().map((item) => item.json);
  } catch (error) {
    return [];
  }
};

const processedRows = rowsFrom('Read sheet for question')
  .filter((row) => upper(row.doc_number))
  .map((row) => ({ ...row, status: 'approved (in Processed)' }));

// Needs Review rows that already moved to Processed are history, so skip them
const reviewRows = rowsFrom('Read Needs Review for question')
  .filter((row) => upper(row.doc_number) && !String(row.moved_to_processed ?? '').trim())
  .map((row) => ({ ...row, status: 'waiting for review (in Needs Review)' }));

const allRows = [...processedRows, ...reviewRows];

// Document numbers like BL-2026-0102 or BOL-20260808-D1DV (must contain a digit, so "re-upload" is not one)
const namedDocs = (question.match(/\b[A-Z]{2,}-[A-Z0-9-]*\d[A-Z0-9-]*/gi) ?? []).map(upper);
const namedContainers = (question.match(/[A-Z]{4}\d{7}/gi) ?? []).map(upper);
// Questions about many documents: counts, lists, totals
const asksSummary = /\b(how many|which|list|all|every|each|any|total|shipments|documents|need review|waiting)\b/i.test(question);
// Follow-up about the last upload: "what's the container on it?"
const asksFollowUp = /\b(it|its|this|that|the (doc|document|one|file|shipment))\b/i.test(question);

let rows;
let scope;
if (namedDocs.length || namedContainers.length) {
  rows = allRows.filter((row) => namedDocs.includes(upper(row.doc_number))
    || namedContainers.some((c) => upper(row.container_numbers).split(/,\s*/).includes(c)));
  // Bring in linked documents: a packing list's bill of lading, and packing lists of a named bill of lading
  const linked = new Set(rows.map((row) => upper(row.related_doc_number)).filter(Boolean));
  const named = new Set(rows.map((row) => upper(row.doc_number)));
  rows = allRows.filter((row) => named.has(upper(row.doc_number))
    || linked.has(upper(row.doc_number))
    || named.has(upper(row.related_doc_number)));
  scope = `documents named in the question: ${[...namedDocs, ...namedContainers].join(', ')}, plus linked documents`;
} else if (asksSummary || !lastDoc || !asksFollowUp) {
  rows = allRows;
  scope = 'all documents (approved and waiting for review)';
} else {
  rows = allRows.filter((row) => upper(row.doc_number) === upper(lastDoc));
  scope = `the last document in this chat, ${lastDoc}`;
}

const truncated = rows.length > MAX_ROWS;
rows = rows.slice(0, MAX_ROWS);
const showCargo = rows.length <= DETAIL_LIMIT;

const describeRow = (row) => {
  const parts = [
    `doc_number: ${row.doc_number}`,
    `type: ${row.doc_type}`,
    `status: ${row.status}`,
    `issue_date: ${row.issue_date}`,
    `shipper: ${row.shipper_name}`,
    `consignee: ${row.consignee_name}`,
    `route: ${row.port_of_loading} -> ${row.port_of_discharge}`,
    `container: ${row.container_numbers || 'none'}`,
    `total_gross_weight_kg: ${formatNumber(row.total_gross_weight_kg)}`,
  ];
  if (row.related_doc_number) parts.push(`belongs to bill of lading: ${row.related_doc_number}`);
  if (row.match_result) parts.push(`match with bill of lading: ${row.match_result}`);
  if (row.status.startsWith('waiting') && row.review_reasons) parts.push(`why it needs review: ${row.review_reasons}`);
  if (showCargo) {
    let lines = [];
    try {
      lines = JSON.parse(row.items_json || '[]');
    } catch (error) {
      lines = [];
    }
    const cargo = lines
      .map((line) => `${line.description}: ${formatNumber(line.quantity)}${line.unit ? ` ${line.unit}` : ''}, ${formatNumber(line.gross_weight_kg)} kg`)
      .join('; ');
    parts.push(`cargo: ${cargo || 'none listed'}`);
  }
  return parts.join('\n');
};

// Totals computed in code. A shipment = one bill of lading (packing lists describe the same shipment).
// A bill of lading in both tabs counts once.
const shipments = new Map();
for (const row of rows) {
  if (row.doc_type !== 'bill_of_lading') continue;
  if (!shipments.has(upper(row.doc_number))) shipments.set(upper(row.doc_number), row);
}
const byDestination = {};
for (const row of shipments.values()) {
  const port = row.port_of_discharge || 'unknown';
  byDestination[port] ??= { count: 0, kg: 0, docs: [] };
  byDestination[port].count += 1;
  byDestination[port].kg += Number(row.total_gross_weight_kg) || 0;
  byDestination[port].docs.push(row.doc_number);
}
const waiting = rows.filter((row) => row.status.startsWith('waiting')).map((row) => row.doc_number);
const totals = [
  `documents shown: ${rows.length}`,
  `shipments (bills of lading, each counted once): ${shipments.size}`,
  ...Object.entries(byDestination).map(([port, d]) =>
    `shipments to ${port}: ${d.count} (${d.docs.join(', ')}), ${formatNumber(d.kg)} kg`),
  `total weight of these shipments: ${formatNumber([...shipments.values()].reduce((sum, row) => sum + (Number(row.total_gross_weight_kg) || 0), 0))} kg`,
  `waiting for review: ${waiting.length}${waiting.length ? ` (${waiting.join(', ')})` : ''}`,
].join('\n');

const context = rows.length
  ? rows.map(describeRow).join('\n\n') + `\n\nPRE-COMPUTED TOTALS (use these, do not count or add numbers yourself):\n${totals}`
    + (truncated ? `\n\nNote: only the first ${MAX_ROWS} matching documents are shown.` : '')
  : 'No matching documents.';

return [{ json: { question, scope, context } }];
