// Match each packing list to its bill of lading and compare the two.
// Bills of lading come from two Google Sheets read nodes (set to "Execute Once"):
//   "Read Processed for matching" and "Read Needs Review for matching".
// Documents that are not packing lists pass through unchanged.
const WEIGHT_TOLERANCE = 0.01; // 1 percent, same as Validate

// Rows from a sheet read node, or an empty list if the node has no rows
const rowsFrom = (nodeName) => {
  try {
    return $(nodeName).all().map((item) => ({ ...item.json, tab: nodeName.includes('Processed') ? 'Processed' : 'Needs Review' }));
  } catch (error) {
    return [];
  }
};

const billsOfLading = [...rowsFrom('Read Processed for matching'), ...rowsFrom('Read Needs Review for matching')]
  .filter((row) => row.doc_type === 'bill_of_lading' && row.doc_number);

const normalize = (value) => String(value ?? '').trim().toUpperCase();
const containerList = (value) => String(value ?? '')
  .split(',')
  .map((c) => c.replace(/[\s-]/g, '').toUpperCase())
  .filter(Boolean);
const packagesOnRow = (row) => {
  try {
    return JSON.parse(row.items_json || '[]').reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
  } catch (error) {
    return 0;
  }
};
// Company names match if one contains the other ("Rhine Fashion Wholesale GmbH" vs "..., Duisburg")
const looseSameName = (a, b) => {
  const clean = (v) => normalize(v).replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ');
  const [x, y] = [clean(a), clean(b)];
  return Boolean(x && y) && (x.includes(y) || y.includes(x));
};
// Prefer Processed (approved) over Needs Review, then the newest row
const pickBest = (rows) => rows.sort((a, b) =>
  (a.tab === b.tab ? 0 : a.tab === 'Processed' ? -1 : 1) || String(b.processed_at).localeCompare(String(a.processed_at)))[0];

const output = [];

for (const item of $('Validate').all()) {
  const doc = { ...item.json };

  if (doc.doc_type !== 'packing_list') {
    output.push({ json: { ...doc, match_result: '' } });
    continue;
  }

  // 1. Find the bill of lading: by the B/L number printed on the packing list, else by a shared container
  const reference = normalize(doc.related_doc_number);
  const packingContainers = containerList(doc.container_numbers);
  let candidates = reference ? billsOfLading.filter((row) => normalize(row.doc_number) === reference) : [];
  let foundBy = 'B/L number';
  if (candidates.length === 0 && packingContainers.length > 0) {
    candidates = billsOfLading.filter((row) => containerList(row.container_numbers).some((c) => packingContainers.includes(c)));
    foundBy = 'shared container';
  }
  const bill = candidates.length ? pickBest(candidates) : null;

  const reasons = doc.review_reasons ? [doc.review_reasons] : [];

  if (!bill) {
    const message = `No bill of lading found for this packing list${reference ? ` (looked for ${reference})` : ''}`;
    reasons.push(message);
    output.push({ json: { ...doc, match_result: message, needs_review: true, review_reasons: reasons.join('; ') } });
    continue;
  }

  // 2. Compare the two documents
  const problems = [];

  const plWeight = Number(doc.total_gross_weight_kg) || 0;
  const blWeight = Number(bill.total_gross_weight_kg) || 0;
  if (Math.abs(plWeight - blWeight) > blWeight * WEIGHT_TOLERANCE) {
    problems.push(`total weight ${plWeight} kg vs ${blWeight} kg on the B/L`);
  }

  const plPackages = Number(doc.total_packages) || 0;
  const blPackages = packagesOnRow(bill);
  if (plPackages && blPackages && plPackages !== blPackages) {
    problems.push(`${plPackages} packages vs ${blPackages} on the B/L`);
  }

  const billContainers = containerList(bill.container_numbers);
  const onlyOnPacking = packingContainers.filter((c) => !billContainers.includes(c));
  const onlyOnBill = billContainers.filter((c) => !packingContainers.includes(c));
  if (onlyOnPacking.length) problems.push(`container ${onlyOnPacking.join(', ')} is not on the B/L`);
  if (onlyOnBill.length) problems.push(`B/L container ${onlyOnBill.join(', ')} is missing from the packing list`);

  if (!looseSameName(doc.shipper_name, bill.shipper_name)) {
    problems.push(`shipper "${doc.shipper_name}" vs "${bill.shipper_name}" on the B/L`);
  }
  if (!looseSameName(doc.consignee_name, bill.consignee_name)) {
    problems.push(`consignee "${doc.consignee_name}" vs "${bill.consignee_name}" on the B/L`);
  }

  const where = `${bill.doc_number} (${bill.tab}, found by ${foundBy})`;
  if (problems.length === 0) {
    output.push({ json: { ...doc, match_result: `Matches ${where}: weight, packages, containers and parties agree` } });
  } else {
    const message = `Does not match ${where}: ${problems.join('; ')}`;
    reasons.push(message);
    output.push({ json: { ...doc, match_result: message, needs_review: true, review_reasons: reasons.join('; ') } });
  }
}

return output;
