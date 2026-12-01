import { lerp } from "./design";

// Each folio is a cubic section through a bent sheet. Varying the section angle
// opens a fan in depth. The front edge of the last leaf becomes the wipe to paper.
export function Folios({
  time,
  x,
  y,
  scale = 1,
  angle = -16,
  spread = 1,
  dark = false,
  id = "f",
}: {
  time: number;
  x: number;
  y: number;
  scale?: number;
  angle?: number;
  spread?: number;
  dark?: boolean;
  id?: string;
}) {
  const tilt = Math.sin(time * 0.39) * 0.34,
    light = 48 + 13 * Math.sin(time * 0.31);
  const n = 73;
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle}) scale(${scale})`}>
      <defs>
        <linearGradient
          id={id + "face"}
          x1="0"
          y1="0"
          x2="1"
          y2=".24"
          gradientUnits="objectBoundingBox"
          gradientTransform="scale(1)"
        >
          <stop stopColor={dark ? "#17283f" : "#071222"} />
          <stop offset=".22" stopColor={dark ? "#405574" : "#22344c"} />
          <stop offset={light / 100} stopColor={dark ? "#cad2dc" : "#53657c"} />
          <stop offset=".73" stopColor={dark ? "#5e7088" : "#18263a"} />
          <stop offset="1" stopColor="#080e19" />
        </linearGradient>
        <linearGradient id={id + "edge"}>
          <stop stopColor="#29384c" />
          <stop offset=".25" stopColor="#a9b5c6" />
          <stop offset=".48" stopColor="#eef2f5" />
          <stop offset=".8" stopColor="#7688a2" />
          <stop offset="1" stopColor="#17263d" />
        </linearGradient>
      </defs>
      {Array.from({ length: n }, (_, i) => {
        const v = i / (n - 1),
          u = v - 0.5;
        const rot =
          lerp(-17, 18, v) * spread + Math.sin(v * 3.7 + time * 0.33) * 2.4;
        const k = spread * (u * 340),
          curl = (100 + 190 * v) * spread;
        const d = `M -650 ${38 + k * 0.23} C -405 ${53 + k * 0.31}, -250 ${-175 + k * 0.22 + tilt * 30}, -43 ${-111 + k * 0.48} C 158 ${-49 + k * 0.65}, 251 ${183 - curl * 0.64}, 401 ${138 - curl * 0.73} Q 521 ${117 - curl} 624 ${-103 - curl * 0.46} C 500 ${192 - curl * 0.45}, 390 ${259 - curl * 0.22}, 210 ${206 - curl * 0.13} C 19 ${140 + k * 0.17}, -148 ${-70 + k * 0.38}, -323 ${-11 + k * 0.25} Q -440 ${25 + k * 0.26} -650 ${38 + k * 0.23} Z`;
        return (
          <path
            key={i}
            d={d}
            transform={`translate(${u * 55 * spread} ${u * 240 * spread}) rotate(${rot})`}
            fill={`url(#${id}face)`}
            stroke={`url(#${id}edge)`}
            strokeWidth={i % 6 === 0 ? 1.65 : 1.04}
            strokeLinejoin="round"
          />
        );
      })}
    </g>
  );
}
