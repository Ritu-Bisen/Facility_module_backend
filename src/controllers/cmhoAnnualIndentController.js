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

async function getApprovedIndentFacilities(req, res) {
  try {
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
    let districtId = req.query.districtId || req.user?.districtId || req.user?.districtid || req.user?.DISTRICTID;
    const roleName = String(req.user?.roleName || '').toUpperCase();
    const facType = String(req.user?.facilityType || req.user?.facilityTypeCode || '').toUpperCase();
    const isCmho = roleName.includes('CMHO') || facType.includes('CMHO');

    if (!districtId && facilityId) {
      districtId = await cmhoAnnualIndentModel.getFacilityDistrictId(facilityId);
    }

    const data = await cmhoAnnualIndentModel.getReportFacilities(facilityId, isCmho, districtId);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error in cmhoAnnualIndentController.getApprovedIndentFacilities:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getApprovedIndentReport(req, res) {
  try {
    const facilityId = req.query.facilityId || req.user?.facilityId || req.user?.facilityid || req.user?.FACILITYID;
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

module.exports = {
  getFinYears,
  getStatusReport,
  getBmoApprovedStatusReport,
  getApprovedIndentFacilities,
  getApprovedIndentReport,
  getApprovalOverview,
  getDrugs,
  getItemApprovalData,
  approveItem,
  getDispatchDetails,
  saveDispatchDetails,
  freezeApproval,
  getSummaryReport
};
