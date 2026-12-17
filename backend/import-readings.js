
const fs = require('fs');
const mysql = require('mysql2/promise');
require('dotenv').config();

async function importReadings() {
  let connection;

  try {
    // Read backup and remove UTF-8 BOM
    const backupContent = fs
      .readFileSync('./readings-backup.json', 'utf8')
      .replace(/^\uFEFF/, '');

    const backup = JSON.parse(backupContent);

    // Your PowerShell backup stores readings inside "value"
    const readings = Array.isArray(backup)
      ? backup
      : backup.value;

    if (!Array.isArray(readings)) {
      throw new Error('Could not find readings array in backup.');
    }

    console.log(`Found ${readings.length} readings.`);

    // Connect to MySQL
    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      ssl: false,
      allowPublicKeyRetrieval: true
    });

    // Prevent accidental duplicate imports
    const [existing] = await connection.execute(
      'SELECT COUNT(*) AS total FROM readings'
    );

    if (Number(existing[0].total) > 0) {
      throw new Error(
        'Database already contains readings. Import cancelled to prevent duplicates.'
      );
    }

    await connection.beginTransaction();

    for (const reading of readings) {
      if (
        typeof reading.level !== 'number' ||
        !Number.isFinite(reading.level) ||
        reading.level < 0
      ) {
        throw new Error(
          `Invalid reading: ${JSON.stringify(reading)}`
        );
      }

      const timestamp = reading.timestamp
        ? new Date(reading.timestamp)
        : new Date();

      if (Number.isNaN(timestamp.getTime())) {
        throw new Error(`Invalid timestamp: ${reading.timestamp}`);
      }

      await connection.execute(
        `INSERT INTO readings (level, source, timestamp)
         VALUES (?, ?, ?)`,
        [
          reading.level,
          reading.source || 'unknown',
          timestamp
        ]
      );
    }

    await connection.commit();

    console.log(`Successfully imported ${readings.length} readings.`);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }

    console.error('Import failed:', error.message);
    process.exitCode = 1;
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

importReadings();
