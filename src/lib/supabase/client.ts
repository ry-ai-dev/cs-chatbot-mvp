import { createBrowserClient } from "@supabase/ssr";
import { publicConfig } from "@/lib/config.public";

export function createClient() {
  return createBrowserClient(publicConfig.supabaseUrl, publicConfig.supabaseAnonKey, {
    cookieOptions: { secure: process.env.NODE_ENV === "production" },
  });
}
