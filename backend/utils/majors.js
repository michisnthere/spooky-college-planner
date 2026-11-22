// backend/utils/majors.js
// Majors entered with a college: trimmed, empty entries dropped, case-insensitive duplicates
// dropped (first spelling and order kept). Limits are checked after dedupe, so repeated
// spellings never count toward MAX_MAJORS.

const MAX_MAJORS = 20;
const MAX_MAJOR_LENGTH = 100;

const MAJORS_TYPE_MESSAGE = 'Majors must be a list of text';
const MAJOR_LENGTH_MESSAGE = `Each major must be ${MAX_MAJOR_LENGTH} characters or fewer`;
const MAJORS_LIMIT_MESSAGE = `You can add up to ${MAX_MAJORS} majors`;

// Returns the normalized list, or throws an Error with a message meant for the user.
const normalizeMajors = (value) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new Error(MAJORS_TYPE_MESSAGE);
  }

  const seen = new Set();
  const majors = [];
  for (const entry of value) {
    const major = entry.trim();
    if (major === '') continue;
    const key = major.toLocaleLowerCase('en-US');
    if (seen.has(key)) continue;
    seen.add(key);
    majors.push(major);
  }

  if (majors.some((major) => major.length > MAX_MAJOR_LENGTH)) {
    throw new Error(MAJOR_LENGTH_MESSAGE);
  }
  if (majors.length > MAX_MAJORS) {
    throw new Error(MAJORS_LIMIT_MESSAGE);
  }
  return majors;
};

module.exports = {
  MAX_MAJORS,
  MAX_MAJOR_LENGTH,
  MAJORS_TYPE_MESSAGE,
  MAJOR_LENGTH_MESSAGE,
  MAJORS_LIMIT_MESSAGE,
  normalizeMajors,
};
