export interface FinanceiroProfessional {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  bio: string;
  timeZone: string;
  commissionDefault: number;
  active: boolean;
  accessStatus?: 'not_invited' | 'pending' | 'expired' | 'revoked' | 'accepted' | 'active' | 'disabled';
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

export const sendProfessionalInvite = (id: string) =>
  request<{ success: boolean; accessStatus: 'pending'; expiresInHours: number }>(`/profissionais/${encodeURIComponent(id)}/convite`, { method: "POST" });
export const revokeProfessionalInvite = (id: string) =>
  request<{ success: boolean }>(`/profissionais/${encodeURIComponent(id)}/convite`, { method: "DELETE" });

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
