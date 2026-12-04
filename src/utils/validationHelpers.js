function createValidationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function parsePositiveInt(value, label) {
  const str = String(value ?? '').trim();
  if (!/^\d+$/.test(str)) {
    throw createValidationError(`${label} must be a valid positive number.`);
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw createValidationError(`${label} must be greater than 0.`);
  }
  return num;
}

function parseNumberInRange(value, label, { min = -Infinity, allowEmpty = false } = {}) {
  const str = String(value ?? '').trim();
  if (str === '') {
    if (allowEmpty) return null;
    throw createValidationError(`${label} is required.`);
  }
  const num = Number(str);
  if (!Number.isFinite(num)) {
    throw createValidationError(`${label} must be a valid number.`);
  }
  if (num < min) {
    throw createValidationError(`${label} must be at least ${min}.`);
  }
  return num;
}

function isValidCalendarDate(year, month, day) {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function validateIsoDate(value, label) {
  const str = String(value ?? '').trim();
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw createValidationError(`${label} must be in YYYY-MM-DD format.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) {
    throw createValidationError(`${label} is not a valid calendar date.`);
  }
  return str;
}

function validateDdMmYyyy(value, label) {
  const str = String(value ?? '').trim();
  const match = str.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!match) {
    throw createValidationError(`${label} must be in DD-MM-YYYY format.`);
  }
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) {
    throw createValidationError(`${label} is not a valid calendar date.`);
  }
  return str;
}

function toDdMmYyyy(value, label) {
  const str = String(value ?? '').trim();
  if (!str) return null;
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    if (!isValidCalendarDate(Number(y), Number(m), Number(d))) {
      throw createValidationError(`${label} is not a valid calendar date.`);
    }
    return `${d}-${m}-${y}`;
  }
  return validateDdMmYyyy(str, label);
}

function normalizeMonthYear(value, fieldLabel) {
  const raw = String(value ?? '').trim();
  const match = raw.match(/^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/);
  if (!match) {
    throw createValidationError(`${fieldLabel} must be in MM/YYYY format (e.g., 09/2025).`);
  }

  const month = parseInt(match[1], 10);
  if (month < 1 || month > 12) {
    throw createValidationError(`${fieldLabel} has an invalid month (${match[1]}). Use 01 to 12.`);
  }

  let year = parseInt(match[2], 10);
  if (match[2].length === 2) {
    year += 2000;
  }
  if (year < 1900 || year > 2100) {
    throw createValidationError(`${fieldLabel} has an invalid year (${year}).`);
  }

  return {
    month,
    year,
    formatted: `${String(month).padStart(2, '0')}/${year}`
  };
}

module.exports = {
  createValidationError,
  parsePositiveInt,
  parseNumberInRange,
  validateIsoDate,
  validateDdMmYyyy,
  toDdMmYyyy,
  normalizeMonthYear
};
