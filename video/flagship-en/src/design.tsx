import type { ReactNode } from "react";

export const ink = "#10151d",
  paper = "#f1f1ef",
  silver = "#e3e7ec",
  mist = "#aeb9c9",
  navy = "#101e34";
export const clamp = (n: number) => Math.min(1, Math.max(0, n));
export function phase(t: number, a: number, b: number) {
  const u = clamp((t - a) / (b - a));
  return u * u * u * (10 + u * (-15 + 6 * u));
}
export const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
export const pulse = (t: number, a: number, b: number, c: number, d: number) =>
  phase(t, a, b) * (1 - phase(t, c, d));
export function Type({
  x,
  y,
  size,
  children,
  color = silver,
  weight = 500,
  tracking,
  anchor = "start",
}: {
  x: number;
  y: number;
  size: number;
  children: ReactNode;
  color?: string;
  weight?: number;
  tracking?: number;
  anchor?: "start" | "middle" | "end";
}) {
  return (
    <text
      x={x}
      y={y}
      fill={color}
      fontSize={size}
      fontWeight={weight}
      letterSpacing={tracking ?? -size * 0.052}
      textAnchor={anchor}
    >
      {children}
    </text>
  );
}
// The five shutters realign pieces of the same line. At rest only one glyph run is painted.
export function Shutter({
  id,
  amount,
  x,
  y,
  size,
  children,
  color = silver,
  weight = 510,
}: {
  id: string;
  amount: number;
  x: number;
  y: number;
  size: number;
  children: string;
  color?: string;
  weight?: number;
}) {
  if (amount <= 0) return null;
  const text = (
    <Type x={x} y={y} size={size} color={color} weight={weight}>
      {children}
    </Type>
  );
  if (amount >= 0.9999) return text;
  const top = y - size * 0.86,
    step = (size * 1.16) / 5;
  return (
    <g>
      {Array.from({ length: 5 }, (_, i) => {
        const a = phase(amount, -0.04 + i * 0.052, 0.79 + i * 0.052);
        return (
          <g key={i}>
            <defs>
              <clipPath id={id + i}>
                <rect
                  x={0}
                  y={top + i * step}
                  width={1750}
                  height={step + 0.08}
                />
              </clipPath>
            </defs>
            <g clipPath={"url(#" + id + i + ")"} opacity={a}>
              <g
                transform={`translate(${(1 - a) * ((i % 2 ? 1 : -1) * size * 0.64)} ${(1 - a) * size * 0.12})`}
              >
                {text}
              </g>
            </g>
          </g>
        );
      })}
    </g>
  );
}
