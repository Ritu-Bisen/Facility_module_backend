const express = require('express');
const router = express.Router();
const cmhoAnnualIndentController = require('../controllers/cmhoAnnualIndentController');
const { authenticate } = require('../middleware/authMiddleware');

router.use(authenticate);

// Financial Years dropdown (accyrsetid > 534)
router.get('/fin-years', cmhoAnnualIndentController.getFinYears);

// Status Report of District Health Facilities
router.get('/status-report', cmhoAnnualIndentController.getStatusReport);

// BMO Approved Status Report
router.get('/bmo-approved-status', cmhoAnnualIndentController.getBmoApprovedStatusReport);

// Approved Indent Report & Facilities (FacilityAnnualIndentApprovalStatus.aspx)
router.get('/approved-indent-facilities', cmhoAnnualIndentController.getApprovedIndentFacilities);
router.get('/approved-indent-report', cmhoAnnualIndentController.getApprovedIndentReport);

// CMHO Approval Routes (CMHOApprovalMain.aspx, CMHOApproval.aspx, SummaryCMHOApprovalReport.aspx)
router.get('/approval-main', cmhoAnnualIndentController.getApprovalOverview);
router.get('/drugs', cmhoAnnualIndentController.getDrugs);
router.get('/item-approval-data', cmhoAnnualIndentController.getItemApprovalData);
router.get('/all-items-approval-data', cmhoAnnualIndentController.getAllItemsApprovalData);
router.post('/approve-item', cmhoAnnualIndentController.approveItem);
router.post('/approve-items-bulk', cmhoAnnualIndentController.approveItemsBulk);
router.get('/dispatch-details', cmhoAnnualIndentController.getDispatchDetails);
router.post('/save-dispatch', cmhoAnnualIndentController.saveDispatchDetails);
router.post('/freeze', cmhoAnnualIndentController.freezeApproval);
router.get('/summary-report', cmhoAnnualIndentController.getSummaryReport);
router.get('/preapproval-report-filters', cmhoAnnualIndentController.getPreapprovalReportFilters);
router.get('/preapproval-report', cmhoAnnualIndentController.getPreapprovalReport);

module.exports = router;
