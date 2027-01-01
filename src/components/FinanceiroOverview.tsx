import React, { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { CalendarDays, RefreshCw, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { FinanceiroDashboardData, FinanceiroProfessional, getFinanceiroDashboard, listFinanceiroProfessionals } from "../lib/financeiro-api";

const FinanceiroDashboardChart = lazy(() => import("./FinanceiroDashboardChart.js"));
const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
const dateInZone = (zone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (key: string) => parts.find(item => item.type === key)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const shiftDate = (value: string, days: number) => {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
};
const dateLabel = (value: string) => { const [year, month, day] = value.split("-").map(Number); return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day))); };

export default function FinanceiroOverview() {
  const [professionals, setProfessionals] = useState<FinanceiroProfessional[]>([]);
  const [professionalId, setProfessionalId] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [data, setData] = useState<FinanceiroDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    listFinanceiroProfessionals().then(people => {
      if (!active) return;
      const enabled = people.filter(person => person.active);
      setProfessionals(enabled);
      if (enabled.length) {
        const selected = enabled[0];
        const today = dateInZone(selected.timeZone || "America/Recife");
        setProfessionalId(selected.id);
        setPeriodStart(today.slice(0, 8) + "01");
        setPeriodEnd(today);
      }
    }).catch(err => { if (active) setError(err instanceof Error ? err.message : "Não foi possível listar profissionais."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!professionalId || !periodStart || !periodEnd || periodEnd < periodStart) return;
    let active = true;
    setLoading(true);
    setError("");
    getFinanceiroDashboard({ professionalId, periodStart, periodEnd })
      .then(result => { if (active) setData(result); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Não foi possível carregar o dashboard."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [professionalId, periodStart, periodEnd]);

  const selected = professionals.find(person => person.id === professionalId);
  const cards = useMemo(() => data ? [
    { label: "Caixa do dia", value: data.summary.dayCashCents, detail: "Receitas pagas menos despesas pagas hoje", icon: Wallet },
    { label: "Caixa do mês", value: data.summary.monthCashCents, detail: "Saldo acumulado no mês", icon: Wallet },
    { label: "Receita do período", value: data.summary.periodRevenueCents, detail: "Receitas efetivamente pagas", icon: TrendingUp },
    { label: "Despesa do período", value: data.summary.periodExpenseCents, detail: "Despesas efetivamente pagas", icon: TrendingDown },
    { label: "Saldo do período", value: data.summary.periodBalanceCents, detail: "Receita menos despesa", icon: CalendarDays }
  ] : [], [data]);

  return <div className="space-y-5">
    <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-end sm:p-4">
      <label className="min-w-0 flex-1 space-y-1 text-sm font-semibold text-slate-700">Profissional
        <select value={professionalId} onChange={event => {
          const person = professionals.find(item => item.id === event.target.value);
          setProfessionalId(event.target.value);
          if (person) { const today = dateInZone(person.timeZone || "America/Recife"); setPeriodStart(today.slice(0, 8) + "01"); setPeriodEnd(today); }
        }} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base">
          {professionals.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>
      <label className="space-y-1 text-sm font-semibold text-slate-700">De<input type="date" value={periodStart} onChange={event => setPeriodStart(event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3 text-base" /></label>
      <label className="space-y-1 text-sm font-semibold text-slate-700">Até<input type="date" min={periodStart} value={periodEnd} onChange={event => setPeriodEnd(event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3 text-base" /></label>
      <button type="button" onClick={() => { if (selected) { const today = dateInZone(selected.timeZone || "America/Recife"); setPeriodStart(today.slice(0, 8) + "01"); setPeriodEnd(today); } }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"><RefreshCw className="h-4 w-4" /> Mês atual</button>
    </div>
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {loading && !data ? <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-slate-500"><RefreshCw className="h-4 w-4 animate-spin" /> Carregando indicadores...</div> : null}
    {!loading && !professionals.length && <p className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">Cadastre um profissional para visualizar os indicadores financeiros.</p>}
    {data && <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {cards.map(({ label, value, detail, icon: Icon }) => <article key={label} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium text-slate-500">{label}</p><Icon className="h-4 w-4 shrink-0 text-indigo-600" /></div>
          <p className="mt-2 break-words text-xl font-extrabold tracking-tight text-slate-900">{money(value)}</p>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">{detail}</p>
        </article>)}
      </div>
      <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
        <div className="mb-3"><h3 className="font-bold text-slate-900">Receitas x despesas</h3><p className="text-xs text-slate-500">{dateLabel(periodStart)} a {dateLabel(periodEnd)} · fuso {data.professional.timeZone}</p></div>
        <Suspense fallback={<div className="h-64 animate-pulse rounded-xl bg-slate-100" />}>
          <FinanceiroDashboardChart data={data.trend} />
        </Suspense>
      </section>
      <section className="space-y-3">
        <div><h3 className="font-bold text-slate-900">Próximos recebimentos pendentes</h3><p className="text-sm text-slate-500">Receitas pendentes com data futura para este profissional.</p></div>
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {data.upcomingReceivables.map(item => <article key={item.id} className="flex flex-col gap-2 border-b border-slate-100 p-4 last:border-0 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0"><p className="font-semibold text-slate-900">{item.description || item.category}</p><p className="text-xs text-slate-500">{new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short", timeZone: data.professional.timeZone }).format(new Date(item.incurredAt))} · {item.category}</p></div>
            <strong className="text-indigo-700">{money(item.amountCents)}</strong>
          </article>)}
          {!data.upcomingReceivables.length && <p className="p-8 text-center text-sm text-slate-500">Nenhum recebimento pendente futuro.</p>}
        </div>
      </section>
    </>}
  </div>;
}
