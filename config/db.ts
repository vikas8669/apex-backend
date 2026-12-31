import mongoose from 'mongoose';
import { UserModel } from '../models/user.model';
import { logger } from '../utils/logger';
import { env } from './env';

mongoose.set('strictQuery', true);

export async function connectDatabase(uri: string = env.mongodbUri): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    return;
  }

  await mongoose.connect(uri, {
    maxPoolSize: 20,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 30_000,
  });

  // Remove any legacy non-partial unique indexes (e.g. email_1 or global rollNumber_1)
  // so schema-defined partial and class-wise compound unique indexes stay authoritative.
  try {
    await UserModel.syncIndexes();
  } catch (err) {
    logger.warn('DB', 'User index sync warning', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  logger.info('DB', 'MongoDB connected cleanly');
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 0) {
    return;
  }
  await mongoose.disconnect();
  logger.info('DB', 'MongoDB disconnected');
}

export function isDatabaseReady(): boolean {
  return mongoose.connection.readyState === 1;
}
