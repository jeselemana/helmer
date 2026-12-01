import { Img, staticFile } from "remotion";
import { Folios } from "./Folios";
import {
  ink,
  paper,
  phase,
  pulse,
  Shutter,
  Type,
  mist,
  silver,
} from "./design";

export function Overture({ t }: { t: number }) {
  const open = phase(t, 0.12, 2.4),
    flight = phase(t, 4.8, 6.8),
    turn = phase(t, 8.8, 10.48),
    lift = phase(t, 12.3, 14.6);
  const x = 1110 + 135 * flight + 36 * turn,
    y = 748 - 191 * flight + 54 * turn;
  return (
    <g>
      <rect width="1600" height="900" fill="#05070a" />
      <g opacity={open}>
        <Folios
          time={t}
          x={x}
          y={y}
          scale={1.02 + 0.24 * flight + 0.32 * lift}
          angle={-25 + 37 * flight - 34 * turn}
          spread={0.28 + 0.92 * flight + 0.28 * turn}
        />
      </g>
      <g transform={`translate(0 ${-50 * flight})`} opacity={1 - flight}>
        <Shutter
          id="opening1"
          x={97}
          y={356}
          size={153}
          amount={phase(t, 0.42, 2.78)}
        >
          The pace
        </Shutter>
        <Shutter
          id="opening2"
          x={99}
          y={505}
          size={153}
          amount={phase(t, 0.8, 3.15)}
        >
          is changing.
        </Shutter>
      </g>
      <g opacity={pulse(t, 5.64, 6.48, 9.04, 9.75)}>
        <Shutter
          id="models1"
          x={92}
          y={258}
          size={113}
          amount={phase(t, 5.64, 6.82)}
        >
          More capable
        </Shutter>
        <Shutter
          id="models2"
          x={96}
          y={367}
          size={113}
          amount={phase(t, 5.82, 7.05)}
        >
          models.
        </Shutter>
      </g>
      <g opacity={1 - lift}>
        <Shutter
          id="ways1"
          x={94}
          y={272}
          size={120}
          amount={phase(t, 9.36, 10.53)}
        >
          More ways
        </Shutter>
        <Shutter
          id="ways2"
          x={94}
          y={389}
          size={120}
          amount={phase(t, 9.54, 10.74)}
        >
          to think.
        </Shutter>
      </g>
    </g>
  );
}

export function Horizon({ t }: { t: number }) {
  const h = phase(t, 42.2, 44.5),
    dive = phase(t, 48.35, 51.05);
  return (
    <g>
      <defs>
        <linearGradient id="horizon-paper" x2="1" y2=".65">
          <stop stopColor="#f2f1ed" />
          <stop offset=".61" stopColor="#dee2e5" />
          <stop offset="1" stopColor="#c5cdd5" />
        </linearGradient>
      </defs>
      <rect width="1600" height="900" fill="url(#horizon-paper)" />
      <g
        transform={`translate(0 417) scale(1 ${0.49 + 0.19 * dive}) translate(0 -417)`}
      >
        <Folios
          time={t - 39}
          x={805 + 85 * dive}
          y={461 - 15 * h - 38 * dive}
          scale={1.16 + 0.17 * h + 1.9 * dive}
          angle={-8 + 3 * h - 12 * dive}
          spread={0.03 + 1.18 * h}
          id="horiz"
          dark
        />
      </g>
      <g opacity={1 - phase(t, 48.22, 49.13)}>
        <Shutter
          id="met"
          x={82}
          y={161}
          size={100}
          color={ink}
          amount={phase(t, 43.12, 44.65)}
        >
          More intelligence.
        </Shutter>
        <Shutter
          id="pos"
          x={595}
          y={808}
          size={99}
          color={ink}
          amount={phase(t, 44.67, 46.11)}
        >
          More possibilities.
        </Shutter>
      </g>
    </g>
  );
}

// Bezier outlines reference the diagonal shoulder and long lower sweep of the campaign five.
const numeral =
  "M322 0 H763 L725 133 H421 L367 288 C438 259 508 248 572 258 C722 280 783 376 753 502 C712 679 529 780 299 777 C167 775 64 744 -30 700 L30 576 C126 622 228 647 337 643 C472 638 567 589 590 507 C608 445 572 398 500 389 C418 377 345 396 263 442 L165 391 Z";
export function Signature({ t }: { t: number }) {
  const settle = phase(t, 49.34, 52.55),
    finish = phase(t, 55.88, 57.7),
    travel = 1 - settle;
  const df = 42 * travel + 1;
  return (
    <g>
      <defs>
        <linearGradient id="five-surface" x1=".18" y1="0" x2=".67" y2="1">
          <stop stopColor="#e6ebf1" />
          <stop offset=".18" stopColor="#a5b0c1" />
          <stop offset=".39" stopColor="#394b65" />
          <stop offset=".57" stopColor="#101d31" />
          <stop offset=".8" stopColor="#172b49" />
          <stop offset="1" stopColor="#536c91" />
        </linearGradient>
        <linearGradient id="five-wall" x1="0" y1="0" x2="1" y2=".6">
          <stop stopColor="#0c1420" />
          <stop offset=".39" stopColor="#263850" />
          <stop offset=".71" stopColor="#5b6c83" />
          <stop offset="1" stopColor="#0c1522" />
        </linearGradient>
        <linearGradient id="engrave">
          <stop stopColor="#ced9e6" stopOpacity=".14" />
          <stop offset=".48" stopColor="#edf1f5" stopOpacity=".72" />
          <stop offset="1" stopColor="#a4b6d0" stopOpacity=".05" />
        </linearGradient>
        <clipPath id="intaglio">
          <path d={numeral} />
        </clipPath>
      </defs>
      <rect width="1600" height="900" fill="#05080d" />
      <g
        transform={`translate(${621 + 170 * travel + 280 * finish} ${57 - 255 * travel}) scale(${1.02 + 1.3 * travel + 0.25 * finish})`}
      >
        {Array.from({ length: 40 }, (_, i) => (
          <path
            key={i}
            d={numeral}
            transform={`translate(${(40 - i) * 1.37 + (40 - i) * df * 0.1} ${(40 - i) * 0.94})`}
            fill="url(#five-wall)"
            stroke={i % 3 === 0 ? "#91a1b5" : "#31415a"}
            strokeWidth=".9"
          />
        ))}
        <path
          d={numeral}
          fill="url(#five-surface)"
          stroke="#bac6d6"
          strokeWidth="1.4"
        />
        <g clipPath="url(#intaglio)">
          {Array.from({ length: 91 }, (_, i) => (
            <path
              key={i}
              d={`M -100 ${130 + i * 8} C 130 ${246 + i * 7}, 325 ${223 + i * 8}, 528 ${59 + i * 7} S 769 ${-15 + i * 11}, 900 ${-74 + i * 11}`}
              stroke="url(#engrave)"
              strokeWidth="1.05"
              fill="none"
            />
          ))}
        </g>
      </g>
      <g opacity={1 - finish}>
        <Shutter
          id="this"
          x={99}
          y={435}
          size={89}
          amount={phase(t, 51.45, 52.72)}
        >
          This is
        </Shutter>
        <Shutter
          id="helmer"
          x={94}
          y={541}
          size={121}
          amount={phase(t, 51.75, 53.13)}
        >
          Helmer 5.
        </Shutter>
      </g>
    </g>
  );
}
export function Close({ t }: { t: number }) {
  const a = phase(t, 56.5, 57.68);
  return (
    <g opacity={a}>
      <rect width="1600" height="900" fill={ink} />
      <g opacity={phase(t, 56.9, 57.85)}>
        <foreignObject x="558" y="325" width="98" height="98">
          <Img
            src={staticFile("helmer-mark.png")}
            style={{ width: 98, height: 98, borderRadius: 19 }}
          />
        </foreignObject>
        <Type x={679} y={412} size={109} weight={584} color={paper}>
          Helmer
        </Type>
        <Type
          x={800}
          y={503}
          anchor="middle"
          size={36}
          weight={430}
          tracking={-1.35}
          color={silver}
        >
          Intelligence, in one workspace.
        </Type>
        <Type
          x={800}
          y={765}
          anchor="middle"
          size={23}
          weight={460}
          tracking={-0.55}
          color={mist}
        >
          helmeros.com
        </Type>
      </g>
    </g>
  );
}
