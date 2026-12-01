import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { PALETTE, VIDEO_HEIGHT, VIDEO_WIDTH } from '../theme';

interface AtmosphereProps {
  navyIntensity?: number;
  gridOpacity?: number;
  navyPositionX?: number; // percentage 0..100
  navyPositionY?: number; // percentage 0..100
}

export const Atmosphere: React.FC<AtmosphereProps> = ({
  navyIntensity = 0.55,
  gridOpacity = 0.04,
  navyPositionX = 72,
  navyPositionY = 58,
}) => {
  const frame = useCurrentFrame();

  // Gentle organic breathing of the midnight navy atmospheric field
  const driftX = Math.sin(frame * 0.012) * 3.5;
  const driftY = Math.cos(frame * 0.009) * 2.5;
  const breathe = 1 + Math.sin(frame * 0.018) * 0.06;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: PALETTE.void,
        overflow: 'hidden',
      }}
    >
      {/* Primary Midnight Navy atmospheric light field */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: `radial-gradient(ellipse ${68 * breathe}% ${62 * breathe}% at ${navyPositionX + driftX}% ${navyPositionY + driftY}%, rgba(21, 52, 110, ${0.55 * navyIntensity}) 0%, rgba(8, 21, 48, ${0.38 * navyIntensity}) 42%, rgba(4, 5, 8, 0) 76%)`,
        }}
      />

      {/* Secondary Graphite rim ambient fill */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: `radial-gradient(ellipse 52% 46% at ${24 - driftX * 0.6}% ${34 + driftY * 0.6}%, rgba(32, 38, 50, ${0.32 * navyIntensity}) 0%, rgba(0, 0, 0, 0) 70%)`,
        }}
      />

      {/* Subtle architectural 4K hairline grid */}
      {gridOpacity > 0 && (
        <svg
          width={VIDEO_WIDTH}
          height={VIDEO_HEIGHT}
          viewBox={`0 0 ${VIDEO_WIDTH} ${VIDEO_HEIGHT}`}
          style={{
            position: 'absolute',
            inset: 0,
            opacity: gridOpacity,
          }}
        >
          <defs>
            <pattern
              id="helmer-grid"
              width="240"
              height="240"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 240 0 L 0 0 0 240"
                fill="none"
                stroke={PALETTE.graphite400}
                strokeWidth="1.5"
              />
            </pattern>
            <radialGradient id="grid-mask-grad" cx="50%" cy="50%" r="55%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
              <stop offset="65%" stopColor="#ffffff" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </radialGradient>
            <mask id="grid-fade-mask">
              <rect
                width={VIDEO_WIDTH}
                height={VIDEO_HEIGHT}
                fill="url(#grid-mask-grad)"
              />
            </mask>
          </defs>
          <rect
            width={VIDEO_WIDTH}
            height={VIDEO_HEIGHT}
            fill="url(#helmer-grid)"
            mask="url(#grid-fade-mask)"
          />
        </svg>
      )}

      {/* Cinema vignette */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'radial-gradient(ellipse 84% 80% at 50% 50%, rgba(0,0,0,0) 52%, rgba(0,0,0,0.72) 100%)',
          pointerEvents: 'none',
        }}
      />
    </AbsoluteFill>
  );
};
