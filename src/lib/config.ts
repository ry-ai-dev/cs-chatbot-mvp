import "server-only";
import { z } from "zod";

const envSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  ANTHROPIC_API_KEY: z.string().min(1),
  // 固定モデル名をハードコードせず、使用前にmodels.listで実在確認する(docs/api-contract.md 3.7)。
  ANTHROPIC_MODEL: z.string().min(1),
  NEXT_PUBLIC_SITE_URL: z.string().url(),
  ALLOWED_WIDGET_ORIGINS: z.string().min(1),
});

function parseServerConfig() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const missingKeys = result.error.issues.map((issue) => issue.path[0]);
    throw new Error(
      `Invalid server environment configuration. Missing or invalid keys: ${missingKeys.join(", ")}`
    );
  }

  const siteUrl = new URL(result.data.NEXT_PUBLIC_SITE_URL);
  if (siteUrl.hostname !== "localhost" && siteUrl.protocol !== "https:") {
    throw new Error("NEXT_PUBLIC_SITE_URL must use https:// outside of localhost");
  }

  const allowedWidgetOrigins = result.data.ALLOWED_WIDGET_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return {
    supabaseUrl: result.data.NEXT_PUBLIC_SUPABASE_URL,
    supabaseServiceRoleKey: result.data.SUPABASE_SERVICE_ROLE_KEY,
    anthropicApiKey: result.data.ANTHROPIC_API_KEY,
    anthropicModel: result.data.ANTHROPIC_MODEL,
    siteUrl: result.data.NEXT_PUBLIC_SITE_URL,
    allowedWidgetOrigins,
  };
}

export interface ServerConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  anthropicApiKey: string;
  anthropicModel: string;
  siteUrl: string;
  allowedWidgetOrigins: string[];
}

export const serverConfig: ServerConfig = parseServerConfig();
