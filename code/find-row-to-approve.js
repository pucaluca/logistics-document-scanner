// Find the Needs Review row the user wants to approve: a doc number named in the message, or the last document in this chat
const message = String($('When chat message received').first().json.chatInput ?? '').trim();
const lastDoc = String($('Look up last document').first().json.last_doc_number ?? '').trim();

// Words that can follow "approve" without being a doc number ("approve it", "approve this please")
const FILLER_WORDS = ['IT', 'THIS', 'THAT', 'THE', 'DOC', 'DOCUMENT', 'ONE', 'PLEASE', 'PLS', 'NOW'];

// Whatever follows "approve" is the doc number, so any format works: BL-2026-0103, BOL-20260808-D1DV, 1112223333
const named = message.match(/approve\s+(\S+)/i);
const namedWord = named ? named[1].replace(/[.,!?;:]+$/, '').toUpperCase() : '';
const docNumber = namedWord && !FILLER_WORDS.includes(namedWord) ? namedWord : lastDoc.toUpperCase();

if (!docNumber) {
  return [{ json: { found: false, output: 'Which document should I approve? Type "approve" followed by the doc number, like: approve BL-2026-0003' } }];
}

// Rows for this document that a reviewer has not handled yet, newest first
const candidates = $input.all()
  .map((item) => item.json)
  .filter((row) => String(row.doc_number ?? '').trim().toUpperCase() === docNumber)
  .filter((row) => String(row.moved_to_processed ?? '').trim() === '')
  .sort((a, b) => Date.parse(b.processed_at) - Date.parse(a.processed_at));

if (!candidates.length) {
  return [{ json: { found: false, output: `Nothing to approve for ${docNumber}: it has no open row in Needs Review. It may already be approved, moved, or never needed review.` } }];
}

const row = candidates[0];
const alreadyTicked = String(row.approved ?? '').trim().toUpperCase() === 'TRUE';

return [{
  json: {
    found: true,
    processed_at: row.processed_at,
    doc_number: docNumber,
    output: [
      alreadyTicked
        ? `✅ **${docNumber}** was already approved and is waiting to move.`
        : `✅ **Approved ${docNumber}** (read on ${String(row.processed_at).slice(0, 10)}).`,
      '',
      `- **It was in review because:** ${row.review_reasons || 'no reason recorded'}`,
      '- **Next:** it moves to Processed within 2 minutes. If Processed already holds a newer version, the move is blocked and the reason is written in the sheet.',
      '- **Values wrong?** Fix them in the Needs Review tab before it moves.',
    ].join('\n'),
  },
}];
