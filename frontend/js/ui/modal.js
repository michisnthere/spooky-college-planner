// frontend/js/ui/modal.js
// College detail dialog: shows one college's details and its application status.
// The dialog markup lives in index.html (#college-detail-dialog).
import { normalizeState } from './states.js';

export const APPLICATION_STATUSES = ['pending', 'submitted', 'accepted', 'rejected', 'waitlisted'];

const NOT_AVAILABLE = 'Not available';
const NO_DEADLINE = 'No deadline set';
const DEADLINE_PASSED = 'Deadline passed';
const NO_MAJORS = 'None added';

let handlers = {};
let listenersBound = false;
let currentCollege = null;

const el = (id) => document.getElementById(id);

/**
 * Parses a deadline as a local calendar date, so timezones cannot shift the day.
 * @param {string|Date|null|undefined} value "YYYY-MM-DD", an ISO timestamp, or a Date
 *   (the pg driver returns DATE columns as Date objects).
 * @returns {Date|null} Local midnight of that day, or null for missing or invalid input.
 */
export function parseDeadline(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const date = new Date(y, m - 1, d);
  // Reject dates that roll over, such as 2025-02-31.
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return date;
}

/**
 * Formats a calendar date as "YYYY-MM-DD" for display and the date input.
 * @param {Date} date A local date, such as the result of parseDeadline.
 * @returns {string}
 */
export function formatIsoDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Returns the days-remaining label for a deadline. Whole calendar days, so a
 * deadline today is "0 days" and yesterday's deadline is "Deadline passed".
 * @param {string|null|undefined} deadline "YYYY-MM-DD" or an ISO timestamp.
 * @param {Date} [today] Injected for tests.
 * @returns {string}
 */
export function formatDaysRemaining(deadline, today = new Date()) {
  const due = parseDeadline(deadline);
  if (!due) return NO_DEADLINE;
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((due - startOfToday) / 86400000);
  if (days < 0) return DEADLINE_PASSED;
  return days === 1 ? '1 day' : `${days} days`;
}

/**
 * Formats a college's majors for the detail view (read-only there).
 * @param {unknown} majors The saved majors array.
 * @returns {string} "Biology, Chemistry", or "None added" when there are none.
 */
export function formatMajors(majors) {
  const list = Array.isArray(majors)
    ? majors.map((major) => String(major ?? '').trim()).filter(Boolean)
    : [];
  return list.length ? list.join(', ') : NO_MAJORS;
}

function showText(id, text) {
  el(id).textContent = text || NOT_AVAILABLE;
}

function setPressedStatus(status) {
  for (const button of document.querySelectorAll('#college-detail-dialog .btn--status')) {
    button.setAttribute('aria-pressed', String(button.dataset.status === status));
  }
}

function showStatusMessage(text) {
  const message = el('detail-status-message');
  if (message) message.textContent = text;
}

// ---------- Supplemental checklist (below the status buttons) ----------

export const CHECKLIST_MESSAGES = Object.freeze({
  LOADING: 'Loading checklist...',
  EMPTY_TEXT: 'Enter text for the checklist item.',
  NO_ITEMS: 'No checklist items yet.',
});

// Increases on every open and close, so a response that arrives after the dialog moved on
// (another college, or the same college reopened) is dropped instead of rendered.
let checklistView = 0;

const errorText = (error) => error?.message || 'unknown error';

function showChecklistMessage(text) {
  const message = el('detail-checklist-message');
  if (message) message.textContent = text;
}

function checklistIsCurrent(college, view) {
  return currentCollege === college && checklistView === view;
}

function setChecklistFormEnabled(enabled) {
  const input = el('detail-checklist-input');
  const add = el('detail-checklist-add');
  if (input) input.disabled = !enabled;
  if (add) add.disabled = !enabled;
}

function itemCountMessage(list) {
  return list.children.length ? '' : CHECKLIST_MESSAGES.NO_ITEMS;
}

// Builds one row: a labelled checkbox with the item text (set as text, never as HTML) and a
// Remove button. The checkbox and button call the handlers with the item record.
function createChecklistRow(college, view, item) {
  const row = document.createElement('li');
  row.className = 'checklist-item';
  row.dataset.itemId = String(item.id);

  const label = document.createElement('label');
  label.className = 'checklist-item__label';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'checklist-item__check';
  checkbox.checked = item.done === true;
  checkbox.disabled = !handlers.onChecklistToggle;
  const text = document.createElement('span');
  text.className = 'checklist-item__text';
  text.textContent = String(item.text ?? '');
  label.append(checkbox, text);

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'btn btn--checklist-remove';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', `Remove ${text.textContent}`);
  remove.disabled = !handlers.onChecklistRemove;

  row.classList.toggle('checklist-item--done', checkbox.checked);
  row.append(label, remove);

  checkbox.addEventListener('change', () => handleChecklistToggle(college, view, item, checkbox, row));
  remove.addEventListener('click', () => handleChecklistRemove(college, view, item, remove, row));
  return row;
}

function renderChecklist(college, view, items) {
  const list = el('detail-checklist-items');
  list.replaceChildren(...items.map((item) => createChecklistRow(college, view, item)));
  showChecklistMessage(itemCountMessage(list));
}

function resetChecklist() {
  checklistView += 1;
  el('detail-checklist-items')?.replaceChildren();
  const input = el('detail-checklist-input');
  if (input) input.value = '';
  showChecklistMessage('');
}

// Shows "Loading checklist..." and renders the items only if the dialog still shows the same view.
async function loadChecklist(college) {
  const view = checklistView;
  setChecklistFormEnabled(Boolean(handlers.onChecklistAdd));
  if (!handlers.onChecklistLoad) return;
  showChecklistMessage(CHECKLIST_MESSAGES.LOADING);
  try {
    const items = await handlers.onChecklistLoad(college);
    if (!checklistIsCurrent(college, view)) return;
    renderChecklist(college, view, Array.isArray(items) ? items : []);
  } catch (error) {
    if (checklistIsCurrent(college, view)) {
      showChecklistMessage(`Could not load the checklist: ${errorText(error)}`);
    }
  }
}

// Adds an item. Blank text sends no request. On success the row is appended and the input
// cleared; on failure the text stays so the user can try again.
async function handleChecklistAdd() {
  const college = currentCollege;
  if (!college || !handlers.onChecklistAdd) return;
  const view = checklistView;
  const input = el('detail-checklist-input');
  const add = el('detail-checklist-add');
  const text = input.value.trim();
  if (!text) {
    showChecklistMessage(CHECKLIST_MESSAGES.EMPTY_TEXT);
    input.focus?.();
    return;
  }
  if (add.disabled) return; // An add is already running.
  add.disabled = true;
  showChecklistMessage('');
  try {
    const saved = await handlers.onChecklistAdd(college, text);
    if (!checklistIsCurrent(college, view)) return;
    const item = saved && typeof saved === 'object' ? saved : { text, done: false };
    const list = el('detail-checklist-items');
    list.append(createChecklistRow(college, view, item));
    input.value = '';
    showChecklistMessage('');
  } catch (error) {
    if (checklistIsCurrent(college, view)) {
      showChecklistMessage(`Could not add the item: ${errorText(error)}`);
    }
  } finally {
    if (checklistIsCurrent(college, view)) add.disabled = !handlers.onChecklistAdd;
  }
}

// Saves a check or uncheck. The checkbox is disabled while saving and goes back to its
// previous state if the save fails.
async function handleChecklistToggle(college, view, item, checkbox, row) {
  if (!handlers.onChecklistToggle) return;
  const done = checkbox.checked;
  checkbox.disabled = true;
  try {
    const saved = await handlers.onChecklistToggle(college, item, done);
    item.done = typeof saved?.done === 'boolean' ? saved.done : done;
    checkbox.checked = item.done;
    row.classList.toggle('checklist-item--done', item.done);
    if (checklistIsCurrent(college, view)) showChecklistMessage('');
  } catch (error) {
    checkbox.checked = !done;
    if (checklistIsCurrent(college, view)) {
      showChecklistMessage(`Could not update the item: ${errorText(error)}`);
    }
  } finally {
    checkbox.disabled = !handlers.onChecklistToggle;
  }
}

// Removes the row only after the server confirms the delete.
async function handleChecklistRemove(college, view, item, button, row) {
  if (!handlers.onChecklistRemove || button.disabled) return;
  button.disabled = true;
  try {
    await handlers.onChecklistRemove(college, item);
    row.remove();
    if (checklistIsCurrent(college, view)) {
      showChecklistMessage(itemCountMessage(el('detail-checklist-items')));
    }
  } catch (error) {
    button.disabled = !handlers.onChecklistRemove;
    if (checklistIsCurrent(college, view)) {
      showChecklistMessage(`Could not remove the item: ${errorText(error)}`);
    }
  }
}

// Binds the close and status handlers once, on the first call to initDetailModal.
function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const dialog = el('college-detail-dialog');

  el('detail-close-button').addEventListener('click', () => closeDetailModal());

  // Clicks outside the dialog box land on the backdrop, where the target is the dialog itself.
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside =
      event.clientX >= box.left && event.clientX <= box.right &&
      event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) closeDetailModal();
  });

  // Escape closes a native <dialog> by default. The close event resets state for both paths.
  dialog.addEventListener('close', () => {
    currentCollege = null;
    showStatusMessage('');
    resetChecklist();
  });

  // Enter in the input submits this small form; preventDefault keeps the page from reloading.
  el('detail-checklist-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    handleChecklistAdd();
  });

  el('detail-deadline-input').addEventListener('change', () => handleDeadlineChange());

  for (const button of document.querySelectorAll('#college-detail-dialog .btn--status')) {
    button.addEventListener('click', () => handleStatusClick(button.dataset.status));
  }
  el('detail-delete-button').addEventListener('click', () => handleDeleteClick());
}

// Shows the deadline date, days remaining, and the date input. Also records the saved date,
// so a failed change can restore it.
function showDeadlineFields(deadline) {
  const dueDate = parseDeadline(deadline);
  const dateText = dueDate ? formatIsoDate(dueDate) : '';
  el('detail-deadline').textContent = dateText || NO_DEADLINE;
  el('detail-days-remaining').textContent = formatDaysRemaining(deadline);
  const input = el('detail-deadline-input');
  input.value = dateText;
  input.dataset.savedDate = dateText;
}

// Saves a changed deadline through the onDeadlineChange callback. The displayed date changes
// only after the callback resolves. On failure, the input returns to the saved date.
async function handleDeadlineChange() {
  if (!currentCollege || !handlers.onDeadlineChange) return;
  const college = currentCollege;
  const input = el('detail-deadline-input');
  const previous = input.dataset.savedDate ?? '';
  input.disabled = true;
  try {
    const saved = await handlers.onDeadlineChange(college, input.value);
    if (currentCollege === college) {
      showDeadlineFields(saved ?? input.value);
      showStatusMessage('Deadline saved.');
    }
  } catch (error) {
    if (currentCollege === college) {
      input.value = previous;
      showStatusMessage(`Could not update deadline: ${error.message || 'unknown error'}`);
    }
  } finally {
    input.disabled = !handlers.onDeadlineChange;
  }
}

// Runs the optional onStatusChange callback, then moves the highlight. Without a callback
// the highlight moves right away (UI-only until the API is wired in later tasks).
async function handleStatusClick(status) {
  if (!currentCollege) return;
  const college = currentCollege;
  try {
    if (handlers.onStatusChange) await handlers.onStatusChange(college, status);
    if (currentCollege === college) {
      setPressedStatus(status);
      showStatusMessage('');
    }
  } catch (error) {
    showStatusMessage(`Could not update status: ${error.message || 'unknown error'}`);
  }
}

// Runs the onDelete callback. The dialog closes only when it resolves with true (deleted).
// A cancelled confirmation or a failed delete leaves the dialog open. The button stays
// disabled while the request runs, so a double click cannot send two.
async function handleDeleteClick() {
  if (!currentCollege || !handlers.onDelete) return;
  const college = currentCollege;
  const button = el('detail-delete-button');
  button.disabled = true;
  showStatusMessage('');
  try {
    const deleted = await handlers.onDelete(college);
    if (deleted === true && currentCollege === college) closeDetailModal();
  } catch (error) {
    if (currentCollege === college) showStatusMessage(`Could not delete: ${error.message || 'unknown error'}`);
  } finally {
    button.disabled = !handlers.onDelete;
  }
}

/**
 * Sets the optional status-change callback and binds the dialog's listeners.
 * Call once on page load. Safe to call again to replace the callback.
 * @param {object} [callbacks]
 * @param {(college: object, status: string) => Promise<void>|void} [callbacks.onStatusChange]
 *   Saves the new status. The highlight moves only after this resolves.
 * @param {(college: object, deadline: string) => Promise<string|void>|string|void} [callbacks.onDeadlineChange]
 *   Saves a new deadline ("YYYY-MM-DD", or "" when cleared). May resolve with the saved "YYYY-MM-DD".
 *   Enables the deadline input. On rejection, the input returns to the saved date.
 * @param {(college: object) => Promise<boolean>|boolean} [callbacks.onDelete]
 *   Deletes the college, after its own confirmation. Resolve true when the college was deleted: the
 *   dialog then closes. Resolve false (cancelled or failed) to keep it open. A rejection shows the
 *   error in the dialog. Enables the Delete button.
 * @param {(college: object) => Promise<object[]>} [callbacks.onChecklistLoad]
 *   Loads the college's checklist items when the dialog opens.
 * @param {(college: object, text: string) => Promise<object>} [callbacks.onChecklistAdd]
 *   Saves a new item (text already trimmed, never blank) and resolves with the saved item.
 *   Enables the checklist input and Add button.
 * @param {(college: object, item: object, done: boolean) => Promise<object|void>} [callbacks.onChecklistToggle]
 *   Saves a checked or unchecked item. On rejection the checkbox returns to its previous state.
 * @param {(college: object, item: object) => Promise<unknown>} [callbacks.onChecklistRemove]
 *   Deletes an item. The row is removed only after this resolves.
 */
export function initDetailModal(callbacks = {}) {
  handlers = callbacks;
  bindListeners();
}

/**
 * Opens the detail dialog for one college.
 * Accepts DB rows (snake_case) or camelCase objects.
 * @param {object} college
 * @param {object} [details]
 * @param {string} [details.status] Current application status.
 * @param {string} [details.deadline] Deadline as "YYYY-MM-DD".
 */
export function openDetailModal(college, details = {}) {
  bindListeners();
  const dialog = el('college-detail-dialog');
  const status = details.status ?? college.status ?? null;
  const deadline = details.deadline ?? college.deadline_date ?? college.deadlineDate ?? null;
  currentCollege = college;

  showText('detail-college-name', college.name);
  showText('detail-location', college.location);
  showText('detail-state', normalizeState(college.state) ?? college.state);
  const majorsNode = el('detail-majors');
  if (majorsNode) majorsNode.textContent = formatMajors(college.majors);
  showDeadlineFields(deadline);

  // The date input is editable only when app.js supplies onDeadlineChange.
  el('detail-deadline-input').disabled = !handlers.onDeadlineChange;
  const deleteButton = el('detail-delete-button');
  deleteButton.disabled = !handlers.onDelete;
  deleteButton.setAttribute('aria-label', `Delete ${college.name || 'this college'}`);

  setPressedStatus(status);
  showStatusMessage('');

  // A new view: earlier checklist responses are dropped, then this college's items load.
  resetChecklist();
  loadChecklist(college);

  dialog.classList.add('dialog--fade-in');
  if (!dialog.open) dialog.showModal();
}

/** Closes the detail dialog. Safe to call when it is already closed. */
export function closeDetailModal() {
  const dialog = el('college-detail-dialog');
  if (dialog.open) dialog.close();
}
