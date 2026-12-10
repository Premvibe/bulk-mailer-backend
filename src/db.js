import mongoose from 'mongoose';
import { config } from './config.js';
import { runMigrations } from './migrations.js';

export async function connectDb(uri = config.mongoUri) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri);
  // Builds the indexes (including the 60-day TTL) on first run.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await runMigrations();
  return mongoose.connection;
}

export const disconnectDb = () => mongoose.disconnect();
