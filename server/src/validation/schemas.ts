import { z } from 'zod';
import { PREDICTION_BUCKETS } from '@krikbuzz/shared';

/** All request-body schemas live here, so the API's input rules are in one file. */

const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email')).pipe(z.string().max(254));

export const signupSchema = z.object({
  email,
  // bcrypt only uses the first 72 bytes, so longer passwords are refused, not silently truncated.
  password: z.string().min(8, 'Password must be at least 8 characters').max(72, 'Password must be at most 72 characters'),
  name: z.string().trim().min(1, 'Name is required').max(50, 'Name must be at most 50 characters'),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required').max(72),
});

export const simulateSchema = z.object({
  // How many balls to bowl immediately (default 1).
  balls: z.coerce.number().int().min(1).max(30).default(1),
});

export const predictionSchema = z.object({
  innings: z.number().int().min(1),
  over: z.number().int().min(1),
  bucket: z.enum(PREDICTION_BUCKETS),
});

export const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(280, 'Message must be at most 280 characters'),
});

export const askSchema = z.object({
  question: z.string().trim().min(1, 'Question cannot be empty').max(300, 'Question must be at most 300 characters'),
});

/** ?since=<seq> on GET /balls: a non-negative integer, default 0. */
export const sinceQuerySchema = z.coerce.number().int().min(0).default(0);
