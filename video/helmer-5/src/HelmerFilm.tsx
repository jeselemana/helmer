import type {CSSProperties, ReactNode} from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';

const progress = (time: number, start: number, end: number) =>
  interpolate(time, [start, end], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.22, 0.68, 0.2, 1),
  });

const format = (value: number) => value.toFixed(3);
const silver = '#eef2f9';
const muted = '#a1adc0';
const metal = 'linear-gradient(171deg, #f5f8ff 9%, #b5c4dc 39%, #566984 57%, #b3c0d4 69%, #657589 83%)';
const centered: CSSProperties = {
  display: 'grid',
  placeItems: 'center',
};
const body: CSSProperties = {
  fontSize: 48,
  fontWeight: 460,
  letterSpacing: -0.7,
  color: muted,
};

function Atmosphere({time}: {time: number}) {
  const lightX = 51 + 22 * Math.sin(time * 0.21 - 0.7);
  return (
    <AbsoluteFill style={{
      background: `radial-gradient(ellipse at ${format(lightX)}% 47%, #172943 0%, #0d1728 36%, #070b13 68%, #040506 100%)`,
    }} />
  );
}

function Reveal({children, amount, size, color = silver}: {
  children: ReactNode;
  amount: number;
  size: number;
  color?: string;
}) {
  return (
    <div style={{
      overflow: 'hidden',
      fontSize: size,
      fontWeight: 645,
      letterSpacing: -size * 0.052,
      lineHeight: 1.12,
      color,
      paddingRight: size * 0.08,
    }}>
      <div style={{
        transform: `translateY(${format(107 * (1 - amount))}%)`,
        opacity: amount,
      }}>{children}</div>
    </div>
  );
}

function Opening({time}: {time: number}) {
  const intro = progress(time, 0.35, 1.8);
  const first = progress(time, 0.95, 2.65);
  const second = progress(time, 1.36, 3.15);
  const exit = progress(time, 3.55, 4.65);
  return (
    <AbsoluteFill style={{
      ...centered,
      opacity: (1 - exit) * 0.99,
      transform: `scale(${format(1 + exit * 0.055)})`,
    }}>
      <div style={{textAlign: 'center', transform: 'translateY(-25px)'}}>
        <div style={{
          ...body,
          opacity: intro,
          letterSpacing: 13,
          fontSize: 30,
          marginBottom: 58,
        }}>HELMER TƏQDİM EDİR</div>
        <Reveal size={300} amount={first}>Ritm</Reveal>
        <Reveal size={300} amount={second} color="#a6b8d3">dəyişir.</Reveal>
      </div>
    </AbsoluteFill>
  );
}

function Numeral({time}: {time: number}) {
  const enter = progress(time, 3.75, 6.2);
  const surface = progress(time, 4.75, 7.45);
  const exit = progress(time, 8.55, 9.85);
  const line = progress(time, 5.65, 8.45);
  const outline: CSSProperties = {
    position: 'absolute',
    inset: 0,
    ...centered,
    fontSize: 2140,
    fontWeight: 775,
    lineHeight: 1,
    letterSpacing: -125,
    paddingRight: 125,
    transform: 'translateY(-18px)',
  };
  return (
    <AbsoluteFill style={{opacity: enter * (1 - exit), overflow: 'hidden'}}>
      <AbsoluteFill style={{
        transform: `perspective(4400px) rotateY(${format(-24 + 21 * enter + 9 * line)}deg) scale(${format(1.22 - 0.29 * enter + exit * 0.1)})`,
      }}>
        {[38, 30, 22, 14, 6].map((depth) => (
          <div key={depth} style={{
            ...outline,
            transform: `translate(${depth}px, ${depth - 18}px)`,
            color: depth === 38 ? '#29384b' : '#121d2d',
            WebkitTextStroke: '2px #536780',
          }}>5</div>
        ))}
        <div style={{...outline, color: '#101725', WebkitTextStroke: '3px #a4b6d0'}}>5</div>
        <div style={{
          ...outline,
          color: 'transparent',
          backgroundImage: metal,
          backgroundSize: '100% 145%',
          backgroundPosition: `center ${format(20 + 55 * line)}%`,
          backgroundClip: 'text',
          clipPath: `inset(${format(91 * (1 - surface))}% 0 0)`,
        }}>5</div>
      </AbsoluteFill>
      <div style={{
        position: 'absolute',
        left: 264,
        right: 264,
        bottom: 251,
        height: 2,
        background: 'linear-gradient(90deg, #788ba6, #788ba600 31%, #788ba600 69%, #788ba6)',
        opacity: line * 0.68,
        transform: `scaleX(${format(0.72 + line * 0.28)})`,
      }} />
    </AbsoluteFill>
  );
}

const paneRows = [
  {label: 'Ask', lines: [79, 91, 65], accent: '#96b3db'},
  {label: 'Build', lines: [88, 72, 82], accent: '#b3bdd3'},
];

function Workspace({time}: {time: number}) {
  const enter = progress(time, 9.3, 10.45);
  const exit = progress(time, 15.8, 16.85);
  const spread = progress(time, 10.05, 12.25);
  return (
    <AbsoluteFill style={{opacity: enter * (1 - exit), ...centered}}>
      <div style={{position: 'absolute', top: 245, left: 310}}>
        <Reveal size={210} amount={progress(time, 9.5, 11.15)}>Paralel iş axını.</Reveal>
        <div style={{...body, marginTop: 44, opacity: progress(time, 10.7, 12.25)}}>
          Ask və Build yan-yana.
        </div>
      </div>
      <div style={{
        position: 'absolute', left: 310, right: 310, top: 880, height: 930,
        display: 'flex', gap: 30, perspective: 3800,
        transform: `translateY(${format(exit * -45)}px)`,
      }}>
        {paneRows.map(({label, lines, accent}, index) => {
          const direction = index === 0 ? -1 : 1;
          const open = progress(time, 10.1 + index * 0.22, 11.8 + index * 0.2);
          return (
            <div key={label} style={{
              position: 'relative', flex: 1, overflow: 'hidden',
              border: '3px solid #637895', borderRadius: 46,
              background: 'linear-gradient(135deg, #1b2a40, #0c1421 56%, #101a29)',
              boxShadow: '0 40px 66px #01040999, inset 0 1px 0 #b5c9e067',
              transform: `translateX(${format(-direction * 165 * (1 - spread))}px) translateY(${format((1 - open) * 130)}px) rotateY(${format(direction * (11 - spread * 8))}deg)`,
              opacity: open,
            }}>
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                height: 145, padding: '0 72px', borderBottom: '2px solid #40516a',
              }}>
                <span style={{fontSize: 62, fontWeight: 650, letterSpacing: -3}}>{label}</span>
                <div style={{display: 'flex', gap: 20}}>
                  {[0.4, 0.63, 1].map((opacity) => (
                    <span key={opacity} style={{width: 13, height: 13, borderRadius: 13, background: accent, opacity}} />
                  ))}
                </div>
              </div>
              <div style={{padding: '115px 76px 0'}}>
                {lines.map((width, row) => {
                  const write = progress(time, 11.45 + row * 0.42 + index * 0.3, 12.6 + row * 0.42 + index * 0.3);
                  return (
                    <div key={width} style={{
                      display: 'flex', alignItems: 'center', gap: 29, height: 111,
                      borderBottom: '2px solid #293950',
                    }}>
                      <span style={{width: 15, height: 15, opacity: write, background: accent, borderRadius: 4}} />
                      <span style={{width: `${width * write}%`, height: 12, borderRadius: 8,
                        background: `linear-gradient(90deg, ${accent}, #354966)`,
                        opacity: 0.78 - row * 0.13}} />
                    </div>
                  );
                })}
              </div>
              <div style={{
                position: 'absolute', left: 76, right: 76, bottom: 76, height: 100,
                border: '2px solid #3f536d', borderRadius: 24,
              }}>
                <div style={{
                  position: 'absolute', left: 26, bottom: 35, height: 25, width: 2,
                  background: accent,
                  opacity: progress(time, 13, 13.8) * (0.5 + 0.45 * Math.sin(time * 9)),
                }} />
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

function Intelligence({time}: {time: number}) {
  const enter = progress(time, 16.15, 17.4);
  const exit = progress(time, 22.25, 23.35);
  const sweep = progress(time, 16.1, 22.6);
  return (
    <AbsoluteFill style={{opacity: enter * (1 - exit), overflow: 'hidden'}}>
      <AbsoluteFill style={{maskImage: 'linear-gradient(90deg, transparent 18%, #000 49%)'}}>
        <AbsoluteFill style={{
          ...centered,
          transform: `translate(${format(422 - 130 * sweep)}px, ${format(85 - sweep * 45)}px) rotate(${format(-19 - sweep * 10)}deg)`,
        }}>
          {[0, 1, 2, 3, 4, 5, 6].map((ring) => (
            <div key={ring} style={{
              position: 'absolute',
              width: 1810 + ring * 156,
              height: 680 + ring * 117,
              border: `3px solid rgba(147, 176, 220, ${0.20 - 0.018 * ring})`,
              borderRadius: '50%',
              transform: `rotate(${ring * 4}deg)`,
            }} />
          ))}
        </AbsoluteFill>
      </AbsoluteFill>
      <div style={{position: 'absolute', left: 310, top: 609}}>
        <Reveal size={245} amount={progress(time, 16.55, 18.1)}>Daha dərin</Reveal>
        <Reveal size={245} amount={progress(time, 16.95, 18.7)} color="#b0c0da">düşüncə.</Reveal>
        <div style={{...body, marginTop: 78, opacity: progress(time, 18.65, 19.8)}}>
          Daha güclü süni intellekt modelləri.
        </div>
      </div>
    </AbsoluteFill>
  );
}

function Closing({time}: {time: number}) {
  const enter = progress(time, 22.7, 24.2);
  const title = progress(time, 23.28, 25.35);
  const light = progress(time, 24, 29.8);
  return (
    <AbsoluteFill style={{opacity: enter, ...centered}}>
      <div style={{
        position: 'absolute', width: 2960, height: 1300, borderRadius: '50%',
        background: 'radial-gradient(ellipse, #3d567a45, #18263c30 37%, transparent 70%)',
        transform: `scale(${format(0.91 + 0.09 * light)})`,
      }} />
      <div style={{position: 'relative', textAlign: 'center', marginTop: -46}}>
        <Reveal size={426} amount={title}>
          Helmer <span style={{color: 'transparent', background: metal, backgroundClip: 'text', letterSpacing: 0}}>5</span>
        </Reveal>
        <div style={{
          ...body,
          marginTop: 52,
          fontSize: 54,
          letterSpacing: -1.6,
          opacity: progress(time, 25.0, 26.45),
          transform: `translateY(${format(48 * (1 - progress(time, 25.0, 26.45)))}px)`,
        }}>İndi istifadənizdə.</div>
      </div>
    </AbsoluteFill>
  );
}

function LightSweep({time, start}: {time: number; start: number}) {
  const move = (time - start) / 0.9;
  return (
    <AbsoluteFill style={{opacity: Math.sin(Math.PI * move) * 0.69, overflow: 'hidden'}}>
      <div style={{
        position: 'absolute', top: -600, left: -1000 + move * 5740,
        height: 3380, width: 1030,
        transform: 'rotate(23deg)',
        background: 'linear-gradient(90deg, transparent, #6583ad50 49.7%, #afcaed9c 50%, #6583ad50 50.3%, transparent)',
      }} />
    </AbsoluteFill>
  );
}

const cuts = [3.85, 9.13, 15.97, 22.53];

export function HelmerFilm() {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const time = frame / fps;
  return (
    <AbsoluteFill style={{
      fontFamily: '"Inter Variable"', color: silver, backgroundColor: '#040506',
      fontSynthesis: 'none', overflow: 'hidden',
    }}>
      <Atmosphere time={time} />
      {time < 4.65 && <Opening time={time} />}
      {time >= 3.75 && time < 9.85 && <Numeral time={time} />}
      {time >= 9.3 && time < 16.85 && <Workspace time={time} />}
      {time >= 16.15 && time < 23.35 && <Intelligence time={time} />}
      {time >= 22.7 && <Closing time={time} />}
      {cuts.filter((start) => time >= start && time < start + 0.9).map((start) =>
        <LightSweep key={start} start={start} time={time} />,
      )}
      <AbsoluteFill style={{background: '#040506', opacity: 1 - progress(time, 0, 1.25)}} />
    </AbsoluteFill>
  );
}
