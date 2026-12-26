const db = require('../config/db');
const { getLocalDateString } = require('../utils/dateUtils');

/**
 * Normalizes a KMF / agent route identifier (e.g. '151', '144', 'AM-151') to a positive integer route_id.
 */
function resolveNumericRouteId(rawVal, fallbackShift = 'AM') {
  const num = Number(rawVal);
  if (Number.isInteger(num) && num > 0) return num;
  const parsed = parseInt(String(rawVal || '').replace(/\D/g, ''), 10);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  return String(fallbackShift).toUpperCase() === 'PM' ? 2 : 1;
}

/**
 * Resolves the effective route for a requested shift.
 * When dedicated AM/PM routes are configured (e.g. AM -> 151, PM -> 144),
 * each shift resolves to its designated route so PM indents never record under the AM route.
 */
function resolveTargetRouteForShift(activeRoutes, routeId, shift = 'AM') {
  const normShift = (shift || 'AM').toUpperCase() === 'PM' ? 'PM' : 'AM';
  const shiftBoundRoute = (activeRoutes || []).find(
    r => (r.shift || '').toUpperCase() === normShift
  );

  let targetRoute = shiftBoundRoute || null;
  if (!targetRoute && routeId) {
    targetRoute = (activeRoutes || []).find(r => Number(r.id) === Number(routeId)) || null;
  }
  if (!targetRoute && activeRoutes && activeRoutes.length > 0) {
    targetRoute = activeRoutes[0];
  }

  const targetRouteId = resolveNumericRouteId(targetRoute ? targetRoute.id : routeId, normShift);
  const targetRouteName = targetRoute ? String(targetRoute.name).trim() : `Route ${targetRouteId}`;
  return { normShift, shiftBoundRoute, targetRoute, targetRouteId, targetRouteName };
}

/**
 * Standard Nandini products template based on KMF / Mother Dairy Indent Invoice.
 */
const DEFAULT_NANDINI_TEMPLATE = [
  {
    item_code: '[1]',
    product_name: 'TONED MILK 500ML',
    category: 'Milk',
    unit_label: '500 ml',
    purchase_price: 25.65,
    selling_price: 27.00
  },
  {
    item_code: '[2]',
    product_name: 'TONED MILK 1000ML',
    category: 'Milk',
    unit_label: '1 Litre',
    purchase_price: 51.30,
    selling_price: 54.00
  },
  {
    item_code: '[4]',
    product_name: 'SHUBAM 500ML',
    category: 'Milk',
    unit_label: '500 ml',
    purchase_price: 30.40,
    selling_price: 32.00
  },
  {
    item_code: '[83]',
    product_name: 'SHUBHAM 1000 ML',
    category: 'Milk',
    unit_label: '1 Litre',
    purchase_price: 60.80,
    selling_price: 64.00
  },
  {
    item_code: '[101]',
    product_name: 'SPECIAL MILK 500ML',
    category: 'Milk',
    unit_label: '500 ml',
    purchase_price: 30.40,
    selling_price: 32.00
  },
  {
    item_code: '[102]',
    product_name: 'SPECIAL MILK 1000ML',
    category: 'Milk',
    unit_label: '1 Litre',
    purchase_price: 60.80,
    selling_price: 64.00
  },
  {
    item_code: '[9]',
    product_name: 'HOMOGINISED COW MILK 500ML',
    category: 'Milk',
    unit_label: '500 ml',
    purchase_price: 27.55,
    selling_price: 29.00
  },
  {
    item_code: '[809]',
    product_name: 'HOMOGINISED COW MILK 140 ML',
    category: 'Milk',
    unit_label: '140 ml',
    purchase_price: 8.50,
    selling_price: 10.00
  },
  {
    item_code: '[11]',
    product_name: 'CURD 500GM',
    category: 'Curd',
    unit_label: '500 g',
    purchase_price: 31.19,
    selling_price: 34.00
  },
  {
    item_code: '[12]',
    product_name: 'CURD 1000GM',
    category: 'Curd',
    unit_label: '1 kg',
    purchase_price: 62.39,
    selling_price: 68.00
  },
  {
    item_code: '[13]',
    product_name: 'BUTTER MILK 200ML',
    category: 'Buttermilk',
    unit_label: '200 ml',
    purchase_price: 10.00,
    selling_price: 12.00
  }
];

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split('T')[0];
}

class IndentService {
  /**
   * Return active routes for agent
   * Priority: Agent's official KMF procurement routes configured in Profile (AM: 151, PM: 144, incharge: SUBRAMANI)
   * This completely separates Indent Procurement from delivery boy distribution routes.
   */
  async getActiveRoutes(agentId = 1) {
    let profile = null;
    try {
      profile = await db.prepare(`
        SELECT agent_route_am, agent_route_pm, incharge_name
        FROM business_profile
        WHERE agent_id = ?
      `).get(agentId);
      if (!profile) {
        profile = await db.prepare(`
          SELECT agent_route_am, agent_route_pm, incharge_name
          FROM business_profile
          WHERE id = 1
        `).get();
      }
    } catch (e) {
      console.warn('Could not query business_profile for indent routes:', e.message);
    }

    const incharge = (profile && profile.incharge_name) ? String(profile.incharge_name).trim() : '';
    const amRoute = (profile && profile.agent_route_am) ? String(profile.agent_route_am).trim() : '';
    const pmRoute = (profile && profile.agent_route_pm) ? String(profile.agent_route_pm).trim() : '';

    const routes = [];
    if (amRoute) {
      routes.push({
        id: resolveNumericRouteId(amRoute, 'AM'),
        name: String(amRoute),
        shift: 'AM',
        description: `Nandini Agent AM Indent Route ${amRoute}`,
        status: 'ACTIVE',
        incharge_name: incharge
      });
    }
    if (pmRoute) {
      routes.push({
        id: resolveNumericRouteId(pmRoute, 'PM'),
        name: String(pmRoute),
        shift: 'PM',
        description: `Nandini Agent PM Indent Route ${pmRoute}`,
        status: 'ACTIVE',
        incharge_name: incharge
      });
    }

    return routes;
  }

  /**
   * Return standard Nandini items template merged with active catalogue products
   */
  async getDefaultTemplate(agentId = null) {
    const norm = (str) => (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    let activeProducts = [];
    if (agentId) {
      try {
        const rows = await db.prepare(
          'SELECT * FROM products WHERE is_active = 1 AND agent_id = ? ORDER BY category ASC, name ASC, variant_label ASC'
        ).all(agentId);
        if (Array.isArray(rows) && rows.length > 0) {
          activeProducts = rows;
        } else if (agentId !== 1) {
          const fallbackRows = await db.prepare(
            'SELECT * FROM products WHERE is_active = 1 AND agent_id = 1 ORDER BY category ASC, name ASC, variant_label ASC'
          ).all();
          if (Array.isArray(fallbackRows)) {
            activeProducts = fallbackRows;
          }
        }
      } catch (e) {
        console.warn('Could not query active products for template:', e.message);
      }
    }

    const templateItems = [];
    const matchedTemplateIndices = new Set();
    const seenProductKeys = new Set();

    // Deduplicate active catalog products by normalized name and variant label
    const uniqueProducts = [];
    for (const prod of activeProducts) {
      const key = `${prod.name.toLowerCase().trim()}___${(prod.variant_label || '').toLowerCase().trim()}`;
      if (!seenProductKeys.has(key)) {
        seenProductKeys.add(key);
        uniqueProducts.push(prod);
      }
    }

    // 1. If active catalog products exist, build the template based directly on them
    for (const prod of uniqueProducts) {
      const prodNorm = norm(prod.name);
      const varNorm = norm(prod.variant_label);

      const isCurd = prodNorm.includes('curd');
      const isButter = prodNorm.includes('butter');

      let matchedIdx = -1;
      for (let i = 0; i < DEFAULT_NANDINI_TEMPLATE.length; i++) {
        if (matchedTemplateIndices.has(i)) continue;
        const t = DEFAULT_NANDINI_TEMPLATE[i];
        const tNorm = norm(t.product_name);
        const tVar = norm(t.unit_label);

        // Keep curd separate from milk
        if (isCurd && !tNorm.includes('curd')) continue;
        if (!isCurd && tNorm.includes('curd')) continue;

        const nameMatches = tNorm.includes(prodNorm) || prodNorm.includes(tNorm) ||
          (isCurd && tNorm.includes('curd')) ||
          (prodNorm.includes('toned') && tNorm.includes('toned')) ||
          (prodNorm.includes('shubham') && tNorm.includes('shub')) ||
          (prodNorm.includes('special') && tNorm.includes('special')) ||
          (prodNorm.includes('cow') && tNorm.includes('cow'));
        const varMatches = !varNorm || !tVar || tVar.includes(varNorm) || varNorm.includes(tVar) || tNorm.includes(varNorm);

        if (nameMatches && varMatches) {
          matchedIdx = i;
          break;
        }
      }

      let itemCode = prod.variant_label ? `[${prod.variant_label}]` : `[${prod.id}]`;
      let purchase = Number(prod.purchase_price || 0);
      let selling = Number(prod.selling_price || 0);

      if (matchedIdx !== -1) {
        matchedTemplateIndices.add(matchedIdx);
        const t = DEFAULT_NANDINI_TEMPLATE[matchedIdx];
        itemCode = t.item_code;
        if (purchase <= 0 && t.purchase_price) {
          purchase = Number(t.purchase_price);
        }
        if (selling <= 0 && t.selling_price) {
          selling = Number(t.selling_price);
        }
      }

      // If purchase price is missing/0 but selling price exists, apply standard 6% dairy trade margin
      if (purchase <= 0 && selling > 0) {
        purchase = Number((selling * 0.94).toFixed(2));
      }

      const margin = Number((selling - purchase).toFixed(2));

      templateItems.push({
        product_id: prod.id,
        item_code: itemCode,
        product_name: prod.name.toUpperCase(),
        category: prod.category || 'Dairy',
        unit_label: prod.variant_label || 'Pkt',
        purchase_price: purchase,
        selling_price: selling,
        margin_per_unit: margin,
        opening_stock: 0,
        inward_qty: 0,
        closing_stock: 0,
        damaged_qty: 0,
        missing_qty: 0,
        sold_qty: 0
      });
    }

    // 2. Append any unmapped standard Nandini items
    for (let i = 0; i < DEFAULT_NANDINI_TEMPLATE.length; i++) {
      if (!matchedTemplateIndices.has(i)) {
        const t = DEFAULT_NANDINI_TEMPLATE[i];
        const key = `${t.product_name.toLowerCase().trim()}___${(t.unit_label || '').toLowerCase().trim()}`;
        if (seenProductKeys.has(key)) continue;
        seenProductKeys.add(key);

        templateItems.push({
          ...t,
          product_id: null,
          opening_stock: 0,
          inward_qty: 0,
          closing_stock: 0,
          damaged_qty: 0,
          missing_qty: 0,
          sold_qty: 0,
          margin_per_unit: Number((t.selling_price - t.purchase_price).toFixed(2))
        });
      }
    }

    return templateItems;
  }

  /**
   * Fetch an indent for a specific (date, route_id, shift) with all line items
   */
  async getIndentByDate(date, agentId = 1, routeId = null, shift = 'AM') {
    const indentDate = date || getLocalDateString();
    const activeRoutes = await this.getActiveRoutes(agentId);

    const { normShift, targetRouteId, targetRouteName } = resolveTargetRouteForShift(activeRoutes, routeId, shift);

    const indentQuery = `
      SELECT * FROM daily_indents
      WHERE agent_id = ? AND indent_date = ? AND route_id = ? AND shift = ?
    `;
    let indent = await db.prepare(indentQuery).get(agentId, indentDate, targetRouteId, normShift);

    // Backward-compatibility: if not found, check legacy record where route_id is NULL or matching route_id with same/unset shift
    if (!indent) {
      const legacy = await db.prepare(`
        SELECT * FROM daily_indents
        WHERE agent_id = ? AND indent_date = ? AND (route_id IS NULL OR route_id = ?)
          AND (UPPER(COALESCE(shift, '')) = ? OR shift IS NULL OR shift = '')
        ORDER BY CASE WHEN route_id = ? THEN 0 ELSE 1 END, id DESC
      `).get(agentId, indentDate, targetRouteId, normShift, targetRouteId);
      if (legacy) {
        indent = legacy;
      }
    }

    if (!indent) {
      const defaultTemplate = await this.getDefaultTemplate(agentId);
      return {
        exists: false,
        indent: {
          indent_date: indentDate,
          route_id: targetRouteId,
          route_name: targetRouteName,
          shift: normShift,
          supplier_name: 'KMF / Nandini Mother Dairy',
          invoice_no: '',
          crate_deposit_amount: 0,
          other_charges: 0,
          total_inward_amount: 0,
          total_sales_amount: 0,
          total_procurement_cost: 0,
          total_margin_profit: 0,
          total_damage_loss: 0,
          total_missing_loss: 0,
          net_daily_profit: 0,
          status: 'OPEN',
          notes: ''
        },
        items: defaultTemplate
      };
    }

    const items = await db.prepare(
      'SELECT * FROM daily_indent_items WHERE indent_id = ? ORDER BY id ASC'
    ).all(indent.id);

    return {
      exists: true,
      indent: {
        ...indent,
        route_id: indent.route_id || targetRouteId,
        route_name: indent.route_name || targetRouteName,
        shift: indent.shift || normShift
      },
      items
    };
  }

  /**
   * Save or update an indent for (agent_id, indent_date, route_id, shift) with full recalculation
   */
  async saveOrUpdateIndent(payload, agentId = 1) {
    const {
      indent_date,
      route_id,
      route_name,
      shift = 'AM',
      invoice_no = '',
      supplier_name = 'KMF / Nandini Mother Dairy',
      crate_deposit_amount = 0,
      other_charges = 0,
      status = 'OPEN',
      notes = '',
      items = []
    } = payload;

    if (!indent_date) {
      throw new Error('Indent date is required');
    }

    const activeRoutes = await this.getActiveRoutes(agentId);
    const {
      normShift: finalShift,
      shiftBoundRoute,
      targetRoute,
      targetRouteId: finalRouteId
    } = resolveTargetRouteForShift(activeRoutes, route_id, shift);
    const finalRouteName = shiftBoundRoute
      ? String(shiftBoundRoute.name).trim()
      : (route_name || (targetRoute ? targetRoute.name : `Route ${finalRouteId}`)).trim();

    const depositAmt = Math.max(0, parseFloat(crate_deposit_amount) || 0);
    const otherAmt = Math.max(0, parseFloat(other_charges) || 0);

    let totalInwardAmount = depositAmt + otherAmt;
    let totalSalesAmount = 0;
    let totalProcurementCost = 0;
    let totalMarginProfit = 0;
    let totalDamageLoss = 0;
    let totalMissingLoss = 0;

    const computedItems = items.map(it => {
      const openStock = Math.max(0, parseFloat(it.opening_stock) || 0);
      const inwardQty = Math.max(0, parseFloat(it.inward_qty) || 0);
      const totalAvail = openStock + inwardQty;

      const pPrice = Math.max(0, parseFloat(it.purchase_price) || 0);
      const sPrice = Math.max(0, parseFloat(it.selling_price) || 0);
      const marginUnit = Number((sPrice - pPrice).toFixed(2));

      const closingStock = Math.max(0, parseFloat(it.closing_stock) || 0);
      const damagedQty = Math.max(0, parseFloat(it.damaged_qty) || 0);
      const missingQty = Math.max(0, parseFloat(it.missing_qty) || 0);

      // In pure indent workflow without manual sales entry, soldQty is expected inwardQty
      const hasStockEntries = (closingStock > 0 || damagedQty > 0 || missingQty > 0);
      const soldQty = hasStockEntries
        ? Math.max(0, Number((totalAvail - (closingStock + damagedQty + missingQty)).toFixed(2)))
        : inwardQty;

      const salesRevenue = Number((soldQty * sPrice).toFixed(2));
      const cogs = Number((soldQty * pPrice).toFixed(2));
      const grossMargin = Number((salesRevenue - cogs).toFixed(2));
      const damageLoss = Number((damagedQty * pPrice).toFixed(2));
      const missingLoss = Number((missingQty * pPrice).toFixed(2));
      const profitEarned = Number((grossMargin - damageLoss - missingLoss).toFixed(2));

      totalInwardAmount += Number((inwardQty * pPrice).toFixed(2));
      totalSalesAmount += salesRevenue;
      totalProcurementCost += cogs;
      totalMarginProfit += grossMargin;
      totalDamageLoss += damageLoss;
      totalMissingLoss += missingLoss;

      return {
        product_id: it.product_id || null,
        product_name: (it.product_name || 'Milk Product').trim(),
        item_code: (it.item_code || '').trim(),
        category: (it.category || 'Milk').trim(),
        unit_label: (it.unit_label || '500 ml').trim(),
        opening_stock: openStock,
        inward_qty: inwardQty,
        total_available: totalAvail,
        purchase_price: pPrice,
        selling_price: sPrice,
        margin_per_unit: marginUnit,
        closing_stock: closingStock,
        damaged_qty: damagedQty,
        missing_qty: missingQty,
        sold_qty: soldQty,
        sales_revenue: salesRevenue,
        cost_of_goods_sold: cogs,
        profit_earned: profitEarned,
        notes: (it.notes || '').trim()
      };
    });

    const netDailyProfit = Number((totalMarginProfit - totalDamageLoss - totalMissingLoss - otherAmt).toFixed(2));

    // Check if indent exists for this (agent_id, indent_date, route_id, shift)
    const existing = await db.prepare(
      'SELECT id FROM daily_indents WHERE agent_id = ? AND indent_date = ? AND route_id = ? AND shift = ?'
    ).get(agentId, indent_date, finalRouteId, finalShift);

    let indentId;
    const nowStr = new Date().toISOString();

    if (existing) {
      indentId = existing.id;
      await db.prepare(`
        UPDATE daily_indents SET
          route_id = ?,
          route_name = ?,
          shift = ?,
          invoice_no = ?,
          supplier_name = ?,
          crate_deposit_amount = ?,
          other_charges = ?,
          total_inward_amount = ?,
          total_sales_amount = ?,
          total_procurement_cost = ?,
          total_margin_profit = ?,
          total_damage_loss = ?,
          total_missing_loss = ?,
          net_daily_profit = ?,
          status = ?,
          notes = ?,
          updated_at = ?
        WHERE id = ?
      `).run(
        finalRouteId,
        finalRouteName,
        finalShift,
        invoice_no.trim(),
        supplier_name.trim(),
        depositAmt,
        otherAmt,
        totalInwardAmount,
        totalSalesAmount,
        totalProcurementCost,
        totalMarginProfit,
        totalDamageLoss,
        totalMissingLoss,
        netDailyProfit,
        status,
        notes.trim(),
        nowStr,
        indentId
      );

      // Clean old line items before inserting fresh ones
      await db.prepare('DELETE FROM daily_indent_items WHERE indent_id = ?').run(indentId);
    } else {
      const insertResult = await db.prepare(`
        INSERT INTO daily_indents (
          agent_id, indent_date, route_id, route_name, shift, invoice_no, supplier_name,
          crate_deposit_amount, other_charges,
          total_inward_amount, total_sales_amount, total_procurement_cost,
          total_margin_profit, total_damage_loss, total_missing_loss,
          net_daily_profit, status, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        agentId,
        indent_date,
        finalRouteId,
        finalRouteName,
        finalShift,
        invoice_no.trim(),
        supplier_name.trim(),
        depositAmt,
        otherAmt,
        totalInwardAmount,
        totalSalesAmount,
        totalProcurementCost,
        totalMarginProfit,
        totalDamageLoss,
        totalMissingLoss,
        netDailyProfit,
        status,
        notes.trim(),
        nowStr,
        nowStr
      );
      indentId = insertResult.lastInsertRowid;
    }

    // Insert line items
    const insertItemStmt = db.prepare(`
      INSERT INTO daily_indent_items (
        indent_id, product_id, product_name, item_code, category, unit_label,
        opening_stock, inward_qty, total_available, purchase_price, selling_price,
        margin_per_unit, closing_stock, damaged_qty, missing_qty, sold_qty,
        sales_revenue, cost_of_goods_sold, profit_earned, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of computedItems) {
      await insertItemStmt.run(
        indentId,
        item.product_id,
        item.product_name,
        item.item_code,
        item.category,
        item.unit_label,
        item.opening_stock,
        item.inward_qty,
        item.total_available,
        item.purchase_price,
        item.selling_price,
        item.margin_per_unit,
        item.closing_stock,
        item.damaged_qty,
        item.missing_qty,
        item.sold_qty,
        item.sales_revenue,
        item.cost_of_goods_sold,
        item.profit_earned,
        item.notes,
        nowStr,
        nowStr
      );
    }

    return this.getIndentByDate(indent_date, agentId, finalRouteId, finalShift);
  }

  /**
   * Calendar Monthly Overview: All dates for given month with route-wise AM/PM summary
   */
  async getMonthlyCalendar(monthStr = null, agentId = 1) {
    const today = getLocalDateString();
    const activeMonth = monthStr || today.substring(0, 7); // 'YYYY-MM'
    const [yearNum, monthNum] = activeMonth.split('-').map(Number);

    const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
    const activeRoutes = await this.getActiveRoutes(agentId);

    // Fetch all indents for the month
    const indentsInMonth = await db.prepare(`
      SELECT di.*,
             COALESCE(SUM(dii.inward_qty), 0) as total_packets,
             COALESCE(SUM(dii.inward_qty * dii.purchase_price), 0) as calc_procurement_cost,
             COALESCE(SUM(dii.inward_qty * dii.selling_price), 0) as calc_selling_value,
             COALESCE(SUM(dii.inward_qty * (dii.selling_price - dii.purchase_price)), 0) as calc_margin_profit
      FROM daily_indents di
      LEFT JOIN daily_indent_items dii ON di.id = dii.indent_id
      WHERE di.agent_id = ? AND di.indent_date LIKE ?
      GROUP BY di.id
      ORDER BY di.indent_date ASC, di.route_id ASC, di.shift ASC
    `).all(agentId, `${activeMonth}%`);

    // Index indents by key: `${indent_date}_${route_id}_${shift}`
    const indentsMap = new Map();
    for (const ind of indentsInMonth) {
      const rId = ind.route_id || (activeRoutes[0] ? activeRoutes[0].id : 1);
      const sh = (ind.shift || 'AM').toUpperCase();
      const key = `${ind.indent_date}_${rId}_${sh}`;
      indentsMap.set(key, ind);
    }

    const days = [];
    let monthTotalPackets = 0;
    let monthTotalCost = 0;
    let monthTotalSelling = 0;
    let monthTotalProfit = 0;

    for (let day = 1; day <= daysInMonth; day++) {
      const dayStr = String(day).padStart(2, '0');
      const dateStr = `${activeMonth}-${dayStr}`;
      const dObj = new Date(dateStr + 'T12:00:00Z');
      const dayOfWeek = dObj.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });

      let dayPackets = 0;
      let dayCost = 0;
      let daySelling = 0;
      let dayProfit = 0;

      let totalSlots = 0;
      let filledSlots = 0;

      const routeSummaries = activeRoutes.map(r => {
        const routeShift = (r.shift || '').toUpperCase();
        const expectsAm = !routeShift || routeShift === 'AM';
        const expectsPm = !routeShift || routeShift === 'PM';
        if (expectsAm) totalSlots++;
        if (expectsPm) totalSlots++;

        const amIndent = expectsAm ? indentsMap.get(`${dateStr}_${r.id}_AM`) : null;
        const pmIndent = expectsPm ? indentsMap.get(`${dateStr}_${r.id}_PM`) : null;

        if (amIndent) {
          filledSlots++;
          const cost = Number(amIndent.calc_procurement_cost || amIndent.total_procurement_cost || 0);
          const pkts = Number(amIndent.total_packets || 0);
          const profit = Number(amIndent.calc_margin_profit || amIndent.total_margin_profit || 0);
          const selling = Number(amIndent.calc_selling_value || amIndent.total_sales_amount || 0);
          dayPackets += pkts;
          dayCost += cost;
          daySelling += selling;
          dayProfit += profit;
        }

        if (pmIndent) {
          filledSlots++;
          const cost = Number(pmIndent.calc_procurement_cost || pmIndent.total_procurement_cost || 0);
          const pkts = Number(pmIndent.total_packets || 0);
          const profit = Number(pmIndent.calc_margin_profit || pmIndent.total_margin_profit || 0);
          const selling = Number(pmIndent.calc_selling_value || pmIndent.total_sales_amount || 0);
          dayPackets += pkts;
          dayCost += cost;
          daySelling += selling;
          dayProfit += profit;
        }

        return {
          route_id: r.id,
          route_name: r.name,
          am: amIndent ? {
            exists: true,
            id: amIndent.id,
            status: amIndent.status,
            packets: Number(amIndent.total_packets || 0),
            cost: Number((amIndent.calc_procurement_cost || amIndent.total_procurement_cost || 0).toFixed(2)),
            profit: Number((amIndent.calc_margin_profit || amIndent.total_margin_profit || 0).toFixed(2))
          } : {
            exists: false,
            packets: 0,
            cost: 0,
            profit: 0
          },
          pm: pmIndent ? {
            exists: true,
            id: pmIndent.id,
            status: pmIndent.status,
            packets: Number(pmIndent.total_packets || 0),
            cost: Number((pmIndent.calc_procurement_cost || pmIndent.total_procurement_cost || 0).toFixed(2)),
            profit: Number((pmIndent.calc_margin_profit || pmIndent.total_margin_profit || 0).toFixed(2))
          } : {
            exists: false,
            packets: 0,
            cost: 0,
            profit: 0
          }
        };
      });

      let status = 'NONE';
      if (filledSlots === totalSlots && totalSlots > 0) {
        status = 'SAVED'; // Complete
      } else if (filledSlots > 0) {
        status = 'PARTIAL'; // Incomplete
      }

      monthTotalPackets += dayPackets;
      monthTotalCost += dayCost;
      monthTotalSelling += daySelling;
      monthTotalProfit += dayProfit;

      days.push({
        date: dateStr,
        dayNumber: day,
        dayOfWeek,
        isToday: dateStr === today,
        status, // 'SAVED' (complete), 'PARTIAL' (incomplete), 'NONE' (not entered)
        filledSlots,
        totalSlots,
        totalPackets: dayPackets,
        totalCost: Number(dayCost.toFixed(2)),
        sellingValue: Number(daySelling.toFixed(2)),
        expectedProfit: Number(dayProfit.toFixed(2)),
        routes: routeSummaries
      });
    }

    return {
      month: activeMonth,
      year: yearNum,
      monthNumber: monthNum,
      daysInMonth,
      activeRoutes,
      days,
      summary: {
        totalPackets: monthTotalPackets,
        totalCost: Number(monthTotalCost.toFixed(2)),
        sellingValue: Number(monthTotalSelling.toFixed(2)),
        expectedProfit: Number(monthTotalProfit.toFixed(2))
      }
    };
  }

  /**
   * Daily Shop Profit Summary for a selected date
   */
  async getDailySummary(dateStr = null, agentId = 1) {
    const today = dateStr || getLocalDateString();
    const activeRoutes = await this.getActiveRoutes(agentId);

    // Fetch all indents with their line items for this date
    const indents = await db.prepare(`
      SELECT di.*,
             COALESCE(SUM(dii.inward_qty), 0) as total_packets,
             COALESCE(SUM(dii.inward_qty * dii.purchase_price), 0) as calc_procurement_cost,
             COALESCE(SUM(dii.inward_qty * dii.selling_price), 0) as calc_selling_value,
             COALESCE(SUM(dii.inward_qty * (dii.selling_price - dii.purchase_price)), 0) as calc_margin_profit
      FROM daily_indents di
      LEFT JOIN daily_indent_items dii ON di.id = dii.indent_id
      WHERE di.agent_id = ? AND di.indent_date = ?
      GROUP BY di.id
      ORDER BY di.route_id ASC, di.shift ASC
    `).all(agentId, today);

    let totalPackets = 0;
    let totalProcurementCost = 0;
    let expectedSellingValue = 0;
    let expectedGrossProfit = 0;
    let amExpectedProfit = 0;
    let pmExpectedProfit = 0;
    let amProcurementCost = 0;
    let pmProcurementCost = 0;

    const indentsMap = new Map();
    for (const ind of indents) {
      const rId = ind.route_id || (activeRoutes[0] ? activeRoutes[0].id : 1);
      const sh = (ind.shift || 'AM').toUpperCase();
      const key = `${rId}_${sh}`;
      indentsMap.set(key, ind);

      const pkts = Number(ind.total_packets || 0);
      const cost = Number(ind.calc_procurement_cost || ind.total_procurement_cost || 0);
      const selling = Number(ind.calc_selling_value || ind.total_sales_amount || 0);
      const profit = Number(ind.calc_margin_profit || ind.total_margin_profit || 0);

      totalPackets += pkts;
      totalProcurementCost += cost;
      expectedSellingValue += selling;
      expectedGrossProfit += profit;

      if (sh === 'AM') {
        amExpectedProfit += profit;
        amProcurementCost += cost;
      } else {
        pmExpectedProfit += profit;
        pmProcurementCost += cost;
      }
    }

    const routeSummaries = activeRoutes.map(r => {
      const am = indentsMap.get(`${r.id}_AM`) || (r.shift === 'AM' ? indents.find(i => (String(i.route_id) === String(r.id) || String(i.route_name) === String(r.name)) && i.shift === 'AM') : null);
      const pm = indentsMap.get(`${r.id}_PM`) || (r.shift === 'PM' ? indents.find(i => (String(i.route_id) === String(r.id) || String(i.route_name) === String(r.name)) && i.shift === 'PM') : null);

      const amPkts = am ? Number(am.total_packets || 0) : 0;
      const amCost = am ? Number((am.calc_procurement_cost || am.total_procurement_cost || 0).toFixed(2)) : 0;
      const amSelling = am ? Number((am.calc_selling_value || am.total_sales_amount || 0).toFixed(2)) : 0;
      const amProfit = am ? Number((am.calc_margin_profit || am.total_margin_profit || 0).toFixed(2)) : 0;

      const pmPkts = pm ? Number(pm.total_packets || 0) : 0;
      const pmCost = pm ? Number((pm.calc_procurement_cost || pm.total_procurement_cost || 0).toFixed(2)) : 0;
      const pmSelling = pm ? Number((pm.calc_selling_value || pm.total_sales_amount || 0).toFixed(2)) : 0;
      const pmProfit = pm ? Number((pm.calc_margin_profit || pm.total_margin_profit || 0).toFixed(2)) : 0;

      return {
        route_id: r.id,
        route_name: r.name,
        shift: r.shift,
        incharge_name: r.incharge_name || 'SUBRAMANI',
        total_packets: amPkts + pmPkts,
        total_cost: Number((amCost + pmCost).toFixed(2)),
        expected_selling_value: Number((amSelling + pmSelling).toFixed(2)),
        expected_gross_profit: Number((amProfit + pmProfit).toFixed(2)),
        am: {
          exists: !!am,
          id: am ? am.id : null,
          packets: amPkts,
          cost: amCost,
          profit: amProfit,
          status: am ? am.status : 'NOT_ENTERED',
          type_label: 'AM(TRIP1_DEFAULT)'
        },
        pm: {
          exists: !!pm,
          id: pm ? pm.id : null,
          packets: pmPkts,
          cost: pmCost,
          profit: pmProfit,
          status: pm ? pm.status : 'NOT_ENTERED',
          type_label: 'PM(TRIP1_DEFAULT)'
        }
      };
    });

    return {
      selectedDate: today,
      totalPackets,
      totalProcurementCost: Number(totalProcurementCost.toFixed(2)),
      expectedSellingValue: Number(expectedSellingValue.toFixed(2)),
      expectedGrossProfit: Number(expectedGrossProfit.toFixed(2)),
      amExpectedProfit: Number(amExpectedProfit.toFixed(2)),
      pmExpectedProfit: Number(pmExpectedProfit.toFixed(2)),
      amProcurementCost: Number(amProcurementCost.toFixed(2)),
      pmProcurementCost: Number(pmProcurementCost.toFixed(2)),
      routes: routeSummaries
    };
  }

  /**
   * Summary metrics: Daily, Weekly, and Monthly Sales, Costs, and Net Profits
   */
  async getProfitSummary(targetDate = null, agentId = 1) {
    const today = targetDate || getLocalDateString();
    const currentMonth = today.substring(0, 7); // YYYY-MM
    const sevenDaysAgo = addDays(today, -6);

    // 1. Today's aggregated indents across routes/shifts
    const todayAgg = await db.prepare(`
      SELECT
        COUNT(id) as indents_count,
        COALESCE(SUM(total_inward_amount), 0) as total_inward_amount,
        COALESCE(SUM(total_sales_amount), 0) as total_sales_amount,
        COALESCE(SUM(total_procurement_cost), 0) as total_procurement_cost,
        COALESCE(SUM(total_margin_profit), 0) as total_margin_profit,
        COALESCE(SUM(total_damage_loss), 0) as total_damage_loss,
        COALESCE(SUM(total_missing_loss), 0) as total_missing_loss,
        COALESCE(SUM(net_daily_profit), 0) as net_daily_profit
      FROM daily_indents
      WHERE agent_id = ? AND indent_date = ?
    `).get(agentId, today);

    // 2. Weekly summary (Last 7 days ending on targetDate)
    const weeklyData = await db.prepare(`
      SELECT
        COUNT(DISTINCT indent_date) as total_days_recorded,
        COALESCE(SUM(total_inward_amount), 0) as total_inward_amount,
        COALESCE(SUM(total_sales_amount), 0) as total_sales_amount,
        COALESCE(SUM(total_procurement_cost), 0) as total_procurement_cost,
        COALESCE(SUM(total_margin_profit), 0) as total_margin_profit,
        COALESCE(SUM(total_damage_loss), 0) as total_damage_loss,
        COALESCE(SUM(total_missing_loss), 0) as total_missing_loss,
        COALESCE(SUM(net_daily_profit), 0) as net_weekly_profit
      FROM daily_indents
      WHERE agent_id = ? AND indent_date >= ? AND indent_date <= ?
    `).get(agentId, sevenDaysAgo, today);

    // 3. Monthly summary (Current calendar month)
    const monthlyData = await db.prepare(`
      SELECT
        COUNT(DISTINCT indent_date) as total_days_recorded,
        COALESCE(SUM(total_inward_amount), 0) as total_inward_amount,
        COALESCE(SUM(total_sales_amount), 0) as total_sales_amount,
        COALESCE(SUM(total_procurement_cost), 0) as total_procurement_cost,
        COALESCE(SUM(total_margin_profit), 0) as total_margin_profit,
        COALESCE(SUM(total_damage_loss), 0) as total_damage_loss,
        COALESCE(SUM(total_missing_loss), 0) as total_missing_loss,
        COALESCE(SUM(net_daily_profit), 0) as net_monthly_profit
      FROM daily_indents
      WHERE agent_id = ? AND indent_date LIKE ?
    `).get(agentId, `${currentMonth}%`);

    // 4. Past 30 Days Trend list
    const past30DaysAgo = addDays(today, -29);
    const trendList = await db.prepare(`
      SELECT
        id, indent_date, route_name, shift, invoice_no, status,
        total_inward_amount, total_sales_amount,
        total_margin_profit, total_damage_loss, total_missing_loss,
        net_daily_profit
      FROM daily_indents
      WHERE agent_id = ? AND indent_date >= ? AND indent_date <= ?
      ORDER BY indent_date DESC, route_id ASC, shift ASC
    `).all(agentId, past30DaysAgo, today);

    // Delivery comparison for today
    const delivSummary = await db.prepare(`
      SELECT
        COUNT(id) as total_deliveries,
        COALESCE(SUM(quantity), 0) as delivered_packets,
        COALESCE(SUM(total_amount), 0) as delivered_revenue
      FROM deliveries
      WHERE agent_id = ? AND delivery_date = ? AND status = 'DELIVERED'
    `).get(agentId, today);

    return {
      selectedDate: today,
      month: currentMonth,
      today: todayAgg && todayAgg.indents_count > 0 ? {
        indent_date: today,
        total_inward_amount: Number(todayAgg.total_inward_amount.toFixed(2)),
        total_sales_amount: Number(todayAgg.total_sales_amount.toFixed(2)),
        total_margin_profit: Number(todayAgg.total_margin_profit.toFixed(2)),
        total_damage_loss: Number(todayAgg.total_damage_loss.toFixed(2)),
        total_missing_loss: Number(todayAgg.total_missing_loss.toFixed(2)),
        net_daily_profit: Number(todayAgg.net_daily_profit.toFixed(2)),
        status: 'RECORDED'
      } : {
        indent_date: today,
        total_inward_amount: 0,
        total_sales_amount: 0,
        total_margin_profit: 0,
        total_damage_loss: 0,
        total_missing_loss: 0,
        net_daily_profit: 0,
        status: 'NOT_RECORDED'
      },
      weekly: {
        startDate: sevenDaysAgo,
        endDate: today,
        daysCount: weeklyData.total_days_recorded,
        sales: Number(weeklyData.total_sales_amount.toFixed(2)),
        inwardCost: Number(weeklyData.total_inward_amount.toFixed(2)),
        cogs: Number(weeklyData.total_procurement_cost.toFixed(2)),
        grossMargin: Number(weeklyData.total_margin_profit.toFixed(2)),
        damageLoss: Number(weeklyData.total_damage_loss.toFixed(2)),
        missingLoss: Number(weeklyData.total_missing_loss.toFixed(2)),
        netProfit: Number(weeklyData.net_weekly_profit.toFixed(2)),
        marginPercent: weeklyData.total_sales_amount > 0
          ? Number(((weeklyData.net_weekly_profit / weeklyData.total_sales_amount) * 100).toFixed(1))
          : 0
      },
      monthly: {
        month: currentMonth,
        daysCount: monthlyData.total_days_recorded,
        sales: Number(monthlyData.total_sales_amount.toFixed(2)),
        inwardCost: Number(monthlyData.total_inward_amount.toFixed(2)),
        cogs: Number(monthlyData.total_procurement_cost.toFixed(2)),
        grossMargin: Number(monthlyData.total_margin_profit.toFixed(2)),
        damageLoss: Number(monthlyData.total_damage_loss.toFixed(2)),
        missingLoss: Number(monthlyData.total_missing_loss.toFixed(2)),
        netProfit: Number(monthlyData.net_monthly_profit.toFixed(2)),
        marginPercent: monthlyData.total_sales_amount > 0
          ? Number(((monthlyData.net_monthly_profit / monthlyData.total_sales_amount) * 100).toFixed(1))
          : 0
      },
      appDeliveriesToday: {
        packets: delivSummary?.delivered_packets || 0,
        revenue: Number((delivSummary?.delivered_revenue || 0).toFixed(2))
      },
      trend: trendList
    };
  }

  /**
   * Push unsold leftovers (closing stock) to next day's opening stock
   */
  async pushLeftoversToNextDay(date, agentId = 1, routeId = null, shift = 'AM') {
    const current = await this.getIndentByDate(date, agentId, routeId, shift);
    if (!current.exists) {
      throw new Error(`No indent found for date ${date} to push leftovers from.`);
    }

    const nextDate = addDays(date, 1);
    const targetRouteId = current.indent.route_id || (routeId || 1);
    const targetShift = current.indent.shift || (shift || 'AM');
    const nextIndent = await this.getIndentByDate(nextDate, agentId, targetRouteId, targetShift);

    // Build map of current items with closing_stock > 0
    const closingMap = {};
    for (const it of current.items) {
      if (it.closing_stock > 0) {
        closingMap[it.product_name] = it;
      }
    }

    let updatedNextItems = [];

    if (nextIndent.exists && nextIndent.items && nextIndent.items.length > 0) {
      updatedNextItems = nextIndent.items.map(it => {
        const carry = closingMap[it.product_name];
        return {
          ...it,
          opening_stock: carry ? Number(carry.closing_stock) : Number(it.opening_stock || 0)
        };
      });

      for (const [prodName, carryItem] of Object.entries(closingMap)) {
        const alreadyExists = updatedNextItems.some(it => it.product_name === prodName);
        if (!alreadyExists) {
          updatedNextItems.push({
            product_id: carryItem.product_id,
            product_name: carryItem.product_name,
            item_code: carryItem.item_code,
            category: carryItem.category,
            unit_label: carryItem.unit_label,
            opening_stock: Number(carryItem.closing_stock),
            inward_qty: 0,
            purchase_price: carryItem.purchase_price,
            selling_price: carryItem.selling_price,
            closing_stock: 0,
            damaged_qty: 0,
            missing_qty: 0
          });
        }
      }

      await this.saveOrUpdateIndent({
        ...nextIndent.indent,
        indent_date: nextDate,
        route_id: targetRouteId,
        route_name: current.indent.route_name,
        shift: targetShift,
        items: updatedNextItems
      }, agentId);
    } else {
      updatedNextItems = current.items.map(it => ({
        product_id: it.product_id,
        product_name: it.product_name,
        item_code: it.item_code,
        category: it.category,
        unit_label: it.unit_label,
        opening_stock: Number(it.closing_stock || 0),
        inward_qty: 0,
        purchase_price: it.purchase_price,
        selling_price: it.selling_price,
        closing_stock: 0,
        damaged_qty: 0,
        missing_qty: 0
      }));

      await this.saveOrUpdateIndent({
        indent_date: nextDate,
        route_id: targetRouteId,
        route_name: current.indent.route_name,
        shift: targetShift,
        supplier_name: current.indent.supplier_name || 'KMF / Nandini Mother Dairy',
        invoice_no: '',
        crate_deposit_amount: 0,
        other_charges: 0,
        status: 'OPEN',
        notes: `Carried forward opening stock from ${date}`,
        items: updatedNextItems
      }, agentId);
    }

    return this.getIndentByDate(nextDate, agentId, targetRouteId, targetShift);
  }

  /**
   * Delete an indent (Admin only)
   */
  async deleteIndent(id, agentId = 1) {
    await db.prepare('DELETE FROM daily_indents WHERE id = ? AND agent_id = ?').run(id, agentId);
    return { success: true };
  }
}

module.exports = new IndentService();

