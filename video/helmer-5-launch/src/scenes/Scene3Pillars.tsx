import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Atmosphere } from '../components/Atmosphere';
import { MaskedText } from '../components/KineticText';
import { EASE, FONT_FAMILY, PALETTE, clamp } from '../theme';

interface Pillar {
  index: string;
  title: string;
  subtitle: string;
  detail: string;
}

const PILLARS: Pillar[] = [
  {
    index: '01',
    title: 'Ask',
    subtitle: 'Deep Reasoning',
    detail: 'Grounded web research and multi-step analytical synthesis in real time.',
  },
  {
    index: '02',
    title: 'Build',
    subtitle: 'Strategy Engine',
    detail: 'Transform raw business briefs into structured, versioned execution blueprints.',
  },
  {
    index: '03',
    title: 'Workspace',
    subtitle: 'Native Artifacts',
    detail: 'Export executive-grade Word, Excel, PowerPoint, and PDF deliverables instantly.',
  },
];

/**
 * Scene 3: Architectural Pillars Showcase (9.9s - 16.25s | 380 local frames)
 * Three minimalist obsidian-graphite glass monoliths with traveling specular highlight.
 */
export const Scene3Pillars: React.FC = () => {
  const frame = useCurrentFrame();

  const enterOpacity = clamp(frame, [0, 24], [0, 1], EASE.outQuint);
  const exitOpacity = clamp(frame, [340, 378], [1, 0], EASE.inOutCubic);
  const exitScale = clamp(frame, [330, 378], [1, 1.05], EASE.inOutCubic);

  // Active highlight sweeps smoothly across card 0 -> 1 -> 2
  const activeSweep = clamp(frame, [75, 295], [-0.4, 2.4], EASE.inOutCubic);

  return (
    <AbsoluteFill style={{ opacity: enterOpacity * exitOpacity }}>
      <Atmosphere
        navyIntensity={0.68}
        gridOpacity={0.045}
        navyPositionX={74}
        navyPositionY={62}
      />

      <AbsoluteFill
        style={{
          paddingLeft: 240,
          paddingRight: 240,
          paddingTop: 210,
          paddingBottom: 210,
          justifyContent: 'space-between',
          transform: `scale(${exitScale})`,
        }}
      >
        {/* Header block */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
          }}
        >
          <div>
            <div
              style={{
                fontFamily: FONT_FAMILY,
                fontSize: 30,
                fontWeight: 500,
                color: PALETTE.graphite400,
                letterSpacing: '0.32em',
                textTransform: 'uppercase',
                marginBottom: 20,
                opacity: clamp(frame, [8, 36], [0, 1], EASE.outQuint),
              }}
            >
              ARCHITECTURE
            </div>
            <MaskedText
              text="Three pillars. One unified mind."
              frame={frame}
              startFrame={14}
              duration={48}
              fontSize={106}
              fontWeight={500}
              color={PALETTE.white}
              letterSpacingFrom={0.01}
              letterSpacingTo={-0.032}
            />
          </div>

          <div
            style={{
              fontFamily: FONT_FAMILY,
              fontSize: 32,
              fontWeight: 400,
              color: PALETTE.graphite400,
              letterSpacing: '0.16em',
              opacity: clamp(frame, [28, 62], [0, 1], EASE.outQuint),
              paddingBottom: 22,
            }}
          >
            HELMER 5 / CORE
          </div>
        </div>

        {/* Three glass monolith cards */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            gap: 64,
            marginTop: 72,
            flex: 1,
            alignItems: 'stretch',
          }}
        >
          {PILLARS.map((pillar, idx) => {
            const cardStart = 34 + idx * 18;
            const p = clamp(frame, [cardStart, cardStart + 52], [0, 1], EASE.outExpo);
            const y = (1 - p) * 110;
            const cardOpacity = clamp(frame, [cardStart, cardStart + 28], [0, 1], EASE.outQuint);

            // Proximity to the sweeping light focus
            const focusDist = Math.abs(activeSweep - idx);
            const focusIntensity = Math.max(0, 1 - focusDist * 1.15);

            return (
              <div
                key={pillar.index}
                style={{
                  flex: 1,
                  position: 'relative',
                  borderRadius: 36,
                  padding: '84px 72px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  overflow: 'hidden',
                  opacity: cardOpacity,
                  transform: `translate3d(0, ${y - focusIntensity * 18}px, 0)`,
                  background: `linear-gradient(155deg, rgba(22, 26, 34, ${0.82 + focusIntensity * 0.14}) 0%, rgba(10, 14, 24, 0.94) 58%, rgba(13, 33, 73, ${0.32 + focusIntensity * 0.48}) 100%)`,
                  border: `2px solid rgba(${120 + focusIntensity * 110}, ${142 + focusIntensity * 95}, ${180 + focusIntensity * 75}, ${0.22 + focusIntensity * 0.55})`,
                  boxShadow:
                    focusIntensity > 0.05
                      ? `0 40px 120px rgba(8, 21, 48, ${0.55 * focusIntensity}), inset 0 1px 0 rgba(255, 255, 255, ${0.28 * focusIntensity})`
                      : '0 24px 70px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
                }}
              >
                {/* Top specular edge highlight */}
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: '12%',
                    right: '12%',
                    height: 3,
                    background: `linear-gradient(90deg, transparent, rgba(220, 231, 248, ${0.25 + focusIntensity * 0.75}), transparent)`,
                  }}
                />

                {/* Index & subtle indicator dot */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span
                    style={{
                      fontFamily: FONT_FAMILY,
                      fontSize: 34,
                      fontWeight: 500,
                      color: focusIntensity > 0.3 ? PALETTE.ice : PALETTE.graphite400,
                      letterSpacing: '0.2em',
                    }}
                  >
                    {pillar.index}
                  </span>
                  <div
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: '50%',
                      backgroundColor:
                        focusIntensity > 0.3 ? PALETTE.white : PALETTE.graphite700,
                      boxShadow:
                        focusIntensity > 0.3
                          ? `0 0 28px ${PALETTE.navyGlow}, 0 0 12px ${PALETTE.white}`
                          : 'none',
                    }}
                  />
                </div>

                {/* Architectural geometric emblem */}
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-start',
                    paddingTop: 24,
                    paddingBottom: 24,
                  }}
                >
                  <svg
                    width={220}
                    height={220}
                    viewBox="0 0 220 220"
                    style={{
                      opacity: 0.42 + focusIntensity * 0.58,
                    }}
                  >
                    {idx === 0 && (
                      /* Ask: Concentric reasoning aperture */
                      <g
                        fill="none"
                        stroke={focusIntensity > 0.3 ? PALETTE.ice : PALETTE.graphite400}
                        strokeWidth={2.5}
                      >
                        <circle cx="110" cy="110" r="88" strokeOpacity="0.35" />
                        <circle cx="110" cy="110" r="56" strokeOpacity="0.65" />
                        <circle cx="110" cy="110" r="22" stroke={PALETTE.white} />
                        <line x1="110" y1="12" x2="110" y2="42" />
                        <line x1="110" y1="178" x2="110" y2="208" />
                        <line x1="12" y1="110" x2="42" y2="110" />
                        <line x1="178" y1="110" x2="208" y2="110" />
                      </g>
                    )}
                    {idx === 1 && (
                      /* Build: Layered architectural blueprint planes */
                      <g
                        fill="none"
                        stroke={focusIntensity > 0.3 ? PALETTE.ice : PALETTE.graphite400}
                        strokeWidth={2.5}
                      >
                        <polygon points="110,24 196,72 110,120 24,72" stroke={PALETTE.white} />
                        <polyline points="24,110 110,158 196,110" strokeOpacity="0.7" />
                        <polyline points="24,148 110,196 196,148" strokeOpacity="0.4" />
                      </g>
                    )}
                    {idx === 2 && (
                      /* Workspace: Precision modular grid */
                      <g
                        fill="none"
                        stroke={focusIntensity > 0.3 ? PALETTE.ice : PALETTE.graphite400}
                        strokeWidth={2.5}
                      >
                        <rect x="26" y="26" width="74" height="168" rx="12" stroke={PALETTE.white} />
                        <rect x="120" y="26" width="74" height="74" rx="12" strokeOpacity="0.7" />
                        <rect x="120" y="120" width="74" height="74" rx="12" strokeOpacity="0.45" />
                      </g>
                    )}
                  </svg>
                </div>

                {/* Title & description */}
                <div>
                  <div
                    style={{
                      fontFamily: FONT_FAMILY,
                      fontSize: 108,
                      fontWeight: 600,
                      color: PALETTE.white,
                      letterSpacing: '-0.035em',
                      lineHeight: 1.02,
                      marginBottom: 22,
                    }}
                  >
                    {pillar.title}
                  </div>
                  <div
                    style={{
                      fontFamily: FONT_FAMILY,
                      fontSize: 38,
                      fontWeight: 500,
                      color: PALETTE.ice,
                      letterSpacing: '-0.01em',
                      marginBottom: 30,
                      opacity: 0.72 + focusIntensity * 0.28,
                    }}
                  >
                    {pillar.subtitle}
                  </div>
                  <div
                    style={{
                      fontFamily: FONT_FAMILY,
                      fontSize: 36,
                      fontWeight: 400,
                      color: PALETTE.graphite300,
                      lineHeight: 1.48,
                    }}
                  >
                    {pillar.detail}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
