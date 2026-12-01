import React from 'react';
import { EASE, FONT_FAMILY, PALETTE, clamp } from '../theme';

interface MaskedTextProps {
  text: string;
  frame: number;
  startFrame: number;
  duration?: number;
  fontSize: number;
  fontWeight?: number;
  color?: string;
  letterSpacingFrom?: number;
  letterSpacingTo?: number;
  lineHeight?: number;
  yOffset?: number;
  style?: React.CSSProperties;
}

export const MaskedText: React.FC<MaskedTextProps> = ({
  text,
  frame,
  startFrame,
  duration = 42,
  fontSize,
  fontWeight = 500,
  color = PALETTE.snow,
  letterSpacingFrom = 0.02,
  letterSpacingTo = -0.03,
  lineHeight = 1.08,
  yOffset = 110,
  style,
}) => {
  const progress = clamp(frame, [startFrame, startFrame + duration], [0, 1], EASE.outExpo);
  const translateY = (1 - progress) * yOffset;
  const opacity = clamp(frame, [startFrame, startFrame + duration * 0.45], [0, 1], EASE.outQuint);
  const letterSpacing = letterSpacingFrom + (letterSpacingTo - letterSpacingFrom) * progress;

  return (
    <div
      style={{
        overflow: 'hidden',
        paddingTop: Math.round(fontSize * 0.08),
        paddingBottom: Math.round(fontSize * 0.14),
        paddingLeft: 16,
        paddingRight: 16,
      }}
    >
      <div
        style={{
          fontFamily: FONT_FAMILY,
          fontSize,
          fontWeight,
          color,
          lineHeight,
          letterSpacing: `${letterSpacing}em`,
          transform: `translate3d(0, ${translateY}px, 0)`,
          opacity,
          willChange: 'transform, opacity',
          ...style,
        }}
      >
        {text}
      </div>
    </div>
  );
};

interface KineticWordsProps {
  words: string[];
  frame: number;
  startFrame: number;
  staggerFrames?: number;
  wordDuration?: number;
  fontSize: number;
  fontWeight?: number;
  highlightIndex?: number;
  highlightWeight?: number;
  color?: string;
  highlightColor?: string;
  gap?: number;
}

export const KineticWords: React.FC<KineticWordsProps> = ({
  words,
  frame,
  startFrame,
  staggerFrames = 8,
  wordDuration = 38,
  fontSize,
  fontWeight = 300,
  highlightIndex,
  highlightWeight = 600,
  color = PALETTE.graphite300,
  highlightColor = PALETTE.white,
  gap = 42,
}) => {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'baseline',
        justifyContent: 'center',
        flexWrap: 'nowrap',
        gap,
      }}
    >
      {words.map((word, index) => {
        const wordStart = startFrame + index * staggerFrames;
        const p = clamp(frame, [wordStart, wordStart + wordDuration], [0, 1], EASE.outExpo);
        const opacity = clamp(frame, [wordStart, wordStart + wordDuration * 0.45], [0, 1], EASE.outQuint);
        const y = (1 - p) * 125;
        const isHighlighted = highlightIndex === index;

        return (
          <div
            key={`${word}-${index}`}
            style={{
              overflow: 'hidden',
              paddingTop: Math.round(fontSize * 0.08),
              paddingBottom: Math.round(fontSize * 0.16),
            }}
          >
            <span
              style={{
                display: 'inline-block',
                fontFamily: FONT_FAMILY,
                fontSize,
                fontWeight: isHighlighted ? highlightWeight : fontWeight,
                color: isHighlighted ? highlightColor : color,
                letterSpacing: `${-0.032 + (1 - p) * 0.035}em`,
                lineHeight: 1.05,
                transform: `translate3d(0, ${y}px, 0)`,
                opacity,
                textShadow: isHighlighted
                  ? '0 0 60px rgba(44, 99, 196, 0.32)'
                  : 'none',
              }}
            >
              {word}
            </span>
          </div>
        );
      })}
    </div>
  );
};
