const cmhoAnnualIndentModel = require('../models/cmhoAnnualIndentModel');

async function getFinYears(req, res) {
  try {
    const data = await cmhoAnnualIndentModel.getCmhoFinYears();
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getFinYears:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getStatusReport(req, res) {
  try {
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const finYearId = req.query.finYearId || 548;

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    if (!districtId) {
      return res.status(400).json({ success: false, error: 'District ID is required' });
    }

    const data = await cmhoAnnualIndentModel.getCmhoIndentStatusReport(districtId, finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getStatusReport:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getBmoApprovedStatusReport(req, res) {
  try {
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const finYearId = req.query.finYearId || 548;

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    if (!districtId) {
      return res.status(400).json({ success: false, error: 'District ID is required' });
    }

    const data = await cmhoAnnualIndentModel.getBmoApprovedStatus(districtId, facilityId || 0, finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getBmoApprovedStatusReport:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

function getReportUserFlags(reqUser) {
  const email = String(reqUser?.emailId || '').toLowerCase();
  const roleName = String(reqUser?.roleName || '').toUpperCase();
  const facType = String(reqUser?.facilityType || reqUser?.facilityTypeCode || '').toUpperCase();
  const facTypeName = String(reqUser?.facilityTypeName || '').toUpperCase();
  const facTypeId = String(reqUser?.facilityTypeId || reqUser?.facilitytypeid || '').trim();

  const isCmho =
    roleName.includes('CMHO') ||
    facType.includes('CMHO') ||
    facTypeName.includes('CHIEF MEDICAL') ||
    facTypeId === '353' ||
    email === 'admink@gnail.com';

  const isMcOrDme =
    ['364', '378'].includes(facTypeId) ||
    facType.includes('DME') ||
    facType.includes('MC') ||
    facTypeName.includes('DME') ||
    facTypeName.includes('MEDICAL COLLEGE');

  const isAyush =
    roleName.includes('AYUSH') ||
    facType.includes('AYUSH') ||
    facTypeName.includes('AYUSH');

  const isPhc =
    facTypeId === '358' ||
    /\bPHC\b/i.test(facType) ||
    /\bPHC\b/i.test(facTypeName) ||
    /\bPHC\b/i.test(roleName) ||
    (facTypeName.includes('PRIMARY HEALTH') && !facTypeName.includes('URBAN'));

  const isDh =
    !isMcOrDme &&
    !isAyush &&
    (facTypeId === '352' ||
      /\bDH\b/i.test(facType) ||
      /\bDH\b/i.test(facTypeName) ||
      /\bDH\b/i.test(roleName) ||
      facTypeName.includes('DISTRICT HOSPITAL'));

  return { isCmho, isSelfOnly: !isCmho && (isPhc || isDh) };
}

async function getApprovedIndentFacilities(req, res) {
  try {
    const loggedInFacilityId = req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const { isCmho, isSelfOnly } = getReportUserFlags(req.user);
    const facilityId = isSelfOnly && loggedInFacilityId
      ? loggedInFacilityId
      : (req.query.facilityId || loggedInFacilityId);
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const data = await cmhoAnnualIndentModel.getReportFacilities(facilityId, isCmho, districtId, isSelfOnly);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getApprovedIndentFacilities:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getApprovedIndentReport(req, res) {
  try {
    const loggedInFacilityId = req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const { isSelfOnly } = getReportUserFlags(req.user);
    const facilityId = isSelfOnly && loggedInFacilityId
      ? loggedInFacilityId
      : (req.query.facilityId || loggedInFacilityId);
    const finYearId = req.query.finYearId || 548;

    if (!facilityId) {
      return res.status(400).json({ success: false, error: 'Facility ID is required' });
    }

    const data = await cmhoAnnualIndentModel.getApprovedIndentReport(facilityId, finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getApprovedIndentReport:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getApprovalOverview(req, res) {
  try {
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.query.finYearId || 548;

    const data = await cmhoAnnualIndentModel.getCmhoApprovalOverview(facilityId, finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getApprovalOverview:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getDrugs(req, res) {
  try {
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.query.finYearId || 548;

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const data = await cmhoAnnualIndentModel.getCmhoDrugs(districtId, finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getDrugs:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getItemApprovalData(req, res) {
  try {
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.query.finYearId || 548;
    const itemId = req.query.itemId;

    if (!itemId) {
      return res.status(400).json({ success: false, error: 'Item ID is required' });
    }

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const data = await cmhoAnnualIndentModel.getCmhoItemApprovalData(districtId, finYearId, itemId, facilityId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getItemApprovalData:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getAllItemsApprovalData(req, res) {
  try {
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.query.finYearId || 548;

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const data = await cmhoAnnualIndentModel.getCmhoAllItemsApprovalData(districtId, finYearId, facilityId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getAllItemsApprovalData:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function approveItem(req, res) {
  try {
    let districtId = req.body.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const facilityId = req.body.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.body.finYearId || 548;
    const itemId = req.body.itemId;
    const approveQty = req.body.approveQty || 0;
    const remarks = req.body.remarks || '';

    if (!itemId) {
      return res.status(400).json({ success: false, error: 'Item ID is required' });
    }

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const result = await cmhoAnnualIndentModel.approveCmhoItem(districtId, finYearId, itemId, facilityId, approveQty, remarks);
    res.json({ success: true, message: 'Approved successfully', result });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.approveItem:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function approveItemsBulk(req, res) {
  try {
    let districtId = req.body.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const facilityId = req.body.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.body.finYearId || 548;
    const items = Array.isArray(req.body.items) ? req.body.items : [];

    if (items.length === 0) {
      return res.status(400).json({ success: false, message: 'Please select at least one row to save' });
    }

    for (const item of items) {
      const qty = Number(item.approveQty);
      if (!item.itemId || isNaN(qty) || qty < 0) {
        return res.status(400).json({ success: false, message: 'All selected rows must have valid itemId and quantity' });
      }
    }

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const result = await cmhoAnnualIndentModel.approveCmhoItemsBulk(districtId, finYearId, facilityId, items);
    res.json({ success: true, message: `${result.savedCount} item(s) approved successfully`, result });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.approveItemsBulk:', error);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
}

async function getDispatchDetails(req, res) {
  try {
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.query.finYearId || 548;

    const data = await cmhoAnnualIndentModel.getCmhoDispatchDetails(facilityId, finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getDispatchDetails:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function saveDispatchDetails(req, res) {
  try {
    const facilityId = req.body.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.body.finYearId || 548;
    const dispatchNo = req.body.dispatchNo || '';
    const dispatchDate = req.body.dispatchDate || '';

    const result = await cmhoAnnualIndentModel.saveCmhoDispatchDetails(facilityId, finYearId, dispatchNo, dispatchDate);
    res.json({ success: true, message: 'Dispatch details saved successfully', result });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.saveDispatchDetails:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function freezeApproval(req, res) {
  try {
    let districtId = req.body.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const facilityId = req.body.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.body.finYearId || 547;

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const result = await cmhoAnnualIndentModel.freezeCmhoApproval(districtId, finYearId, facilityId);
    if (result && result.success === false) {
      return res.status(400).json({ success: false, message: result.message || 'Validation failed before freezing' });
    }
    res.json({ success: true, message: 'Annual Indents frozen successfully', result });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.freezeApproval:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getSummaryReport(req, res) {
  try {
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    const finYearId = req.query.finYearId || 548;

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const data = await cmhoAnnualIndentModel.getCmhoSummaryReport(districtId, facilityId, finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getSummaryReport:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function resolveCmhoReportContext(req, res) {
  const { isCmho } = getReportUserFlags(req.user);
  if (!isCmho) {
    res.status(403).json({ success: false, error: 'Only CMHO users can access CMHO Preapproval Report' });
    return null;
  }

  const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
  let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
  const rawFyId = req.query.finYearId !== undefined ? req.query.finYearId : 547;
  const finYearId = Number(rawFyId);

  if (!Number.isInteger(finYearId) || finYearId <= 0) {
    res.status(400).json({ success: false, error: 'Valid financial year ID is required' });
    return null;
  }

  if (!districtId && facilityId) {
    districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
  }

  if (!districtId) {
    res.status(400).json({ success: false, error: 'District ID is required' });
    return null;
  }

  return { districtId, finYearId };
}

/**
 * Get filter options (Item Code/Name and Facility Name) for CMHO Preapproval Report.
 */
async function getPreapprovalReportFilters(req, res) {
  try {
    const ctx = await resolveCmhoReportContext(req, res);
    if (!ctx) return;

    const data = await cmhoAnnualIndentModel.getCmhoPreapprovalFilterOptions(ctx.districtId, ctx.finYearId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getPreapprovalReportFilters:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * Get paginated CMHO Preapproval Report (CMHO users only).
 */
async function getPreapprovalReport(req, res) {
  try {
    const ctx = await resolveCmhoReportContext(req, res);
    if (!ctx) return;

    const all = String(req.query.all || '').toLowerCase() === 'true';
    const page = req.query.page !== undefined ? Number(req.query.page) : 1;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;

    if (!all && (!Number.isInteger(page) || page < 1)) {
      return res.status(400).json({ success: false, error: 'Valid page number (>= 1) is required' });
    }
    if (!all && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
      return res.status(400).json({ success: false, error: 'Valid limit (1-200) is required' });
    }

    const result = await cmhoAnnualIndentModel.getCmhoPreapprovalReport(ctx.districtId, ctx.finYearId, {
      page,
      limit,
      all,
      itemCode: req.query.itemCode || '',
      facilityName: req.query.facilityName || ''
    });

    res.json({
      success: true,
      data: result.rows,
      pagination: result.pagination,
      summary: result.summary
    });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getPreapprovalReport:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

module.exports = {
  getFinYears,
  getStatusReport,
  getBmoApprovedStatusReport,
  getApprovedIndentFacilities,
  getApprovedIndentReport,
  getApprovalOverview,
  getDrugs,
  getItemApprovalData,
  getAllItemsApprovalData,
  approveItem,
  approveItemsBulk,
  getDispatchDetails,
  saveDispatchDetails,
  freezeApproval,
  getSummaryReport,
  getPreapprovalReportFilters,
  getPreapprovalReport
};
