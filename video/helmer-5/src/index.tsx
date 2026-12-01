import {Composition, registerRoot} from 'remotion';
import '@fontsource-variable/inter';
import {HelmerFilm} from './HelmerFilm';

const Root = () => (
  <Composition
    id="Helmer5"
    component={HelmerFilm}
    width={3840}
    height={2160}
    fps={60}
    durationInFrames={1800}
  />
);

registerRoot(Root);
