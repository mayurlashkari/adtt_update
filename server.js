require('dotenv').config();
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const mysql = require('mysql2/promise');

const app = express();
app.use(express.json());
const server = http.createServer(app);

const io = new Server(server, {
    cors: { origin: process.env.CLIENT_ORIGIN || '*' },
});
const { ensureDatabase, runMigrations } = require('./migrate');

const dbConfig = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
};

let pool; // created in startup, after the database exists

const POLL_MS = Number(process.env.POLL_MS || 1000);
let lastId = 0;
let polling = false;

// Update TEST_LAYOUT.STATUS for a given LAYOUT.
// The AFTER UPDATE trigger records the change in change_log, which the
// poller then broadcasts over socket.io — so no manual emit is needed here.
app.post('/api/test-layout/status', async (req, res) => {
    if (!pool) {
        return res.status(503).json({ error: 'Service not ready' });
    }

    console.log('POST /api/test-layout/status', req.body);
    const { layout, status } = req.body || {};

    if (typeof layout !== 'string' || layout.trim() === '') {
        return res.status(400).json({ error: 'layout is required and must be a non-empty string' });
    }
    if (!Number.isInteger(status)) {
        return res.status(400).json({ error: 'status is required and must be an integer' });
    }

    try {
        const [result] = await pool.query(
            'UPDATE TEST_LAYOUT SET STATUS = ? WHERE LAYOUT = ?',
            [status, layout]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: `No layout found with LAYOUT = '${layout}'` });
        }

        return res.json({ layout, status, changed: result.changedRows > 0 });
    } catch (err) {
        console.error('Update TEST_LAYOUT failed:', err.message);
        return res.status(500).json({ error: 'Failed to update status' });
    }
});

// Clients subscribe to a table name and receive only that table's changes
io.on('connection', (socket) => {
    socket.on('subscribe', (table) => socket.join(`table:${table}`));
    socket.on('unsubscribe', (table) => socket.leave(`table:${table}`));
});

async function init() {
    // Start from the current end so old changes are not replayed on restart
    console.log('Initializing lastId from change_log...');
    const [rows] = await pool.query('SELECT COALESCE(MAX(id), 0) AS maxId FROM change_log');
    lastId = Number(rows[0].maxId);
}

async function poll() {
    if (polling) return;
    polling = true;
    try {
        const [rows] = await pool.query(
            'SELECT id, table_name, row_id, payload, created_at FROM change_log WHERE id > ? ORDER BY id LIMIT 500',
            [lastId]
        );
        for (const r of rows) {
            lastId = Number(r.id);
            const data = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
            io.to(`table:${r.table_name}`).emit('dbUpdate', {
                id: Number(r.id),
                table: r.table_name,
                rowId: Number(r.row_id),
                data,
                at: r.created_at,
            });
        }
    } catch (err) {
        console.error('Poll failed:', err.message);
    } finally {
        polling = false;
    }
}
// Remove change rows older than one day so the table stays small
async function cleanup() {
    try {
        await pool.query('DELETE FROM change_log WHERE created_at < NOW() - INTERVAL 1 DAY');
    } catch (err) {
        console.error('Cleanup failed:', err.message);
    }
}

(async () => {
    await ensureDatabase(dbConfig);
    pool = mysql.createPool({ ...dbConfig, waitForConnections: true, connectionLimit: 5 });

    await runMigrations(pool);   // runs on every service start; safe to repeat
    await init();

    setInterval(poll, POLL_MS);
    setInterval(cleanup, 60 * 60 * 1000);

    const port = process.env.PORT || 5029;
    server.listen(port, () => console.log(`Server listening on port ${port}`));
})().catch((err) => {
    console.error('Startup failed:', err);
    process.exit(1);   // do not run with a broken schema
});