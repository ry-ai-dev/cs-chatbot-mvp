import "server-only";
import { createClient } from "@/lib/supabase/server";
import Board from "../_components/Board";

export default async function AdminBoardPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  // このページは(dashboard)レイアウトのガードを通過済みなのでdata.userは必ず存在する。
  const operatorId = data.user!.id;

  return <Board operatorId={operatorId} />;
}
