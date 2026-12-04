const localItemsModel = require('../models/localItemsModel');
const { createValidationError, parsePositiveInt, parseNumberInRange } = require('../utils/validationHelpers');

async function getCategories() {
  return await localItemsModel.getCategories();
}

async function getItemTypes() {
  return await localItemsModel.getItemTypes();
}

async function getEdlItems() {
  return await localItemsModel.getEdlItems();
}

async function getEdlItemDetails(itemCode) {
  return await localItemsModel.getEdlItemDetails(itemCode);
}

async function getLocalItems(categoryId) {
  return await localItemsModel.getLocalItems(categoryId);
}

async function saveLocalItem(data, facilityId) {
  if (!data || typeof data !== 'object') {
    throw createValidationError('Invalid local item payload.');
  }
  const itemName = String(data.itemName ?? '').trim();
  if (!itemName) throw createValidationError('Item Name / Description is required.');
  if (data.isEdl === 'EDL' && !String(data.edlItemCode ?? '').trim()) {
    throw createValidationError('Please select an EDL Drug.');
  }

  const categoryId = data.categoryId !== '' && data.categoryId != null ? parsePositiveInt(data.categoryId, 'Category') : null;
  if (!categoryId) throw createValidationError('Category is required.');

  const itemTypeId = data.itemTypeId !== '' && data.itemTypeId != null ? parsePositiveInt(data.itemTypeId, 'Item Type') : null;
  const packQty = parseNumberInRange(data.packQty, 'Pack Qty', { min: 0, allowEmpty: true }) ?? 0;
  const unitCount = parseNumberInRange(data.unitCount, 'Unit Count', { min: 1, allowEmpty: true }) ?? 1;
  const multiple = parseNumberInRange(data.multiple, 'Multiple', { min: 1, allowEmpty: true }) ?? 1;

  const normalized = {
    ...data,
    itemCode: String(data.itemCode ?? '').trim(),
    itemName,
    strength: String(data.strength ?? '').trim(),
    sku: String(data.sku ?? '').trim(),
    edlItemCode: data.edlItemCode ? String(data.edlItemCode).trim() : null,
    categoryId,
    itemTypeId,
    packQty,
    unitCount,
    multiple
  };

  // Generate item code if NEDL
  if (!normalized.edlItemCode) {
    if (!normalized.itemCode) {
      normalized.itemCode = await localItemsModel.generateNextLpCode();
    }
  }

  // Validate duplicate
  const isDuplicate = await localItemsModel.checkDuplicate(
    normalized.itemCode,
    normalized.itemName,
    normalized.strength,
    normalized.lpItemId,
    facilityId
  );
  if (isDuplicate) {
    throw createValidationError('Item Code or Description/Strength already exists for this facility.');
  }

  // Insert or Update
  if (!normalized.lpItemId || normalized.lpItemId === '0' || normalized.lpItemId === '') {
    await localItemsModel.createLocalItem(normalized, facilityId);
  } else {
    const validLpItemId = parsePositiveInt(normalized.lpItemId, 'Local Item ID');
    // If updating, check if it's already used in contracts or receipts
    const isUsed = await localItemsModel.checkItemUsed(validLpItemId);
    if (isUsed) {
      throw createValidationError('Cannot edit the Local Item as it has been used in Local Contract or Opening Stock');
    }
    await localItemsModel.updateLocalItem({ ...normalized, lpItemId: validLpItemId });
  }
}

async function deleteLocalItem(lpItemId) {
  const validLpItemId = parsePositiveInt(lpItemId, 'Local Item ID');
  const isUsed = await localItemsModel.checkItemUsed(validLpItemId);
  if (isUsed) {
    throw createValidationError('Cannot delete the Local Item as it has been used in Local Contract or Opening Stock');
  }
  await localItemsModel.deleteLocalItem(validLpItemId);
}

module.exports = {
  getCategories,
  getItemTypes,
  getEdlItems,
  getEdlItemDetails,
  getLocalItems,
  saveLocalItem,
  deleteLocalItem
};
