// backend/routes/checklist.js
// Supplemental checklist endpoints, mounted at /api/colleges/:collegeId/checklist.

const express = require('express');
const router = express.Router({ mergeParams: true });
const {
  getChecklist,
  addChecklistItem,
  updateChecklistItem,
  deleteChecklistItem,
} = require('../controllers/checklistController');
const { sendError } = require('../db/errors');

// Checklist errors carry their own status and code; anything else is a 500.
const fail = (res, error, fallbackCode) =>
  sendError(res, error, error.status || 500, error.status ? error.code : fallbackCode);

// GET /api/colleges/:collegeId/checklist
router.get('/', async (req, res) => {
  try {
    const items = await getChecklist(req.params.collegeId);
    res.json({ success: true, data: items, count: items.length });
  } catch (error) {
    fail(res, error, 'CHECKLIST_FETCH_ERROR');
  }
});

// POST /api/colleges/:collegeId/checklist  { text }
router.post('/', async (req, res) => {
  try {
    const { text } = req.body || {};
    const item = await addChecklistItem(req.params.collegeId, text);
    res.status(201).json({ success: true, data: item, message: 'Checklist item added' });
  } catch (error) {
    fail(res, error, 'CHECKLIST_ADD_ERROR');
  }
});

// PATCH /api/colleges/:collegeId/checklist/:itemId  { done }
router.patch('/:itemId', async (req, res) => {
  try {
    const { done } = req.body || {};
    const item = await updateChecklistItem(req.params.collegeId, req.params.itemId, done);
    res.json({ success: true, data: item, message: 'Checklist item updated' });
  } catch (error) {
    fail(res, error, 'CHECKLIST_UPDATE_ERROR');
  }
});

// DELETE /api/colleges/:collegeId/checklist/:itemId
router.delete('/:itemId', async (req, res) => {
  try {
    const item = await deleteChecklistItem(req.params.collegeId, req.params.itemId);
    res.json({ success: true, data: item, message: 'Checklist item deleted' });
  } catch (error) {
    fail(res, error, 'CHECKLIST_DELETE_ERROR');
  }
});

module.exports = router;
