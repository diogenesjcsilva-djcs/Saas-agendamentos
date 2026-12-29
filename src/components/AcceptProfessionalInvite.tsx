import React, { useState } from "react";

type Props = { token: string };

export default function AcceptProfessionalInvite({ token }: Props) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (password.length < 12 || password.length > 128) {
      setError("A senha deve ter entre 12 e 128 caracteres.");
      return;
    }
    if (password !== confirmation) {
      setError("As senhas não conferem.");
      return;
    }
    setLoading(true);
    try {
      const response = await fetch("/api/auth/accept-professional-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body.token !== "string") {
        throw new Error(body.error || "Não foi possível ativar sua conta.");
      }
      localStorage.setItem("token", body.token);
      setSuccess(true);
      window.location.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível ativar sua conta.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <section className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-xl sm:p-8">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-2xl">✦</div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900">Ative seu acesso profissional</h1>
          <p className="mt-2 text-sm text-slate-500">Crie uma senha pessoal para acessar sua agenda na UseAgendeAI.</p>
        </div>
        {!token ? (
          <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">O link do convite está incompleto. Solicite um novo convite ao administrador.</p>
        ) : success ? (
          <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">Acesso ativado. Redirecionando...</p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
            <label className="block space-y-1.5 text-sm font-semibold text-slate-700">
              Nova senha
              <input type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={password} onChange={e => setPassword(e.target.value)} className="min-h-12 w-full rounded-xl border border-slate-200 px-3 font-normal outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" />
              <span className="block text-xs font-normal text-slate-500">Use de 12 a 128 caracteres.</span>
            </label>
            <label className="block space-y-1.5 text-sm font-semibold text-slate-700">
              Confirmar senha
              <input type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={confirmation} onChange={e => setConfirmation(e.target.value)} className="min-h-12 w-full rounded-xl border border-slate-200 px-3 font-normal outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" />
            </label>
            <button type="submit" disabled={loading} className="min-h-12 w-full rounded-xl bg-indigo-600 px-4 text-sm font-bold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">
              {loading ? "Ativando..." : "Criar senha e ativar acesso"}
            </button>
          </form>
        )}
        <p className="mt-6 text-center text-xs text-slate-400">O convite é individual, expira em 48 horas e só pode ser usado uma vez.</p>
      </section>
    </main>
  );
}
