const nocCancellationModel = require('../models/nocCancellationModel');
const { createValidationError, parsePositiveInt } = require('../utils/validationHelpers');

async function getNocsForCancellation(facilityId) {
  const validFacilityId = parsePositiveInt(facilityId, 'Facility ID');
  return await nocCancellationModel.getNocsForCancellation(validFacilityId);
}

async function getNocItemsForCancellation(nocId) {
  const validNocId = parsePositiveInt(nocId, 'NOC ID');
  return await nocCancellationModel.getNocItemsForCancellation(validNocId);
}

async function cancelNocItems(srs, userId) {
  if (!Array.isArray(srs) || srs.length === 0) {
    throw createValidationError('Please select at least one NOC item to cancel.');
  }
  const numericSrs = srs.map((sr) => parsePositiveInt(sr, 'NOC Item SR'));
  const validUserId = parsePositiveInt(userId, 'User ID');
  return await nocCancellationModel.cancelNocItems(numericSrs, validUserId);
}

module.exports = {
  getNocsForCancellation,
  getNocItemsForCancellation,
  cancelNocItems
};
