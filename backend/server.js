const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// MySQL connection pool
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  dateStrings: true,
  decimalNumbers: true,
  ssl: false,
  enableKeepAlive: true,
  allowPublicKeyRetrieval: true
});

// Create readings table

async function initializeDatabase() {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS readings (' +
    'id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, ' +
    'level DECIMAL(10,4) NOT NULL, ' +
    "source VARCHAR(30) NOT NULL DEFAULT 'unknown', " +
    'timestamp DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' +
    ')'
  );

  console.log('AquaTwin MySQL database connected.');
  console.log('Readings table is ready.');
}

// Health check
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');

    res.json({
      status: 'online',
      message: 'AquaTwin backend and database are running'
    });

  } catch (error) {
    console.error('Database health check failed:', error);

    res.status(503).json({
      status: 'offline',
      message: 'Database connection failed'
    });
  }
});

// Get all readings
app.get('/api/readings', async (req, res) => {
  try {
    const [readings] = await pool.query(
      'SELECT id, level, source, timestamp FROM readings ORDER BY id ASC'
    );

    res.json(readings);

  } catch (error) {
    console.error('Failed to retrieve readings:', error);
    res.status(500).json({ error: 'Failed to retrieve readings' });
  }
});

// Get latest reading
app.get('/api/readings/latest', async (req, res) => {
  try {
    const [readings] = await pool.query(
      'SELECT id, level, source, timestamp FROM readings ORDER BY id DESC LIMIT 1'
    );

    if (readings.length === 0) {
      return res.json({
        message: 'No readings available yet',
        reading: null
      });
    }

    res.json(readings[0]);

  } catch (error) {
    console.error('Failed to retrieve latest reading:', error);
    res.status(500).json({ error: 'Failed to retrieve latest reading' });
  }
});

// Receive and save a sensor reading
app.post('/api/readings', async (req, res) => {
  const { level, source } = req.body;

  if (
    typeof level !== 'number' ||
    !Number.isFinite(level) ||
    level < 0
  ) {
    return res.status(400).json({
      error: 'A valid non-negative numeric water level is required'
    });
  }

  try {
    const readingSource = source || 'unknown';

    const [result] = await pool.query(
      'INSERT INTO readings (level, source) VALUES (?, ?)',
      [level, readingSource]
    );

    const [rows] = await pool.query(
      'SELECT id, level, source, timestamp FROM readings WHERE id = ?',
      [result.insertId]
    );

    res.status(201).json({
      message: 'Reading saved successfully',
      reading: rows[0]
    });

  } catch (error) {
    console.error('Failed to save reading:', error);
    res.status(500).json({ error: 'Failed to save reading' });
  }
});

// Start server only after database initialization
async function startServer() {
  try {
    await initializeDatabase();

    app.listen(PORT, () => {
      console.log(`AquaTwin backend running at http://localhost:${PORT}`);
    });

  } catch (error) {
    console.error('Unable to start AquaTwin backend:', error);
    process.exit(1);
  }
}

startServer();
