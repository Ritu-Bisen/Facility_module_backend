const express = require('express');
const router = express.Router();
const ocrController = require('../controllers/ocrController');

// GET /api/ocr/users
router.get('/users', ocrController.getOcrUsers);

module.exports = router;
