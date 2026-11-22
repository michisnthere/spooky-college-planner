// backend/controllers/collegeController.js
// College management controller

const { query, connect } = require('../db/connection');
const { wrapError } = require('../db/errors');
const { normalizeState } = require('../utils/states');
const { normalizeMajors } = require('../utils/majors');

// Explicit column list for every SELECT and RETURNING, so no response can carry a column the app
// no longer uses (for example a dropped column on a database that has not been migrated yet).
const COLLEGE_COLUMNS = 'id, student_id, name, state, location, majors, scorecard_id, created_at';

const INVALID_STATE_MESSAGE = 'State must be a US state or territory, such as Massachusetts or MA';

// A blank state is allowed and stored as null. A code or name is stored as the full name.
// Anything else is rejected, so the column never holds free text.
const resolveState = (state) => {
  if (state === undefined || state === null || String(state).trim() === '') return null;
  const full = normalizeState(state);
  if (!full) throw new Error(INVALID_STATE_MESSAGE);
  return full;
};

// Get all colleges for a student
const getAllColleges = async (studentId) => {
  try {
    const result = await query(
      `SELECT ${COLLEGE_COLUMNS} FROM colleges WHERE student_id = $1 ORDER BY created_at DESC`,
      [studentId]
    );
    return result.rows;
  } catch (error) {
    throw wrapError(error, 'Failed to fetch colleges: ');
  }
};

// Add a new college
const addCollege = async (studentId, collegeData) => {
  const { name, state, location, majors, scorecardId } = collegeData;

  // Validation
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error('College name is required');
  }
  const savedMajors = normalizeMajors(majors);

  // Duplicate check per student, ignoring case and outer spaces (design 8.2)
  let existing;
  try {
    existing = await query(
      'SELECT id FROM colleges WHERE student_id = $1 AND LOWER(TRIM(name)) = LOWER($2) LIMIT 1',
      [studentId, name.trim()]
    );
  } catch (error) {
    throw wrapError(error, 'Failed to check for duplicate college: ');
  }
  if (existing.rows.length > 0) {
    const duplicate = new Error('This college is already in your graveyard.');
    duplicate.code = 'DUPLICATE_COLLEGE';
    throw duplicate;
  }

  const fullState = resolveState(state);
  try {
    const result = await query(
      `INSERT INTO colleges (student_id, name, state, location, majors, scorecard_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${COLLEGE_COLUMNS}`,
      [studentId, name, fullState, location, savedMajors, scorecardId || null]
    );
    return result.rows[0];
  } catch (error) {
    throw wrapError(error, 'Failed to add college: ');
  }
};

// Delete a college
// The application row and the checklist items go in the same transaction. The schema also cascades
// (ON DELETE CASCADE), but deleting them here keeps the result the same on a database created
// without the cascade.
const deleteCollege = async (collegeId) => {
  let client;
  try {
    client = await connect();
    await client.query('BEGIN');
    await client.query('DELETE FROM applications WHERE college_id = $1', [collegeId]);
    await client.query('DELETE FROM college_checklist_items WHERE college_id = $1', [collegeId]);
    const result = await client.query(
      `DELETE FROM colleges WHERE id = $1 RETURNING ${COLLEGE_COLUMNS}`,
      [collegeId]
    );
    if (result.rows.length === 0) {
      throw new Error('College not found');
    }
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw wrapError(error, 'Failed to delete college: ');
  } finally {
    if (client) client.release();
  }
};

// Update college details. Majors are read-only in the detail view, so PATCH ignores them.
const updateCollege = async (collegeId, updates) => {
  const { name, state, location } = updates;
  const fullState = resolveState(state);
  try {
    const result = await query(
      `UPDATE colleges 
       SET name = COALESCE($1, name),
           state = COALESCE($2, state),
           location = COALESCE($3, location)
       WHERE id = $4
       RETURNING ${COLLEGE_COLUMNS}`,
      [name || null, fullState, location || null, collegeId]
    );
    if (result.rows.length === 0) {
      throw new Error('College not found');
    }
    return result.rows[0];
  } catch (error) {
    throw wrapError(error, 'Failed to update college: ');
  }
};

module.exports = {
  getAllColleges,
  addCollege,
  deleteCollege,
  updateCollege,
};
