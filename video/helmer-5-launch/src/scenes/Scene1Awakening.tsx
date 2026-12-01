import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Atmosphere } from '../components/Atmosphere';
import { KineticWords } from '../components/KineticText';
import { EASE, FONT_FAMILY, PALETTE, clamp } from '../theme';

/**
 * Scene 1: Awakening / The Horizon (0.0s - 4.75s | 285 local frames)
 * A razor-sharp horizontal light filament ignites in pure obsidian darkness,
 * unveiling the opening kinetic statement in crisp Inter typography.
 */
export const Scene1Awakening: React.FC = () => {
  const frame = useCurrentFrame();

  // Horizontal filament expansion
  const lineWidthPct = clamp(frame, [8, 92], [0, 56], EASE.outExpo);
  const lineOpacity =
    clamp(frame, [6, 32], [0, 1], EASE.outQuint) *
    clamp(frame, [225, 275], [1, 0], EASE.inOutCubic);

  // Subtle Z-axis camera push
  const scale = clamp(frame, [0, 285], [0.97, 1.04], EASE.linear);

  // Scene exit fade
  const exitOpacity = clamp(frame, [242, 280], [1, 0], EASE.inOutCubic);

  // Micro-eyebrow reveal
  const eyebrowOpacity = clamp(frame, [42, 84], [0, 1], EASE.outQuint);
  const eyebrowTracking = clamp(frame, [42, 110], [0.46, 0.34], EASE.outExpo);

  // Subtle sub-caption below filament
  const subOpacity = clamp(frame, [108, 152], [0, 1], EASE.outQuint);
  const subY = clamp(frame, [108, 158], [28, 0], EASE.outExpo);

  return (
    <AbsoluteFill style={{ opacity: exitOpacity }}>
      <Atmosphere
        navyIntensity={clamp(frame, [0, 130], [0.08, 0.52], EASE.outQuint)}
        gridOpacity={clamp(frame, [25, 110], [0, 0.045], EASE.outQuint)}
        navyPositionX={50}
        navyPositionY={54}
      />

      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          transform: `scale(${scale})`,
        }}
      >
        {/* Eyebrow */}
        <div
          style={{
            fontFamily: FONT_FAMILY,
            fontSize: 34,
            fontWeight: 500,
            color: PALETTE.graphite300,
            letterSpacing: `${eyebrowTracking}em`,
            textTransform: 'uppercase',
            opacity: eyebrowOpacity,
            marginBottom: 46,
          }}
        >
          A NEW ERA OF STRATEGY
        </div>

        {/* Main kinetic headline */}
        <KineticWords
          words={['Intelligence,', 'distilled.']}
          frame={frame}
          startFrame={56}
          staggerFrames={14}
          wordDuration={48}
          fontSize={192}
          fontWeight={300}
          highlightIndex={1}
          highlightWeight={600}
          color={PALETTE.graphite200}
          highlightColor={PALETTE.white}
          gap={46}
        />

        {/* Specular Horizon Filament */}
        <div
          style={{
            position: 'relative',
            width: `${lineWidthPct}%`,
            height: 3,
            marginTop: 54,
            marginBottom: 52,
            opacity: lineOpacity,
            background: `linear-gradient(90deg, rgba(255,255,255,0) 0%, ${PALETTE.navyGlow} 22%, ${PALETTE.white} 50%, ${PALETTE.navyGlow} 78%, rgba(255,255,255,0) 100%)`,
            boxShadow: '0 0 36px rgba(44, 99, 196, 0.7), 0 0 12px rgba(255, 255, 255, 0.55)',
          }}
        />

        {/* Sub-caption */}
        <div
          style={{
            fontFamily: FONT_FAMILY,
            fontSize: 44,
            fontWeight: 400,
            color: PALETTE.graphite400,
            letterSpacing: '-0.01em',
            opacity: subOpacity,
            transform: `translate3d(0, ${subY}px, 0)`,
          }}
        >
          Engineered for clarity at every scale.
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
