import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Calculator, CheckCircle, Clock3, History, Mail, Plus, RefreshCw, Users, Wallet, X } from "lucide-react";
import {
  CommissionClosure, CommissionPreview, CommissionRule, FinanceiroProfessional,
  createCommissionClosure, createCommissionRule, createFinanceiroProfessional,
  deactivateFinanceiroProfessional, deleteCommissionRule, listCommissionClosures,
  listCommissionRules, listFinanceiroProfessionals, previewCommissionClosure,
  updateCommissionRule, updateFinanceiroProfessional, sendProfessionalInvite, revokeProfessionalInvite
} from "../lib/financeiro-api";

type Section = "professionals" | "rules" | "closing" | "history";
type ProfessionalForm = { name: string; email: string; bio: string; timeZone: string; commissionDefault: string };

const emptyForm: ProfessionalForm = { name: "", email: "", bio: "", timeZone: "America/Recife", commissionDefault: "0" };

const BRAZIL_TIME_ZONES = [
  { value: "America/Noronha", label: "Fernando de Noronha (UTC−02)" },
  { value: "America/Belem", label: "Belém (UTC−03)" },
  { value: "America/Fortaleza", label: "Fortaleza (UTC−03)" },
  { value: "America/Recife", label: "Recife (UTC−03)" },
  { value: "America/Araguaina", label: "Araguaína (UTC−03)" },
  { value: "America/Maceio", label: "Maceió (UTC−03)" },
  { value: "America/Bahia", label: "Salvador (UTC−03)" },
  { value: "America/Sao_Paulo", label: "São Paulo / Brasília (UTC−03)" },
  { value: "America/Campo_Grande", label: "Campo Grande (UTC−04)" },
  { value: "America/Cuiaba", label: "Cuiabá (UTC−04)" },
  { value: "America/Santarem", label: "Santarém (UTC−03)" },
  { value: "America/Porto_Velho", label: "Porto Velho (UTC−04)" },
  { value: "America/Boa_Vista", label: "Boa Vista (UTC−04)" },
  { value: "America/Manaus", label: "Manaus (UTC−04)" },
  { value: "America/Eirunepe", label: "Eirunepé (UTC−05)" },
  { value: "America/Rio_Branco", label: "Rio Branco (UTC−05)" }
] as const;

type FinanceDialog =
  | { kind: "deactivate"; professional: FinanceiroProfessional }
  | { kind: "edit-rule"; rule: CommissionRule; percentage: string }
  | { kind: "remove-rule"; rule: CommissionRule }
  | { kind: "closure" };
const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format((Number(cents) || 0) / 100);
const dateBR = (date: string) => {
  if (!date) return "—";
  const [year, month, day] = date.slice(0, 10).split("-");
  return year && month && day ? `${day}/${month}/${year}` : date;
};
const todayInZone = (timeZone = "America/Recife") => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const part = (type: string) => parts.find(item => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};

export default function FinanceiroDashboard() {
  const [section, setSection] = useState<Section>("professionals");
  const [professionals, setProfessionals] = useState<FinanceiroProfessional[]>([]);
  const [rules, setRules] = useState<CommissionRule[]>([]);
  const [closures, setClosures] = useState<CommissionClosure[]>([]);
  const [selectedProfessional, setSelectedProfessional] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editing, setEditing] = useState<FinanceiroProfessional | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ProfessionalForm>(emptyForm);
  const [rulePercentage, setRulePercentage] = useState("0");
  const [ruleDate, setRuleDate] = useState(todayInZone());
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [preview, setPreview] = useState<CommissionPreview | null>(null);
  const [dialog, setDialog] = useState<FinanceDialog | null>(null);

  const activeProfessionals = useMemo(() => professionals.filter(p => p.active), [professionals]);
  const selected = activeProfessionals.find(p => p.id === selectedProfessional) || activeProfessionals[0];
  const professionalToday = todayInZone(selected?.timeZone || "America/Recife");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [people, commissionRules, history] = await Promise.all([
        listFinanceiroProfessionals(), listCommissionRules(), listCommissionClosures()
      ]);
      setProfessionals(people);
      setRules(commissionRules);
      setClosures(history);
      setSelectedProfessional(current => people.some(p => p.id === current && p.active)
        ? current : (people.find(p => p.active)?.id || ""));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar o financeiro.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const notifySuccess = (message: string) => {
    setSuccess(message);
    setError("");
  };

  const beginCreate = () => {
    setEditing(null);
    setShowForm(true);
    setForm(emptyForm);
    setError("");
  };

  const beginEdit = (person: FinanceiroProfessional) => {
    setEditing(person);
    setShowForm(true);
    setForm({
      name: person.name,
      email: person.email,
      bio: person.bio || "",
      timeZone: person.timeZone || "America/Recife",
      commissionDefault: String(person.commissionDefault ?? 0)
    });
    setError("");
  };

  const saveProfessional = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const payload = {
        name: form.name.trim(), email: form.email.trim(), bio: form.bio,
        timeZone: form.timeZone, commissionDefault: Number(form.commissionDefault)
      };
      if (!Number.isFinite(payload.commissionDefault) || payload.commissionDefault < 0 || payload.commissionDefault > 100) {
        throw new Error("A comissão padrão deve estar entre 0 e 100%.");
      }
      if (editing) await updateFinanceiroProfessional(editing.id, payload);
      else await createFinanceiroProfessional(payload);
      await load();
      setEditing(null);
      setShowForm(false);
      setForm(emptyForm);
      notifySuccess(editing ? "Profissional atualizado." : "Profissional cadastrado.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar o profissional.");
    } finally {
      setSaving(false);
    }
  };

  const deactivate = (person: FinanceiroProfessional) => {
    setDialog({ kind: "deactivate", professional: person });
  };

  const sendInvite = async (person: FinanceiroProfessional) => {
    setSaving(true);
    setError("");
    try {
      const result = await sendProfessionalInvite(person.id);
      await load();
      notifySuccess(`Convite enviado para ${person.email}. O link expira em ${result.expiresInHours} horas.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível enviar o convite.");
    } finally {
      setSaving(false);
    }
  };

  const revokeInvite = async (person: FinanceiroProfessional) => {
    if (!window.confirm(`Revogar o convite de ${person.name}?`)) return;
    setSaving(true);
    setError("");
    try {
      await revokeProfessionalInvite(person.id);
      await load();
      notifySuccess("Convite revogado.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível revogar o convite.");
    } finally {
      setSaving(false);
    }
  };

  const addRule = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedProfessional) return;
    setSaving(true);
    setError("");
    try {
      const percentage = Number(rulePercentage);
      if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) throw new Error("Informe um percentual entre 0 e 100.");
      await createCommissionRule({ professionalId: selectedProfessional, percentage, effectiveFrom: ruleDate });
      setRules(await listCommissionRules());
      notifySuccess("Regra de comissão cadastrada.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível cadastrar a regra.");
    } finally {
      setSaving(false);
    }
  };

  const editRule = (rule: CommissionRule) => {
    setDialog({ kind: "edit-rule", rule, percentage: String(rule.percentage) });
  };

  const removeRule = (rule: CommissionRule) => {
    setDialog({ kind: "remove-rule", rule });
  };

  const calculatePreview = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setPreview(null);
    try {
      if (!selectedProfessional || !periodStart || !periodEnd) throw new Error("Selecione o profissional e o período completo.");
      const result = await previewCommissionClosure({ professionalId: selectedProfessional, periodStart, periodEnd });
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível calcular a prévia.");
    } finally {
      setSaving(false);
    }
  };

  const confirmClosure = () => {
    if (!preview || !selected) return;
    setDialog({ kind: "closure" });
  };

  const runDialogAction = async () => {
    if (!dialog) return;

    if (dialog.kind === "edit-rule") {
      const percentage = Number(dialog.percentage);
      if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
        setError("Informe um percentual entre 0 e 100.");
        return;
      }
    }

    setSaving(true);
    setError("");
    try {
      switch (dialog.kind) {
        case "deactivate":
          await deactivateFinanceiroProfessional(dialog.professional.id);
          await load();
          notifySuccess("Profissional desativado. O histórico foi preservado.");
          break;
        case "edit-rule":
          await updateCommissionRule(dialog.rule.id, Number(dialog.percentage));
          setRules(await listCommissionRules());
          notifySuccess("Regra futura atualizada.");
          break;
        case "remove-rule":
          await deleteCommissionRule(dialog.rule.id);
          setRules(await listCommissionRules());
          notifySuccess("Regra removida.");
          break;
        case "closure":
          if (!preview) return;
          await createCommissionClosure({
            professionalId: preview.professionalId,
            periodStart: preview.periodStart,
            periodEnd: preview.periodEnd,
            expectedRevenueTotalCents: Number(preview.revenueTotalCents),
            expectedCommissionTotalCents: Number(preview.commissionTotalCents)
          });
          setPreview(null);
          await load();
          notifySuccess("Fechamento concluído. A despesa de comissão foi criada como pendente.");
          setSection("history");
          break;
      }
      setDialog(null);
    } catch (err) {
      const fallback = dialog.kind === "closure"
        ? "Não foi possível concluir o fechamento."
        : dialog.kind === "deactivate"
          ? "Não foi possível desativar o profissional."
          : dialog.kind === "edit-rule"
            ? "Não foi possível atualizar a regra."
            : "Não foi possível remover a regra.";
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setSaving(false);
    }
  };

  const tabs: { id: Section; label: string; icon: React.ReactNode }[] = [
    { id: "professionals", label: "Profissionais", icon: <Users className="h-4 w-4" /> },
    { id: "rules", label: "Comissões", icon: <Calculator className="h-4 w-4" /> },
    { id: "closing", label: "Fechamento", icon: <Wallet className="h-4 w-4" /> },
    { id: "history", label: "Histórico", icon: <History className="h-4 w-4" /> }
  ];

  if (loading) return <div className="flex min-h-64 items-center justify-center gap-3 text-sm text-slate-500"><RefreshCw className="h-5 w-5 animate-spin" /> Carregando financeiro...</div>;

  return (
    <section className="min-w-0 space-y-5 sm:space-y-6" aria-labelledby="financeiro-title">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">Gestão do estabelecimento</p>
          <h1 id="financeiro-title" className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">Financeiro</h1>
          <p className="mt-1 text-sm text-slate-500">Profissionais, comissões e fechamento de períodos.</p>
        </div>
        <button type="button" onClick={() => void load()} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 sm:w-auto"><RefreshCw className="h-4 w-4" /> Atualizar</button>
      </header>

      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {success && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{success}</div>}

      <nav aria-label="Seções financeiras" className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-2 sm:grid-cols-4">
        {tabs.map(tab => <button key={tab.id} type="button" onClick={() => { setSection(tab.id); setError(""); setSuccess(""); }} className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-semibold transition-colors sm:gap-2 sm:px-3 sm:text-sm ${section === tab.id ? "bg-indigo-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"}`}>{tab.icon}{tab.label}</button>)}
      </nav>

      {section === "professionals" && <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="text-lg font-bold text-slate-900">Equipe</h2><p className="text-sm text-slate-500">Cadastre e mantenha os dados dos profissionais.</p></div><button type="button" onClick={beginCreate} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto"><Plus className="h-4 w-4" /> Novo profissional</button></div>
        {showForm ? <form onSubmit={saveProfessional} className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-3 sm:grid-cols-2 sm:p-4">
          <div className="sm:col-span-2 flex items-center justify-between"><h3 className="font-bold text-slate-800">{editing ? "Editar profissional" : "Novo profissional"}</h3><button type="button" aria-label="Fechar formulário" onClick={() => { setEditing(null); setShowForm(false); setForm(emptyForm); }} className="rounded-lg p-1 text-slate-500 hover:bg-white"><X className="h-4 w-4" /></button></div>
          <label className="space-y-1 text-sm font-medium text-slate-700">Nome<input required maxLength={120} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3" /></label>
          <label className="space-y-1 text-sm font-medium text-slate-700">E-mail<input required type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3" /></label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Fuso horário
            <select required value={form.timeZone} onChange={e => setForm({ ...form, timeZone: e.target.value })} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3">
              {!BRAZIL_TIME_ZONES.some(zone => zone.value === form.timeZone) && <option value={form.timeZone}>{form.timeZone} (atual)</option>}
              {BRAZIL_TIME_ZONES.map(zone => <option key={zone.value} value={zone.value}>{zone.label}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Comissão padrão (%)<input required type="number" min="0" max="100" step="0.01" value={form.commissionDefault} onChange={e => setForm({ ...form, commissionDefault: e.target.value })} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3" /></label>
          <label className="space-y-1 text-sm font-medium text-slate-700 sm:col-span-2">Observações<textarea rows={2} maxLength={2000} value={form.bio} onChange={e => setForm({ ...form, bio: e.target.value })} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2" /></label>
          <div className="sm:col-span-2 flex justify-end gap-2"><button type="button" onClick={() => { setEditing(null); setShowForm(false); setForm(emptyForm); }} className="min-h-10 rounded-xl px-4 text-sm font-semibold text-slate-600 hover:bg-white">Cancelar</button><button disabled={saving} className="min-h-10 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-50">{saving ? "Salvando..." : "Salvar profissional"}</button></div>
        </form> : null}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{professionals.map(person => <article key={person.id} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
          <div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold text-slate-900">{person.name}</h3><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${person.active ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{person.active ? "Ativo" : "Inativo"}</span></div><p className="mt-1 break-all text-sm text-slate-500">{person.email}</p></div><span className="shrink-0 rounded-xl bg-indigo-50 px-3 py-2 text-sm font-bold text-indigo-700">{person.commissionDefault}%</span></div>
          <p className="mt-3 text-xs text-slate-500">Fuso: {person.timeZone || "America/Recife"}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2 py-1 text-xs font-semibold ${person.accessStatus === "active" ? "bg-emerald-50 text-emerald-700" : person.accessStatus === "pending" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-600"}`}>
              {person.accessStatus === "active" ? "Acesso ativo" : person.accessStatus === "pending" ? "Convite pendente" : person.accessStatus === "expired" ? "Convite expirado" : person.accessStatus === "revoked" ? "Convite revogado" : person.accessStatus === "disabled" ? "Acesso bloqueado" : "Sem acesso"}
            </span>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            {person.active && person.accessStatus !== "active" && <button type="button" disabled={saving} onClick={() => void sendInvite(person)} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-indigo-200 px-3 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"><Mail className="h-3.5 w-3.5" />{person.accessStatus === "pending" ? "Reenviar convite" : "Enviar convite"}</button>}
            {person.active && person.accessStatus === "pending" && <button type="button" disabled={saving} onClick={() => void revokeInvite(person)} className="min-h-9 rounded-lg border border-red-200 px-3 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Revogar convite</button>}
            <button type="button" onClick={() => beginEdit(person)} className="min-h-9 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">Editar</button>
            {person.active && <button type="button" disabled={saving} onClick={() => void deactivate(person)} className="min-h-9 rounded-lg border border-red-200 px-3 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Desativar</button>}
          </div>
        </article>)}</div>
        {professionals.length === 0 && <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">Nenhum profissional cadastrado.</p>}
      </div>}

      {section === "rules" && <div className="space-y-4">
        <div><h2 className="text-lg font-bold text-slate-900">Regras de comissão</h2><p className="text-sm text-slate-500">Defina percentuais por profissional e data de vigência. Regras vigentes são preservadas.</p></div>
        <form onSubmit={addRule} className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-[minmax(0,1fr)_140px_170px_auto] lg:items-end">
          <label className="space-y-1 text-sm font-medium text-slate-700">Profissional<select required value={selectedProfessional} onChange={e => setSelectedProfessional(e.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3"><option value="">Selecione</option>{activeProfessionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Percentual (%)<input required type="number" min="0" max="100" step="0.01" value={rulePercentage} onChange={e => setRulePercentage(e.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Vigência a partir de<input required type="date" min={professionalToday} value={ruleDate} onChange={e => setRuleDate(e.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label>
          <button disabled={saving || !selectedProfessional} className="min-h-11 w-full rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2 lg:col-span-1">Adicionar regra</button>
        </form>
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">{rules.filter(r => !selectedProfessional || r.professionalId === selectedProfessional).map(rule => {
          const owner = professionals.find(p => p.id === rule.professionalId);
          const editable = !!owner && rule.effectiveFrom > todayInZone(owner.timeZone);
          return <div key={rule.id} className="flex flex-col gap-2 border-b border-slate-100 p-4 last:border-0 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold text-slate-800">{owner?.name || "Profissional"}</p><p className="text-xs text-slate-500">Vigência: {dateBR(rule.effectiveFrom)}{!editable ? " · histórica/vigente (imutável)" : ""}</p></div><div className="flex items-center justify-between gap-3 sm:justify-end"><strong className="text-indigo-700">{rule.percentage}%</strong>{editable && <div className="flex gap-2"><button type="button" onClick={() => void editRule(rule)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold">Editar</button><button type="button" onClick={() => void removeRule(rule)} className="rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">Remover</button></div>}</div></div>;
        })}{rules.length === 0 && <p className="p-8 text-center text-sm text-slate-500">Nenhuma regra cadastrada. O sistema usará o percentual padrão do profissional.</p>}</div>
      </div>}

      {section === "closing" && <div className="space-y-4">
        <div><h2 className="text-lg font-bold text-slate-900">Fechamento de comissão</h2><p className="text-sm text-slate-500">A prévia considera somente receitas pagas e respeita o fuso horário do profissional.</p></div>
        <form onSubmit={calculatePreview} className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-3 lg:items-end">
          <label className="space-y-1 text-sm font-medium text-slate-700">Profissional<select required value={selectedProfessional} onChange={e => { setSelectedProfessional(e.target.value); setPreview(null); }} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3"><option value="">Selecione</option>{activeProfessionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Início do período<input required type="date" max={professionalToday} value={periodStart} onChange={e => { setPeriodStart(e.target.value); setPreview(null); }} className="min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Fim do período<input required type="date" max={professionalToday} min={periodStart || undefined} value={periodEnd} onChange={e => { setPeriodEnd(e.target.value); setPreview(null); }} className="min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label>
          <div className="flex sm:col-span-2 sm:justify-end lg:col-span-3"><button disabled={saving || !selectedProfessional} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:w-auto"><Calculator className="h-4 w-4" /> {saving ? "Calculando..." : "Calcular prévia"}</button></div>
        </form>
        {preview && <div className="min-w-0 space-y-4 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-3 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-bold text-slate-900">Conferência do fechamento</h3><p className="text-sm text-slate-600">{selected?.name} · {dateBR(preview.periodStart)} a {dateBR(preview.periodEnd)}</p></div><span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-indigo-700">{preview.revenueCount} receitas pagas</span></div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"><div className="min-w-0 rounded-xl bg-white p-3 sm:p-4"><p className="text-xs text-slate-500">Receita considerada</p><p className="mt-1 break-words text-lg font-extrabold text-slate-900 sm:text-xl">{money(preview.revenueTotalCents)}</p></div><div className="rounded-xl bg-white p-4"><p className="text-xs text-slate-500">Comissão calculada</p><p className="mt-1 break-words text-lg font-extrabold text-indigo-700 sm:text-xl">{money(preview.commissionTotalCents)}</p></div><div className="rounded-xl bg-white p-4"><p className="text-xs text-slate-500">Lançamento gerado</p><p className="mt-1 text-sm font-bold text-slate-900">Despesa pendente</p></div></div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><p className="text-xs text-slate-600">Ao confirmar, o período será fechado e a despesa de comissão será registrada.</p><button type="button" disabled={saving} onClick={() => void confirmClosure()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-indigo-700 px-5 text-sm font-bold text-white hover:bg-indigo-800 disabled:opacity-50"><CheckCircle className="h-4 w-4" /> Confirmar fechamento</button></div>
        </div>}
      </div>}

      {dialog && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4" role="presentation">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="finance-dialog-title"
            aria-describedby="finance-dialog-description"
            className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6"
          >
            <div className="space-y-2">
              <h2 id="finance-dialog-title" className="text-lg font-bold text-slate-900">
                {dialog.kind === "deactivate" ? "Desativar profissional?" :
                  dialog.kind === "edit-rule" ? "Editar percentual de comissão" :
                  dialog.kind === "remove-rule" ? "Remover regra de comissão?" :
                  "Confirmar fechamento de comissão?"}
              </h2>
              <p id="finance-dialog-description" className="text-sm leading-relaxed text-slate-600">
                {dialog.kind === "deactivate" ? `Deseja desativar ${dialog.professional.name}? O histórico financeiro será preservado.` :
                  dialog.kind === "edit-rule" ? "Informe o novo percentual. Esta ação atualiza somente a regra futura selecionada." :
                  dialog.kind === "remove-rule" ? "A regra futura será removida. Regras históricas ou já vigentes permanecem protegidas." :
                  preview && selected ? `Confirme o fechamento de ${dateBR(preview.periodStart)} a ${dateBR(preview.periodEnd)} para ${selected.name}. A comissão será lançada como despesa pendente.` :
                  "Confirme o fechamento deste período."}
              </p>
            </div>

            {dialog.kind === "edit-rule" && (
              <label className="block space-y-1.5 text-sm font-semibold text-slate-700">
                Percentual de comissão (%)
                <input
                  autoFocus
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={dialog.percentage}
                  onChange={event => setDialog(current => current?.kind === "edit-rule" ? { ...current, percentage: event.target.value } : current)}
                  className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base"
                />
              </label>
            )}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={saving}
                onClick={() => setDialog(null)}
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void runDialogAction()}
                className={`inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-50 ${dialog.kind === "deactivate" || dialog.kind === "remove-rule" ? "bg-red-600 hover:bg-red-700" : "bg-indigo-600 hover:bg-indigo-700"}`}
              >
                {saving ? "Processando..." : dialog.kind === "edit-rule" ? "Salvar percentual" : dialog.kind === "closure" ? "Confirmar fechamento" : "Confirmar"}
              </button>
            </div>
          </section>
        </div>
      )}

      {section === "history" && <div className="space-y-4">
        <div><h2 className="text-lg font-bold text-slate-900">Histórico de fechamentos</h2><p className="text-sm text-slate-500">Consulte os períodos fechados e as despesas de comissão criadas.</p></div>
        <div className="space-y-3">{closures.map(closure => <article key={closure.id} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><h3 className="font-bold text-slate-900">{closure.professionalName}</h3><p className="mt-1 text-sm text-slate-500">{dateBR(closure.periodStart)} a {dateBR(closure.periodEnd)} · {closure.revenueCount} receitas</p></div><div className="grid grid-cols-2 gap-3 sm:gap-4 sm:text-right"><div><p className="text-xs text-slate-500">Receita</p><p className="font-bold text-slate-800">{money(closure.revenueTotalCents)}</p></div><div><p className="text-xs text-slate-500">Comissão</p><p className="font-bold text-indigo-700">{money(closure.commissionTotalCents)}</p></div></div></div>
          <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500"><Clock3 className="h-3.5 w-3.5 shrink-0" /> <span className="min-w-0 break-all">Despesa criada como pendente · ID {closure.transactionId}</span></p>
        </article>)}{closures.length === 0 && <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">Nenhum fechamento realizado até o momento.</p>}</div>
      </div>}
    </section>
  );
}
