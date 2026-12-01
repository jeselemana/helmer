import React from 'react';
import { Composition } from 'remotion';
import { Helmer5Launch } from './Helmer5Launch';
import {
  VIDEO_DURATION_FRAMES,
  VIDEO_FPS,
  VIDEO_HEIGHT,
  VIDEO_WIDTH,
} from './theme';

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="Helmer5Launch"
      component={Helmer5Launch}
      durationInFrames={VIDEO_DURATION_FRAMES}
      fps={VIDEO_FPS}
      width={VIDEO_WIDTH}
      height={VIDEO_HEIGHT}
    />
  );
};
