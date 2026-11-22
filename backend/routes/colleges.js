// backend/routes/colleges.js
// College endpoints

const express = require('express');
const router = express.Router();
const {
  getAllColleges,
  addCollege,
  deleteCollege,
  updateCollege,
} = require('../controllers/collegeController');
const { sendError } = require('../db/errors');
const { normalizeMajors } = require('../utils/majors');

// GET /api/colleges?studentId=X
router.get('/', async (req, res) => {
  try {
    const { studentId } = req.query;

    if (!studentId) {
      return res.status(400).json({
        success: false,
        error: 'studentId query parameter is required',
        code: 'MISSING_STUDENT_ID',
      });
    }

    const colleges = await getAllColleges(studentId);
    res.json({
      success: true,
      data: colleges,
      count: colleges.length,
    });
  } catch (error) {
    sendError(res, error, 500, 'FETCH_ERROR');
  }
});

// POST /api/colleges
router.post('/', async (req, res) => {
  try {
    const { studentId, name, state, location, majors, scorecardId } = req.body;

    if (!studentId) {
      return res.status(400).json({
        success: false,
        error: 'studentId is required',
        code: 'MISSING_STUDENT_ID',
      });
    }

    // Validate majors before touching the database, so a bad list saves nothing.
    // A thrown validation error is sent as 400 ADD_ERROR by the catch below.
    const collegeData = { name, state, location, majors: normalizeMajors(majors), scorecardId };
    const newCollege = await addCollege(studentId, collegeData);

    res.status(201).json({
      success: true,
      data: newCollege,
      message: 'College added successfully',
    });
  } catch (error) {
    const duplicate = error.code === 'DUPLICATE_COLLEGE';
    sendError(res, error, duplicate ? 409 : 400, duplicate ? 'DUPLICATE_COLLEGE' : 'ADD_ERROR');
  }
});

// DELETE /api/colleges/:collegeId
router.delete('/:collegeId', async (req, res) => {
  try {
    const { collegeId } = req.params;

    const deletedCollege = await deleteCollege(collegeId);

    res.json({
      success: true,
      data: deletedCollege,
      message: 'College deleted successfully',
    });
  } catch (error) {
    sendError(res, error, 404, 'DELETE_ERROR');
  }
});

// PATCH /api/colleges/:collegeId
router.patch('/:collegeId', async (req, res) => {
  try {
    const { collegeId } = req.params;
    const updates = req.body;

    const updatedCollege = await updateCollege(collegeId, updates);

    res.json({
      success: true,
      data: updatedCollege,
      message: 'College updated successfully',
    });
  } catch (error) {
    sendError(res, error, 400, 'UPDATE_ERROR');
  }
});

module.exports = router;
