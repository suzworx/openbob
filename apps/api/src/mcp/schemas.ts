import { z } from 'zod';
import { validateMcpUrl } from './ssrf.ts';

export const McpConnectionIdParamsSchema = z.object({ id: z.uuid() }).strict();
export const McpToolParamsSchema = z.object({ id: z.uuid(), toolName: z.string().min(1).max(128) }).strict();

const HeaderNameSchema = z.string().regex(/^[A-Za-z0-9-]{1,40}$/u);
const CredentialValueSchema = z.string().min(1).max(4096).refine((value) => !/[\r\n]/u.test(value), {
  message: 'The credential must be one header line.',
});

function isHttpsUrl(raw: string): boolean {
  try {
    validateMcpUrl(raw);
    return true;
  } catch {
    return false;
  }
}

export const AddMcpConnectionSchema = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().min(1).max(2048).refine(isHttpsUrl, { message: 'Use an https URL without embedded credentials.' }),
  auth: z.object({ headerName: HeaderNameSchema, value: CredentialValueSchema }).strict().optional(),
}).strict();
export type AddMcpConnectionInput = z.infer<typeof AddMcpConnectionSchema>;

export const ApproveMcpToolSchema = z.object({ contentHash: z.string().regex(/^[a-f0-9]{64}$/u) }).strict();

const McpToolViewSchema = z.object({
  name: z.string(),
  toolId: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  requiresConfirmation: z.boolean(),
  contentHash: z.string(),
  approved: z.boolean(),
  approvedAt: z.number().int().nonnegative().nullable(),
  discoveredAt: z.number().int().nonnegative(),
}).strict();
export type McpToolView = z.infer<typeof McpToolViewSchema>;

export const McpConnectionViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  url: z.string(),
  authHeaderName: z.string().nullable(),
  hasCredential: z.boolean(),
  revokedAt: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int().nonnegative(),
  tools: z.array(McpToolViewSchema),
}).strict();
export type McpConnectionView = z.infer<typeof McpConnectionViewSchema>;

export const McpConnectionListSchema = z.array(McpConnectionViewSchema);
