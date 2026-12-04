const localPurchaseModel = require('../models/localPurchaseModel');
const {
  createValidationError,
  parsePositiveInt,
  parseNumberInRange,
  validateIsoDate,
  validateDdMmYyyy,
  toDdMmYyyy,
  normalizeMonthYear
} = require('../utils/validationHelpers');

async function getBudgets() {
  return await localPurchaseModel.getBudgets();
}

async function getBudgetDetails(facilityId, budgetId) {
  if (!facilityId) {
    throw createValidationError('Facility ID is required');
  }
  return await localPurchaseModel.getBudgetDetails(facilityId, budgetId);
}

async function addBudgetDetail(data, facilityId) {
  if (!facilityId) {
    throw createValidationError('Facility ID is required');
  }
  if (!data || typeof data !== 'object') {
    throw createValidationError('Invalid budget detail payload');
  }
  const lpBudgetId = parsePositiveInt(data.lpBudgetId, 'Fund Head');
  const recvDate = validateIsoDate(data.recvDate, 'Fund Received Date');
  const recvFund = parseNumberInRange(data.recvFund, 'Received Fund', { min: 0, allowEmpty: true });

  return await localPurchaseModel.addBudgetDetail({
    ...data,
    lpBudgetId,
    headCode: data.headCode ? String(data.headCode).trim() : null,
    headDetails: data.headDetails ? String(data.headDetails).trim() : null,
    recvFund: recvFund ?? 0,
    recvDate,
    remarks: data.remarks ? String(data.remarks).trim() : null
  }, facilityId);
}

// Local Suppliers

async function getSuppliers(facilityId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  return await localPurchaseModel.getSuppliers(facilityId);
}

async function getSupplierById(supplierId) {
  const validId = parsePositiveInt(supplierId, 'Supplier ID');
  return await localPurchaseModel.getSupplierById(validId);
}

async function createSupplier(data, facilityId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const supplierName = String(data?.supplierName ?? '').trim();
  if (!supplierName) throw createValidationError('Supplier Name is required');
  return await localPurchaseModel.createSupplier({
    ...data,
    supplierCode: data?.supplierCode ? String(data.supplierCode).trim() : '',
    supplierName,
    address: data?.address ? String(data.address).trim() : '',
    city: data?.city ? String(data.city).trim() : '',
    email: data?.email ? String(data.email).trim() : '',
    phone1: data?.phone1 ? String(data.phone1).trim() : ''
  }, facilityId);
}

async function updateSupplier(supplierId, data, facilityId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validId = parsePositiveInt(supplierId, 'Supplier ID');
  const supplierName = String(data?.supplierName ?? '').trim();
  if (!supplierName) throw createValidationError('Supplier Name is required');
  return await localPurchaseModel.updateSupplier(validId, {
    ...data,
    supplierCode: data?.supplierCode ? String(data.supplierCode).trim() : '',
    supplierName,
    address: data?.address ? String(data.address).trim() : '',
    city: data?.city ? String(data.city).trim() : '',
    email: data?.email ? String(data.email).trim() : '',
    phone1: data?.phone1 ? String(data.phone1).trim() : ''
  }, facilityId);
}

async function deleteSupplier(supplierId) {
  const validId = parsePositiveInt(supplierId, 'Supplier ID');
  return await localPurchaseModel.deleteSupplier(validId);
}

async function getSupplyOrders(facilityId, finYearId, status) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validFinYearId = parsePositiveInt(finYearId, 'Financial Year ID');
  return await localPurchaseModel.getSupplyOrders(facilityId, validFinYearId, status);
}

async function getSupplyOrderDetails(poNoId, userId) {
  const validPoNoId = parsePositiveInt(poNoId, 'Supply Order ID');
  return await localPurchaseModel.getSupplyOrderDetails(validPoNoId, userId);
}

async function getSupplyOrderEditDetails(poNoId) {
  const validPoNoId = parsePositiveInt(poNoId, 'Supply Order ID');
  return await localPurchaseModel.getSupplyOrderEditDetails(validPoNoId);
}

async function getSupplyOrderItems(poNoId) {
  const validPoNoId = parsePositiveInt(poNoId, 'Supply Order ID');
  return await localPurchaseModel.getSupplyOrderItems(validPoNoId);
}

async function addSupplyOrderItem(poNoId, data) {
  const validPoNoId = parsePositiveInt(poNoId, 'Supply Order ID');
  if (!data || (!data.itemId && !data.lpItemId)) {
    throw createValidationError('Item ID is required');
  }
  const orderQty = parseNumberInRange(data.orderQty, 'Order Quantity', { min: 0.0001 });
  const unitPrice = parseNumberInRange(data.unitPrice ?? 0, 'Unit Price', { min: 0 });
  const amount = parseNumberInRange(data.amount ?? (orderQty * unitPrice), 'Amount', { min: 0 });
  const nocDetail = data.nocDetail !== undefined && data.nocDetail !== null && String(data.nocDetail).trim() !== ''
    ? parsePositiveInt(data.nocDetail, 'NOC ID')
    : null;
  return await localPurchaseModel.addSupplyOrderItem(validPoNoId, {
    ...data,
    orderQty,
    unitPrice,
    amount,
    nocDetail
  });
}

async function updateSupplyOrderItem(orderItemId, poNoId, data) {
  const validOrderItemId = parsePositiveInt(orderItemId, 'Order Item ID');
  const validPoNoId = parsePositiveInt(poNoId, 'Supply Order ID');
  const orderQty = parseNumberInRange(data?.orderQty, 'Order Quantity', { min: 0.0001 });
  const unitPrice = parseNumberInRange(data?.unitPrice ?? 0, 'Unit Price', { min: 0 });
  const amount = parseNumberInRange(data?.amount ?? (orderQty * unitPrice), 'Amount', { min: 0 });
  const nocDetail = data?.nocDetail !== undefined && data?.nocDetail !== null && String(data.nocDetail).trim() !== ''
    ? parsePositiveInt(data.nocDetail, 'NOC ID')
    : null;
  return await localPurchaseModel.updateSupplyOrderItem(validOrderItemId, validPoNoId, {
    ...data,
    orderQty,
    unitPrice,
    amount,
    nocDetail
  });
}

async function deleteSupplyOrderItem(orderItemId, poNoId) {
  const validOrderItemId = parsePositiveInt(orderItemId, 'Order Item ID');
  const validPoNoId = parsePositiveInt(poNoId, 'Supply Order ID');
  return await localPurchaseModel.deleteSupplyOrderItem(validOrderItemId, validPoNoId);
}

async function generateSupplyOrderNo(facilityId, finYearId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validFinYearId = parsePositiveInt(finYearId, 'Financial Year ID');
  return await localPurchaseModel.generateSupplyOrderNo(facilityId, validFinYearId);
}

async function saveSupplyOrderHeader(facilityId, data) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  if (!data || typeof data !== 'object') throw createValidationError('Invalid header payload');
  const accYrSetId = parsePositiveInt(data.accYrSetId, 'Financial Year ID');
  const lpSupplierId = parsePositiveInt(data.lpSupplierId, 'Supplier ID');
  const contractId = parsePositiveInt(data.contractId, 'Contract ID');
  const poNo = String(data.poNo ?? '').trim();
  if (!poNo) throw createValidationError('Supply Order No is required');
  const poDate = toDdMmYyyy(data.poDate, 'Supply Order Date');
  if (!poDate) throw createValidationError('Supply Order Date is required');

  return await localPurchaseModel.saveSupplyOrderHeader(facilityId, {
    ...data,
    accYrSetId,
    lpSupplierId,
    contractId,
    poNo,
    poDate
  });
}

async function getSupplierReceipts(finYearId, facilityId) {
  const validFinYearId = parsePositiveInt(finYearId, 'Financial Year ID');
  if (!facilityId) throw createValidationError('Facility ID is required');
  return await localPurchaseModel.getSupplierReceipts(validFinYearId, facilityId);
}

async function getReceiptHeaderData(mode, id, facilityId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  if (!mode || !id) throw createValidationError('Mode and ID are required');
  return await localPurchaseModel.getReceiptHeaderData(mode, id, facilityId);
}

async function saveReceiptHeader(facilityId, data) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const receiptNo = String(data?.receiptNo ?? '').trim();
  if (!receiptNo) throw createValidationError('Receipt No is required');
  if (!data?.receiptDate) throw createValidationError('Receipt Date is required');
  const receiptDate = toDdMmYyyy(data.receiptDate, 'Receipt Date');
  return await localPurchaseModel.saveReceiptHeader(facilityId, {
    ...data,
    receiptNo,
    receiptDate
  });
}

async function getReceiptItems(receiptId, poNoId, facilityId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validPoNoId = parsePositiveInt(poNoId, 'PO ID');
  const validReceiptId = receiptId && String(receiptId) !== '0' ? parsePositiveInt(receiptId, 'Receipt ID') : 0;
  return await localPurchaseModel.getReceiptItems(validReceiptId, validPoNoId, facilityId);
}

async function saveReceiptItems(receiptId, items) {
  const validReceiptId = parsePositiveInt(receiptId, 'Receipt ID');
  if (!Array.isArray(items)) throw createValidationError('Items must be an array');
  return await localPurchaseModel.saveReceiptItems(validReceiptId, items);
}

async function getReceiptBatches(receiptId) {
  const validReceiptId = parsePositiveInt(receiptId, 'Receipt ID');
  return await localPurchaseModel.getReceiptBatches(validReceiptId);
}

async function saveReceiptBatch(batchData) {
  if (!batchData || typeof batchData !== 'object') {
    throw createValidationError('Invalid batch payload.');
  }
  if (!batchData.receiptItemId) throw createValidationError('Receipt Item ID is required.');
  if (!batchData.inwNo && !batchData.itemId) throw createValidationError('Item ID is required.');

  const batchNo = String(batchData.batchNo || '').trim();
  if (!batchNo) throw createValidationError('Batch No is required.');
  if (!batchData.mfgDate) throw createValidationError('Mfg Date is required.');
  if (!batchData.expDate) throw createValidationError('Exp Date is required.');

  const qty = Number(batchData.qty);
  if (!Number.isInteger(qty) || qty <= 0) {
    throw createValidationError('Quantity must be a positive whole number.');
  }

  const mfg = normalizeMonthYear(batchData.mfgDate, 'Mfg Date');
  const exp = normalizeMonthYear(batchData.expDate, 'Exp Date');
  if (exp.year < mfg.year || (exp.year === mfg.year && exp.month < mfg.month)) {
    throw createValidationError('Exp Date cannot be earlier than Mfg Date.');
  }

  return await localPurchaseModel.saveReceiptBatch({
    ...batchData,
    batchNo,
    stockLocation: batchData.stockLocation ? String(batchData.stockLocation).trim() : null,
    mfgDate: mfg.formatted,
    expDate: exp.formatted,
    qty
  });
}

async function deleteReceiptBatch(inwNo) {
  const validInwNo = parsePositiveInt(inwNo, 'Batch ID (InwNo)');
  return await localPurchaseModel.deleteReceiptBatch(validInwNo);
}

async function completeReceipt(receiptId, facilityId) {
  const validReceiptId = parsePositiveInt(receiptId, 'Receipt ID');
  if (!facilityId) throw createValidationError('Facility ID is required');
  return await localPurchaseModel.completeReceipt(validReceiptId, facilityId);
}

async function completeSupplyOrder(poNoId, dispatchNo, dispatchDate) {
  const validPoNoId = parsePositiveInt(poNoId, 'PO ID');
  const formattedDispatchDate = dispatchDate ? toDdMmYyyy(dispatchDate, 'Dispatch Date') : null;
  return await localPurchaseModel.completeSupplyOrder(validPoNoId, dispatchNo, formattedDispatchDate);
}

async function deleteSupplyOrder(poNoId) {
  const validPoNoId = parsePositiveInt(poNoId, 'PO ID');
  return await localPurchaseModel.deleteSupplyOrder(validPoNoId);
}

async function amendSupplyOrder(poNoId) {
  const validPoNoId = parsePositiveInt(poNoId, 'PO ID');
  return await localPurchaseModel.amendSupplyOrder(validPoNoId);
}

async function getNocDetails(facilityId, itemId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validItemId = parsePositiveInt(itemId, 'Item ID');
  return await localPurchaseModel.getNocDetails(facilityId, validItemId);
}

async function getNocBalance(nocId, itemId) {
  const validNocId = parsePositiveInt(nocId, 'NOC ID');
  const validItemId = parsePositiveInt(itemId, 'Item ID');
  return await localPurchaseModel.getNocBalance(validNocId, validItemId);
}

async function getNocSummaryFinYears() {
  return await localPurchaseModel.getNocSummaryFinYears();
}

async function getNocSummaryMedicalColleges() {
  return await localPurchaseModel.getNocSummaryMedicalColleges();
}

async function getNocSummaryReport(accyrsetid, facilityId) {
  const validAccYr = parsePositiveInt(accyrsetid, 'Financial Year ID');
  const validFacId = parsePositiveInt(facilityId, 'Medical College Facility ID');
  return await localPurchaseModel.getNocSummaryReport(validAccYr, validFacId);
}

async function getItemCategories() {
  return await localPurchaseModel.getItemCategories();
}

async function getPoAgainstNocReport(facilityId, categoryId, fromDate, toDate) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validCategoryId = categoryId && categoryId !== '0' ? parsePositiveInt(categoryId, 'Category ID') : '0';
  const validFrom = fromDate ? toDdMmYyyy(fromDate, 'From Date') : '';
  const validTo = toDate ? toDdMmYyyy(toDate, 'To Date') : '';
  return await localPurchaseModel.getPoAgainstNocReport(facilityId, validCategoryId, validFrom, validTo);
}

async function getMrcDetails(receiptId, facilityId) {
  const validReceiptId = parsePositiveInt(receiptId, 'Receipt ID');
  if (!facilityId) throw createValidationError('Facility ID is required');
  return await localPurchaseModel.getMrcDetails(validReceiptId, facilityId);
}

module.exports = {
  getBudgets,
  getBudgetDetails,
  addBudgetDetail,
  getSuppliers,
  getSupplierById,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  getSupplyOrders,
  getSupplyOrderDetails,
  getSupplyOrderEditDetails,
  getSupplyOrderItems,
  addSupplyOrderItem,
  updateSupplyOrderItem,
  deleteSupplyOrderItem,
  generateSupplyOrderNo,
  saveSupplyOrderHeader,
  getSupplierReceipts,
  getReceiptHeaderData,
  saveReceiptHeader,
  getReceiptItems,
  saveReceiptItems,
  getReceiptBatches,
  saveReceiptBatch,
  deleteReceiptBatch,
  completeReceipt,
  completeSupplyOrder,
  deleteSupplyOrder,
  amendSupplyOrder,
  getNocDetails,
  getNocBalance,
  getNocSummaryFinYears,
  getNocSummaryMedicalColleges,
  getNocSummaryReport,
  getItemCategories,
  getPoAgainstNocReport,
  getMrcDetails
};
