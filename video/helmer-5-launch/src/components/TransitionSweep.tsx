import React from 'react';
import { AbsoluteFill } from 'remotion';
import { EASE, PALETTE, clamp } from '../theme';

interface LightSweepProps {
  frame: number;
  startFrame: number;
  duration?: number;
  direction?: 'horizontal' | 'vertical';
  intensity?: number;
}

/**
 * Cinematic anamorphic specular light sweep used across scene transitions.
 */
export const LightSweep: React.FC<LightSweepProps> = ({
  frame,
  startFrame,
  duration = 38,
  direction = 'horizontal',
  intensity = 0.85,
}) => {
  if (frame < startFrame || frame > startFrame + duration) {
    return null;
  }

  const progress = clamp(frame, [startFrame, startFrame + duration], [0, 1], EASE.inOutQuart);
  const alpha = Math.sin(progress * Math.PI) * intensity;

  if (direction === 'vertical') {
    const yPct = -30 + progress * 160;
    return (
      <AbsoluteFill style={{ pointerEvents: 'none', overflow: 'hidden' }}>
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: `${yPct}%`,
            height: 260,
            transform: 'translateY(-50%)',
            background: `linear-gradient(180deg, rgba(13,33,73,0) 0%, rgba(31,75,153,${0.22 * alpha}) 35%, rgba(220,231,248,${0.48 * alpha}) 50%, rgba(31,75,153,${0.22 * alpha}) 65%, rgba(13,33,73,0) 100%)`,
            filter: 'blur(18px)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: '8%',
            right: '8%',
            top: `${yPct}%`,
            height: 3,
            transform: 'translateY(-50%)',
            background: `linear-gradient(90deg, rgba(255,255,255,0) 0%, ${PALETTE.white} 50%, rgba(255,255,255,0) 100%)`,
            opacity: alpha * 0.9,
          }}
        />
      </AbsoluteFill>
    );
  }

  const xPct = -25 + progress * 150;
  return (
    <AbsoluteFill style={{ pointerEvents: 'none', overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: `${xPct}%`,
          width: 420,
          transform: 'translateX(-50%) skewX(-14deg)',
          background: `linear-gradient(90deg, rgba(13,33,73,0) 0%, rgba(31,75,153,${0.25 * alpha}) 34%, rgba(220,231,248,${0.45 * alpha}) 50%, rgba(31,75,153,${0.25 * alpha}) 66%, rgba(13,33,73,0) 100%)`,
          filter: 'blur(26px)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: '6%',
          bottom: '6%',
          left: `${xPct}%`,
          width: 4,
          transform: 'translateX(-50%) skewX(-14deg)',
          background: `linear-gradient(180deg, rgba(255,255,255,0) 0%, ${PALETTE.white} 50%, rgba(255,255,255,0) 100%)`,
          opacity: alpha * 0.85,
        }}
      />
    </AbsoluteFill>
  );
};
