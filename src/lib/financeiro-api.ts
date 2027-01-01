export interface FinanceiroProfessional {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  bio: string;
  timeZone: string;
  commissionDefault: number;
  active: boolean;
}

export interface CommissionRule {
  id: string;
  professionalId: string;
  percentage: number;
  effectiveFrom: string;
  createdAt?: string;
}

export interface CommissionClosure {
  id: string;
  professionalId: string;
  professionalName: string;
  periodStart: string;
  periodEnd: string;
  revenueTotalCents: number;
  commissionTotalCents: number;
  revenueCount: number;
  transactionId: string;
  createdAt: string;
}

export interface CommissionPreview {
  professionalId: string;
  periodStart: string;
  periodEnd: string;
  revenueTotalCents: number;
  commissionTotalCents: number;
  revenueCount: number;
}

const base = "/api/financeiro";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem("token");
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || body.message || "Não foi possível concluir a operação financeira.");
  }
  return body as T;
}

export const listFinanceiroProfessionals = () => request<FinanceiroProfessional[]>("/profissionais");
export const createFinanceiroProfessional = (data: Partial<FinanceiroProfessional>) =>
  request<FinanceiroProfessional>("/profissionais", { method: "POST", body: JSON.stringify(data) });
export const updateFinanceiroProfessional = (id: string, data: Partial<FinanceiroProfessional>) =>
  request<FinanceiroProfessional>(`/profissionais/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) });
export const deactivateFinanceiroProfessional = (id: string) =>
  request<{ success: boolean; id: string; active: boolean }>(`/profissionais/${encodeURIComponent(id)}`, { method: "DELETE" });

export const listCommissionRules = (professionalId?: string) => {
  const query = professionalId ? `?professionalId=${encodeURIComponent(professionalId)}` : "";
  return request<CommissionRule[]>(`/regras-comissao${query}`);
};
export const createCommissionRule = (data: { professionalId: string; percentage: number; effectiveFrom: string }) =>
  request<CommissionRule>("/regras-comissao", { method: "POST", body: JSON.stringify(data) });
export const updateCommissionRule = (id: string, percentage: number) =>
  request<CommissionRule>(`/regras-comissao/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ percentage }) });
export const deleteCommissionRule = (id: string) =>
  request<{ success: boolean; id: string }>(`/regras-comissao/${encodeURIComponent(id)}`, { method: "DELETE" });

export const listCommissionClosures = () => request<CommissionClosure[]>("/fechamentos-comissao");
export const previewCommissionClosure = (data: { professionalId: string; periodStart: string; periodEnd: string }) => {
  const query = new URLSearchParams(data).toString();
  return request<CommissionPreview>(`/fechamentos-comissao/previa?${query}`);
};
export const createCommissionClosure = (data: { professionalId: string; periodStart: string; periodEnd: string; expectedRevenueTotalCents: number; expectedCommissionTotalCents: number }) =>
  request<CommissionClosure>("/fechamentos-comissao", { method: "POST", body: JSON.stringify(data) });

export interface FinanceiroTransaction {
  id: string;
  tenantId: string;
  type: "receita" | "despesa";
  amountCents: number;
  status: "pendente" | "pago" | "cancelado";
  paymentMethod: "dinheiro" | "pix" | "cartao_credito" | "cartao_debito" | "transferencia" | null;
  appointmentId: string | null;
  professionalId: string;
  category: string;
  description: string | null;
  incurredAt: string;
  createdAt: string;
}

export interface FinanceiroTransactionFilters {
  type?: "receita" | "despesa";
  periodStart?: string;
  periodEnd?: string;
  paymentMethod?: NonNullable<FinanceiroTransaction["paymentMethod"]>;
  professionalId?: string;
  status?: FinanceiroTransaction["status"];
}

export const downloadFinanceiroTransactions = async (filters: FinanceiroTransactionFilters): Promise<Blob> => {
  if (!filters.periodStart || !filters.periodEnd) {
    throw new Error("Selecione as datas inicial e final para exportar o período.");
  }
  const params = new URLSearchParams();
  params.set("from", filters.periodStart);
  params.set("to", filters.periodEnd);
  if (filters.type) params.set("type", filters.type);
  if (filters.professionalId) params.set("professionalId", filters.professionalId);
  if (filters.status) params.set("status", filters.status);
  if (filters.paymentMethod) params.set("paymentMethod", filters.paymentMethod);
  const token = localStorage.getItem("token");
  const response = await fetch(`${base}/transactions/export?${params.toString()}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || "Não foi possível exportar as transações.");
  }
  return response.blob();
};

export const listFinanceiroTransactions = (filters: FinanceiroTransactionFilters = {}) => {
  const params = new URLSearchParams(
    Object.entries(filters).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  );
  const query = params.toString();
  return request<FinanceiroTransaction[]>(`/transactions${query ? `?${query}` : ""}`);
};

export const createFinanceiroTransaction = (data: {
  type: "receita" | "despesa";
  amountCents: number;
  category: string;
  description?: string;
  incurredAt?: string;
  professionalId?: string;
}) => request<FinanceiroTransaction>("/transactions", {
  method: "POST",
  body: JSON.stringify(data)
});

export const updateFinanceiroTransactionStatus = (
  id: string,
  data: { status: "pago"; paymentMethod: NonNullable<FinanceiroTransaction["paymentMethod"]> } | { status: "cancelado" }
) => request<FinanceiroTransaction>(`/transactions/${encodeURIComponent(id)}`, {
  method: "PATCH",
  body: JSON.stringify(data)
});

export const deleteFinanceiroTransaction = (id: string) =>
  request<{ success: boolean; id: string }>(`/transactions/${encodeURIComponent(id)}`, { method: "DELETE" });

export const updateFinanceiroTransaction = (id: string, data: {
  amountCents: number;
  category: string;
  description?: string;
  incurredAt: string;
  professionalId: string;
}) => request<FinanceiroTransaction>(`/transactions/${encodeURIComponent(id)}`, {
  method: "PATCH", body: JSON.stringify(data)
});


export interface FinanceiroDashboardData {
  professional: { id: string; name: string; timeZone: string };
  summary: {
    dayCashCents: number;
    monthCashCents: number;
    periodRevenueCents: number;
    periodExpenseCents: number;
    periodBalanceCents: number;
  };
  trend: { date: string; revenueCents: number; expenseCents: number }[];
  upcomingReceivables: {
    id: string; amountCents: number; category: string; description: string | null;
    incurredAt: string; professionalName: string;
  }[];
}
export const getFinanceiroDashboard = (filters: { professionalId: string; periodStart: string; periodEnd: string }) => {
  const params = new URLSearchParams({ professionalId: filters.professionalId, from: filters.periodStart, to: filters.periodEnd });
  return request<FinanceiroDashboardData>(`/dashboard?${params.toString()}`);
};
