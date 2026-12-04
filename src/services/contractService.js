const contractModel = require('../models/contractModel');
const {
  createValidationError,
  parsePositiveInt,
  parseNumberInRange,
  validateIsoDate
} = require('../utils/validationHelpers');

async function getContracts(facilityId, finYear) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  if (finYear !== undefined && finYear !== null && String(finYear).trim() !== '') {
    parsePositiveInt(finYear, 'Financial Year');
  }
  return await contractModel.getContracts(facilityId, finYear);
}

async function getTenders(facilityId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  return await contractModel.getTenders(facilityId);
}

async function getFinYears() {
  return await contractModel.getFinYears();
}

async function getTendersList(facilityId, finYearId) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validFinYearId = parsePositiveInt(finYearId, 'Financial Year ID');
  return await contractModel.getTendersList(facilityId, validFinYearId);
}

async function getLocalItems(finYearId) {
  return await contractModel.getLocalItems(finYearId);
}

async function createTender(facilityId, data) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const tenderNo = String(data?.tenderNo ?? '').trim();
  const tenderDetails = String(data?.tenderDetails ?? '').trim();
  if (!tenderNo) throw createValidationError('Tender/Quotation No is required');
  if (!tenderDetails) throw createValidationError('Tender/Quotation Details is required');
  const tenderDate = validateIsoDate(data?.tenderDate, 'Tender Date');
  const accyrsetid = parsePositiveInt(data?.accyrsetid, 'Financial Year');
  await contractModel.createTender(facilityId, {
    ...data,
    tenderNo,
    tenderDetails,
    tenderDate,
    accyrsetid,
    termCondition: data?.termCondition ? String(data.termCondition).trim() : null,
    type: data?.type || 'T'
  });
}

async function updateTender(tenderId, data) {
  const validTenderId = parsePositiveInt(tenderId, 'Tender ID');
  const tenderNo = String(data?.tenderNo ?? '').trim();
  const tenderDetails = String(data?.tenderDetails ?? '').trim();
  if (!tenderNo) throw createValidationError('Tender/Quotation No is required');
  if (!tenderDetails) throw createValidationError('Tender/Quotation Details is required');
  const tenderDate = validateIsoDate(data?.tenderDate, 'Tender Date');
  const accyrsetid = parsePositiveInt(data?.accyrsetid, 'Financial Year');
  await contractModel.updateTender(validTenderId, {
    ...data,
    tenderNo,
    tenderDetails,
    tenderDate,
    accyrsetid,
    termCondition: data?.termCondition ? String(data.termCondition).trim() : null,
    type: data?.type || 'T'
  });
}

async function deleteTender(tenderId) {
  const validTenderId = parsePositiveInt(tenderId, 'Tender ID');
  await contractModel.deleteTender(validTenderId);
}

async function getContractById(facilityId, id) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validId = parsePositiveInt(id, 'Contract ID');
  return await contractModel.getContractById(facilityId, validId);
}

async function getContractsForSO(accyrsetid, lpsupplierid, psaid) {
  const validYear = parsePositiveInt(accyrsetid, 'Financial Year ID');
  const validSupplier = parsePositiveInt(lpsupplierid, 'Supplier ID');
  if (!psaid) throw createValidationError('Facility ID is required');
  return await contractModel.getContractsForSO(validYear, validSupplier, psaid);
}

async function createContract(facilityId, data) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const finYear = parsePositiveInt(data?.finYear, 'Financial Year');
  const supplier = parsePositiveInt(data?.supplier, 'Supplier');
  const tenderNo = parsePositiveInt(data?.tenderNo, 'Tender/Quotation');
  const contractNo = String(data?.contractNo ?? '').trim();
  if (!contractNo) throw createValidationError('Contract No is required');
  const contractDate = validateIsoDate(data?.contractDate, 'Contract Date');

  return await contractModel.createContract(facilityId, {
    ...data,
    finYear,
    supplier,
    tenderNo,
    contractNo,
    contractDate
  });
}

async function updateContract(contractId, facilityId, data) {
  if (!facilityId) throw createValidationError('Facility ID is required');
  const validContractId = parsePositiveInt(contractId, 'Contract ID');
  const finYear = parsePositiveInt(data?.finYear, 'Financial Year');
  const supplier = parsePositiveInt(data?.supplier, 'Supplier');
  const tenderNo = parsePositiveInt(data?.tenderNo, 'Tender/Quotation');
  const contractNo = String(data?.contractNo ?? '').trim();
  if (!contractNo) throw createValidationError('Contract No is required');
  const contractDate = validateIsoDate(data?.contractDate, 'Contract Date');

  await contractModel.updateContract(validContractId, facilityId, {
    ...data,
    finYear,
    supplier,
    tenderNo,
    contractNo,
    contractDate
  });
}

async function getContractItems(contractId) {
  const validContractId = parsePositiveInt(contractId, 'Contract ID');
  return await contractModel.getContractItems(validContractId);
}

async function addContractItem(contractId, data) {
  const validContractId = parsePositiveInt(contractId, 'Contract ID');
  const lpItemId = parsePositiveInt(data?.lpItemId, 'Item');
  const qty = parseNumberInRange(data?.qty, 'Quantity', { min: 0.0001 });
  const unitPrice = parseNumberInRange(data?.unitPrice, 'Unit Price', { min: 0 });
  const gst = parseNumberInRange(data?.gst, 'GST', { min: 0, allowEmpty: true });
  const basicRate = parseNumberInRange(data?.basicRate, 'Basic Rate', { min: 0, allowEmpty: true });

  await contractModel.addContractItem(validContractId, {
    ...data,
    lpItemId,
    qty,
    unitPrice,
    gst,
    basicRate,
    manufacturer: data?.manufacturer ? String(data.manufacturer).trim() : null
  });
}

async function deleteContractItem(contractItemId) {
  const validItemId = parsePositiveInt(contractItemId, 'Contract Item ID');
  await contractModel.deleteContractItem(validItemId);
}

async function updateContractItem(contractItemId, data) {
  const validItemId = parsePositiveInt(contractItemId, 'Contract Item ID');
  const qty = parseNumberInRange(data?.qty, 'Quantity', { min: 0.0001 });
  const unitPrice = parseNumberInRange(data?.unitPrice, 'Unit Price', { min: 0 });
  const gst = parseNumberInRange(data?.gst, 'GST', { min: 0, allowEmpty: true });
  const basicRate = parseNumberInRange(data?.basicRate, 'Basic Rate', { min: 0, allowEmpty: true });

  await contractModel.updateContractItem(validItemId, {
    ...data,
    qty,
    unitPrice,
    gst,
    basicRate,
    manufacturer: data?.manufacturer ? String(data.manufacturer).trim() : null
  });
}

async function completeContract(contractId, facilityId) {
  const validContractId = parsePositiveInt(contractId, 'Contract ID');
  if (!facilityId) throw createValidationError('Facility ID is required');
  await contractModel.completeContract(validContractId, facilityId);
}

async function amendContract(contractId, facilityId) {
  const validContractId = parsePositiveInt(contractId, 'Contract ID');
  if (!facilityId) throw createValidationError('Facility ID is required');
  await contractModel.amendContract(validContractId, facilityId);
}

module.exports = {
  getContracts,
  getTenders,
  getFinYears,
  getTendersList,
  createTender,
  updateTender,
  deleteTender,
  getContractById,
  getContractsForSO,
  createContract,
  updateContract,
  completeContract,
  getContractItems,
  addContractItem,
  updateContractItem,
  deleteContractItem,
  amendContract,
  getLocalItems
};
