import React from 'react';
import { EASE, PALETTE, VIDEO_HEIGHT, VIDEO_WIDTH, clamp } from '../theme';

interface MonumentalFiveProps {
  /** Local frame relative to when the Monumental 5 reveal begins */
  frame: number;
}

/**
 * Sculptural 4K monumental "5" inspired by the Helmer 5 keynote aesthetic.
 * 100% procedural SVG geometry with seamless obsidian fade-out on the left,
 * sculpted top horizontal bar + diagonal stem + sweeping midnight-navy belly,
 * and multi-pass animated specular rim-light illumination.
 */
export const MonumentalFive: React.FC<MonumentalFiveProps> = ({ frame }) => {
  const rimTraceProgress = clamp(frame, [0, 150], [0, 1], EASE.outExpo);
  const bodyFillOpacity = clamp(frame, [45, 185], [0, 1], EASE.outQuint);
  const navyGlowOpacity = clamp(frame, [35, 200], [0, 1], EASE.outQuint);
  const cameraScale = clamp(frame, [0, 380], [1.12, 1.0], EASE.outExpo);
  const cameraShiftX = clamp(frame, [0, 380], [72, 0], EASE.outExpo);
  const cameraShiftY = clamp(frame, [0, 380], [28, 0], EASE.outExpo);

  const shimmerPhase = Math.sin(frame * 0.028);
  const shimmerPhase2 = Math.cos(frame * 0.021);
  const rimPulse = 0.88 + shimmerPhase * 0.12;

  // Two clean, non-intersecting sculptural layers for true 3D depth:
  // 1) Upper top horizontal bar + angled diagonal stem (sits cleanly behind the belly crest)
  const upperStemPath = [
    'M 3960 -40',
    'L 2065 -40',
    'L 1550 1050',
    'L 2150 860',
    'L 2465 268',
    'L 3960 218',
    'Z',
  ].join(' ');

  // 2) Sweeping sculpted belly torus (arches cleanly over the stem shoulder with zero self-intersection)
  const lowerBellyPath = [
    'M 1575 958',
    'C 1995 765, 2495 648, 2980 662',
    'C 3560 676, 3945 1005, 3910 1485',
    'C 3876 1950, 3440 2265, 2740 2275',
    'C 1940 2285, 1120 2210, 180 2320',
    'L 180 1835',
    'C 960 1665, 1820 1585, 2560 1525',
    'C 2955 1492, 3145 1375, 3118 1192',
    'C 3090 1000, 2815 940, 2395 1008',
    'C 2085 1058, 1795 1135, 1510 1235',
    'Z',
  ].join(' ');

  // Signature specular rim light paths matching the sculpted edges of the "5"
  const upperStemRimPath = 'M 2065 -35 L 1605 948';
  const topBarBottomRimPath = 'M 3940 218 L 2465 268 L 2225 745';
  const bellyCrestRimPath =
    'M 1598 950 C 2000 765, 2495 648, 2980 662 C 3530 678, 3895 960, 3912 1415';
  const lowerHorizonRimPath =
    'M 320 1808 C 1060 1650, 1860 1578, 2568 1524 C 2962 1492, 3150 1372, 3122 1190';
  const outerLowerGlowPath =
    'M 3902 1465 C 3868 1938, 3425 2248, 2720 2260 C 2160 2268, 1540 2225, 860 2265';

  const stemLen = 1180;
  const topBarLen = 2050;
  const crestLen = 2900;
  const lowerLen = 3150;
  const outerLen = 3350;

  const stemDash = stemLen * (1 - clamp(frame, [0, 95], [0, 1], EASE.outExpo));
  const topBarDash = topBarLen * (1 - clamp(frame, [10, 115], [0, 1], EASE.outExpo));
  const crestDash = crestLen * (1 - clamp(frame, [16, 138], [0, 1], EASE.outExpo));
  const lowerDash = lowerLen * (1 - clamp(frame, [28, 155], [0, 1], EASE.outExpo));
  const outerDash = outerLen * (1 - clamp(frame, [48, 185], [0, 1], EASE.outExpo));

  const sweepOffset = clamp(frame, [0, 240], [-15, 85], EASE.outQuint) + shimmerPhase * 7;

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        transform: `translate3d(${cameraShiftX}px, ${cameraShiftY}px, 0) scale(${cameraScale})`,
        transformOrigin: '62% 52%',
        willChange: 'transform',
      }}
    >
      {/* Deep Midnight Navy volumetric atmosphere behind the right & lower curve */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          opacity: navyGlowOpacity,
          background: `
            radial-gradient(ellipse 54% 50% at ${78 + shimmerPhase * 1.5}% ${74 + shimmerPhase2 * 1.5}%, rgba(31, 75, 153, 0.78) 0%, rgba(13, 33, 73, 0.45) 38%, rgba(4, 11, 26, 0) 74%),
            radial-gradient(ellipse 36% 34% at ${54 - shimmerPhase * 1.2}% ${18}%, rgba(180, 190, 208, 0.18) 0%, rgba(16, 19, 25, 0) 66%)
          `,
        }}
      />

      <svg
        width={VIDEO_WIDTH}
        height={VIDEO_HEIGHT}
        viewBox={`0 0 ${VIDEO_WIDTH} ${VIDEO_HEIGHT}`}
        style={{
          position: 'absolute',
          inset: 0,
        }}
      >
        <defs>
          {/* Seamless left-to-right fade mask so the bottom-left tail dissolves smoothly into pure black */}
          <linearGradient id="left-obsidian-fade" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#000000" stopOpacity="0" />
            <stop offset="10%" stopColor="#000000" stopOpacity="0" />
            <stop offset="28%" stopColor="#ffffff" stopOpacity="0.88" />
            <stop offset="44%" stopColor="#ffffff" stopOpacity="1" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="1" />
          </linearGradient>
          <mask id="five-seamless-mask">
            <rect width={VIDEO_WIDTH} height={VIDEO_HEIGHT} fill="url(#left-obsidian-fade)" />
          </mask>

          {/* Sculptural metallic graphite + obsidian + midnight-navy body fill */}
          <linearGradient id="five-body-grad" x1="22%" y1="0%" x2="88%" y2="96%">
            <stop offset="0%" stopColor="#7C8698" stopOpacity="0.92" />
            <stop offset="14%" stopColor="#2B3240" stopOpacity="0.96" />
            <stop offset="36%" stopColor="#0B0F17" stopOpacity="0.99" />
            <stop offset="66%" stopColor="#0C1F46" stopOpacity="0.96" />
            <stop offset="87%" stopColor="#1C4696" stopOpacity="0.94" />
            <stop offset="100%" stopColor="#06122B" stopOpacity="0.98" />
          </linearGradient>

          {/* Soft volumetric shading inside the belly to sculpt a 3D rounded form */}
          <radialGradient id="five-belly-sculpt" cx="67%" cy="61%" r="48%">
            <stop offset="0%" stopColor="#020408" stopOpacity="0.96" />
            <stop offset="50%" stopColor="#0A1732" stopOpacity="0.58" />
            <stop offset="83%" stopColor="#2656B2" stopOpacity="0.38" />
            <stop offset="100%" stopColor="#DCE7F8" stopOpacity="0.24" />
          </radialGradient>

          {/* Specular rim gradients */}
          <linearGradient id="rim-stem-grad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
            <stop offset="48%" stopColor="#DCE7F8" stopOpacity="0.86" />
            <stop offset="100%" stopColor="#6D7687" stopOpacity="0.18" />
          </linearGradient>

          <linearGradient id="rim-topbar-grad" x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.82" />
            <stop offset="55%" stopColor="#B8C4D8" stopOpacity="0.58" />
            <stop offset="100%" stopColor="#2E3646" stopOpacity="0.08" />
          </linearGradient>

          <linearGradient
            id="rim-crest-grad"
            x1={`${Math.max(0, sweepOffset - 35)}%`}
            y1="20%"
            x2={`${Math.min(100, sweepOffset + 45)}%`}
            y2="80%"
          >
            <stop offset="0%" stopColor="#3B4559" stopOpacity="0.24" />
            <stop offset="38%" stopColor="#DCE7F8" stopOpacity="0.94" />
            <stop offset="52%" stopColor="#FFFFFF" stopOpacity="1" />
            <stop offset="72%" stopColor="#7A9EDB" stopOpacity="0.82" />
            <stop offset="100%" stopColor="#15346E" stopOpacity="0.22" />
          </linearGradient>

          <linearGradient id="rim-lower-grad" x1="14%" y1="88%" x2="88%" y2="55%">
            <stop offset="0%" stopColor="#0D2149" stopOpacity="0.0" />
            <stop offset="28%" stopColor="#DCE7F8" stopOpacity="0.9" />
            <stop offset="45%" stopColor="#FFFFFF" stopOpacity="1" />
            <stop offset="70%" stopColor="#9AB5E6" stopOpacity="0.68" />
            <stop offset="100%" stopColor="#0D2149" stopOpacity="0.08" />
          </linearGradient>

          <linearGradient id="rim-navy-outer" x1="100%" y1="45%" x2="25%" y2="100%">
            <stop offset="0%" stopColor="#1F4B99" stopOpacity="0.1" />
            <stop offset="45%" stopColor="#5B92F0" stopOpacity="0.92" />
            <stop offset="72%" stopColor="#DCE7F8" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#081530" stopOpacity="0.0" />
          </linearGradient>

          <filter id="glow-wide" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="46" />
          </filter>
          <filter id="glow-mid" x="-15%" y="-15%" width="130%" height="130%">
            <feGaussianBlur stdDeviation="16" />
          </filter>
          <filter id="glow-tight" x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation="4.5" />
          </filter>
        </defs>

        <g mask="url(#five-seamless-mask)">
          {/* 1. Sculpted monumental "5" body (layered for zero self-intersection & true 3D depth) */}
          <g opacity={bodyFillOpacity}>
            {/* Upper stem + top bar */}
            <path d={upperStemPath} fill="url(#five-body-grad)" />
            {/* Lower sculpted belly overlapping cleanly */}
            <path d={lowerBellyPath} fill="url(#five-body-grad)" />
            <path d={lowerBellyPath} fill="url(#five-belly-sculpt)" />
          </g>

          {/* 2. Wide Midnight-Navy & Ice atmospheric bloom */}
          <g opacity={0.78 * rimPulse} filter="url(#glow-wide)">
            <path
              d={upperStemRimPath}
              fill="none"
              stroke="#A8BEE3"
              strokeWidth="62"
              strokeLinecap="round"
              strokeDasharray={stemLen}
              strokeDashoffset={stemDash}
            />
            <path
              d={topBarBottomRimPath}
              fill="none"
              stroke="#7A89A3"
              strokeWidth="36"
              strokeLinecap="round"
              strokeDasharray={topBarLen}
              strokeDashoffset={topBarDash}
            />
            <path
              d={bellyCrestRimPath}
              fill="none"
              stroke="#2C63C4"
              strokeWidth="86"
              strokeLinecap="round"
              strokeDasharray={crestLen}
              strokeDashoffset={crestDash}
            />
            <path
              d={lowerHorizonRimPath}
              fill="none"
              stroke="#88ACE8"
              strokeWidth="78"
              strokeLinecap="round"
              strokeDasharray={lowerLen}
              strokeDashoffset={lowerDash}
            />
            <path
              d={outerLowerGlowPath}
              fill="none"
              stroke="#1F4B99"
              strokeWidth="96"
              strokeLinecap="round"
              strokeDasharray={outerLen}
              strokeDashoffset={outerDash}
            />
          </g>

          {/* 3. Medium silver-white halo */}
          <g opacity={0.92 * rimPulse} filter="url(#glow-mid)">
            <path
              d={upperStemRimPath}
              fill="none"
              stroke="url(#rim-stem-grad)"
              strokeWidth="22"
              strokeLinecap="round"
              strokeDasharray={stemLen}
              strokeDashoffset={stemDash}
            />
            <path
              d={topBarBottomRimPath}
              fill="none"
              stroke="url(#rim-topbar-grad)"
              strokeWidth="12"
              strokeLinecap="round"
              strokeDasharray={topBarLen}
              strokeDashoffset={topBarDash}
            />
            <path
              d={bellyCrestRimPath}
              fill="none"
              stroke="url(#rim-crest-grad)"
              strokeWidth="26"
              strokeLinecap="round"
              strokeDasharray={crestLen}
              strokeDashoffset={crestDash}
            />
            <path
              d={lowerHorizonRimPath}
              fill="none"
              stroke="url(#rim-lower-grad)"
              strokeWidth="24"
              strokeLinecap="round"
              strokeDasharray={lowerLen}
              strokeDashoffset={lowerDash}
            />
            <path
              d={outerLowerGlowPath}
              fill="none"
              stroke="url(#rim-navy-outer)"
              strokeWidth="28"
              strokeLinecap="round"
              strokeDasharray={outerLen}
              strokeDashoffset={outerDash}
            />
          </g>

          {/* 4. Razor-sharp pure white specular rim core */}
          <g opacity={0.96 * rimTraceProgress} filter="url(#glow-tight)">
            <path
              d={upperStemRimPath}
              fill="none"
              stroke="url(#rim-stem-grad)"
              strokeWidth="6.5"
              strokeLinecap="round"
              strokeDasharray={stemLen}
              strokeDashoffset={stemDash}
            />
            <path
              d={topBarBottomRimPath}
              fill="none"
              stroke="url(#rim-topbar-grad)"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray={topBarLen}
              strokeDashoffset={topBarDash}
            />
            <path
              d={bellyCrestRimPath}
              fill="none"
              stroke="url(#rim-crest-grad)"
              strokeWidth="7.5"
              strokeLinecap="round"
              strokeDasharray={crestLen}
              strokeDashoffset={crestDash}
            />
            <path
              d={lowerHorizonRimPath}
              fill="none"
              stroke="url(#rim-lower-grad)"
              strokeWidth="7.5"
              strokeLinecap="round"
              strokeDasharray={lowerLen}
              strokeDashoffset={lowerDash}
            />
          </g>

          {/* 5. Specular light catch flares */}
          <g opacity={clamp(frame, [60, 160], [0, 0.92], EASE.outQuint) * rimPulse}>
            <ellipse
              cx={1690 + shimmerPhase * 38}
              cy={1612 - shimmerPhase * 6}
              rx={350}
              ry={30}
              fill={PALETTE.ice}
              opacity={0.48}
              filter="url(#glow-mid)"
              transform={`rotate(-9 ${1690 + shimmerPhase * 38} ${1612 - shimmerPhase * 6})`}
            />
            <ellipse
              cx={1825}
              cy={515 + shimmerPhase2 * 24}
              rx={44}
              ry={185}
              fill={PALETTE.white}
              opacity={0.32}
              filter="url(#glow-mid)"
              transform={`rotate(24 1825 ${515 + shimmerPhase2 * 24})`}
            />
          </g>
        </g>
      </svg>

      {/* Deep left-side obsidian vignette for pure luxury black balance */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(108deg, rgba(0,0,0,0.84) 0%, rgba(0,0,0,0.48) 24%, rgba(0,0,0,0) 52%)',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
};
