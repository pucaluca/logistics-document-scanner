// Build the request body for Ollama's /api/chat endpoint
const MODEL = 'qwen3-vl:2b-instruct'; // instruct = answers directly, no thinking loop
const MAX_TEXT_CHARS = 6000; // long PDFs overflow the model's context; the key fields are near the top

const SCHEMA = {
  type: 'object',
  properties: {
    doc_type: { type: 'string', enum: ['bill_of_lading', 'commercial_invoice', 'packing_list', 'delivery_note', 'other'] },
    doc_number: { type: 'string' },
    related_doc_number: { type: 'string' }, // on a packing list or invoice: the B/L number it belongs to
    issue_date: { type: 'string' },
    shipper_name: { type: 'string' },
    consignee_name: { type: 'string' },
    port_of_loading: { type: 'string' },
    port_of_discharge: { type: 'string' },
    container_numbers: { type: 'array', items: { type: 'string' } },
    weight_unit: { type: 'string', enum: ['kg', 'lb'] }, // unit the weights are printed in; Validate converts lb to kg
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          quantity: { type: 'number' },
          unit: { type: 'string' }, // packaging unit as printed: bags, cartons, pieces, pallets
          gross_weight_kg: { type: 'number' },
        },
        required: ['description', 'quantity', 'unit', 'gross_weight_kg'],
      },
    },
    total_gross_weight_kg: { type: 'number' },
  },
  required: ['doc_type', 'doc_number', 'related_doc_number', 'issue_date', 'shipper_name', 'consignee_name',
    'port_of_loading', 'port_of_discharge', 'container_numbers', 'weight_unit', 'items', 'total_gross_weight_kg'],
};

const SYSTEM_PROMPT = [
  'You extract data from logistics documents.',
  'Copy values exactly as printed. Never guess or invent a value.',
  'If a text field is not on the document, return an empty string.',
  'If a number is not on the document, return 0.',
  'Dates must be YYYY-MM-DD.',
  'doc_type is "packing_list" when the title says PACKING LIST, "bill_of_lading" when it says BILL OF LADING.',
  'doc_number is the number of this document itself (for a packing list, the Packing List No.).',
  'related_doc_number is the bill of lading number printed on a packing list or invoice (B/L No.). On a bill of lading, return an empty string.',
  'Copy weights exactly as printed, without converting them.',
  'gross_weight_kg is always the GROSS weight. Never use the NET weight column.',
  'Set weight_unit to "lb" if the weights are printed in pounds (LB, LBS), otherwise "kg".',
  'container_numbers holds only shipping container IDs: 4 capital letters followed by 7 digits.',
  'Never put package counts, pallet counts, trailer numbers or seal numbers in container_numbers. If there is no container, return an empty list.',
  'For each cargo line, unit is the packaging word printed next to the quantity (for example bags, cartons, pieces). If none is printed, return an empty string.',
].join('\n');

const isImage = Boolean($json.image_base64);
const fullText = String($json.text ?? '');
const text = fullText.slice(0, MAX_TEXT_CHARS);

const userMessage = {
  role: 'user',
  content: isImage
    ? 'Extract the fields from this document image.'
    : `Extract the fields from this document text:\n\n${text}`,
};
if (isImage) userMessage.images = [$json.image_base64];

return {
  json: {
    source: isImage ? 'image' : 'pdf_text',
    text_was_trimmed: !isImage && fullText.length > MAX_TEXT_CHARS,
    body: {
      model: MODEL,
      stream: false,
      keep_alive: '10m',
      options: {
        temperature: 0,
        num_predict: 1024, // safety cap: stops a runaway answer after 1,024 tokens
      },
      format: SCHEMA,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, userMessage],
    },
  },
};
