const express = require('express');
const router = express.Router();
const indentService = require('../services/indentService');
const { requireAdmin } = require('../middleware/auth');

// Get monthly calendar grid with route-wise AM/PM indents
router.get('/calendar', requireAdmin, async (req, res) => {
  try {
    const { month } = req.query; // e.g. '2026-11'
    const agentId = req.agentId || 1;
    const calendar = await indentService.getMonthlyCalendar(month, agentId);
    res.json(calendar);
  } catch (err) {
    console.error('Fetch calendar indents error:', err);
    res.status(500).json({ error: err.message || 'Failed to fetch calendar indents' });
  }
});

// Get daily shop profit summary for selected date (across all routes & AM/PM shifts)
router.get('/daily-summary', requireAdmin, async (req, res) => {
  try {
    const { date } = req.query; // e.g. '2026-11-29'
    const agentId = req.agentId || 1;
    const summary = await indentService.getDailySummary(date, agentId);
    res.json(summary);
  } catch (err) {
    console.error('Fetch daily summary error:', err);
    res.status(500).json({ error: err.message || 'Failed to fetch daily summary' });
  }
});

// Get active routes for indent
router.get('/routes', requireAdmin, async (req, res) => {
  try {
    const agentId = req.agentId || 1;
    const routes = await indentService.getActiveRoutes(agentId);
    res.json(routes);
  } catch (err) {
    console.error('Fetch routes error:', err);
    res.status(500).json({ error: err.message || 'Failed to fetch routes' });
  }
});

// Get indent by date, route, and shift (Admin only)
router.get('/', requireAdmin, async (req, res) => {
  try {
    const { date, route_id, shift } = req.query;
    const agentId = req.agentId || 1;
    const result = await indentService.getIndentByDate(date, agentId, route_id, shift);
    res.json(result);
  } catch (err) {
    console.error('Fetch indent error:', err);
    res.status(500).json({ error: err.message || 'Failed to fetch indent' });
  }
});

// Get profit & sales summary (Daily, Weekly, Monthly)
router.get('/summary', requireAdmin, async (req, res) => {
  try {
    const { date } = req.query;
    const agentId = req.agentId || 1;
    const summary = await indentService.getProfitSummary(date, agentId);
    res.json(summary);
  } catch (err) {
    console.error('Fetch profit summary error:', err);
    res.status(500).json({ error: err.message || 'Failed to fetch profit summary' });
  }
});

// Get default Nandini product indent template
router.get('/template', requireAdmin, async (req, res) => {
  try {
    const agentId = req.agentId || 1;
    const template = await indentService.getDefaultTemplate(agentId);
    res.json(template);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to get template' });
  }
});

// Save or update daily indent with calculations
router.post('/', requireAdmin, async (req, res) => {
  try {
    const agentId = req.agentId || 1;
    const saved = await indentService.saveOrUpdateIndent(req.body, agentId);
    res.status(200).json(saved);
  } catch (err) {
    console.error('Save indent error:', err);
    res.status(400).json({ error: err.message || 'Failed to save indent' });
  }
});

// Push closing leftovers to next day's opening stock
router.post('/push-leftover', requireAdmin, async (req, res) => {
  try {
    const { date } = req.body;
    if (!date) {
      return res.status(400).json({ error: 'Date is required' });
    }
    const agentId = req.agentId || 1;
    const result = await indentService.pushLeftoversToNextDay(date, agentId);
    res.json(result);
  } catch (err) {
    console.error('Push leftovers error:', err);
    res.status(400).json({ error: err.message || 'Failed to push leftovers to next day' });
  }
});

// Delete an indent
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const agentId = req.agentId || 1;
    const result = await indentService.deleteIndent(req.params.id, agentId);
    res.json(result);
  } catch (err) {
    console.error('Delete indent error:', err);
    res.status(500).json({ error: err.message || 'Failed to delete indent' });
  }
});

module.exports = router;

