"use client";

import React from "react";
import {
  CartesianGrid,
  Line,
  LineChart as RechartsLineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export type DataLineChartPoint = Record<string, string | number>;

export type DataLineChartProps = {
  data: DataLineChartPoint[];
  /** Key in each point used for the x axis, e.g. "date". */
  xKey: string;
  /** Key in each point used for the line value, e.g. "value". */
  yKey: string;
  /** Accessible summary of what the chart shows. */
  label: string;
  height?: number;
  /** CSS color, defaults to the theme's primary token. */
  color?: string;
  formatValue?: (value: number) => string;
  className?: string;
};

export function DataLineChart({
  data,
  xKey,
  yKey,
  label,
  height = 260,
  color = "var(--primary)",
  formatValue,
  className,
}: DataLineChartProps) {
  return (
    <div role="img" aria-label={label} className={className} style={{ width: "100%", height }}>
      <ResponsiveContainer width="100%" height="100%">
        <RechartsLineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey={xKey} tickLine={false} axisLine={false} stroke="var(--muted-foreground)" fontSize={12} />
          <YAxis
            tickLine={false}
            axisLine={false}
            stroke="var(--muted-foreground)"
            fontSize={12}
            width={48}
            tickFormatter={formatValue ? (value: number) => formatValue(value) : undefined}
          />
          <Tooltip
            formatter={formatValue ? (value: number) => formatValue(value) : undefined}
            contentStyle={{ background: "var(--background)", border: "1px solid var(--border)", borderRadius: 8 }}
          />
          <Line type="monotone" dataKey={yKey} stroke={color} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
        </RechartsLineChart>
      </ResponsiveContainer>
    </div>
  );
}
