const mysql = require('mysql2/promise');
// Tables created on startup if they do not exist yet
const TABLE_DEFINITIONS = [
  `CREATE TABLE IF NOT EXISTS sensor_values (
     id BIGINT AUTO_INCREMENT PRIMARY KEY,
     value INT NOT NULL
   )`,
   `CREATE TABLE IF NOT EXISTS TEST_LAYOUT ( 
    id BIGINT   ,    
     LAYOUT VARCHAR(255) NOT NULL PRIMARY KEY,
     STATUS INT NOT NULL
   )`
  // add one CREATE TABLE IF NOT EXISTS statement per table
];

const TEST_LAYOUT_TABLE_DATA = [
  { id: 1, LAYOUT: 'EIT', STATUS: 0 },
  { id: 2, LAYOUT: 'GRD', STATUS: 0 },
  { id: 3, LAYOUT: 'PRK', STATUS: 0 },
  { id: 4, LAYOUT: 'RST', STATUS: 0 },
  { id: 5, LAYOUT: 'TW', STATUS: 0 },
  { id: 6, LAYOUT: 'PED', STATUS: 0 },
  { id: 7, LAYOUT: 'HTT', STATUS: 0 }
];

// Tables that get a change-log trigger
const WATCHED_TABLES = [
  { table: 'sensor_values', idCol: 'id', valueCol: 'value' },
  { table: 'TEST_LAYOUT', idCol: 'id', valueCol: 'STATUS' }
  // { table: 'your_table', idCol: 'your_pk', valueCol: 'your_value_column' },
];

const CREATE_CHANGE_LOG = `
  CREATE TABLE IF NOT EXISTS change_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    table_name VARCHAR(64) NOT NULL,
    row_id BIGINT NOT NULL,
    payload JSON NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_change_log_created (created_at)
  )`;

// Table and column names come from the config above, not user input.
function triggerSql({ table, idCol, valueCol }) {
  const name = `${table}_after_update`;
  return {
    drop: `DROP TRIGGER IF EXISTS \`${name}\``,
    create: `
      CREATE TRIGGER \`${name}\`
      AFTER UPDATE ON \`${table}\`
      FOR EACH ROW
      BEGIN
        IF NOT (OLD.\`${valueCol}\` <=> NEW.\`${valueCol}\`) THEN
          INSERT INTO change_log (table_name, row_id, payload)
          VALUES ('${table}', NEW.\`${idCol}\`,
                  JSON_OBJECT('id', NEW.\`${idCol}\`,
                              'old', OLD.\`${valueCol}\`,
                              'new', NEW.\`${valueCol}\`));
        END IF;
      END`,
  };
}

async function tableHasColumns(conn, table, cols) {
  const [rows] = await conn.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  const existing = new Set(rows.map((r) => r.COLUMN_NAME));
  return cols.every((c) => existing.has(c));
}

async function runMigrations(pool) {
  const conn = await pool.getConnection();
  try {
    const [lockRows] = await conn.query("SELECT GET_LOCK('db_migrations', 30) AS locked");
    if (lockRows[0].locked !== 1) {
      throw new Error('Could not acquire migration lock');
    }


    // 1. Tables
    for (const ddl of TABLE_DEFINITIONS) {
      await conn.query(ddl);
    }

    // 2. Change log
    await conn.query(CREATE_CHANGE_LOG);

    // 3. Triggers
    let applied = 0;
    for (const t of WATCHED_TABLES) {
      const ok = await tableHasColumns(conn, t.table, [t.idCol, t.valueCol]);
      if (!ok) {
        console.warn(
          `Skipping trigger for '${t.table}': table or columns '${t.idCol}'/'${t.valueCol}' not found`
        );
        continue;
      }
      const sql = triggerSql(t);
      await conn.query(sql.drop);
      await conn.query(sql.create);
      applied++;
    }
 //4 . Insert initial data into TEST_LAYOUT table
         
    
 for (const ddl of TEST_LAYOUT_TABLE_DATA ) {
      
      await conn.query( `INSERT IGNORE INTO TEST_LAYOUT (id, LAYOUT, STATUS) VALUES (?, ?, ?)`, [ddl.id, ddl.LAYOUT, ddl.STATUS]);
    }
    console.log(`Migrations applied: tables + change_log + ${applied} trigger(s)`);
  } finally {
    await conn.query("SELECT RELEASE_LOCK('db_migrations')").catch(() => {});
    conn.release();
  }
}

async function ensureDatabase({ host, port, user, password, database }) {
  // The name is inserted into SQL, so allow only safe characters
  if (!/^[A-Za-z0-9_]+$/.test(database || '')) {
    throw new Error(`Invalid DB_NAME "${database}": use letters, digits and underscores only`);
  }

  // Connect without a database selected
  const conn = await mysql.createConnection({ host, port, user, password });
  try {
    const [rows] = await conn.query(
      'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
      [database]
    );
    if (rows.length === 0) {
      await conn.query(
        `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
      console.log(`Database '${database}' created`);
    } else {
      console.log(`Database '${database}' already exists`);
    }
  } finally {
    await conn.end();
  }
}
module.exports = {ensureDatabase , runMigrations };