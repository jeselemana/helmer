import { Folios } from "./Folios";
import {
  ink,
  paper,
  mist,
  silver,
  phase,
  lerp,
  Type,
  Shutter,
  pulse,
} from "./design";

const rule = "#c1c8cf",
  secondary = "#505e6d",
  accent = "#334d72";
function Line({
  x2,
  y = 0,
  x = 0,
  color = rule,
}: {
  x2: number;
  y?: number;
  x?: number;
  color?: string;
}) {
  return <path d={`M${x} ${y}H${x2}`} stroke={color} strokeWidth="1.3" />;
}
function Small({
  x,
  y,
  children,
  color = secondary,
}: {
  x: number;
  y: number;
  children: string;
  color?: string;
}) {
  return (
    <Type x={x} y={y} size={19} tracking={-0.38} weight={530} color={color}>
      {children}
    </Type>
  );
}
function Prompt({
  x,
  y,
  width,
  children,
}: {
  x: number;
  y: number;
  width: number;
  children: string;
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={width} height="62" rx="22" fill="#e3e7ea" />
      <Type
        x={width / 2}
        y={39}
        size={23}
        weight={465}
        anchor="middle"
        color={ink}
      >
        {children}
      </Type>
    </g>
  );
}
function AskDetail({ t }: { t: number }) {
  const move = phase(t, 16.5, 17.75),
    a = phase(t, 17.6, 18.36);
  return (
    <g>
      <Small x={44} y={54}>
        Ask
      </Small>
      <Type
        x={697}
        y={55}
        anchor="end"
        size={20}
        color={secondary}
        tracking={-0.4}
      >
        {move > 0.51 ? "Ask · Balanced" : "Ask · Fast"}
      </Type>
      <path
        d="m707 46 5 5 5-5"
        fill="none"
        stroke={secondary}
        strokeWidth="1.6"
      />
      <Line x={44} x2={726} y={79} />
      <Prompt x={164} y={111} width={560}>
        How should a roastery test wholesale demand?
      </Prompt>
      <g opacity={a}>
        <Type x={45} y={255} size={34} weight={525} color={ink}>
          Start with three cafés.
        </Type>
        <Type x={45} y={308} size={25} weight={420} color={secondary}>
          Offer each the same tasting flight.
        </Type>
        <Type x={45} y={343} size={25} weight={420} color={secondary}>
          Compare reorders after two weeks.
        </Type>
      </g>
      <g transform={`translate(44 ${405 + 9 * (1 - a)})`}>
        <rect width="682" height="87" rx="22" fill="#e6e9eb" />
        <Type x={24} y={52} size={23} color={ink}>
          Effort
        </Type>
        <line
          x1="225"
          x2="490"
          y1="43"
          y2="43"
          stroke="#b8c1ca"
          strokeWidth="3"
        />
        {[225, 313, 402, 490].map((cx) => (
          <circle key={cx} cx={cx} cy="43" r="3.5" fill="#758399" />
        ))}
        <circle cx={402 - 89 * move} cy="43" r="9.5" fill={ink} />
        <Type x={651} y={52} anchor="end" size={24} color={accent} weight={570}>
          {move > 0.51 ? "Balanced" : "Fast"}
        </Type>
      </g>
    </g>
  );
}
function BuildDetail({ t, w, split }: { t: number; w: number; split: number }) {
  const bg = phase(t, 29.4, 30.05),
    ready = phase(t, 39.9, 40.6);
  const row = (y: number, label: string, start: number, done: number) => {
    const on = phase(t, start, start + 0.65),
      end = phase(t, done, done + 0.55);
    return (
      <g>
        <circle
          cx="51"
          cy={y - 8}
          r="9"
          stroke={on > 0.1 ? accent : rule}
          fill={end > 0.5 ? accent : "none"}
          strokeWidth="1.8"
        />
        {end > 0.5 ? (
          <path
            d={`M46 ${y - 8}l3 3 6-7`}
            stroke="white"
            fill="none"
            strokeWidth="1.4"
          />
        ) : (
          <circle cx="51" cy={y - 8} r={4 * on} fill={accent} />
        )}
        <Type
          x={79}
          y={y}
          size={24}
          color={on > 0.25 ? ink : "#707a85"}
          weight={on > 0.25 ? 510 : 415}
        >
          {label}
        </Type>
      </g>
    );
  };
  return (
    <g>
      <Small x={43} y={54}>
        Build
      </Small>
      <Line x={43} x2={w - 43} y={79} />
      <Type x={43} y={150} size={38} weight={555} color={ink}>
        Wholesale pilot
      </Type>
      <Type x={44} y={199} size={23} weight={430} color={secondary}>
        Build a two-week plan for three cafés.
      </Type>
      <path d="M51 258V378" stroke={rule} fill="none" strokeWidth="1.4" />
      {row(269, "Assess the brief", 25.05, 27.0)}
      {row(326, "Generate strategy", 27.0, 37.55)}
      {row(384, "Validate the output", 37.55, 39.95)}
      <g transform="translate(42 435)">
        <rect
          width={w - 84}
          height="48"
          rx="11"
          fill={ready > 0.5 ? "#d8e3e7" : "#e3e7ea"}
        />
        <circle cx="23" cy="24" r="4" fill={accent} />
        <Type x={39} y={31} size={20} color={ink} tracking={-0.45}>
          {ready > 0.5
            ? "The Build result is ready."
            : bg > 0.5
              ? "Running in background"
              : t > 27
                ? "Continue in background"
                : "Brief assessment"}
        </Type>
      </g>
      <g opacity={split * ready}>
        <Type x={43} y={508} size={17} color={secondary} tracking={-0.24}>
          Saved to your Strategy Archive
        </Type>
      </g>
    </g>
  );
}
function ParallelAsk({ t }: { t: number }) {
  const reply = phase(t, 35.97, 36.7),
    follow = phase(t, 37.18, 38.15),
    done = phase(t, 39.95, 40.65);
  return (
    <g>
      <Small x={36} y={54}>
        Ask
      </Small>
      <Line x={36} x2={570} y={79} />
      <g opacity={1 - phase(t, 34, 34.52)}>
        <Type x={38} y={231} size={32} color={ink}>
          Ask a question
        </Type>
        <Type x={38} y={279} size={21} color={secondary}>
          Explore an idea or ask about the work in Build.
        </Type>
      </g>
      <g opacity={phase(t, 34.26, 35)}>
        <Prompt x={86} y={111} width={482}>
          What would make a café reorder?
        </Prompt>
      </g>
      <g opacity={reply}>
        <Type x={38} y={242} size={29} weight={530} color={ink}>
          Consistency at the bar.
        </Type>
        <Type x={38} y={287} size={23} color={secondary} weight={430}>
          Ask baristas to score each delivery
        </Type>
        <Type x={38} y={319} size={23} color={secondary} weight={430}>
          on taste, dial-in time, and waste.
        </Type>
      </g>
      <g opacity={follow}>
        <Line x={38} x2={568} y={385} />
        <circle cx="45" cy="424" r="5" fill={accent} />
        <Type x={62} y={431} size={22} color={ink}>
          Following Build
        </Type>
        <Type x={38} y={473} size={21} color={secondary}>
          {done > 0.5
            ? "The Build result is ready."
            : "Build is validating the structured output."}
        </Type>
      </g>
    </g>
  );
}
export function Workspace({ t }: { t: number }) {
  const arrive = phase(t, 13.03, 14.86),
    switchMode = phase(t, 22.52, 23.85),
    split = phase(t, 31.66, 34.03),
    out = phase(t, 42.05, 43.45);
  const left = lerp(657, 115, split),
    top = lerp(176, 250, split),
    width = lerp(786, 1370, split);
  const divider = 606 * split,
    buildWidth = width - divider;
  const panelX = left + (1 - arrive) * 320;
  return (
    <g>
      <defs>
        <clipPath id="sheetClip">
          <path
            d={`M${-450 + 2050 * arrive} 0h-2250v900h${1960 + 290 * arrive}Z`}
          />
        </clipPath>
        <clipPath id="outerPanel">
          <rect width={width} height="526" rx="18" />
        </clipPath>
        <clipPath id="leftSplit">
          <rect width={divider} height="526" />
        </clipPath>
        <clipPath id="panelIn">
          <rect width="790" height="526" />
        </clipPath>
        <linearGradient id="field" x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#0b111c" />
          <stop offset=".62" stopColor="#132339" />
          <stop offset="1" stopColor="#22354e" />
        </linearGradient>
      </defs>
      <g clipPath="url(#sheetClip)">
        <rect width="1600" height="900" fill="url(#field)" />
        <g opacity={0.95 - 0.62 * split}>
          <Folios
            time={t * 0.6}
            x={780 - 350 * split}
            y={968 + 165 * split}
            scale={1.38}
            angle={-13 - 14 * switchMode}
            spread={0.91}
            id="deskfolio"
          />
        </g>
        <g opacity={1 - phase(t, 31.58, 32.45)}>
          <g opacity={1 - phase(t, 22.34, 22.99)}>
            <Shutter
              x={77}
              y={430}
              size={159}
              amount={phase(t, 13.4, 15.2)}
              id="ask"
            >
              Ask.
            </Shutter>
            <g opacity={phase(t, 14.38, 15.69)}>
              <Type x={86} y={506} size={40} color={silver}>
                Intelligence at your
              </Type>
              <Type x={86} y={555} size={40} color={silver}>
                fingertips.
              </Type>
            </g>
          </g>
          <g opacity={phase(t, 23.03, 23.8)}>
            <Shutter x={77} y={430} size={157} amount={switchMode} id="build">
              Build.
            </Shutter>
            <Type x={86} y={514} size={40} color={silver}>
              From intent to execution.
            </Type>
          </g>
        </g>
        <g opacity={split}>
          <g opacity={1 - phase(t, 37.4, 37.98)}>
            <Shutter
              x={106}
              y={182}
              size={91}
              amount={phase(t, 32.14, 33.95)}
              id="parallel"
            >
              Built for parallel work.
            </Shutter>
          </g>
          <Shutter
            x={107}
            y={184}
            size={87}
            amount={phase(t, 37.85, 39.2)}
            id="keep"
          >
            Keep thinking. Keep building.
          </Shutter>
        </g>
        <g transform={`translate(${panelX} ${top + 37 * (1 - arrive)})`}>
          <rect
            x="8"
            y="11"
            width={width}
            height="526"
            rx="18"
            fill="#070d17"
            opacity=".35"
          />
          <g clipPath="url(#outerPanel)">
            <rect width={width} height="526" fill={paper} />
            {split > 0.001 ? (
              <g clipPath="url(#leftSplit)">
                <g transform={`translate(${-165 * (1 - split)} 0)`}>
                  <ParallelAsk t={t} />
                </g>
              </g>
            ) : null}
            <g transform={`translate(${divider} 0)`}>
              <rect width={buildWidth} height="526" fill={paper} />
              <g clipPath="url(#panelIn)">
                {switchMode < 1 ? (
                  <g transform={`translate(0 ${-526 * switchMode})`}>
                    <AskDetail t={t} />
                  </g>
                ) : null}
                {switchMode > 0 ? (
                  <g transform={`translate(0 ${526 * (1 - switchMode)})`}>
                    <BuildDetail t={t} w={buildWidth} split={split} />
                  </g>
                ) : null}
              </g>
            </g>
            {split > 0.001 ? (
              <g opacity={split}>
                <line
                  x1={divider}
                  x2={divider}
                  y1="0"
                  y2="526"
                  stroke={rule}
                  strokeWidth="2"
                />
                <rect
                  x={divider - 3}
                  y="232"
                  width="6"
                  height="55"
                  rx="3"
                  fill="#9da8b5"
                />
              </g>
            ) : null}
          </g>
          <g opacity={phase(t, 32.95, 34.02)}>
            <circle cx="8" cy="564" r="4.5" fill={mist} />
            <Type x={25} y={571} size={20} weight={475} tracking={-0.5}>
              Context linked
            </Type>
            <Type
              x={width}
              y={571}
              anchor="end"
              size={20}
              color={mist}
              tracking={-0.5}
            >
              Split View
            </Type>
          </g>
        </g>
      </g>
      {out > 0 ? (
        <path
          d={`M 0 ${900 - 1500 * out} Q 800 ${1020 - 1450 * out} 1600 ${782 - 1450 * out} V900 H0Z`}
          fill="#07101d"
        />
      ) : null}
    </g>
  );
}
