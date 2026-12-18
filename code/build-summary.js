// Turn the Document Reader result into a chat summary: what the document is, key dates, and what needs attention
const DOC_TYPE_LABELS = {
  bill_of_lading: 'Bill of lading',
  commercial_invoice: 'Commercial invoice',
  packing_list: 'Packing list',
  delivery_note: 'Delivery note',
  other: 'Document',
};

const formatNumber = (value) => Number(value || 0).toLocaleString('en-US');

// Whole days between two YYYY-MM-DD dates, ignoring time zones
const daysBetween = (fromIso, toIso) => {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((to - from) / 86400000);
};

const doc = $('Read Document').item.json;
const needsReview = String(doc.needs_review).toUpperCase() === 'TRUE';
// The match result is shown in its own block, so take it out of the review reasons
const matchResult = String(doc.match_result ?? '').trim();
const reasonsText = matchResult ? String(doc.review_reasons ?? '').replace(matchResult, '') : String(doc.review_reasons ?? '');
const reasons = reasonsText.split(';').map((r) => r.trim()).filter(Boolean);
// The bill of lading a packing list belongs to: same shipment, so not a duplicate or another shipment
const linkedDoc = String(doc.related_doc_number ?? '').trim();

// Unreadable file: the AI never ran, so there is nothing to summarise
if (!doc.doc_number) {
  return {
    json: {
      output: [
        '⚠️ **Couldn\'t read this file**',
        '',
        ...reasons.map((r) => `- ${r}`),
        '',
        'Next: take a sharp photo or screenshot (JPG/PNG) and send it again.',
      ].join('\n'),
    },
  };
}

let lines = [];
try {
  lines = JSON.parse(doc.items_json || '[]');
} catch (error) {
  lines = [];
}

const today = $now.toFormat('yyyy-MM-dd');
const reply = [];

// Headline
const typeLabel = DOC_TYPE_LABELS[doc.doc_type] ?? 'Document';
reply.push(needsReview
  ? `⚠️ **${typeLabel} ${doc.doc_number}: saved to Needs Review**`
  : `✅ **${typeLabel} ${doc.doc_number}: saved to Processed**`);
reply.push('');

// Summary
reply.push(`- **Route:** ${doc.port_of_loading || '?'} → ${doc.port_of_discharge || '?'}`);
reply.push(`- **Shipper:** ${doc.shipper_name || '?'}`);
reply.push(`- **Consignee:** ${doc.consignee_name || '?'}`);
if (doc.container_numbers) reply.push(`- **Container:** ${doc.container_numbers}`);
reply.push('');

// Cargo
if (lines.length) {
  reply.push(`**Cargo (${lines.length} lines, ${formatNumber(doc.total_gross_weight_kg)} kg total):**`);
  for (const line of lines) {
    const unit = line.unit ? ` ${line.unit}` : '';
    reply.push(`- ${line.description}: ${formatNumber(line.quantity)}${unit}, ${formatNumber(line.gross_weight_kg)} kg`);
  }
  reply.push('');
}

// Packing list: does it agree with its bill of lading?
if (doc.doc_type === 'packing_list') {
  reply.push('**Match with bill of lading:**');
  if (!matchResult) {
    reply.push('- ? Not checked');
  } else if (matchResult.startsWith('Matches')) {
    reply.push(`- ✅ ${matchResult}`);
  } else if (matchResult.startsWith('No bill of lading')) {
    reply.push(`- ❓ ${matchResult}. Upload the bill of lading first, then this packing list again.`);
  } else {
    // "Does not match BL-... (...): problem 1; problem 2"
    const [headline, details = ''] = matchResult.split(/:\s(.+)/);
    reply.push(`- ❌ ${headline}:`);
    for (const problem of details.split(';').map((p) => p.trim()).filter(Boolean)) reply.push(`  - ${problem}`);
  }
  reply.push('');
}

// Dates and awareness
reply.push('**Dates:**');
if (doc.issue_date) {
  const age = daysBetween(doc.issue_date, today);
  let ageText = `${age} days ago`;
  if (age === 0) ageText = 'today';
  if (age === 1) ageText = 'yesterday';
  if (age < 0) ageText = `${-age} days in the future ⚠️ check this date`;
  reply.push(`- **Issued:** ${doc.issue_date} (${ageText})`);
}
reply.push(`- **Read in:** ${doc.model_seconds || '?'} s`);

// Awareness: compare with what Processed held before this upload
const before = $('Read Processed').all()
  .map((item) => item.json)
  .filter((row) => String(row.doc_number ?? '').trim() !== '');
// Other shipments = other bills of lading, not packing lists and not this document's own B/L
const otherShipments = before.filter((row) => (row.doc_type || 'bill_of_lading') === 'bill_of_lading'
  && row.doc_number !== doc.doc_number
  && row.doc_number !== linkedDoc);
const notes = [];

const sameDoc = before.find((row) => row.doc_number === doc.doc_number);
if (sameDoc) {
  const savedOn = String(sameDoc.processed_at).slice(0, 10);
  notes.push(needsReview
    ? `Processed already has ${doc.doc_number} from ${savedOn}. Compare both before approving.`
    : `Already saved on ${savedOn}. This upload updated it.`);
}

const containers = String(doc.container_numbers ?? '').split(',').map((c) => c.trim()).filter(Boolean);
for (const container of containers) {
  const clash = otherShipments.find((row) => String(row.container_numbers ?? '').split(',')
    .map((c) => c.trim()).includes(container));
  if (clash) notes.push(`⚠️ Container ${container} also appears on ${clash.doc_number}. Check for a duplicate.`);
}

const sameDestination = otherShipments.filter((row) => String(row.port_of_discharge ?? '').trim().toLowerCase() === String(doc.port_of_discharge ?? '').trim().toLowerCase());
if (sameDestination.length) {
  const otherKg = sameDestination.reduce((sum, row) => sum + (Number(row.total_gross_weight_kg) || 0), 0);
  const list = sameDestination.map((row) => row.doc_number).join(', ');
  notes.push(`${sameDestination.length} other shipment(s) to ${doc.port_of_discharge}: ${list}. Together with this one: ${formatNumber(otherKg + Number(doc.total_gross_weight_kg || 0))} kg.`);
}

if (notes.length) {
  reply.push('');
  reply.push('**Good to know:**');
  for (const note of notes) reply.push(`- ${note}`);
}

if (reasons.length) {
  reply.push('');
  reply.push('**Needs your attention:**');
  for (const reason of reasons) reply.push(`- ${reason}`);
  reply.push('');
  reply.push('Next: check it in the Needs Review tab, fix any wrong cells, then tick approved.');
}

return { json: { output: reply.join('\n') } };