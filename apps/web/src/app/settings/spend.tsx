import { Empty } from "@/components/ui";
import { budgets } from "@/lib/queries";
import { Limits } from "./limits";

export async function Spend() {
  const rows = await budgets();
  if (rows.length === 0) return <Empty title="No limits" />;
  return <Limits limits={rows.map((b) => ({ provider: b.provider, unit: b.unit, daily: b.daily_limit, monthly: b.monthly_limit, today: b.today, cycle: b.cycle }))} />;
}
