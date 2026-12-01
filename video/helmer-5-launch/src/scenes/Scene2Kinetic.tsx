import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Atmosphere } from '../components/Atmosphere';
import { KineticWords } from '../components/KineticText';
import { EASE, FONT_FAMILY, PALETTE, clamp } from '../theme';

interface BeatConfig {
  tag: string;
  words: string[];
  highlightIndex: number;
  start: number;
  end: number;
}

const BEATS: BeatConfig[] = [
  {
    tag: '01 / REASONING',
    words: ['Think', 'deeper.'],
    highlightIndex: 1,
    start: 10,
    end: 118,
  },
  {
    tag: '02 / EXECUTION',
    words: ['Build', 'faster.'],
    highlightIndex: 1,
    start: 118,
    end: 226,
  },
  {
    tag: '03 / PRECISION',
    words: ['Decide', 'with', 'clarity.'],
    highlightIndex: 2,
    start: 226,
    end: 348,
  },
];

/**
 * Scene 2: Kinetic Typography Choreography (4.4s - 10.25s | 350 local frames)
 * High-contrast editorial kinetic beats with optical tracking and graphite rules.
 */
export const Scene2Kinetic: React.FC = () => {
  const frame = useCurrentFrame();

  const enterOpacity = clamp(frame, [0, 22], [0, 1], EASE.outQuint);
  const exitOpacity = clamp(frame, [315, 348], [1, 0], EASE.inOutCubic);

  // Subtle horizontal progress indicator along the lower third
  const progressBarPct = clamp(frame, [10, 335], [0, 100], EASE.linear);

  return (
    <AbsoluteFill style={{ opacity: enterOpacity * exitOpacity }}>
      <Atmosphere
        navyIntensity={0.62}
        gridOpacity={0.05}
        navyPositionX={65}
        navyPositionY={48}
      />

      {/* Precision architectural framing hairlines */}
      <div
        style={{
          position: 'absolute',
          top: 150,
          left: 220,
          right: 220,
          height: 1.5,
          background: `linear-gradient(90deg, transparent 0%, ${PALETTE.graphite700} 20%, ${PALETTE.graphite700} 80%, transparent 100%)`,
          opacity: 0.55,
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: 150,
          left: 220,
          right: 220,
          height: 1.5,
          background: `linear-gradient(90deg, transparent 0%, ${PALETTE.graphite700} 20%, ${PALETTE.graphite700} 80%, transparent 100%)`,
          opacity: 0.55,
        }}
      />

      {BEATS.map((beat) => {
        if (frame < beat.start - 4 || frame > beat.end + 12) {
          return null;
        }
        const local = frame - beat.start;
        const duration = beat.end - beat.start;
        const beatExit = clamp(local, [duration - 22, duration], [1, 0], EASE.inOutCubic);
        const beatExitY = clamp(local, [duration - 22, duration], [0, -44], EASE.inOutCubic);
        const tagOpacity = clamp(local, [4, 26], [0, 1], EASE.outQuint);
        const scale = clamp(local, [0, duration], [0.985, 1.025], EASE.linear);

        return (
          <AbsoluteFill
            key={beat.tag}
            style={{
              justifyContent: 'center',
              alignItems: 'center',
              opacity: beatExit,
              transform: `translate3d(0, ${beatExitY}px, 0) scale(${scale})`,
            }}
          >
            <div
              style={{
                fontFamily: FONT_FAMILY,
                fontSize: 32,
                fontWeight: 500,
                color: PALETTE.graphite400,
                letterSpacing: '0.32em',
                marginBottom: 42,
                opacity: tagOpacity,
              }}
            >
              {beat.tag}
            </div>

            <KineticWords
              words={beat.words}
              frame={local}
              startFrame={4}
              staggerFrames={9}
              wordDuration={36}
              fontSize={228}
              fontWeight={300}
              highlightIndex={beat.highlightIndex}
              highlightWeight={600}
              color={PALETTE.graphite300}
              highlightColor={PALETTE.white}
              gap={56}
            />
          </AbsoluteFill>
        );
      })}

      {/* Minimalist timeline bar */}
      <div
        style={{
          position: 'absolute',
          bottom: 149,
          left: 220,
          width: `calc((100% - 440px) * ${progressBarPct / 100})`,
          height: 3,
          background: `linear-gradient(90deg, ${PALETTE.navy700}, ${PALETTE.ice})`,
          boxShadow: '0 0 22px rgba(44, 99, 196, 0.75)',
        }}
      />
    </AbsoluteFill>
  );
};
