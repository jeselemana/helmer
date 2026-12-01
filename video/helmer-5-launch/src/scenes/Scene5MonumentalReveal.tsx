import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { MonumentalFive } from '../components/MonumentalFive';
import { EASE, FONT_FAMILY, PALETTE, clamp } from '../theme';

/**
 * Scene 5 & 6: Monumental "5" Reveal + Hero Brand Lockup (19.4s - 30.0s | 635 local frames)
 * Seamlessly unites the sculptural "5" ignition (frames 0-340) with the iconic centered
 * "Helmer 5" hero wordmark and closing tagline (frames 320-635).
 */
export const Scene5MonumentalReveal: React.FC = () => {
  const frame = useCurrentFrame();

  const enterOpacity = clamp(frame, [0, 26], [0, 1], EASE.outQuint);

  // Subtle dignified cinema fade-out on the final 34 frames (29.43s -> 30.0s)
  const finalFadeOut = clamp(frame, [600, 634], [1, 0], EASE.inOutCubic);

  // Hero "Helmer 5" wordmark reveal choreography (starts at local frame 315 ~ 24.65s)
  const wordmarkProgress = clamp(frame, [315, 392], [0, 1], EASE.outExpo);
  const wordmarkOpacity = clamp(frame, [315, 358], [0, 1], EASE.outQuint);
  const wordmarkScale = clamp(frame, [315, 420], [0.94, 1.0], EASE.outExpo);
  const wordmarkTracking = clamp(frame, [315, 410], [0.06, -0.028], EASE.outExpo);

  // Subtle hairline + tagline below "Helmer 5"
  const dividerWidth = clamp(frame, [375, 445], [0, 420], EASE.outExpo);
  const dividerOpacity = clamp(frame, [375, 415], [0, 0.85], EASE.outQuint);

  const taglineOpacity = clamp(frame, [400, 455], [0, 1], EASE.outQuint);
  const taglineY = clamp(frame, [400, 460], [34, 0], EASE.outExpo);

  // Minimalist bottom brand footer
  const footerOpacity = clamp(frame, [445, 505], [0, 0.72], EASE.outQuint);

  // Subtle dark radial legibility cushion behind "Helmer 5" as it emerges
  const cushionOpacity = clamp(frame, [310, 395], [0, 0.52], EASE.outQuint);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: PALETTE.void,
        opacity: enterOpacity * finalFadeOut,
      }}
    >
      {/* Monumental sculpted "5" */}
      <MonumentalFive frame={frame} />

      {/* Subtle radial contrast cushion for razor-sharp center wordmark legibility */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          opacity: cushionOpacity,
          background:
            'radial-gradient(ellipse 46% 28% at 50% 50%, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0) 100%)',
          pointerEvents: 'none',
        }}
      />

      {/* Scene 6: Hero "Helmer 5" Lockup */}
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            transform: `scale(${wordmarkScale})`,
          }}
        >
          {/* Pure Inter SemiBold Hero Wordmark — matching Helmer 5 keynote banner */}
          <div
            style={{
              overflow: 'hidden',
              paddingLeft: 36,
              paddingRight: 36,
              paddingTop: 18,
              paddingBottom: 24,
            }}
          >
            <div
              style={{
                fontFamily: FONT_FAMILY,
                fontSize: 318,
                fontWeight: 600,
                color: PALETTE.snow,
                letterSpacing: `${wordmarkTracking}em`,
                lineHeight: 1.0,
                opacity: wordmarkOpacity,
                transform: `translate3d(0, ${(1 - wordmarkProgress) * 90}px, 0)`,
                textShadow:
                  '0 18px 80px rgba(0, 0, 0, 0.85), 0 0 90px rgba(220, 231, 248, 0.16)',
              }}
            >
              Helmer 5
            </div>
          </div>

          {/* Hairline specular accent */}
          <div
            style={{
              width: dividerWidth,
              height: 2.5,
              marginTop: 28,
              marginBottom: 40,
              opacity: dividerOpacity,
              background: `linear-gradient(90deg, rgba(255,255,255,0) 0%, ${PALETTE.ice} 50%, rgba(255,255,255,0) 100%)`,
            }}
          />

          {/* Minimalist Tagline */}
          <div
            style={{
              fontFamily: FONT_FAMILY,
              fontSize: 52,
              fontWeight: 400,
              color: PALETTE.graphite200,
              letterSpacing: '0.02em',
              opacity: taglineOpacity,
              transform: `translate3d(0, ${taglineY}px, 0)`,
              textShadow: '0 8px 40px rgba(0, 0, 0, 0.85)',
            }}
          >
            The AI Strategy Workspace.
          </div>
        </div>

        {/* Bottom signature URL */}
        <div
          style={{
            position: 'absolute',
            bottom: 118,
            fontFamily: FONT_FAMILY,
            fontSize: 32,
            fontWeight: 500,
            color: PALETTE.graphite300,
            letterSpacing: '0.28em',
            textTransform: 'uppercase',
            opacity: footerOpacity,
          }}
        >
          HELMEROS.COM
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
