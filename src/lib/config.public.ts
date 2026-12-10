import { z } from "zod";

// NEXT_PUBLIC_* はNext.jsがビルド時に静的インライン化するため、
// 分割代入せずに process.env.NEXT_PUBLIC_... をリテラルのまま参照する。
const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
});

function parsePublicConfig() {
  const result = publicEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  if (!result.success) {
    const missingKeys = result.error.issues.map((issue) => issue.path[0]);
    throw new Error(
      `Invalid public environment configuration. Missing or invalid keys: ${missingKeys.join(", ")}`
    );
  }
  return {
    supabaseUrl: result.data.NEXT_PUBLIC_SUPABASE_URL,
    supabaseAnonKey: result.data.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  };
}

export interface PublicConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export const publicConfig: PublicConfig = parsePublicConfig();
