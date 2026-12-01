import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Atmosphere } from '../components/Atmosphere';
import { KineticWords } from '../components/KineticText';
import { EASE, PALETTE, VIDEO_HEIGHT, VIDEO_WIDTH, clamp } from '../theme';

/**
 * Scene 4: Precision Convergence (15.9s - 19.75s | 230 local frames)
 * Geometric optical aperture rings lock into focus, building tension before the
 * monumental "5" ignites.
 */
export const Scene4Precision: React.FC = () => {
  const frame = useCurrentFrame();

  const enterOpacity = clamp(frame, [0, 22], [0, 1], EASE.outQuint);
  const exitOpacity = clamp(frame, [195, 228], [1, 0], EASE.inOutCubic);

  // Concentric optical rings slowly contract and rotate like a precision lens
  const ringScale = clamp(frame, [0, 210], [1.22, 0.88], EASE.outExpo);
  const ringRotation = clamp(frame, [0, 230], [-14, 18], EASE.linear);
  const innerRotation = clamp(frame, [0, 230], [22, -24], EASE.linear);

  // Beat 1 -> Beat 2 crossfade
  const beat1Opacity =
    clamp(frame, [8, 30], [0, 1], EASE.outQuint) *
    clamp(frame, [96, 118], [1, 0], EASE.inOutCubic);
  const beat2Opacity =
    clamp(frame, [114, 136], [0, 1], EASE.outQuint) *
    clamp(frame, [192, 222], [1, 0], EASE.inOutCubic);

  // Final vertical light beam convergence triggering the Monumental 5 reveal
  const beamOpacity = clamp(frame, [175, 212], [0, 1], EASE.inOutQuart) *
    clamp(frame, [212, 230], [1, 0], EASE.outQuint);
  const beamWidth = clamp(frame, [175, 225], [320, 6], EASE.inOutQuart);

  return (
    <AbsoluteFill style={{ opacity: enterOpacity * exitOpacity }}>
      <Atmosphere
        navyIntensity={0.75}
        gridOpacity={0.03}
        navyPositionX={50}
        navyPositionY={50}
      />

      {/* Precision optical aperture SVG */}
      <svg
        width={VIDEO_WIDTH}
        height={VIDEO_HEIGHT}
        viewBox={`0 0 ${VIDEO_WIDTH} ${VIDEO_HEIGHT}`}
        style={{
          position: 'absolute',
          inset: 0,
          opacity: 0.85,
        }}
      >
        <g
          transform={`translate(${VIDEO_WIDTH / 2}, ${VIDEO_HEIGHT / 2}) scale(${ringScale})`}
        >
          {/* Outer hairline ring */}
          <circle
            r={820}
            fill="none"
            stroke={PALETTE.graphite500}
            strokeWidth={2.5}
            strokeDasharray="10 18"
            transform={`rotate(${ringRotation})`}
          />
          {/* Midnight navy luminous ring */}
          <circle
            r={660}
            fill="none"
            stroke={PALETTE.navyGlow}
            strokeWidth={3.5}
            strokeDasharray="420 140 120 140"
            transform={`rotate(${innerRotation})`}
            opacity={0.85}
          />
          {/* Inner precision ring */}
          <circle
            r={510}
            fill="none"
            stroke={PALETTE.graphite400}
            strokeWidth={2}
            opacity={0.55}
          />
          {/* Four cardinal crosshair ticks */}
          {[0, 90, 180, 270].map((deg) => (
            <line
              key={deg}
              x1={0}
              y1={-875}
              x2={0}
              y2={-805}
              stroke={PALETTE.graphite300}
              strokeWidth={2.5}
              transform={`rotate(${deg})`}
              opacity={0.7}
            />
          ))}
        </g>
      </svg>

      {/* Beat 1: One workspace. */}
      {frame < 124 && (
        <AbsoluteFill
          style={{
            justifyContent: 'center',
            alignItems: 'center',
            opacity: beat1Opacity,
          }}
        >
          <KineticWords
            words={['One', 'workspace.']}
            frame={frame}
            startFrame={10}
            staggerFrames={10}
            wordDuration={38}
            fontSize={196}
            fontWeight={300}
            highlightIndex={1}
            highlightWeight={600}
            color={PALETTE.graphite300}
            highlightColor={PALETTE.white}
            gap={48}
          />
        </AbsoluteFill>
      )}

      {/* Beat 2: Built for what's next. */}
      {frame >= 110 && (
        <AbsoluteFill
          style={{
            justifyContent: 'center',
            alignItems: 'center',
            opacity: beat2Opacity,
          }}
        >
          <KineticWords
            words={['Built', 'for', 'the', 'next', 'level.']}
            frame={frame}
            startFrame={114}
            staggerFrames={7}
            wordDuration={36}
            fontSize={164}
            fontWeight={300}
            highlightIndex={4}
            highlightWeight={600}
            color={PALETTE.graphite300}
            highlightColor={PALETTE.white}
            gap={38}
          />
        </AbsoluteFill>
      )}

      {/* Converging specular light column leading into the Monumental 5 */}
      {beamOpacity > 0 && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: '50%',
            width: beamWidth,
            transform: 'translateX(-50%)',
            opacity: beamOpacity,
            background: `linear-gradient(180deg, rgba(255,255,255,0) 0%, ${PALETTE.navyGlow} 25%, ${PALETTE.white} 50%, ${PALETTE.navyGlow} 75%, rgba(255,255,255,0) 100%)`,
            filter: 'blur(8px)',
          }}
        />
      )}
    </AbsoluteFill>
  );
};
