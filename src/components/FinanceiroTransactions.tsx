import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Download, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import {
  createFinanceiroTransaction, deleteFinanceiroTransaction, downloadFinanceiroTransactions, FinanceiroProfessional,
  FinanceiroTransaction, FinanceiroTransactionFilters, listFinanceiroProfessionals,
  listFinanceiroTransactions, updateFinanceiroTransactionStatus, updateFinanceiroTransaction
} from "../lib/financeiro-api";
import { getZonedDateTimeParts, localDateTimeToUtc } from "../lib/timezone";

type TransactionForm = {
  type: "receita" | "despesa";
  professionalId: string;
  amount: string;
  category: string;
  description: string;
  date: string;
  time: string;
};
type PaymentMethod = NonNullable<FinanceiroTransaction["paymentMethod"]>;

const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "dinheiro", label: "Dinheiro" },
  { value: "pix", label: "Pix" },
  { value: "cartao_credito", label: "Cartão de crédito" },
  { value: "cartao_debito", label: "Cartão de débito" },
  { value: "transferencia", label: "Transferência" }
];
const STATUS_LABELS = { pendente: "Pendente", pago: "Pago", cancelado: "Cancelado" } as const;
const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
const dateBR = (value: string) => {
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}/${month}/${year}` : value;
};
const todayInZone = (timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find(item => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
function parseAmountCents(value: string): number {
  const raw = value.trim().replace(/\s/g, "");
  const normalized = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error("Informe um valor válido, com até duas casas decimais.");
  const cents = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 2147483647) throw new Error("O valor deve ser maior que zero e respeitar o limite permitido.");
  return cents;
}
const emptyForm = (professionalId: string, timeZone: string): TransactionForm => ({
  type: "despesa", professionalId, amount: "", category: "", description: "",
  date: todayInZone(timeZone), time: "12:00"
});

export default function FinanceiroTransactions() {
  const [professionals, setProfessionals] = useState<FinanceiroProfessional[]>([]);
  const [transactions, setTransactions] = useState<FinanceiroTransaction[]>([]);
  const [filters, setFilters] = useState<FinanceiroTransactionFilters>({});
  const [form, setForm] = useState<TransactionForm>(emptyForm("", "America/Recife"));
  const [editing, setEditing] = useState<FinanceiroTransaction | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [paymentMethods, setPaymentMethods] = useState<Record<string, PaymentMethod | "">>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);\n  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const activeProfessionals = useMemo(() => professionals.filter(person => person.active), [professionals]);
  const professionalForForm = activeProfessionals.find(person => person.id === form.professionalId);
  const formTimeZone = professionalForForm?.timeZone || "America/Recife";

  const load = useCallback(async (currentFilters: FinanceiroTransactionFilters = filters) => {
    setLoading(true);
    setError("");
    try {
      const [people, items] = await Promise.all([
        listFinanceiroProfessionals(),
        listFinanceiroTransactions(currentFilters)
      ]);
      setProfessionals(people);
      setTransactions(items);
      setForm(current => current.professionalId ? current : {
        ...current, professionalId: people.find(person => person.active)?.id || ""
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar as transações.");
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => { void load({}); }, []);

  const updateFilter = (key: keyof FinanceiroTransactionFilters, value: string) => {
    const next = { ...filters, [key]: value || undefined };
    setFilters(next);
    if ((key === "periodStart" || key === "periodEnd") &&
        (!next.periodStart || !next.periodEnd)) {
      void load({ ...next, periodStart: undefined, periodEnd: undefined });
      return;
    }
    if (next.periodStart && next.periodEnd && next.periodEnd < next.periodStart) {
      setError("A data final deve ser igual ou posterior à data inicial.");
      return;
    }
    void load(next);
  };

  const beginCreate = () => {
    setEditing(null);
    setForm(emptyForm(activeProfessionals[0]?.id || "", activeProfessionals[0]?.timeZone || "America/Recife"));
    setShowForm(true);
    setError("");
  };

  const beginEdit = (item: FinanceiroTransaction) => {
    const person = activeProfessionals.find(candidate => candidate.id === item.professionalId);
    const parts = getZonedDateTimeParts(new Date(item.incurredAt), person?.timeZone || "America/Recife");
    setEditing(item);
    setForm({
      type: "despesa", professionalId: item.professionalId, amount: (item.amountCents / 100).toFixed(2).replace(".", ","),
      category: item.category, description: item.description || "", date: parts.date, time: parts.time
    });
    setShowForm(true);
    setError("");
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const amountCents = parseAmountCents(form.amount);
      if (!form.professionalId || !form.category.trim()) throw new Error("Selecione o profissional e informe a categoria.");
      const instant = localDateTimeToUtc(form.date, form.time, formTimeZone);
      if (!instant) throw new Error("Esse horário não existe no fuso do profissional. Escolha outro horário.");
      const payload = {
        amountCents, category: form.category.trim(), description: form.description.trim(),
        incurredAt: instant.toISOString(), professionalId: form.professionalId
      };
      if (editing) {
        await updateFinanceiroTransaction(editing.id, payload);
      } else {
        await createFinanceiroTransaction({ ...payload, type: form.type });
      }
      setShowForm(false);
      setEditing(null);
      setSuccess(editing ? "Despesa atualizada." : "Lançamento cadastrado como pendente.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar o lançamento.");
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (item: FinanceiroTransaction, status: "pago" | "cancelado") => {
    const paymentMethod = paymentMethods[item.id];
    if (status === "pago" && !paymentMethod) {
      setError("Selecione a forma de pagamento antes de confirmar.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await updateFinanceiroTransactionStatus(item.id, status === "pago"
        ? { status, paymentMethod: paymentMethod as PaymentMethod }
        : { status });
      setSuccess(status === "pago" ? "Pagamento confirmado." : "Lançamento cancelado.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível atualizar o lançamento.");
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = async () => {
    if (!filters.periodStart || !filters.periodEnd) {
      setError("Selecione as datas inicial e final para exportar o período.");
      return;
    }
    if (filters.periodEnd < filters.periodStart) {
      setError("A data final deve ser igual ou posterior à data inicial.");
      return;
    }
    setExporting(true);
    setError("");
    try {
      const blob = await downloadFinanceiroTransactions(filters);
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `transacoes-${filters.periodStart}-${filters.periodEnd}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
      setSuccess("Arquivo CSV preparado para download.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível exportar as transações.");
    } finally {
      setExporting(false);
    }
  };

  const remove = async (item: FinanceiroTransaction) => {
    if (!window.confirm("Excluir esta despesa manual? Essa ação não pode ser desfeita.")) return;
    setSaving(true);
    setError("");
    try {
      await deleteFinanceiroTransaction(item.id);
      setSuccess("Despesa excluída.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível excluir a despesa.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div><h2 className="text-lg font-bold text-slate-900">Transações</h2><p className="text-sm text-slate-500">Acompanhe receitas, despesas e pagamentos do estabelecimento.</p></div>
        <button type="button" onClick={beginCreate} disabled={!activeProfessionals.length} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 sm:w-auto"><Plus className="h-4 w-4" /> Novo lançamento</button>
      </div>

      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {success && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{success}</div>}

      {showForm && <form onSubmit={save} className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-3 sm:grid-cols-2 sm:p-4">
        <div className="flex items-center justify-between sm:col-span-2"><h3 className="font-bold text-slate-900">{editing ? "Editar despesa" : "Novo lançamento"}</h3><button type="button" aria-label="Fechar formulário" onClick={() => { setShowForm(false); setEditing(null); }} className="rounded-lg p-1 text-slate-500 hover:bg-white"><X className="h-4 w-4" /></button></div>
        {!editing && <label className="space-y-1 text-sm font-medium text-slate-700">Tipo<select value={form.type} onChange={event => setForm(current => ({ ...current, type: event.target.value as TransactionForm["type"] }))} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3"><option value="receita">Receita avulsa</option><option value="despesa">Despesa</option></select></label>}
        <label className="space-y-1 text-sm font-medium text-slate-700">Profissional<select required value={form.professionalId} onChange={event => setForm(current => ({ ...current, professionalId: event.target.value }))} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3"><option value="">Selecione</option>{activeProfessionals.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Valor (R$)<input required inputMode="decimal" placeholder="0,00" value={form.amount} onChange={event => setForm(current => ({ ...current, amount: event.target.value }))} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base" /></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Categoria<input required maxLength={100} placeholder="Ex.: material, serviço" value={form.category} onChange={event => setForm(current => ({ ...current, category: event.target.value }))} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base" /></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Data<input required type="date" value={form.date} onChange={event => setForm(current => ({ ...current, date: event.target.value }))} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3" /></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Hora ({formTimeZone})<input required type="time" value={form.time} onChange={event => setForm(current => ({ ...current, time: event.target.value }))} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3" /></label>
        <label className="space-y-1 text-sm font-medium text-slate-700 sm:col-span-2">Descrição<textarea rows={2} maxLength={1000} value={form.description} onChange={event => setForm(current => ({ ...current, description: event.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2" /></label>
        <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" onClick={() => { setShowForm(false); setEditing(null); }} className="min-h-10 rounded-xl px-4 text-sm font-semibold text-slate-600 hover:bg-white">Cancelar</button><button disabled={saving} className="min-h-10 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-50">{saving ? "Salvando..." : "Salvar lançamento"}</button></div>
      </form>}

      <div className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="space-y-1 text-sm font-medium text-slate-700">Tipo<select value={filters.type || ""} onChange={event => updateFilter("type", event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3"><option value="">Todos</option><option value="receita">Receitas</option><option value="despesa">Despesas</option></select></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Profissional<select value={filters.professionalId || ""} onChange={event => updateFilter("professionalId", event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3"><option value="">Todos</option>{professionals.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Status<select value={filters.status || ""} onChange={event => updateFilter("status", event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3"><option value="">Todos</option><option value="pendente">Pendente</option><option value="pago">Pago</option><option value="cancelado">Cancelado</option></select></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Forma de pagamento<select value={filters.paymentMethod || ""} onChange={event => updateFilter("paymentMethod", event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3"><option value="">Todas</option>{PAYMENT_METHODS.map(method => <option key={method.value} value={method.value}>{method.label}</option>)}</select></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">De<input type="date" value={filters.periodStart || ""} onChange={event => updateFilter("periodStart", event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label>
        <label className="space-y-1 text-sm font-medium text-slate-700">Até<input type="date" value={filters.periodEnd || ""} onChange={event => updateFilter("periodEnd", event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label>
        <div className="flex items-end justify-end lg:col-span-3"><button type="button" onClick={() => { setFilters({}); void load({}); }} className="min-h-10 rounded-lg px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">Limpar filtros</button></div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><p className="text-sm text-slate-500">{transactions.length} lançamento(s) · limite de 500 por consulta</p><div className="flex flex-wrap items-center gap-2"><button type="button" onClick={() => void exportCsv()} disabled={exporting || !filters.periodStart || !filters.periodEnd || filters.periodEnd < filters.periodStart} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-indigo-200 px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50"><Download className="h-4 w-4" /> {exporting ? "Exportando..." : "Exportar período"}</button><button type="button" onClick={() => void load()} className="inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-slate-600 hover:bg-slate-100"><RefreshCw className="h-4 w-4" /> Atualizar</button></div></div>

      {loading ? <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-slate-500"><RefreshCw className="h-4 w-4 animate-spin" /> Carregando transações...</div> :
        transactions.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center"><p className="font-semibold text-slate-800">Nenhum lançamento encontrado</p><p className="mt-1 text-sm text-slate-500">Ajuste os filtros ou cadastre uma receita ou despesa.</p></div> :
        <div className="space-y-2">{transactions.map(item => {
          const person = professionals.find(candidate => candidate.id === item.professionalId);
          const canEditExpense = item.type === "despesa" && item.status === "pendente" && !item.appointmentId && item.category !== "comissao";
          return <article key={item.id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><strong className="text-slate-900">{item.description || item.category}</strong><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${item.type === "receita" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{item.type === "receita" ? "Receita" : "Despesa"}</span><span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{STATUS_LABELS[item.status]}</span></div>
                <p className="mt-1 text-xs text-slate-500">{person?.name || "Profissional"} · {dateBR(getZonedDateTimeParts(new Date(item.incurredAt), person?.timeZone || "America/Recife").date)} · {item.category}</p>
                {item.description && <p className="mt-1 break-words text-sm text-slate-600">{item.description}</p>}
                {item.paymentMethod && <p className="mt-1 text-xs text-slate-500">Pagamento: {PAYMENT_METHODS.find(method => method.value === item.paymentMethod)?.label || item.paymentMethod}</p>}
              </div>
              <div className="flex flex-col gap-2 sm:items-end"><strong className="text-lg text-slate-900">{money(item.amountCents)}</strong>
                {item.status === "pendente" && <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="Forma de pagamento" value={paymentMethods[item.id] || ""} onChange={event => setPaymentMethods(current => ({ ...current, [item.id]: event.target.value as PaymentMethod | "" }))} className="min-h-9 rounded-lg border border-slate-200 px-2 text-xs"><option value="">Forma de pagamento</option>{PAYMENT_METHODS.map(method => <option key={method.value} value={method.value}>{method.label}</option>)}</select>
                  <button type="button" disabled={saving} onClick={() => void changeStatus(item, "pago")} className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white disabled:opacity-50"><Check className="h-3.5 w-3.5" /> Confirmar</button>
                  <button type="button" disabled={saving} onClick={() => void changeStatus(item, "cancelado")} className="min-h-9 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-600 disabled:opacity-50">Cancelar</button>
                </div>}
                {canEditExpense && <div className="flex gap-2"><button type="button" onClick={() => beginEdit(item)} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700"><Pencil className="h-3.5 w-3.5" /> Editar</button><button type="button" disabled={saving} onClick={() => void remove(item)} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-red-200 px-3 text-xs font-semibold text-red-700 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /> Excluir</button></div>}
              </div>
            </div>
          </article>;
        })}</div>}
    </div>
  );
}
