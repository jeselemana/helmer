import {
  AbsoluteFill,
  Audio,
  Composition,
  registerRoot,
  staticFile,
  useCurrentFrame,
} from "remotion";
import "./type.css";
import { Workspace } from "./Workspace";
import { Overture, Horizon, Signature, Close } from "./Bookends";
import { phase } from "./design";
export const keyTimes = [
  3.75, 7.8, 11.65, 20.2, 30.55, 35.55, 40.9, 46.85, 54.65, 58.65,
];
function Frame({ t }: { t: number }) {
  const cut = phase(t, 49.12, 50.68);
  return (
    <svg
      viewBox="0 0 1600 900"
      width="100%"
      height="100%"
      style={{
        display: "block",
        fontFamily: "Inter Variable",
        background: "#000",
      }}
    >
      {t < 14.9 ? <Overture t={t} /> : null}
      {t > 13 && t < 43.46 ? <Workspace t={t} /> : null}
      {t >= 42.3 && t < 51.6 ? (
        <g opacity={phase(t, 42.4, 43.48)}>
          <Horizon t={t} />
        </g>
      ) : null}
      {t > 49.12 ? (
        <g>
          <defs>
            <clipPath id="signature-cut">
              <path
                d={`M ${1760 - 2050 * cut} -10 Q ${1540 - 1780 * cut} 495 ${1705 - 1880 * cut} 910 H1610 V-10Z`}
              />
            </clipPath>
          </defs>
          <g clipPath="url(#signature-cut)">
            <Signature t={t} />
          </g>
        </g>
      ) : null}
      {t > 56.48 ? <Close t={t} /> : null}
      {t < 0.7 ? (
        <rect
          width="1600"
          height="900"
          fill="black"
          opacity={1 - phase(t, 0, 0.68)}
        />
      ) : null}
    </svg>
  );
}
function Film() {
  const f = useCurrentFrame();
  return (
    <AbsoluteFill>
      <Frame t={f / 60} />
      <Audio src={staticFile("score.wav")} />
    </AbsoluteFill>
  );
}
function Proof() {
  const f = useCurrentFrame();
  return <Frame t={keyTimes[f]} />;
}
function Root() {
  return (
    <>
      <Composition
        id="Film"
        component={Film}
        width={3840}
        height={2160}
        fps={60}
        durationInFrames={3600}
      />
      <Composition
        id="Proof"
        component={Proof}
        width={1600}
        height={900}
        fps={60}
        durationInFrames={keyTimes.length}
      />
    </>
  );
}
registerRoot(Root);
