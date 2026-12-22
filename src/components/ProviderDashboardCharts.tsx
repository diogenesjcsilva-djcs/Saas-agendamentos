/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import Card from "./ui/Card.js";
import EmptyState from "./ui/EmptyState.js";
import { getTenantPalette } from "../theme/tenant.js";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";

interface RevenueData {
  name: string;
  "Faturamento (R$)": number;
  "Agendamentos": number;
}

interface TrendData {
  date: string;
  count: number;
  faturamento: number;
}

interface ProviderDashboardChartsProps {
  revenueData: RevenueData[];
  trendData: TrendData[];
  themeColor?: string;
}

const CHART_GRID = "#e5e7eb";
const CHART_AXIS = "#9ca3af";
const CHART_SERIES_SECONDARY = "#64748b";
const CHART_TOOLTIP = { backgroundColor: "#ffffff", border: "1px solid #e5e7eb" };

export default function ProviderDashboardCharts({
  revenueData,
  trendData,
  themeColor
}: ProviderDashboardChartsProps) {
  const accentColor = getTenantPalette(themeColor).accent;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <Card padding="lg" elevation="none" className="space-y-4">
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">Faturamento por Categoria</h4>
        {revenueData.length === 0 ? (
          <EmptyState size="xs" bordered={false}>Crie serviços para popular o gráfico.</EmptyState>
        ) : (
          <div className="h-64 text-2xs">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={revenueData}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} />
                <XAxis dataKey="name" stroke={CHART_AXIS} />
                <YAxis stroke={CHART_AXIS} />
                <Tooltip contentStyle={CHART_TOOLTIP} labelStyle={{ color: "#111827" }} />
                <Bar dataKey="Faturamento (R$)" fill={accentColor} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      <Card padding="lg" elevation="none" className="space-y-4">
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">Agendamentos nos Últimos 7 Dias</h4>
        <div className="h-64 text-2xs">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={trendData}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} />
              <XAxis dataKey="date" stroke={CHART_AXIS} />
              <YAxis stroke={CHART_AXIS} />
              <Tooltip contentStyle={CHART_TOOLTIP} labelStyle={{ color: "#111827" }} />
              <Area type="monotone" dataKey="faturamento" name="Faturamento (R$)" stroke={accentColor} fill={accentColor} fillOpacity={0.1} />
              <Area type="monotone" dataKey="count" name="Agendamentos" stroke={CHART_SERIES_SECONDARY} fill={CHART_SERIES_SECONDARY} fillOpacity={0.1} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </div>
  );
}
