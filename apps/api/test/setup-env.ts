import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { config } from 'dotenv';

config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

// Tests must run on a fresh checkout without a .env: provide throwaway secrets when missing.
process.env.JWT_SECRET ||= randomBytes(48).toString('base64');
process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
