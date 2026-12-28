const express = require('express');
const router = express.Router();
const ocrController = require('../controllers/ocrController');

// GET /api/ocr/users
router.get('/users', ocrController.getOcrUsers);

// GET /api/ocr/users/isocr  (ISOCR = 'Y' only)
router.get('/users/isocr', ocrController.getOcrOnlyUsers);

// GET /api/ocr/users/isocrdev  (ISOCR IS NULL AND ISOCRDEV = 'Y')
router.get('/users/isocrdev', ocrController.getOcrDevUsers);

module.exports = router;
