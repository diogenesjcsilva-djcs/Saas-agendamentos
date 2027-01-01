import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Point = { date: string; revenueCents: number; expenseCents: number };
const currency = (value: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(value / 100);
const label = (value: string) => { const [year, month, day] = value.split("-").map(Number); return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day))); };

export default function FinanceiroDashboardChart({ data }: { data: Point[] }) {
  if (!data.length) return <p className="flex h-64 items-center justify-center text-sm text-slate-500">Sem movimentações no período selecionado.</p>;
  const points = data.map(item => ({ ...item, label: label(item.date) }));
  return <div className="h-64 min-w-0 w-full">
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={points} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={18} />
        <YAxis tickFormatter={currency} width={76} tick={{ fontSize: 10 }} />
        <Tooltip formatter={(value) => currency(Number(value))} labelFormatter={(_, payload) => payload?.[0]?.payload?.date || ""} />
        <Legend />
        <Area type="monotone" dataKey="revenueCents" name="Receitas" stroke="#4F46E5" fill="#4F46E5" fillOpacity={0.14} />
        <Area type="monotone" dataKey="expenseCents" name="Despesas" stroke="#64748b" fill="#64748b" fillOpacity={0.12} />
      </AreaChart>
    </ResponsiveContainer>
  </div>;
}
