const express = require('express');
const router = express.Router();
const wardIssueBacklogController = require('../controllers/wardIssueBacklogController');
const { authenticate } = require('../middleware/authMiddleware');

// Require authentication for all ward issue backlog routes
router.use(authenticate);

// Wards dropdown
router.get('/wards', wardIssueBacklogController.getWards);

// Generate Issue No
router.get('/generate-issue-no', wardIssueBacklogController.generateIssueNo);

// Acc Years & Stock Check
router.get('/acc-years', wardIssueBacklogController.getAccYears);
router.get('/opening-stock-check', wardIssueBacklogController.checkOpeningStock);
router.get('/list', wardIssueBacklogController.getWardIssueBacklogsList);

// Expired items dropdown (facility stock based)
router.get('/items', wardIssueBacklogController.getItems);
router.get('/item-details/:itemId', wardIssueBacklogController.getItemDetails);

// Master items from masItems table
router.get('/mas-items', wardIssueBacklogController.getMasItems);

// Expired facility stock for a specific item
router.get('/facility-stock', wardIssueBacklogController.getFacilityStock);

// Header info
router.get('/incomplete', wardIssueBacklogController.getIncompleteIssue);
router.get('/:id', wardIssueBacklogController.getHeaderInfo);
router.post('/', wardIssueBacklogController.saveHeaderInfo);
router.put('/:id', wardIssueBacklogController.saveHeaderInfo);

// Issue items
router.get('/:id/items', wardIssueBacklogController.getIssueItems);
router.post('/:id/items', wardIssueBacklogController.saveIssueItem);
router.put('/items/:issueItemId', wardIssueBacklogController.updateIssueItem);
router.delete('/items/:issueItemId', wardIssueBacklogController.deleteIssueItem);

// Actions
router.post('/:id/complete', wardIssueBacklogController.completeIssue);
router.delete('/:id', wardIssueBacklogController.deleteIssue);
router.get('/batches/:issueItemId/:itemId', wardIssueBacklogController.getBatches);
router.get('/:id/print', wardIssueBacklogController.getPrintDetails);

module.exports = router;
