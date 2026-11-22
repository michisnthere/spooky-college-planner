// frontend/js/ui/majors.js
// Intended majors in the Add College form, shown as removable chips.
// The rules match backend/utils/majors.js: trim, drop empty entries, drop case-insensitive
// duplicates (first spelling and order kept), then at most 100 characters each and 20 in total.
// Limits are checked after dedupe, so a repeated spelling never counts toward the 20.

export const MAX_MAJORS = 20;
export const MAX_MAJOR_LENGTH = 100;

export const MAJOR_MESSAGES = Object.freeze({
  TYPE: 'Majors must be a list of text.',
  TOO_LONG: `Each major must be ${MAX_MAJOR_LENGTH} characters or fewer.`,
  TOO_MANY: `You can add up to ${MAX_MAJORS} majors.`,
});

const IDS = Object.freeze({
  input: 'college-majors-input',
  add: 'college-majors-add',
  list: 'college-majors-list',
  message: 'college-majors-message',
});

const keyOf = (major) => major.toLocaleLowerCase('en-US');

/**
 * Trims one typed major. Length is measured later with String.prototype.length.
 * @param {unknown} text
 * @returns {string} The trimmed text, or '' when nothing was typed.
 */
export function normalizeMajor(text) {
  return String(text ?? '').trim();
}

/**
 * Normalizes a whole list with the backend's rules. Throws an Error whose message is one of
 * MAJOR_MESSAGES when a rule is broken.
 * @param {unknown} values
 * @returns {string[]}
 */
export function normalizeMajors(values) {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values) || values.some((entry) => typeof entry !== 'string')) {
    throw new Error(MAJOR_MESSAGES.TYPE);
  }
  const seen = new Set();
  const majors = [];
  for (const entry of values) {
    const major = normalizeMajor(entry);
    if (major === '' || seen.has(keyOf(major))) continue;
    seen.add(keyOf(major));
    majors.push(major);
  }
  if (majors.some((major) => major.length > MAX_MAJOR_LENGTH)) throw new Error(MAJOR_MESSAGES.TOO_LONG);
  if (majors.length > MAX_MAJORS) throw new Error(MAJOR_MESSAGES.TOO_MANY);
  return majors;
}

/**
 * Adds one typed major to a list without changing the list passed in.
 * Empty text and a case-insensitive duplicate add nothing and are not errors.
 * @param {string[]} list Current majors (already normalized).
 * @param {unknown} text Typed text.
 * @returns {{majors: string[], added: boolean, error: string|null}}
 */
export function addMajor(list, text) {
  const current = Array.isArray(list) ? list : [];
  try {
    const majors = normalizeMajors([...current, normalizeMajor(text)]);
    return { majors, added: majors.length > current.length, error: null };
  } catch (error) {
    return { majors: [...current], added: false, error: error.message };
  }
}

// ---------- DOM ----------

let majors = [];
let boundInput = null;

const el = (key) => document.getElementById(IDS[key]);

function setMessage(text) {
  const message = el('message');
  if (message) message.textContent = text;
}

function renderChips() {
  const list = el('list');
  if (!list) return;
  list.replaceChildren(
    ...majors.map((major) => {
      const item = document.createElement('li');
      item.className = 'major-chip';
      const label = document.createElement('span');
      label.className = 'major-chip__text';
      label.textContent = major;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'major-chip__remove';
      remove.textContent = 'X';
      remove.setAttribute('aria-label', `Remove ${major}`);
      remove.addEventListener('click', () => removeMajor(major));
      item.append(label, remove);
      return item;
    })
  );
}

function removeMajor(major) {
  majors = majors.filter((entry) => entry !== major);
  renderChips();
  // A removed chip frees a slot, so an earlier limit message no longer applies.
  setMessage('');
  el('input')?.focus();
}

/**
 * Adds the text in the majors input as a chip. On success the input is cleared. On a broken
 * limit the message is shown and the text stays in the input so the user can fix it.
 * Empty text or a duplicate adds nothing; a duplicate's text is cleared, since it is already a chip.
 * @returns {boolean} false only when a limit was broken.
 */
export function commitPendingMajor() {
  const input = el('input');
  if (!input) return true;
  const result = addMajor(majors, input.value);
  if (result.error) {
    setMessage(result.error);
    return false;
  }
  majors = result.majors;
  input.value = '';
  setMessage('');
  if (result.added) renderChips();
  return true;
}

/**
 * Binds Enter and the Add button to the majors input. Safe to call again; a new document
 * (as in tests) is bound afresh with an empty list.
 */
export function initMajorsInput() {
  const input = el('input');
  if (!input || input === boundInput) return;
  boundInput = input;
  majors = [];
  renderChips();
  setMessage('');

  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    // Enter would submit the Add College form; here it only adds a chip.
    event.preventDefault();
    commitPendingMajor();
  });
  el('add')?.addEventListener('click', () => {
    commitPendingMajor();
    input.focus();
  });
}

/**
 * Returns a copy of the chips.
 * @param {{includePending?: boolean}} [options] With includePending, text still typed in the
 *   input is added when it passes the rules (nothing in the page changes).
 * @returns {string[]}
 */
export function getMajors({ includePending = false } = {}) {
  if (!includePending) return [...majors];
  const result = addMajor(majors, el('input')?.value ?? '');
  return result.error ? [...majors] : result.majors;
}

/** Removes every chip, the typed text and the message. */
export function clearMajors() {
  majors = [];
  const input = el('input');
  if (input) input.value = '';
  renderChips();
  setMessage('');
}
