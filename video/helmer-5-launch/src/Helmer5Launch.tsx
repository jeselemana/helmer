import React from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame } from 'remotion';
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import { LightSweep } from './components/TransitionSweep';
import { Scene1Awakening } from './scenes/Scene1Awakening';
import { Scene2Kinetic } from './scenes/Scene2Kinetic';
import { Scene3Pillars } from './scenes/Scene3Pillars';
import { Scene4Precision } from './scenes/Scene4Precision';
import { Scene5MonumentalReveal } from './scenes/Scene5MonumentalReveal';
import { FONT_FAMILY, PALETTE } from './theme';

/**
 * Helmer 5 — 30-Second 4K 60fps Launch Film Master Composition
 *
 * Timeline (1800 frames @ 60 FPS):
 * - Scene 1 (0..285):     Awakening / The Horizon
 * - Scene 2 (265..615):   Kinetic Typography — Think / Build / Decide
 * - Scene 3 (595..975):   Three Pillars Architecture — Ask / Build / Workspace
 * - Scene 4 (955..1185):  Precision Convergence — Optical Aperture
 * - Scene 5+6 (1165..1800): Monumental "5" Reveal + "Helmer 5" Hero Lockup
 */
export const Helmer5Launch: React.FC = () => {
  const frame = useCurrentFrame();

  return (
    <AbsoluteFill
      style={{
        backgroundColor: PALETTE.void,
        fontFamily: FONT_FAMILY,
        WebkitFontSmoothing: 'antialiased',
        MozOsxFontSmoothing: 'grayscale',
        textRendering: 'geometricPrecision',
      }}
    >
      {/* Scene 1: 0.00s - 4.75s */}
      <Sequence from={0} durationInFrames={285}>
        <Scene1Awakening />
      </Sequence>

      {/* Scene 2: 4.42s - 10.25s */}
      <Sequence from={265} durationInFrames={350}>
        <Scene2Kinetic />
      </Sequence>

      {/* Scene 3: 9.92s - 16.25s */}
      <Sequence from={595} durationInFrames={380}>
        <Scene3Pillars />
      </Sequence>

      {/* Scene 4: 15.92s - 19.75s */}
      <Sequence from={955} durationInFrames={230}>
        <Scene4Precision />
      </Sequence>

      {/* Scene 5 & 6: 19.42s - 30.00s */}
      <Sequence from={1165} durationInFrames={635}>
        <Scene5MonumentalReveal />
      </Sequence>

      {/* Cinematic anamorphic light-sweep transitions between acts */}
      <LightSweep frame={frame} startFrame={255} duration={44} direction="horizontal" intensity={0.85} />
      <LightSweep frame={frame} startFrame={585} duration={44} direction="vertical" intensity={0.78} />
      <LightSweep frame={frame} startFrame={945} duration={42} direction="horizontal" intensity={0.82} />
      <LightSweep frame={frame} startFrame={1155} duration={48} direction="horizontal" intensity={0.95} />
    </AbsoluteFill>
  );
};
