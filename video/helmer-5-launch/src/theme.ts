import { Easing, interpolate } from 'remotion';

export const VIDEO_WIDTH = 3840;
export const VIDEO_HEIGHT = 2160;
export const VIDEO_FPS = 60;
export const VIDEO_DURATION_FRAMES = 1800; // 30.0 seconds at 60 FPS

export const FONT_FAMILY = "'Inter', sans-serif";

export const PALETTE = {
  // Obsidian / Black
  void: '#000000',
  obsidian: '#040508',
  obsidianSoft: '#090B10',

  // Graphite scale
  graphite950: '#101319',
  graphite900: '#161A22',
  graphite800: '#202632',
  graphite700: '#2E3646',
  graphite500: '#5A6375',
  graphite400: '#848E9F',
  graphite300: '#AEB7C6',
  graphite200: '#D4DBE6',

  // Midnight Navy scale
  navy950: '#040B1A',
  navy900: '#081530',
  navy800: '#0D2149',
  navy700: '#15346E',
  navy600: '#1F4B99',
  navyGlow: '#2C63C4',

  // Pure / Specular highlights
  white: '#FFFFFF',
  snow: '#F3F6FA',
  ice: '#DCE7F8',
} as const;

export const EASE = {
  outExpo: Easing.bezier(0.16, 1, 0.3, 1),
  inOutQuart: Easing.bezier(0.76, 0, 0.24, 1),
  outQuint: Easing.bezier(0.22, 1, 0.36, 1),
  inOutCubic: Easing.bezier(0.65, 0, 0.35, 1),
  linear: Easing.linear,
} as const;

export const clamp = (
  value: number,
  inputRange: readonly [number, number],
  outputRange: readonly [number, number],
  easing?: (t: number) => number
): number => {
  return interpolate(value, inputRange, outputRange, {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing,
  });
};
