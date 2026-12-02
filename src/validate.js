import { z } from 'zod';

const emptyToUndefined = (v) => (v === null || v === '' ? undefined : v);

export const SendSchema = z.object({
  tokens: z.array(z.string().trim().min(1)),
  notification: z.object({
    title: z.string().min(1),
    body: z.string().min(1),
    image: z.preprocess(emptyToUndefined, z.string().url().optional()),
  }),
  data: z.record(z.string(), z.string()).optional(),
});
