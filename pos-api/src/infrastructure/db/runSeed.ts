import { loadEnv } from '../../config/env.js';
import { SqliteDatabase } from './database.js';
import { runMigrations } from './migrations.js';
import { seedDemoData } from './seed.js';
import { SecretCipher } from '../security/crypto.js';

const env = loadEnv();
const db = new SqliteDatabase(env.DB_PATH);
runMigrations(db);
const result = seedDemoData(db, new SecretCipher(env.ENCRYPTION_KEY));
console.log('Seed completado:', result);
db.close();
