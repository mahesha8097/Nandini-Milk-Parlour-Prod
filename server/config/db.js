const path = require('path');
const fs = require('fs');
const { AsyncLocalStorage } = require('async_hooks');
require('dotenv').config();

const isProduction = process.env.USE_LOCAL_SQLITE === 'true'
  ? false
  : (process.env.NODE_ENV === 'production' || !!process.env.DATABASE_URL);

let db;

if (isProduction && process.env.DATABASE_URL) {
  // ====================================================================
  // SUPABASE POSTGRESQL (PRODUCTION SERVERLESS MODE)
  // ====================================================================
  const { Pool, types } = require('pg');
  // Auto-parse PostgreSQL NUMERIC/DECIMAL (OID 1700) and BIGINT (OID 20) as numbers to prevent string precision mismatches
  types.setTypeParser(1700, val => (val === null ? null : parseFloat(val)));
  types.setTypeParser(20, val => (val === null ? null : parseInt(val, 10)));

  // Supabase connection pooling (Supports Transaction Pooler on port 6543 or direct 5432)
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: parseInt(process.env.DB_POOL_MAX || '20', 10),
    idleTimeoutMillis: 60000,
    connectionTimeoutMillis: 5000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    statement_timeout: 15000,
  });

  pool.on('error', (err) => {
    console.error('Unexpected error on idle PostgreSQL client:', err);
  });

  let pgInitPromise = null;
  function ensurePgInit() {
    if (!pgInitPromise) {
      pgInitPromise = (async () => {
        // Fast-path: on warm/already-initialized databases, skip 40+ DDL/UPDATE statements on cold start
        try {
          if (process.env.FORCE_SCHEMA_INIT !== 'true') {
            const schemaCheck = await pool.query(`
              SELECT (
                to_regclass('public.daily_indents') IS NOT NULL
                AND to_regclass('public.customer_portal_tokens') IS NOT NULL
                AND to_regclass('public.customer_portal_requests') IS NOT NULL
                AND to_regclass('public.idx_deliveries_date_status') IS NOT NULL
                AND to_regclass('public.idx_bills_cust_month') IS NOT NULL
                AND to_regclass('public.idx_bills_primary_unique') IS NOT NULL
                AND to_regclass('public.idx_subscriptions_active_cust') IS NOT NULL
                AND to_regclass('public.idx_payments_idempotency_unique') IS NOT NULL
              ) AS ready
            `);
            if (schemaCheck.rows?.[0]?.ready) {
              return;
            }
          }
        } catch (checkErr) {
          // Proceed to full schema check if probe fails
        }

        try {
          await pool.query(`
            CREATE OR REPLACE FUNCTION datetime(format_type text DEFAULT 'now', tz_offset text DEFAULT 'localtime')
            RETURNS text AS $$
            BEGIN
              RETURN TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS');
            END;
            $$ LANGUAGE plpgsql IMMUTABLE;

            CREATE OR REPLACE FUNCTION date(format_type text DEFAULT 'now', tz_offset text DEFAULT 'localtime')
            RETURNS text AS $$
            BEGIN
              RETURN TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD');
            END;
            $$ LANGUAGE plpgsql IMMUTABLE;

            CREATE OR REPLACE FUNCTION max(a double precision, b double precision)
            RETURNS double precision AS $$
            BEGIN
              RETURN GREATEST(a, b);
            END;
            $$ LANGUAGE plpgsql IMMUTABLE;

            CREATE OR REPLACE FUNCTION max(a numeric, b numeric)
            RETURNS numeric AS $$
            BEGIN
              RETURN GREATEST(a, b);
            END;
            $$ LANGUAGE plpgsql IMMUTABLE;

            CREATE OR REPLACE FUNCTION min(a double precision, b double precision)
            RETURNS double precision AS $$
            BEGIN
              RETURN LEAST(a, b);
            END;
            $$ LANGUAGE plpgsql IMMUTABLE;

            CREATE OR REPLACE FUNCTION min(a numeric, b numeric)
            RETURNS numeric AS $$
            BEGIN
              RETURN LEAST(a, b);
            END;
            $$ LANGUAGE plpgsql IMMUTABLE;
          `);
        } catch (e) {
          console.warn('Postgres functions init note:', e.message);
        }

        try {
          await pool.query(`
            CREATE TABLE IF NOT EXISTS routes (
              id SERIAL PRIMARY KEY,
              name TEXT NOT NULL,
              description TEXT,
              delivery_boy_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
              incharge_name TEXT,
              status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'INACTIVE')),
              agent_id INTEGER DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            ALTER TABLE routes ADD COLUMN IF NOT EXISTS incharge_name TEXT;
          `);
        } catch (e) {
          console.warn('Postgres routes init note:', e.message);
        }

        try {
          await pool.query(`
            CREATE TABLE IF NOT EXISTS zones (
              id SERIAL PRIMARY KEY,
              name TEXT NOT NULL,
              address TEXT,
              route_order INTEGER DEFAULT 0,
              route_id INTEGER REFERENCES routes(id) ON DELETE SET NULL,
              image_url TEXT,
              agent_id INTEGER DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS route_id INTEGER REFERENCES routes(id) ON DELETE SET NULL;
          `);
        } catch (e) {
          console.warn('Postgres zones init note:', e.message);
        }

        try {
          await pool.query(`
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS serial_no INTEGER DEFAULT 0;
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS flat_no TEXT;
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL;
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS coupon_balance INTEGER DEFAULT 0;
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS delivery_charge_type TEXT DEFAULT 'STANDARD';
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS custom_delivery_charges TEXT;
            ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_billing_type_check;
            ALTER TABLE customers ADD CONSTRAINT customers_billing_type_check CHECK(billing_type IN ('PREPAID', 'POSTPAID', 'WEEKLY', 'COUPON', 'DAILY'));
          `);
        } catch (e) {
          console.warn('Postgres customers columns init note:', e.message);
        }

        try {
          await pool.query(`
            ALTER TABLE bills ADD COLUMN IF NOT EXISTS start_date TEXT;
            ALTER TABLE bills ADD COLUMN IF NOT EXISTS end_date TEXT;
            ALTER TABLE bills DROP CONSTRAINT IF EXISTS bills_billing_type_check;
            ALTER TABLE bills ADD CONSTRAINT bills_billing_type_check CHECK(billing_type IN ('PREPAID', 'POSTPAID', 'WEEKLY', 'COUPON', 'DAILY', 'PREPAID_ADDON'));
            ALTER TABLE bills DROP CONSTRAINT IF EXISTS bills_customer_id_billing_month_billing_type_key;
            CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_primary_unique ON bills(customer_id, billing_month, billing_type) WHERE billing_type IN ('PREPAID', 'POSTPAID', 'COUPON', 'DAILY');
          `);
        } catch (e) {
          console.warn('Postgres bills columns init note:', e.message);
        }

        try {
          await pool.query(`
            ALTER TABLE products ADD COLUMN IF NOT EXISTS is_coupon_eligible INTEGER DEFAULT 0;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS is_delivery_available INTEGER DEFAULT 1;
            ALTER TABLE products ADD COLUMN IF NOT EXISTS purchase_price DOUBLE PRECISION DEFAULT 0;
            UPDATE products SET is_coupon_eligible = 1 WHERE is_coupon_eligible = 0 AND (category = 'Milk' OR category = 'MILK' OR LOWER(name) LIKE '%milk%');
          `);
        } catch (e) {
          console.warn('Postgres products is_coupon_eligible / is_delivery_available init note:', e.message);
        }

        try {
          await pool.query(`
            CREATE TABLE IF NOT EXISTS coupon_books (
              id SERIAL PRIMARY KEY,
              customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
              book_number TEXT NOT NULL,
              total_coupons INTEGER NOT NULL,
              used_coupons INTEGER NOT NULL DEFAULT 0,
              remaining_coupons INTEGER NOT NULL,
              price_paid DOUBLE PRECISION DEFAULT 0.0,
              payment_method TEXT DEFAULT 'CASH',
              issue_date TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'EXHAUSTED', 'CANCELLED')),
              notes TEXT,
              agent_id INTEGER DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            ALTER TABLE coupon_books ADD COLUMN IF NOT EXISTS product_id INTEGER REFERENCES products(id) ON DELETE SET NULL;

            CREATE TABLE IF NOT EXISTS coupon_transactions (
              id SERIAL PRIMARY KEY,
              customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              coupon_book_id INTEGER REFERENCES coupon_books(id) ON DELETE SET NULL,
              delivery_id INTEGER REFERENCES deliveries(id) ON DELETE SET NULL,
              change_amount INTEGER NOT NULL,
              balance_after INTEGER NOT NULL,
              transaction_type TEXT NOT NULL CHECK(transaction_type IN ('BOOK_PURCHASE', 'DELIVERY_USAGE', 'MANUAL_ADJUSTMENT', 'DELIVERY_REVERTED')),
              transaction_date TEXT NOT NULL,
              notes TEXT,
              agent_id INTEGER DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );

            CREATE INDEX IF NOT EXISTS idx_coupon_books_cust ON coupon_books(customer_id);
            CREATE INDEX IF NOT EXISTS idx_coupon_tx_cust ON coupon_transactions(customer_id);
            CREATE INDEX IF NOT EXISTS idx_coupon_tx_date ON coupon_transactions(transaction_date);
          `);
        } catch (e) {
          console.warn('Postgres coupon tables init note:', e.message);
        }

        try {
          await pool.query(`
            ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TEXT;
            ALTER TABLE payments ADD COLUMN IF NOT EXISTS is_deleted INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE payments ADD COLUMN IF NOT EXISTS deleted_at TEXT;
            ALTER TABLE payments ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
          `);
        } catch (e) {
          console.warn('Postgres payments columns init note:', e.message);
        }

        try {
          await pool.query(`
            CREATE TABLE IF NOT EXISTS delivery_corrections (
              id SERIAL PRIMARY KEY,
              delivery_id INTEGER,
              customer_id INTEGER,
              product_id INTEGER,
              delivery_date TEXT NOT NULL,
              previous_status TEXT NOT NULL,
              new_status TEXT NOT NULL,
              previous_quantity INTEGER NOT NULL,
              corrected_quantity INTEGER NOT NULL,
              previous_amount REAL NOT NULL DEFAULT 0,
              corrected_amount REAL NOT NULL DEFAULT 0,
              reason TEXT,
              corrected_by_user_id INTEGER,
              corrected_by_role TEXT,
              agent_id INTEGER DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );

            CREATE TABLE IF NOT EXISTS customer_vacations (
              id SERIAL PRIMARY KEY,
              customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              start_date TEXT NOT NULL,
              end_date TEXT NOT NULL,
              resume_date TEXT NOT NULL,
              reason TEXT,
              status TEXT DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
              notify_agent_date TEXT,
              agent_id INTEGER DEFAULT 1,
              created_by INTEGER REFERENCES users(id),
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );

            CREATE INDEX IF NOT EXISTS idx_cust_vacations_dates ON customer_vacations(start_date, end_date);
            CREATE INDEX IF NOT EXISTS idx_cust_vacations_notify ON customer_vacations(notify_agent_date);

            CREATE TABLE IF NOT EXISTS email_report_logs (
              id SERIAL PRIMARY KEY,
              report_date TEXT NOT NULL,
              report_type TEXT NOT NULL DEFAULT 'DAILY_DELIVERY',
              recipient_email TEXT NOT NULL,
              sender_email TEXT NOT NULL,
              resend_id TEXT,
              status TEXT NOT NULL CHECK(status IN ('SENT', 'FAILED', 'SKIPPED_DUPLICATE', 'TEST_MODE')),
              error_message TEXT,
              report_summary_json TEXT,
              trigger_type TEXT NOT NULL CHECK(trigger_type IN ('CRON', 'ADMIN_TEST', 'MANUAL')),
              agent_id INTEGER DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            CREATE INDEX IF NOT EXISTS idx_email_logs_date ON email_report_logs(report_date, report_type);

            CREATE TABLE IF NOT EXISTS excel_reports (
              id SERIAL PRIMARY KEY,
              billing_month TEXT NOT NULL,
              file_name TEXT NOT NULL,
              file_url TEXT NOT NULL,
              file_path TEXT,
              file_size INTEGER DEFAULT 0,
              status TEXT NOT NULL DEFAULT 'COMPLETED',
              trigger_type TEXT NOT NULL DEFAULT 'MANUAL',
              summary_json TEXT,
              agent_id INTEGER DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            CREATE INDEX IF NOT EXISTS idx_excel_reports_month ON excel_reports(billing_month);

            CREATE TABLE IF NOT EXISTS audit_logs (
              id SERIAL PRIMARY KEY,
              user_id INTEGER REFERENCES users(id),
              action TEXT NOT NULL,
              entity TEXT NOT NULL,
              entity_id INTEGER,
              details TEXT,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id);
            CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);

            CREATE TABLE IF NOT EXISTS daily_indents (
              id SERIAL PRIMARY KEY,
              agent_id INTEGER DEFAULT 1,
              indent_date TEXT NOT NULL,
              route_id INTEGER,
              route_name TEXT,
              shift TEXT NOT NULL DEFAULT 'AM' CHECK(shift IN ('AM', 'PM')),
              invoice_no TEXT,
              supplier_name TEXT DEFAULT 'KMF / Nandini Mother Dairy',
              crate_deposit_amount NUMERIC(10,2) DEFAULT 0,
              other_charges NUMERIC(10,2) DEFAULT 0,
              total_inward_amount NUMERIC(10,2) DEFAULT 0,
              total_sales_amount NUMERIC(10,2) DEFAULT 0,
              total_procurement_cost NUMERIC(10,2) DEFAULT 0,
              total_margin_profit NUMERIC(10,2) DEFAULT 0,
              total_damage_loss NUMERIC(10,2) DEFAULT 0,
              total_missing_loss NUMERIC(10,2) DEFAULT 0,
              net_daily_profit NUMERIC(10,2) DEFAULT 0,
              status TEXT DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'CLOSED')),
              notes TEXT,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              UNIQUE(agent_id, indent_date, route_id, shift)
            );
            ALTER TABLE daily_indents ADD COLUMN IF NOT EXISTS route_id INTEGER;
            ALTER TABLE daily_indents ADD COLUMN IF NOT EXISTS route_name TEXT;
            ALTER TABLE daily_indents ADD COLUMN IF NOT EXISTS shift TEXT NOT NULL DEFAULT 'AM';
            DO $$
            BEGIN
              IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_indents_route_id_fkey') THEN
                ALTER TABLE daily_indents DROP CONSTRAINT daily_indents_route_id_fkey;
              END IF;
              IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_indents_agent_id_indent_date_key') THEN
                ALTER TABLE daily_indents DROP CONSTRAINT daily_indents_agent_id_indent_date_key;
              END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_indents_agent_date_route_shift_key') THEN
                ALTER TABLE daily_indents ADD CONSTRAINT daily_indents_agent_date_route_shift_key UNIQUE(agent_id, indent_date, route_id, shift);
              END IF;
            END $$;
            CREATE INDEX IF NOT EXISTS idx_pg_daily_indents_date ON daily_indents(agent_id, indent_date);
            CREATE INDEX IF NOT EXISTS idx_pg_daily_indents_route_shift ON daily_indents(agent_id, indent_date, route_id, shift);

            CREATE TABLE IF NOT EXISTS daily_indent_items (
              id SERIAL PRIMARY KEY,
              indent_id INTEGER NOT NULL REFERENCES daily_indents(id) ON DELETE CASCADE,
              product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
              product_name TEXT NOT NULL,
              item_code TEXT,
              category TEXT DEFAULT 'Milk',
              unit_label TEXT DEFAULT '500 ml',
              opening_stock NUMERIC(10,2) DEFAULT 0,
              inward_qty NUMERIC(10,2) NOT NULL DEFAULT 0,
              total_available NUMERIC(10,2) DEFAULT 0,
              purchase_price NUMERIC(10,2) NOT NULL DEFAULT 0,
              selling_price NUMERIC(10,2) NOT NULL DEFAULT 0,
              margin_per_unit NUMERIC(10,2) DEFAULT 0,
              closing_stock NUMERIC(10,2) DEFAULT 0,
              damaged_qty NUMERIC(10,2) DEFAULT 0,
              missing_qty NUMERIC(10,2) DEFAULT 0,
              sold_qty NUMERIC(10,2) DEFAULT 0,
              sales_revenue NUMERIC(10,2) DEFAULT 0,
              cost_of_goods_sold NUMERIC(10,2) DEFAULT 0,
              profit_earned NUMERIC(10,2) DEFAULT 0,
              notes TEXT,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            CREATE INDEX IF NOT EXISTS idx_pg_daily_indent_items_indent ON daily_indent_items(indent_id);

            CREATE TABLE IF NOT EXISTS customer_portal_tokens (
              id SERIAL PRIMARY KEY,
              customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              token_hash TEXT UNIQUE NOT NULL,
              token_ciphertext TEXT NOT NULL,
              label TEXT DEFAULT 'Invoice Portal Link',
              is_revoked INTEGER NOT NULL DEFAULT 0,
              revoked_at TEXT,
              last_accessed_at TEXT,
              created_by INTEGER REFERENCES users(id),
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            CREATE INDEX IF NOT EXISTS idx_pg_portal_tokens_cust ON customer_portal_tokens(customer_id, is_revoked);

            CREATE TABLE IF NOT EXISTS customer_portal_requests (
              id SERIAL PRIMARY KEY,
              customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              request_type TEXT NOT NULL CHECK(request_type IN ('PAUSE', 'RESUME', 'CHANGE_QUANTITY', 'ADD_PRODUCT', 'REMOVE_PRODUCT')),
              status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPLIED', 'APPROVED', 'REJECTED', 'CANCELLED')),
              effective_date TEXT,
              end_date TEXT,
              payload_json TEXT,
              estimated_monthly_amount NUMERIC(10,2),
              customer_note TEXT,
              admin_note TEXT,
              reviewed_by INTEGER REFERENCES users(id),
              reviewed_at TEXT,
              created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
              updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
            );
            CREATE INDEX IF NOT EXISTS idx_pg_portal_req_cust ON customer_portal_requests(customer_id, status);
            CREATE INDEX IF NOT EXISTS idx_pg_portal_req_status ON customer_portal_requests(status, created_at);
          `);
        } catch (e) {
          console.warn('Postgres delivery_corrections / vacations / email_logs / audit_logs init note:', e.message);
        }

        // Seed initial routes if none exist for agent 1
        try {
          const rCheck = await pool.query('SELECT COUNT(*) as count FROM routes WHERE agent_id = 1');
          if (parseInt(rCheck.rows[0]?.count || '0', 10) === 0) {
            await pool.query(`
              INSERT INTO routes (name, description, status, agent_id)
              VALUES 
                ('Route 1', 'Main delivery route 1', 'ACTIVE', 1),
                ('Route 2', 'Main delivery route 2', 'ACTIVE', 1),
                ('Route 3', 'Main delivery route 3', 'ACTIVE', 1);
            `);
          }
        } catch (rSeedErr) {
          console.warn('Postgres routes seed note:', rSeedErr.message);
        }

        const pgTenantTables = [
          'users', 'routes', 'zones', 'customers', 'products', 'deliveries', 'bills',
          'payments', 'expenses', 'daily_delivery_requirements', 'delivery_corrections',
          'coupon_books', 'coupon_transactions', 'business_profile', 'email_report_logs'
        ];
        for (const tbl of pgTenantTables) {
          try {
            await pool.query(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS agent_id INTEGER DEFAULT 1;`);
            await pool.query(`UPDATE ${tbl} SET agent_id = 1 WHERE agent_id IS NULL;`);
          } catch (tblErr) {
            // Safe ignore if table doesn't exist yet
          }
        }

        try {
          await pool.query(`ALTER TABLE business_profile DROP CONSTRAINT IF EXISTS business_profile_id_check;`);
        } catch (e) {}

        try {
          await pool.query(`
            CREATE INDEX IF NOT EXISTS idx_deliveries_date ON deliveries(delivery_date);
            CREATE INDEX IF NOT EXISTS idx_deliveries_cust ON deliveries(customer_id);
            CREATE INDEX IF NOT EXISTS idx_deliveries_cust_date ON deliveries(customer_id, delivery_date);
            CREATE INDEX IF NOT EXISTS idx_deliveries_date_agent ON deliveries(delivery_date, agent_id);
            CREATE INDEX IF NOT EXISTS idx_deliveries_dboy ON deliveries(delivery_boy_id);
            CREATE INDEX IF NOT EXISTS idx_deliveries_status ON deliveries(status);
            CREATE INDEX IF NOT EXISTS idx_deliveries_date_status ON deliveries(delivery_date, status);
            CREATE INDEX IF NOT EXISTS idx_subscriptions_cust_active ON subscriptions(customer_id, is_active, start_date);
            CREATE INDEX IF NOT EXISTS idx_subscriptions_active_cust ON subscriptions(is_active, customer_id);
            CREATE INDEX IF NOT EXISTS idx_req_date_cust ON daily_delivery_requirements(delivery_date, customer_id);
            CREATE INDEX IF NOT EXISTS idx_req_date_status ON daily_delivery_requirements(delivery_date, status);
            CREATE INDEX IF NOT EXISTS idx_customers_zone ON customers(zone_id);
            CREATE INDEX IF NOT EXISTS idx_customers_agent ON customers(agent_id);
            CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status);
            CREATE INDEX IF NOT EXISTS idx_zones_route ON zones(route_id);
            CREATE INDEX IF NOT EXISTS idx_zones_agent ON zones(agent_id);
            CREATE INDEX IF NOT EXISTS idx_bills_month ON bills(billing_month);
            CREATE INDEX IF NOT EXISTS idx_bills_cust ON bills(customer_id);
            CREATE INDEX IF NOT EXISTS idx_bills_cust_month ON bills(customer_id, billing_month);
            CREATE INDEX IF NOT EXISTS idx_payments_cust ON payments(customer_id);
            CREATE INDEX IF NOT EXISTS idx_payments_bill_id ON payments(bill_id);
            CREATE INDEX IF NOT EXISTS idx_payments_date_agent ON payments(payment_date, agent_id);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_unique ON payments(agent_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND is_deleted = 0;
            CREATE INDEX IF NOT EXISTS idx_coupon_books_cust_status ON coupon_books(customer_id, status);
            CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
          `);
        } catch (idxErr) {
          console.warn('Postgres performance indexes init note:', idxErr.message);
        }
      })();
    }
    return pgInitPromise;
  }
  // Start in background on module load
  ensurePgInit();

  function translateSql(sql) {
    let paramIndex = 0;
    // Replace SQLite date/datetime function calls with PostgreSQL equivalents
    const translated = sql
      .replace(/datetime\s*\(\s*'now'\s*,\s*'localtime'\s*\)/gi, "TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')")
      .replace(/datetime\s*\(\s*'now'\s*\)/gi, "TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')")
      .replace(/date\s*\(\s*'now'\s*,\s*'localtime'\s*\)/gi, "TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')")
      .replace(/date\s*\(\s*'now'\s*\)/gi, "TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')");

    // Translate ? placeholders to $1, $2, etc.
    return translated.replace(/\?/g, () => `$${++paramIndex}`);
  }

  const txStorage = new AsyncLocalStorage();
  const getExecutor = () => txStorage.getStore() || pool;

  db = {
    isPostgres: true,
    pool,
    prepare(sql) {
      const translatedSql = translateSql(sql);
      const isInsert = /^\s*insert\s+into/i.test(sql);
      const hasReturning = /returning\s+/i.test(sql);
      const insertSql = (isInsert && !hasReturning) ? `${translatedSql} RETURNING id` : translatedSql;

      return {
        async get(...params) {
          await ensurePgInit();
          const flatParams = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
          const res = await getExecutor().query(translatedSql, flatParams);
          return res.rows[0] || null;
        },
        async all(...params) {
          await ensurePgInit();
          const flatParams = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
          const res = await getExecutor().query(translatedSql, flatParams);
          return res.rows || [];
        },
        async run(...params) {
          await ensurePgInit();
          const flatParams = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
          const res = await getExecutor().query(insertSql, flatParams);
          return {
            changes: res.rowCount,
            rowCount: res.rowCount,
            lastInsertRowid: res.rows?.[0]?.id || null
          };
        }
      };
    },
    async exec(sql) {
      await ensurePgInit();
      return await getExecutor().query(sql);
    },
    async query(sql, params = []) {
      await ensurePgInit();
      const translated = translateSql(sql);
      return await getExecutor().query(translated, params);
    },
    transaction(fn) {
      return async (...args) => {
        await ensurePgInit();
        const existingClient = txStorage.getStore();
        if (existingClient) {
          return await fn(...args);
        }
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await txStorage.run(client, () => fn(...args));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      };
    },
    async runInTransaction(fn) {
      const wrapped = db.transaction(fn);
      return await wrapped();
    },
    initPostgres: ensurePgInit
  };
} else {
  // ====================================================================
  // LOCAL SQLITE (DEVELOPMENT ENVIRONMENT)
  // ====================================================================
  const Database = require('better-sqlite3');
  const dataDir = path.join(__dirname, '..', 'data');
  if (!process.env.VERCEL && !fs.existsSync(dataDir)) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
    } catch (e) {
      console.warn('Local data directory note:', e.message);
    }
  }

  const dbPath = process.env.DATABASE_PATH || path.join(dataDir, 'nandini.db');
  db = new Database(dbPath, { verbose: null });

  // Enable Foreign Keys and Write-Ahead Logging for concurrency & integrity
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Initialize complete database schema for local development
  function initSchema() {
    db.exec(`
      -- Users table (Admins and Delivery Boys)
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('ADMIN', 'DELIVERY_BOY')),
        phone TEXT,
        email TEXT,
        is_active INTEGER DEFAULT 1,
        assigned_route TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Business & Invoicing Profile
      CREATE TABLE IF NOT EXISTS business_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        business_name TEXT DEFAULT 'Nandini Milk Parlour',
        business_logo TEXT,
        phone TEXT,
        email TEXT,
        address TEXT,
        state TEXT DEFAULT 'Karnataka',
        pincode TEXT,
        business_details TEXT,
        invoice_business_name TEXT DEFAULT 'Nandini Milk Parlour',
        invoice_logo TEXT,
        signature TEXT,
        upi_id TEXT,
        upi_qr TEXT,
        upi_phone TEXT DEFAULT '7022754524',
        invoice_footer TEXT DEFAULT 'Thank you for choosing Nandini Milk! Pure & Fresh.',
        updated_at TEXT NOT NULL
      );

      -- Products table (Supports flexible units, Milk rule or fixed rule)
      CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        variant_label TEXT NOT NULL,
        unit_volume_litres REAL DEFAULT 0,
        purchase_price REAL DEFAULT 0,
        selling_price REAL NOT NULL,
        delivery_charge_type TEXT DEFAULT 'MILK_RULE' CHECK(delivery_charge_type IN ('MILK_RULE', 'FIXED_PER_UNIT', 'NONE')),
        fixed_delivery_charge REAL DEFAULT 0,
        is_coupon_eligible INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        image_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Routes table (Route 1, Route 2, etc. with optional assigned delivery boy)
      CREATE TABLE IF NOT EXISTS routes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        delivery_boy_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        incharge_name TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'INACTIVE')),
        agent_id INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Zones table (Apartment, villa community, gated community, or delivery cluster)
      CREATE TABLE IF NOT EXISTS zones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        address TEXT,
        route_order INTEGER DEFAULT 0,
        route_id INTEGER REFERENCES routes(id) ON DELETE SET NULL,
        image_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Customers table
      CREATE TABLE IF NOT EXISTS customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        serial_no INTEGER DEFAULT 0,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        address TEXT NOT NULL,
        flat_no TEXT,
        zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
        customer_category TEXT NOT NULL CHECK(customer_category IN ('HOUSE', 'BULK_HOTEL')),
        billing_type TEXT NOT NULL CHECK(billing_type IN ('PREPAID', 'POSTPAID', 'WEEKLY', 'COUPON', 'DAILY')),
        delivery_boy_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        route TEXT,
        status TEXT DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'INACTIVE')),
        notes TEXT,
        advance_balance REAL DEFAULT 0.0,
        pending_balance REAL DEFAULT 0.0,
        coupon_balance INTEGER DEFAULT 0,
        delivery_charge_type TEXT DEFAULT 'STANDARD' CHECK(delivery_charge_type IN ('STANDARD', 'CUSTOM')),
        custom_delivery_charges TEXT,
        agent_id INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Subscriptions table (Recurring daily or scheduled delivery)
      CREATE TABLE IF NOT EXISTS subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        quantity INTEGER NOT NULL DEFAULT 1,
        frequency TEXT DEFAULT 'DAILY' CHECK(frequency IN ('DAILY', 'ALTERNATE_DAYS', 'CUSTOM')),
        custom_days TEXT,
        start_date TEXT NOT NULL,
        end_date TEXT,
        is_active INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Deliveries table (Historical records with complete price & rule snapshots)
      CREATE TABLE IF NOT EXISTS deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
        delivery_boy_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        delivery_date TEXT NOT NULL,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        product_name_snapshot TEXT NOT NULL,
        category_snapshot TEXT NOT NULL,
        variant_snapshot TEXT NOT NULL,
        unit_volume_litres_snapshot REAL DEFAULT 0,
        quantity INTEGER NOT NULL,
        unit_price_snapshot REAL NOT NULL,
        total_product_amount REAL NOT NULL,
        delivery_charge_snapshot REAL NOT NULL,
        total_amount REAL NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('DELIVERED', 'SKIPPED', 'PENDING', 'MISSED')),
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (customer_id, product_id, delivery_date)
      );

      -- Monthly & Weekly Bills table
      CREATE TABLE IF NOT EXISTS bills (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bill_number TEXT UNIQUE NOT NULL,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
        billing_month TEXT NOT NULL,
        billing_type TEXT NOT NULL CHECK(billing_type IN ('PREPAID', 'POSTPAID', 'WEEKLY', 'COUPON', 'DAILY', 'PREPAID_ADDON')),
        bill_date TEXT NOT NULL,
        due_date TEXT,
        start_date TEXT,
        end_date TEXT,
        total_deliveries_count INTEGER DEFAULT 0,
        product_subtotal REAL NOT NULL DEFAULT 0,
        delivery_charges_total REAL NOT NULL DEFAULT 0,
        gross_amount REAL NOT NULL DEFAULT 0,
        previous_due REAL NOT NULL DEFAULT 0,
        advance_adjusted REAL NOT NULL DEFAULT 0,
        net_payable REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK(status IN ('DRAFT', 'GENERATED', 'ADVANCE_PAID', 'PARTIALLY_PAID', 'PAID', 'PENDING', 'CANCELLED')),
        lifecycle_stage TEXT DEFAULT 'FINALIZED' CHECK(lifecycle_stage IN ('DRAFT', 'REVIEW', 'FINALIZED')),
        items_json TEXT,
        notes TEXT,
        agent_id INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Coupon Books table
      CREATE TABLE IF NOT EXISTS coupon_books (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        book_number TEXT NOT NULL,
        total_coupons INTEGER NOT NULL,
        used_coupons INTEGER NOT NULL DEFAULT 0,
        remaining_coupons INTEGER NOT NULL,
        price_paid REAL DEFAULT 0.0,
        payment_method TEXT DEFAULT 'CASH',
        issue_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'EXHAUSTED', 'CANCELLED')),
        notes TEXT,
        agent_id INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Coupon Transactions table
      CREATE TABLE IF NOT EXISTS coupon_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        coupon_book_id INTEGER REFERENCES coupon_books(id) ON DELETE SET NULL,
        delivery_id INTEGER REFERENCES deliveries(id) ON DELETE SET NULL,
        change_amount INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        transaction_type TEXT NOT NULL CHECK(transaction_type IN ('BOOK_PURCHASE', 'DELIVERY_USAGE', 'MANUAL_ADJUSTMENT', 'DELIVERY_REVERTED')),
        transaction_date TEXT NOT NULL,
        notes TEXT,
        agent_id INTEGER DEFAULT 1,
        created_at TEXT NOT NULL
      );

      -- Payments table
      CREATE TABLE IF NOT EXISTS payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_number TEXT UNIQUE NOT NULL,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
        bill_id INTEGER REFERENCES bills(id) ON DELETE SET NULL,
        payment_type TEXT NOT NULL CHECK(payment_type IN ('ADVANCE_PAYMENT', 'POSTPAID_BILL_PAYMENT', 'DIRECT_PAYMENT')),
        amount REAL NOT NULL,
        payment_date TEXT NOT NULL,
        payment_method TEXT NOT NULL CHECK(payment_method IN ('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER')),
        reference_number TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        recorded_by_user_id INTEGER REFERENCES users(id),
        is_deleted INTEGER NOT NULL DEFAULT 0,
        deleted_at TEXT,
        idempotency_key TEXT
      );

      -- Continuous Customer Ledger
      CREATE TABLE IF NOT EXISTS customer_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
        transaction_date TEXT NOT NULL,
        transaction_type TEXT NOT NULL CHECK(transaction_type IN ('BILL_GENERATED', 'PAYMENT_RECEIVED', 'ADVANCE_DEPOSITED', 'ADVANCE_ADJUSTED', 'REFUND', 'ADJUSTMENT')),
        reference_id TEXT,
        debit REAL DEFAULT 0.0,
        credit REAL DEFAULT 0.0,
        advance_balance_after REAL NOT NULL,
        pending_balance_after REAL NOT NULL,
        description TEXT,
        created_at TEXT NOT NULL
      );

      -- Expenses table
      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL CHECK(category IN ('RENT', 'SALARY', 'PETROL', 'ELECTRICITY', 'MAINTENANCE', 'PURCHASE', 'OTHER')),
        amount REAL NOT NULL,
        expense_date TEXT NOT NULL,
        payment_method TEXT NOT NULL CHECK(payment_method IN ('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER')),
        recipient_name TEXT,
        description TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        created_by_user_id INTEGER REFERENCES users(id)
      );

      -- Settings / Key-Value configuration
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- System Audit Logs
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id),
        action TEXT NOT NULL,
        entity TEXT NOT NULL,
        entity_id INTEGER,
        details TEXT,
        created_at TEXT NOT NULL
      );

      -- Daily Customer Delivery Requirements (Special requests per day: Skip, Change Qty, Add Extra, Change Product)
      CREATE TABLE IF NOT EXISTS daily_delivery_requirements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        target_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
        delivery_date TEXT NOT NULL,
        requirement_type TEXT NOT NULL CHECK(requirement_type IN ('NORMAL', 'SKIP_DELIVERY', 'CHANGE_QUANTITY', 'ADD_EXTRA_QUANTITY')),
        normal_quantity INTEGER NOT NULL DEFAULT 1,
        required_quantity INTEGER,
        additional_quantity INTEGER DEFAULT 0,
        effective_quantity INTEGER NOT NULL DEFAULT 1,
        reason TEXT,
        status TEXT DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(customer_id, product_id, delivery_date)
      );

      -- Delivery Corrections Audit Table
      CREATE TABLE IF NOT EXISTS delivery_corrections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        delivery_date TEXT NOT NULL,
        previous_status TEXT NOT NULL,
        new_status TEXT NOT NULL,
        previous_quantity INTEGER NOT NULL,
        corrected_quantity INTEGER NOT NULL,
        previous_amount REAL NOT NULL DEFAULT 0,
        corrected_amount REAL NOT NULL DEFAULT 0,
        reason TEXT,
        corrected_by_user_id INTEGER REFERENCES users(id),
        corrected_by_role TEXT,
        created_at TEXT NOT NULL
      );

      -- Customer Vacations / Delivery Pause Scheduler
      CREATE TABLE IF NOT EXISTS customer_vacations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        resume_date TEXT NOT NULL,
        reason TEXT,
        status TEXT DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
        notify_agent_date TEXT,
        agent_id INTEGER DEFAULT 1,
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Automated Email Report Audit Logs
      CREATE TABLE IF NOT EXISTS email_report_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        report_date TEXT NOT NULL,
        report_type TEXT NOT NULL DEFAULT 'DAILY_DELIVERY',
        recipient_email TEXT NOT NULL,
        sender_email TEXT NOT NULL,
        resend_id TEXT,
        status TEXT NOT NULL CHECK(status IN ('SENT', 'FAILED', 'SKIPPED_DUPLICATE', 'TEST_MODE')),
        error_message TEXT,
        report_summary_json TEXT,
        trigger_type TEXT NOT NULL CHECK(trigger_type IN ('CRON', 'ADMIN_TEST', 'MANUAL')),
        agent_id INTEGER DEFAULT 1,
        created_at TEXT NOT NULL
      );

      -- Persistent Monthly Excel Reports
      CREATE TABLE IF NOT EXISTS excel_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        billing_month TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_url TEXT NOT NULL,
        file_path TEXT,
        file_size INTEGER DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'COMPLETED',
        trigger_type TEXT NOT NULL DEFAULT 'MANUAL',
        summary_json TEXT,
        agent_id INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_excel_reports_month ON excel_reports(billing_month);

      -- Daily Indent & Daily Profit Tracking
      CREATE TABLE IF NOT EXISTS daily_indents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id INTEGER DEFAULT 1,
        indent_date TEXT NOT NULL,
        route_id INTEGER,
        route_name TEXT,
        shift TEXT NOT NULL DEFAULT 'AM' CHECK(shift IN ('AM', 'PM')),
        invoice_no TEXT,
        supplier_name TEXT DEFAULT 'KMF / Nandini Mother Dairy',
        crate_deposit_amount REAL DEFAULT 0,
        other_charges REAL DEFAULT 0,
        total_inward_amount REAL DEFAULT 0,
        total_sales_amount REAL DEFAULT 0,
        total_procurement_cost REAL DEFAULT 0,
        total_margin_profit REAL DEFAULT 0,
        total_damage_loss REAL DEFAULT 0,
        total_missing_loss REAL DEFAULT 0,
        net_daily_profit REAL DEFAULT 0,
        status TEXT DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'CLOSED')),
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(agent_id, indent_date, route_id, shift)
      );

      CREATE TABLE IF NOT EXISTS daily_indent_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        indent_id INTEGER NOT NULL REFERENCES daily_indents(id) ON DELETE CASCADE,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        product_name TEXT NOT NULL,
        item_code TEXT,
        category TEXT DEFAULT 'Milk',
        unit_label TEXT DEFAULT '500 ml',
        opening_stock REAL DEFAULT 0,
        inward_qty REAL NOT NULL DEFAULT 0,
        total_available REAL DEFAULT 0,
        purchase_price REAL NOT NULL DEFAULT 0,
        selling_price REAL NOT NULL DEFAULT 0,
        margin_per_unit REAL DEFAULT 0,
        closing_stock REAL DEFAULT 0,
        damaged_qty REAL DEFAULT 0,
        missing_qty REAL DEFAULT 0,
        sold_qty REAL DEFAULT 0,
        sales_revenue REAL DEFAULT 0,
        cost_of_goods_sold REAL DEFAULT 0,
        profit_earned REAL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Indexes for high performance queries
      CREATE INDEX IF NOT EXISTS idx_daily_indents_date ON daily_indents(agent_id, indent_date);
      CREATE INDEX IF NOT EXISTS idx_daily_indent_items_indent ON daily_indent_items(indent_id);
      CREATE INDEX IF NOT EXISTS idx_email_logs_date ON email_report_logs(report_date, report_type);
      CREATE INDEX IF NOT EXISTS idx_deliveries_date ON deliveries(delivery_date);
      CREATE INDEX IF NOT EXISTS idx_deliveries_cust ON deliveries(customer_id);
      CREATE INDEX IF NOT EXISTS idx_deliveries_dboy ON deliveries(delivery_boy_id);
      CREATE INDEX IF NOT EXISTS idx_bills_month ON bills(billing_month);
      CREATE INDEX IF NOT EXISTS idx_bills_cust ON bills(customer_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_primary_unique ON bills(customer_id, billing_month, billing_type) WHERE billing_type IN ('PREPAID', 'POSTPAID', 'COUPON', 'DAILY');
      CREATE INDEX IF NOT EXISTS idx_payments_cust ON payments(customer_id);
      CREATE INDEX IF NOT EXISTS idx_ledger_cust ON customer_ledger(customer_id);
      CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
      CREATE INDEX IF NOT EXISTS idx_req_date_cust ON daily_delivery_requirements(delivery_date, customer_id);
      CREATE INDEX IF NOT EXISTS idx_req_date_status ON daily_delivery_requirements(delivery_date, status);
      CREATE INDEX IF NOT EXISTS idx_deliv_corr_deliv ON delivery_corrections(delivery_id);
      CREATE INDEX IF NOT EXISTS idx_deliv_corr_cust ON delivery_corrections(customer_id);
      CREATE INDEX IF NOT EXISTS idx_deliv_corr_date ON delivery_corrections(delivery_date);
      CREATE INDEX IF NOT EXISTS idx_cust_vacations_dates ON customer_vacations(start_date, end_date);
      CREATE INDEX IF NOT EXISTS idx_cust_vacations_notify ON customer_vacations(notify_agent_date);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_cust_active ON subscriptions(customer_id, is_active);
      CREATE INDEX IF NOT EXISTS idx_customers_route ON customers(route);
      CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
      CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status);
      CREATE INDEX IF NOT EXISTS idx_customers_zone ON customers(zone_id);
      CREATE INDEX IF NOT EXISTS idx_deliveries_cust_date ON deliveries(customer_id, delivery_date);
      CREATE INDEX IF NOT EXISTS idx_deliveries_agent_date ON deliveries(agent_id, delivery_date);
      CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
      CREATE INDEX IF NOT EXISTS idx_payments_cust_date ON payments(customer_id, payment_date);
      CREATE INDEX IF NOT EXISTS idx_ledger_cust_date ON customer_ledger(customer_id, transaction_date);
      CREATE INDEX IF NOT EXISTS idx_routes_agent ON routes(agent_id, status);
      CREATE INDEX IF NOT EXISTS idx_routes_dboy ON routes(delivery_boy_id);
      CREATE INDEX IF NOT EXISTS idx_zones_route ON zones(route_id);
      CREATE INDEX IF NOT EXISTS idx_daily_indents_agent_date ON daily_indents(agent_id, indent_date);

      CREATE TABLE IF NOT EXISTS customer_portal_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        token_hash TEXT UNIQUE NOT NULL,
        token_ciphertext TEXT NOT NULL,
        label TEXT DEFAULT 'Invoice Portal Link',
        is_revoked INTEGER NOT NULL DEFAULT 0,
        revoked_at TEXT,
        last_accessed_at TEXT,
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_portal_tokens_cust ON customer_portal_tokens(customer_id, is_revoked);

      CREATE TABLE IF NOT EXISTS customer_portal_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        request_type TEXT NOT NULL CHECK(request_type IN ('PAUSE', 'RESUME', 'CHANGE_QUANTITY', 'ADD_PRODUCT', 'REMOVE_PRODUCT')),
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPLIED', 'APPROVED', 'REJECTED', 'CANCELLED')),
        effective_date TEXT,
        end_date TEXT,
        payload_json TEXT,
        estimated_monthly_amount REAL,
        customer_note TEXT,
        admin_note TEXT,
        reviewed_by INTEGER REFERENCES users(id),
        reviewed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_portal_req_cust ON customer_portal_requests(customer_id, status);
      CREATE INDEX IF NOT EXISTS idx_portal_req_status ON customer_portal_requests(status, created_at);
    `);

    // Ensure upi_phone column exists on business_profile
    try {
      const tableInfo = db.prepare("PRAGMA table_info(business_profile)").all();
      const hasUpiPhone = tableInfo.some(col => col.name === 'upi_phone');
      if (!hasUpiPhone) {
        db.prepare("ALTER TABLE business_profile ADD COLUMN upi_phone TEXT DEFAULT '7022754524'").run();
      }
    } catch (mErr) {
      console.warn('Migration note for business_profile.upi_phone:', mErr.message);
    }

    // Ensure routes table and route_id column exist in SQLite
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS routes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          description TEXT,
          delivery_boy_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          incharge_name TEXT,
          status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'INACTIVE')),
          agent_id INTEGER DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      const routeTableInfo = db.prepare("PRAGMA table_info(routes)").all();
      if (!routeTableInfo.some(col => col.name === 'incharge_name')) {
        db.prepare("ALTER TABLE routes ADD COLUMN incharge_name TEXT").run();
      }
      const zoneTableInfo = db.prepare("PRAGMA table_info(zones)").all();
      const hasRouteId = zoneTableInfo.some(col => col.name === 'route_id');
      if (!hasRouteId) {
        db.prepare("ALTER TABLE zones ADD COLUMN route_id INTEGER REFERENCES routes(id) ON DELETE SET NULL").run();
      }

      // Seed initial routes if none exist for agent 1
      const routeCount = db.prepare("SELECT COUNT(*) as count FROM routes WHERE agent_id = 1").get();
      if (!routeCount || routeCount.count === 0) {
        const insertRoute = db.prepare(`
          INSERT INTO routes (name, description, status, agent_id, created_at, updated_at)
          VALUES (?, ?, 'ACTIVE', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
        `);
        insertRoute.run('Route 1', 'Main delivery route 1');
        insertRoute.run('Route 2', 'Main delivery route 2');
        insertRoute.run('Route 3', 'Main delivery route 3');
      }
    } catch (rErr) {
      console.warn('Migration note for routes and zones route_id in SQLite:', rErr.message);
    }

    // Ensure serial_no, zone_id, flat_no columns exist on customers in SQLite
    try {
      const custTableInfo = db.prepare("PRAGMA table_info(customers)").all();
      const hasSerialNo = custTableInfo.some(col => col.name === 'serial_no');
      if (!hasSerialNo) {
        db.prepare("ALTER TABLE customers ADD COLUMN serial_no INTEGER DEFAULT 0").run();
      }
      const hasZoneId = custTableInfo.some(col => col.name === 'zone_id');
      if (!hasZoneId) {
        db.prepare("ALTER TABLE customers ADD COLUMN zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL").run();
      }
      const hasFlatNo = custTableInfo.some(col => col.name === 'flat_no');
      if (!hasFlatNo) {
        db.prepare("ALTER TABLE customers ADD COLUMN flat_no TEXT").run();
      }
      const hasCouponBal = custTableInfo.some(col => col.name === 'coupon_balance');
      if (!hasCouponBal) {
        db.prepare("ALTER TABLE customers ADD COLUMN coupon_balance INTEGER DEFAULT 0").run();
      }
      const hasDeliveryChargeType = custTableInfo.some(col => col.name === 'delivery_charge_type');
      if (!hasDeliveryChargeType) {
        db.prepare("ALTER TABLE customers ADD COLUMN delivery_charge_type TEXT DEFAULT 'STANDARD'").run();
      }
      const hasCustomDeliveryCharges = custTableInfo.some(col => col.name === 'custom_delivery_charges');
      if (!hasCustomDeliveryCharges) {
        db.prepare("ALTER TABLE customers ADD COLUMN custom_delivery_charges TEXT").run();
      }

      // Check if customers table in SQLite needs DAILY billing_type
      const custSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='customers'").get()?.sql || '';
      if (!custSql.includes("'DAILY'")) {
        db.exec('PRAGMA foreign_keys=OFF;');
        db.exec('BEGIN TRANSACTION;');
        db.exec(`
          CREATE TABLE customers_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            serial_no INTEGER DEFAULT 0,
            name TEXT NOT NULL,
            phone TEXT NOT NULL,
            address TEXT NOT NULL,
            flat_no TEXT,
            zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
            customer_category TEXT NOT NULL CHECK(customer_category IN ('HOUSE', 'BULK_HOTEL')),
            billing_type TEXT NOT NULL CHECK(billing_type IN ('PREPAID', 'POSTPAID', 'WEEKLY', 'COUPON', 'DAILY')),
            delivery_boy_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            route TEXT,
            status TEXT DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'INACTIVE')),
            notes TEXT,
            advance_balance REAL DEFAULT 0.0,
            pending_balance REAL DEFAULT 0.0,
            coupon_balance INTEGER DEFAULT 0,
            agent_id INTEGER DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          INSERT INTO customers_new (
            id, serial_no, name, phone, address, flat_no, zone_id, customer_category,
            billing_type, delivery_boy_id, route, status, notes, advance_balance,
            pending_balance, coupon_balance, agent_id, created_at, updated_at
          )
          SELECT 
            id, COALESCE(serial_no, 0), name, phone, address, flat_no, zone_id, customer_category,
            billing_type, delivery_boy_id, route, status, notes, COALESCE(advance_balance, 0),
            COALESCE(pending_balance, 0), COALESCE(coupon_balance, 0), COALESCE(agent_id, 1), created_at, updated_at
          FROM customers;

          DROP TABLE customers;
          ALTER TABLE customers_new RENAME TO customers;
        `);
        db.exec('COMMIT;');
        db.exec('PRAGMA foreign_keys=ON;');
      }
    } catch (mErr) {
      console.warn('Migration note for customers columns:', mErr.message);
      try { db.exec('ROLLBACK;'); } catch (e) {}
    }

    // Ensure start_date and end_date columns exist on bills in SQLite
    try {
      const billTableInfo = db.prepare("PRAGMA table_info(bills)").all();
      const hasStartDate = billTableInfo.some(col => col.name === 'start_date');
      if (!hasStartDate) {
        db.prepare("ALTER TABLE bills ADD COLUMN start_date TEXT").run();
      }
      const hasEndDate = billTableInfo.some(col => col.name === 'end_date');
      if (!hasEndDate) {
        db.prepare("ALTER TABLE bills ADD COLUMN end_date TEXT").run();
      }

      // Check if bills table in SQLite needs PREPAID_ADDON billing_type & partial primary index
      const billSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='bills'").get()?.sql || '';
      if (!billSql.includes("'PREPAID_ADDON'")) {
        db.exec('PRAGMA foreign_keys=OFF;');
        db.exec('BEGIN TRANSACTION;');
        db.exec(`
          CREATE TABLE bills_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            bill_number TEXT UNIQUE NOT NULL,
            customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
            billing_month TEXT NOT NULL,
            billing_type TEXT NOT NULL CHECK(billing_type IN ('PREPAID', 'POSTPAID', 'WEEKLY', 'COUPON', 'DAILY', 'PREPAID_ADDON')),
            bill_date TEXT NOT NULL,
            due_date TEXT,
            start_date TEXT,
            end_date TEXT,
            total_deliveries_count INTEGER DEFAULT 0,
            product_subtotal REAL NOT NULL DEFAULT 0,
            delivery_charges_total REAL NOT NULL DEFAULT 0,
            gross_amount REAL NOT NULL DEFAULT 0,
            previous_due REAL NOT NULL DEFAULT 0,
            advance_adjusted REAL NOT NULL DEFAULT 0,
            net_payable REAL NOT NULL DEFAULT 0,
            paid_amount REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL CHECK(status IN ('DRAFT', 'GENERATED', 'ADVANCE_PAID', 'PARTIALLY_PAID', 'PAID', 'PENDING', 'CANCELLED')),
            lifecycle_stage TEXT DEFAULT 'FINALIZED' CHECK(lifecycle_stage IN ('DRAFT', 'REVIEW', 'FINALIZED')),
            items_json TEXT,
            notes TEXT,
            agent_id INTEGER DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          INSERT INTO bills_new (
            id, bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
            start_date, end_date, total_deliveries_count, product_subtotal, delivery_charges_total, gross_amount,
            previous_due, advance_adjusted, net_payable, paid_amount, status, lifecycle_stage,
            items_json, notes, agent_id, created_at, updated_at
          )
          SELECT 
            id, bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
            start_date, end_date, total_deliveries_count, product_subtotal, delivery_charges_total, gross_amount,
            previous_due, advance_adjusted, net_payable, paid_amount, status, lifecycle_stage,
            items_json, notes, COALESCE(agent_id, 1), created_at, updated_at
          FROM bills;

          DROP TABLE bills;
          ALTER TABLE bills_new RENAME TO bills;
          CREATE INDEX IF NOT EXISTS idx_bills_month ON bills(billing_month);
          CREATE INDEX IF NOT EXISTS idx_bills_cust ON bills(customer_id);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_primary_unique ON bills(customer_id, billing_month, billing_type) WHERE billing_type IN ('PREPAID', 'POSTPAID', 'COUPON', 'DAILY');
        `);
        db.exec('COMMIT;');
        db.exec('PRAGMA foreign_keys=ON;');
      }
    } catch (bErr) {
      console.warn('Migration note for bills columns:', bErr.message);
      try { db.exec('ROLLBACK;'); } catch (e) {}
    }

    // Ensure product_id column exists on coupon_books in SQLite
    try {
      const cbTableInfo = db.prepare("PRAGMA table_info(coupon_books)").all();
      const hasProductId = cbTableInfo.some(col => col.name === 'product_id');
      if (!hasProductId) {
        db.prepare("ALTER TABLE coupon_books ADD COLUMN product_id INTEGER REFERENCES products(id) ON DELETE SET NULL").run();
      }
    } catch (cbErr) {
      console.warn('Migration note for coupon_books.product_id in SQLite:', cbErr.message);
    }

    // Ensure is_coupon_eligible and is_delivery_available columns exist on products in SQLite
    try {
      const prodTableInfo = db.prepare("PRAGMA table_info(products)").all();
      const hasCouponEligible = prodTableInfo.some(col => col.name === 'is_coupon_eligible');
      if (!hasCouponEligible) {
        db.prepare("ALTER TABLE products ADD COLUMN is_coupon_eligible INTEGER DEFAULT 0").run();
      }
      const hasDeliveryAvailable = prodTableInfo.some(col => col.name === 'is_delivery_available');
      if (!hasDeliveryAvailable) {
        db.prepare("ALTER TABLE products ADD COLUMN is_delivery_available INTEGER DEFAULT 1").run();
      }
      const hasPurchasePrice = prodTableInfo.some(col => col.name === 'purchase_price');
      if (!hasPurchasePrice) {
        db.prepare("ALTER TABLE products ADD COLUMN purchase_price REAL DEFAULT 0").run();
      }
      db.prepare("UPDATE products SET is_coupon_eligible = 1 WHERE is_coupon_eligible = 0 AND (category = 'Milk' OR category = 'MILK' OR LOWER(name) LIKE '%milk%')").run();
      db.prepare("UPDATE products SET is_coupon_eligible = 0 WHERE category != 'Milk' AND category != 'MILK' AND LOWER(name) NOT LIKE '%milk%'").run();
    } catch (pErr) {
      console.warn('Migration note for products columns in SQLite:', pErr.message);
    }

    // Seed default zones if table is empty
    try {
      const zoneCount = db.prepare("SELECT COUNT(*) as count FROM zones").get();
      if (zoneCount.count === 0) {
        const seedZones = [
          { name: 'Prestige Lakeside', address: 'Varthur Main Road, Bangalore', route_order: 1 },
          { name: 'Chaitanya Apartments', address: 'Sandeep Vihar, Seegehalli, Bangalore', route_order: 2 },
          { name: 'Green View Villas', address: 'Whitefield, Bangalore', route_order: 3 },
          { name: 'Sai Residency', address: 'Kadugodi, Bangalore', route_order: 4 },
          { name: 'Brindavan Enclave', address: 'Brookefield, Bangalore', route_order: 5 },
          { name: 'Independent Houses', address: 'Seegehalli & Krishnarajapura', route_order: 6 }
        ];
        const insertZone = db.prepare(`
          INSERT INTO zones (name, address, route_order, created_at, updated_at)
          VALUES (?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
        `);
        for (const z of seedZones) {
          insertZone.run(z.name, z.address, z.route_order);
        }

        // Map existing customers to zones and set flat/house numbers where appropriate
        db.prepare("UPDATE customers SET zone_id = 2, flat_no = 'A-102' WHERE id = 121 AND (zone_id IS NULL OR zone_id = 0)").run();
        db.prepare("UPDATE customers SET zone_id = 1, flat_no = 'A-103' WHERE id = 4 AND (zone_id IS NULL OR zone_id = 0)").run();
        db.prepare("UPDATE customers SET zone_id = 6, flat_no = 'House #3' WHERE id = 3 AND (zone_id IS NULL OR zone_id = 0)").run();
        db.prepare("UPDATE customers SET zone_id = 5, flat_no = 'Villa 36' WHERE id = 36 AND (zone_id IS NULL OR zone_id = 0)").run();
        db.prepare("UPDATE customers SET zone_id = 3, flat_no = 'V-154' WHERE id = 154 AND (zone_id IS NULL OR zone_id = 0)").run();
      }
    } catch (zErr) {
      console.warn('Zone initial seed note:', zErr.message);
    }

    // Multi-tenant business_profile migration: ensure agent_id column and remove CHECK (id = 1)
    try {
      const bpSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='business_profile'").get()?.sql || '';
      if (bpSql.includes('CHECK (id = 1)') || bpSql.includes('CHECK(id = 1)') || bpSql.includes('CHECK (id=1)')) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS business_profile_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            agent_id INTEGER UNIQUE,
            business_name TEXT DEFAULT 'Nandini Milk Parlour',
            business_logo TEXT,
            phone TEXT,
            email TEXT,
            address TEXT,
            state TEXT DEFAULT 'Karnataka',
            pincode TEXT,
            business_details TEXT,
            invoice_business_name TEXT DEFAULT 'Nandini Milk Parlour',
            invoice_logo TEXT,
            signature TEXT,
            upi_id TEXT,
            upi_qr TEXT,
            upi_phone TEXT DEFAULT '7022754524',
            invoice_footer TEXT DEFAULT 'Thank you for choosing Nandini Milk! Pure & Fresh.',
            updated_at TEXT NOT NULL
          );
          INSERT OR IGNORE INTO business_profile_v2 (id, agent_id, business_name, business_logo, phone, email, address, state, pincode, business_details, invoice_business_name, invoice_logo, signature, upi_id, upi_qr, upi_phone, invoice_footer, updated_at)
          SELECT id, 1, business_name, business_logo, phone, email, address, state, pincode, business_details, invoice_business_name, invoice_logo, signature, upi_id, upi_qr, upi_phone, invoice_footer, updated_at FROM business_profile;
          DROP TABLE business_profile;
          ALTER TABLE business_profile_v2 RENAME TO business_profile;
        `);
      } else {
        const bpCols = db.prepare("PRAGMA table_info(business_profile)").all();
        if (!bpCols.some(col => col.name === 'agent_id')) {
          db.prepare("ALTER TABLE business_profile ADD COLUMN agent_id INTEGER UNIQUE").run();
          db.prepare("UPDATE business_profile SET agent_id = 1 WHERE agent_id IS NULL").run();
        }
      }
    } catch (bpErr) {
      console.warn('business_profile multi-tenant migration note:', bpErr.message);
    }

    // Ensure email_report_logs table exists on SQLite startup for existing databases
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS email_report_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          report_date TEXT NOT NULL,
          report_type TEXT NOT NULL DEFAULT 'DAILY_DELIVERY',
          recipient_email TEXT NOT NULL,
          sender_email TEXT NOT NULL,
          resend_id TEXT,
          status TEXT NOT NULL CHECK(status IN ('SENT', 'FAILED', 'SKIPPED_DUPLICATE', 'TEST_MODE')),
          error_message TEXT,
          report_summary_json TEXT,
          trigger_type TEXT NOT NULL CHECK(trigger_type IN ('CRON', 'ADMIN_TEST', 'MANUAL')),
          agent_id INTEGER DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_email_logs_date ON email_report_logs(report_date, report_type);

        CREATE TABLE IF NOT EXISTS excel_reports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          billing_month TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_url TEXT NOT NULL,
          file_path TEXT,
          file_size INTEGER DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'COMPLETED',
          trigger_type TEXT NOT NULL DEFAULT 'MANUAL',
          summary_json TEXT,
          agent_id INTEGER DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_excel_reports_month ON excel_reports(billing_month);
      `);
    } catch (e) {}

    // Ensure agent_id column exists on all relevant tables for multi-agent data isolation
    const tenantTables = [
      'users',
      'zones',
      'customers',
      'products',
      'deliveries',
      'bills',
      'payments',
      'expenses',
      'daily_delivery_requirements',
      'delivery_corrections',
      'email_report_logs',
      'excel_reports'
    ];

    for (const tbl of tenantTables) {
      try {
        const cols = db.prepare(`PRAGMA table_info(${tbl})`).all();
        if (!cols.some(c => c.name === 'agent_id')) {
          db.prepare(`ALTER TABLE ${tbl} ADD COLUMN agent_id INTEGER DEFAULT 1`).run();
          db.prepare(`UPDATE ${tbl} SET agent_id = 1 WHERE agent_id IS NULL`).run();
        }
      } catch (err) {
        console.warn(`Migration note for ${tbl}.agent_id:`, err.message);
      }
    }

    try {
      const pCols = db.prepare('PRAGMA table_info(payments)').all();
      if (!pCols.some(c => c.name === 'updated_at')) {
        db.prepare('ALTER TABLE payments ADD COLUMN updated_at TEXT').run();
      }
      if (!pCols.some(c => c.name === 'is_deleted')) {
        db.prepare('ALTER TABLE payments ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0').run();
      }
      if (!pCols.some(c => c.name === 'deleted_at')) {
        db.prepare('ALTER TABLE payments ADD COLUMN deleted_at TEXT').run();
      }
      if (!pCols.some(c => c.name === 'idempotency_key')) {
        db.prepare('ALTER TABLE payments ADD COLUMN idempotency_key TEXT').run();
      }
    } catch (pErr) {
      console.warn('Migration note for SQLite payments columns:', pErr.message);
    }

    // Ensure daily_indents has route_id, route_name, shift and multi-route/shift unique constraint
    try {
      const indentTableInfo = db.prepare("PRAGMA table_info(daily_indents)").all();
      const hasRouteId = indentTableInfo.some(col => col.name === 'route_id');
      const hasShift = indentTableInfo.some(col => col.name === 'shift');
      const indentSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='daily_indents'").get()?.sql || '';
      const needsMigration = !hasRouteId || !hasShift || indentSql.includes('REFERENCES routes(id)') || (!indentSql.includes('UNIQUE(agent_id, indent_date, route_id, shift)') && indentSql.includes('UNIQUE(agent_id, indent_date)'));

      if (needsMigration) {
        const routeSelect = hasRouteId ? "COALESCE(route_id, 1), COALESCE(route_name, 'Route 1')" : "1, 'Route 1'";
        const shiftSelect = hasShift ? "COALESCE(shift, 'AM')" : "'AM'";
        db.exec('PRAGMA foreign_keys=OFF;');
        db.exec('BEGIN TRANSACTION;');
        db.exec(`
          CREATE TABLE IF NOT EXISTS daily_indents_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            agent_id INTEGER DEFAULT 1,
            indent_date TEXT NOT NULL,
            route_id INTEGER,
            route_name TEXT,
            shift TEXT NOT NULL DEFAULT 'AM' CHECK(shift IN ('AM', 'PM')),
            invoice_no TEXT,
            supplier_name TEXT DEFAULT 'KMF / Nandini Mother Dairy',
            crate_deposit_amount REAL DEFAULT 0,
            other_charges REAL DEFAULT 0,
            total_inward_amount REAL DEFAULT 0,
            total_sales_amount REAL DEFAULT 0,
            total_procurement_cost REAL DEFAULT 0,
            total_margin_profit REAL DEFAULT 0,
            total_damage_loss REAL DEFAULT 0,
            total_missing_loss REAL DEFAULT 0,
            net_daily_profit REAL DEFAULT 0,
            status TEXT DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'CLOSED')),
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(agent_id, indent_date, route_id, shift)
          );

          INSERT INTO daily_indents_new (
            id, agent_id, indent_date, route_id, route_name, shift, invoice_no, supplier_name,
            crate_deposit_amount, other_charges, total_inward_amount, total_sales_amount,
            total_procurement_cost, total_margin_profit, total_damage_loss, total_missing_loss,
            net_daily_profit, status, notes, created_at, updated_at
          )
          SELECT 
            id, COALESCE(agent_id, 1), indent_date,
            ${routeSelect}, ${shiftSelect},
            invoice_no, supplier_name,
            crate_deposit_amount, other_charges, total_inward_amount, total_sales_amount,
            total_procurement_cost, total_margin_profit, total_damage_loss, total_missing_loss,
            net_daily_profit, status, notes, created_at, updated_at
          FROM daily_indents;

          DROP TABLE daily_indents;
          ALTER TABLE daily_indents_new RENAME TO daily_indents;
          CREATE INDEX IF NOT EXISTS idx_daily_indents_date ON daily_indents(agent_id, indent_date);
          CREATE INDEX IF NOT EXISTS idx_daily_indents_route_shift ON daily_indents(agent_id, indent_date, route_id, shift);
        `);
        db.exec('COMMIT;');
        db.exec('PRAGMA foreign_keys=ON;');
      }
    } catch (iErr) {
      console.warn('Migration note for SQLite daily_indents route_id & shift:', iErr.message);
      try { db.exec('ROLLBACK;'); } catch (e) {}
    }

    // Indices for multi-agent query performance
    try {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_customers_agent ON customers(agent_id);
        CREATE INDEX IF NOT EXISTS idx_deliveries_agent ON deliveries(agent_id);
        CREATE INDEX IF NOT EXISTS idx_bills_agent ON bills(agent_id);
        CREATE INDEX IF NOT EXISTS idx_zones_agent ON zones(agent_id);
        CREATE INDEX IF NOT EXISTS idx_products_agent ON products(agent_id);
        CREATE INDEX IF NOT EXISTS idx_users_agent ON users(agent_id);
        CREATE INDEX IF NOT EXISTS idx_payments_agent ON payments(agent_id);
        CREATE INDEX IF NOT EXISTS idx_payments_bill_id ON payments(bill_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_unique ON payments(agent_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND is_deleted = 0;
        CREATE INDEX IF NOT EXISTS idx_expenses_agent ON expenses(agent_id);
      `);
    } catch (idxErr) {
      console.warn('Index creation note:', idxErr.message);
    }

    // Ensure default profile row exists (empty / initial defaults, no fake business data)
    const profileCount = db.prepare('SELECT COUNT(*) as count FROM business_profile WHERE agent_id = 1 OR id = 1').get();
    if (profileCount.count === 0) {
      db.prepare(`
        INSERT INTO business_profile (
          id, agent_id, business_name, phone, email, address, state, pincode, business_details,
          invoice_business_name, invoice_footer, upi_phone, updated_at
        ) VALUES (
          1, 1, 'Nandini Milk Parlour', '', '', '', 'Karnataka', '', '',
          'Nandini Milk Parlour', 'Thank you for choosing Nandini Milk! Pure & Fresh.', '7022754524', datetime('now', 'localtime')
        )
      `).run();
    }
  }

  initSchema();

  // Serialized async transaction runner for SQLite so concurrent async service calls execute atomically
  let sqliteTxQueue = Promise.resolve();
  let sqliteInTx = false;
  db.runInTransaction = function (fn) {
    if (sqliteInTx) {
      return Promise.resolve().then(() => fn());
    }
    const run = sqliteTxQueue.then(async () => {
      sqliteInTx = true;
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch (rbErr) {}
        throw err;
      } finally {
        sqliteInTx = false;
      }
    });
    sqliteTxQueue = run.catch(() => {});
    return run;
  };
}

module.exports = db;
