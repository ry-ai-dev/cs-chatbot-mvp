import "server-only";
import { createClient } from "@/lib/supabase/server";
import ConversationView from "../../../_components/ConversationView";

export default async function AdminConversationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  // このページは(dashboard)レイアウトのガードを通過済みなのでdata.userは必ず存在する。
  const operatorId = data.user!.id;

  return <ConversationView conversationId={id} operatorId={operatorId} />;
}
