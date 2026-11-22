// backend/controllers/checklistController.js
// Supplemental checklist items, one list per college. Every item query filters by both
// college_id and id, so one college's items can never be read or changed through another
// college's path.

const { query, connect } = require('../db/connection');
const { wrapError } = require('../db/errors');

const ITEM_COLUMNS = 'id, college_id, text, done, created_at, updated_at';
const MAX_TEXT_LENGTH = 200;
const MAX_ITEMS = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An error whose message, status and code go to the client unchanged.
class ChecklistError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ChecklistError';
    this.status = status;
    this.code = code;
  }
}

const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value);

const requireUuid = (value, label) => {
  if (!isUuid(value)) throw new ChecklistError(400, 'INVALID_ID', `${label} must be a valid UUID`);
};

const collegeNotFound = () => new ChecklistError(404, 'COLLEGE_NOT_FOUND', 'College not found');
const itemNotFound = () => new ChecklistError(404, 'CHECKLIST_ITEM_NOT_FOUND', 'Checklist item not found');

// Trimmed text, or a 400 for missing, blank, non-string or over-long text.
const normalizeText = (text) => {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed === '') {
    throw new ChecklistError(400, 'CHECKLIST_TEXT_REQUIRED', 'Enter text for the checklist item.');
  }
  if (trimmed.length > MAX_TEXT_LENGTH) {
    throw new ChecklistError(400, 'CHECKLIST_TEXT_TOO_LONG', `Checklist items must be ${MAX_TEXT_LENGTH} characters or fewer.`);
  }
  return trimmed;
};

// App errors pass through; database errors become 503 (outage) or a prefixed 500.
const rethrow = (error, prefix) => {
  if (error instanceof ChecklistError) return error;
  return wrapError(error, prefix);
};

const getChecklist = async (collegeId) => {
  requireUuid(collegeId, 'College ID');
  try {
    const college = await query('SELECT id FROM colleges WHERE id = $1', [collegeId]);
    if (college.rows.length === 0) throw collegeNotFound();
    const result = await query(
      `SELECT ${ITEM_COLUMNS} FROM college_checklist_items WHERE college_id = $1 ORDER BY created_at, id`,
      [collegeId]
    );
    return result.rows;
  } catch (error) {
    throw rethrow(error, 'Failed to fetch checklist: ');
  }
};

// The college row is locked for the transaction, so concurrent adds cannot pass the 50-item limit.
const addChecklistItem = async (collegeId, text) => {
  requireUuid(collegeId, 'College ID');
  const savedText = normalizeText(text);
  let client;
  try {
    client = await connect();
    await client.query('BEGIN');
    const college = await client.query('SELECT id FROM colleges WHERE id = $1 FOR UPDATE', [collegeId]);
    if (college.rows.length === 0) throw collegeNotFound();
    const count = await client.query(
      'SELECT COUNT(*)::int AS n FROM college_checklist_items WHERE college_id = $1',
      [collegeId]
    );
    if (count.rows[0].n >= MAX_ITEMS) {
      throw new ChecklistError(400, 'CHECKLIST_LIMIT', `You can add up to ${MAX_ITEMS} checklist items.`);
    }
    const result = await client.query(
      `INSERT INTO college_checklist_items (college_id, text) VALUES ($1, $2) RETURNING ${ITEM_COLUMNS}`,
      [collegeId, savedText]
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw rethrow(error, 'Failed to add checklist item: ');
  } finally {
    if (client) client.release();
  }
};

const updateChecklistItem = async (collegeId, itemId, done) => {
  requireUuid(collegeId, 'College ID');
  requireUuid(itemId, 'Checklist item ID');
  if (typeof done !== 'boolean') {
    throw new ChecklistError(400, 'INVALID_DONE', 'done must be true or false');
  }
  try {
    const result = await query(
      `UPDATE college_checklist_items
       SET done = $1, updated_at = CURRENT_TIMESTAMP
       WHERE college_id = $2 AND id = $3
       RETURNING ${ITEM_COLUMNS}`,
      [done, collegeId, itemId]
    );
    if (result.rows.length === 0) throw itemNotFound();
    return result.rows[0];
  } catch (error) {
    throw rethrow(error, 'Failed to update checklist item: ');
  }
};

const deleteChecklistItem = async (collegeId, itemId) => {
  requireUuid(collegeId, 'College ID');
  requireUuid(itemId, 'Checklist item ID');
  try {
    const result = await query(
      `DELETE FROM college_checklist_items WHERE college_id = $1 AND id = $2 RETURNING ${ITEM_COLUMNS}`,
      [collegeId, itemId]
    );
    if (result.rows.length === 0) throw itemNotFound();
    return result.rows[0];
  } catch (error) {
    throw rethrow(error, 'Failed to delete checklist item: ');
  }
};

module.exports = {
  ChecklistError,
  MAX_ITEMS,
  MAX_TEXT_LENGTH,
  isUuid,
  getChecklist,
  addChecklistItem,
  updateChecklistItem,
  deleteChecklistItem,
};
